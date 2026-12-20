import crypto from 'crypto'
import fs from 'fs'
import http from 'http'
import net from 'net'
import path from 'path'
import axios from 'axios'
import { pb } from 'oicq-icalingua-plus-plus'

export class GfsUploadError extends Error {
    code: number
    innerCode?: number
    innerMessage?: string

    constructor(code: number, message?: string, innerCode?: number, innerMessage?: string) {
        super(message ? String(message) : 'unknown gfs error')
        this.name = 'GfsError'
        this.code = code
        this.innerCode = innerCode
        this.innerMessage = innerMessage
    }
}

export interface FeedResultItem {
    code: number
    detail: string
    fid: string
}

export interface ParsedFeedResponse {
    ok: boolean
    outerCode: number
    outerMsg: string
    clientWording: string
    items: FeedResultItem[]
    failedItem?: FeedResultItem
    resolvedFid: string
    errorMessage: string
}

export function int32IpToStr(ip: number | string): string {
    if (typeof ip === 'string') return ip
    const normalized = ip & 0xffffffff
    return [
        normalized & 0xff,
        (normalized & 0xff00) >> 8,
        (normalized & 0xff0000) >> 16,
        ((normalized & 0xff000000) >> 24) & 0xff,
    ].join('.')
}

export function parseFeedResponse(outer: any): ParsedFeedResponse {
    const outerCode = Number(outer?.[1] ?? 0)
    const outerMsg = String(outer?.[2] ?? '').trim()
    const clientWording = String(outer?.[3] ?? '').trim()
    const rawItems = outer?.[4]
    const itemList = Array.isArray(rawItems) ? rawItems : rawItems && typeof rawItems === 'object' ? [rawItems] : []
    const items: FeedResultItem[] = itemList.map((item: any) => ({
        code: Number(item?.[1] ?? 0),
        detail: String(item?.[2] ?? '').trim(),
        fid: String(item?.[3] ?? '').trim(),
    }))
    const failedItem = items.find((item) => item.code !== 0)
    const ok = outerCode === 0 && items.length > 0 && !failedItem
    const resolvedFid = items.find((item) => item.code === 0 && item.fid)?.fid || ''

    const parts: string[] = []
    if (outerMsg) {
        parts.push(outerMsg)
    } else if (!ok) {
        parts.push('unknown gfs feed error')
    }
    if (failedItem) {
        const innerDesc = failedItem.detail
            ? `${failedItem.detail}(${failedItem.code})`
            : `inner_code=${failedItem.code}`
        if (!outerMsg.includes(innerDesc) && !(failedItem.detail && outerMsg.includes(failedItem.detail))) {
            parts.push(innerDesc)
        }
    }
    if (clientWording && !parts.some((p) => p.includes(clientWording))) {
        parts.push(clientWording)
    }

    return {
        ok,
        outerCode,
        outerMsg,
        clientWording,
        items,
        failedItem,
        resolvedFid,
        errorMessage: parts.join(' | '),
    }
}

export async function hashFileMd5Sha1(filePath: string): Promise<{ size: number; md5: Buffer; sha1: Buffer }> {
    const stat = await fs.promises.stat(filePath)
    if (!stat.isFile() || stat.size <= 0) {
        throw new GfsUploadError(-1, '待上传文件为空或不存在')
    }
    const md5Hash = crypto.createHash('md5')
    const sha1Hash = crypto.createHash('sha1')
    await new Promise<void>((resolve, reject) => {
        const stream = fs.createReadStream(filePath, { highWaterMark: 256 * 1024 })
        stream.on('data', (chunk) => {
            md5Hash.update(chunk)
            sha1Hash.update(chunk)
        })
        stream.on('end', () => resolve())
        stream.on('error', reject)
    })
    return {
        size: stat.size,
        md5: md5Hash.digest(),
        sha1: sha1Hash.digest(),
    }
}

export async function ensureHighwayChannel(bot: any): Promise<{ ip: string; port: number; ticket: Buffer }> {
    if (!bot.storage) {
        bot.storage = {}
    }
    if ((!bot.storage.sig_session || !bot.storage.port || !bot.storage.ip) && typeof bot.sendUni === 'function') {
        const body = pb.encode({
            1281: {
                1: bot.uin,
                2: 0,
                3: 16,
                4: 1,
                6: 3,
                7: 1,
            },
        })
        const blob = await bot.sendUni('HttpConn.0x6ff_501', body)
        const rsp = pb.decode(blob)?.[1281]
        if (rsp?.[1] && rsp?.[3]?.[2]) {
            bot.storage.sig_session = rsp[1].toBuffer()
            if (rsp[2]) {
                bot.storage.session_key = rsp[2].toBuffer()
            }
            const server = Array.isArray(rsp[3][2]) ? rsp[3][2][0] : rsp[3][2]
            bot.storage.ip = int32IpToStr(server[2])
            bot.storage.port = Number(server[3])
        }
    }
    if (!bot.storage?.sig_session) {
        throw new GfsUploadError(-1, '登录后无法立即上传文件，请等待几秒')
    }
    if (!bot.storage?.port || !bot.storage?.ip) {
        throw new GfsUploadError(-1, '没有上传通道，如果你刚刚登录，请等待几秒')
    }
    return {
        ip: int32IpToStr(bot.storage.ip),
        port: Number(bot.storage.port),
        ticket: bot.storage.sig_session,
    }
}

export interface HighwayFrameParams {
    uin: number
    subid: number
    seq: number
    cmd: number
    size: number
    offset: number
    chunk: Buffer
    fileMd5: Buffer
    ticket: Buffer
    ext: Uint8Array | Buffer
    includeTimestamp?: boolean
}

export function buildHighwayFrame(params: HighwayFrameParams): Buffer {
    const chunkMd5 = crypto.createHash('md5').update(params.chunk).digest()
    const headObj: Record<number, any> = {
        1: {
            1: 1,
            2: String(params.uin),
            3: 'PicUp.DataUp',
            4: params.seq,
            5: 0,
            6: params.subid,
            7: 4096,
            8: params.cmd,
            10: 2052,
        },
        2: {
            1: 0,
            2: params.size,
            3: params.offset,
            4: params.chunk.length,
            6: params.ticket,
            8: chunkMd5,
            9: params.fileMd5,
            10: 0,
            13: 0,
        },
        3: params.ext,
    }
    if (params.includeTimestamp) {
        headObj[4] = Date.now()
    }
    const head = Buffer.from(pb.encode(headObj))
    const prefix = Buffer.allocUnsafe(9)
    prefix.writeUInt8(40, 0)
    prefix.writeUInt32BE(head.length, 1)
    prefix.writeUInt32BE(params.chunk.length, 5)
    return Buffer.concat([prefix, head, params.chunk, Buffer.from([41])])
}

export function decodeHighwayResponseFrame(respBuf: Buffer): any {
    if (!Buffer.isBuffer(respBuf) || respBuf.length < 10 || respBuf[0] !== 40) {
        throw new GfsUploadError(-1, 'invalid highway response frame')
    }
    const headLen = respBuf.readUInt32BE(1)
    const bodyLen = respBuf.readUInt32BE(5)
    const frameLen = 10 + headLen + bodyLen
    if (respBuf.length < frameLen) {
        throw new GfsUploadError(-1, 'truncated highway response frame')
    }
    return pb.decode(respBuf.subarray(9, 9 + headLen))
}

export type HighwayHttpPost = (
    url: string,
    body: Buffer,
    config: { httpAgent: http.Agent; timeoutMs: number },
) => Promise<Buffer>

const defaultHttpPost: HighwayHttpPost = async (url, body, config) => {
    const response = await axios.post(url, body, {
        responseType: 'arraybuffer',
        httpAgent: config.httpAgent,
        timeout: config.timeoutMs,
        maxBodyLength: Infinity,
        maxContentLength: Infinity,
        headers: {
            'Content-Length': String(body.length),
            'Content-Type': 'application/octet-stream',
        },
    })
    return Buffer.from(response.data)
}

const isRetryableHttpError = (err: any): boolean => {
    if (err instanceof GfsUploadError) return false
    const status = err?.response?.status
    if (typeof status === 'number' && status >= 500 && status <= 599) return true
    const code = String(err?.code || '')
    return [
        'ECONNRESET',
        'ECONNABORTED',
        'ETIMEDOUT',
        'EPIPE',
        'EAI_AGAIN',
        'ERR_NETWORK',
        'ERR_SOCKET_CLOSED',
    ].includes(code)
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export async function uploadGroupFileViaHighwayHttp(params: {
    bot: any
    filePath: string
    size: number
    md5: Buffer
    ext: Uint8Array | Buffer
    chunkSize?: number
    onProgress?: (percentage: string) => void
    httpPost?: HighwayHttpPost
    sleepFn?: (ms: number) => Promise<void>
}): Promise<void> {
    const {
        bot,
        filePath,
        size,
        md5,
        ext,
        chunkSize = 512 * 1024,
        onProgress,
        httpPost = defaultHttpPost,
        sleepFn = defaultSleep,
    } = params
    const { ip, port, ticket } = await ensureHighwayChannel(bot)
    const host = ip.includes(':') ? `[${ip}]` : ip
    const url = `http://${host}:${port}/cgi-bin/httpconn?htcmd=0x6FF0087&uin=${bot.uin}`
    const subid = Number(bot?.apk?.subid ?? 537067735)
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
    const handle = await fs.promises.open(filePath, 'r')
    let seq = 1
    let offset = 0
    try {
        while (offset < size) {
            const len = Math.min(chunkSize, size - offset)
            const chunk = Buffer.allocUnsafe(len)
            let totalRead = 0
            while (totalRead < len) {
                const { bytesRead } = await handle.read(chunk, totalRead, len - totalRead, offset + totalRead)
                if (!bytesRead) {
                    throw new GfsUploadError(-1, '待上传文件读取提前结束')
                }
                totalRead += bytesRead
            }
            const frame = buildHighwayFrame({
                uin: Number(bot.uin),
                subid,
                seq: seq++,
                cmd: 71,
                size,
                offset,
                chunk,
                fileMd5: md5,
                ticket,
                ext,
                includeTimestamp: true,
            })

            let respBuf: Buffer | null = null
            for (let attempt = 0; ; attempt++) {
                try {
                    respBuf = await httpPost(url, frame, { httpAgent: agent, timeoutMs: 30_000 })
                    break
                } catch (err) {
                    if (attempt >= 2 || !isRetryableHttpError(err)) {
                        throw err
                    }
                    await sleepFn(300 * (attempt + 1))
                }
            }

            const rsp = decodeHighwayResponseFrame(respBuf)
            const rspCode = Number(rsp?.[3] ?? 0)
            if (rspCode !== 0) {
                throw new GfsUploadError(rspCode, `highway http upload failed (code: ${rspCode})`)
            }
            offset += len
            if (rsp?.[7]?.toBuffer?.()?.length > 0) {
                onProgress?.('100.00')
                return
            }
            onProgress?.(((offset / size) * 100).toFixed(2))
        }
    } finally {
        await handle.close().catch(() => {})
        agent.destroy()
    }
}

export async function uploadGroupFileViaHighwayTcp(params: {
    bot: any
    filePath: string
    size: number
    md5: Buffer
    ext: Uint8Array | Buffer
    chunkSize?: number
    onProgress?: (percentage: string) => void
}): Promise<void> {
    const { bot, filePath, size, md5, ext, chunkSize = 256 * 1024, onProgress } = params
    const { ip, port, ticket } = await ensureHighwayChannel(bot)
    const subid = Number(bot?.apk?.subid ?? 537067735)
    const handle = await fs.promises.open(filePath, 'r')
    let seq = crypto.randomBytes(2).readUInt16BE()

    try {
        await new Promise<void>((resolve, reject) => {
            const socket = net.connect(port, ip)
            let buffer = Buffer.alloc(0)
            let settled = false
            let completed = false
            let chunkOffset = 0
            let pendingResolver: ((rsp: any) => void) | null = null
            let pendingRejecter: ((err: Error) => void) | null = null

            const fail = (err: Error) => {
                if (settled) return
                settled = true
                const rej = pendingRejecter
                pendingResolver = null
                pendingRejecter = null
                socket.destroy()
                rej?.(err)
                reject(err)
            }

            const finish = () => {
                if (settled) return
                settled = true
                completed = true
                socket.end()
                resolve()
            }

            socket.setTimeout(60_000, () => {
                fail(new GfsUploadError(-1, 'highway tcp upload timeout'))
            })

            socket.on('error', (err) => {
                fail(err instanceof Error ? err : new Error(String(err)))
            })

            socket.on('close', () => {
                if (!completed) {
                    fail(new GfsUploadError(-1, 'highway tcp upload closed before completion'))
                }
            })

            socket.on('data', (data) => {
                try {
                    buffer = buffer.length ? Buffer.concat([buffer, data]) : data
                    while (buffer.length >= 9) {
                        if (buffer[0] !== 40) {
                            fail(new GfsUploadError(-1, 'invalid highway tcp response magic'))
                            return
                        }
                        const headLen = buffer.readUInt32BE(1)
                        const bodyLen = buffer.readUInt32BE(5)
                        const frameLen = 10 + headLen + bodyLen
                        if (buffer.length < frameLen) break
                        const headerBuf = buffer.subarray(9, 9 + headLen)
                        buffer = buffer.subarray(frameLen)
                        const rsp = pb.decode(headerBuf)
                        const res = pendingResolver
                        pendingResolver = null
                        pendingRejecter = null
                        res?.(rsp)
                    }
                } catch (err) {
                    fail(err instanceof Error ? err : new Error(String(err)))
                }
            })

            socket.once('connect', async () => {
                try {
                    while (chunkOffset < size && !settled) {
                        const len = Math.min(chunkSize, size - chunkOffset)
                        const chunk = Buffer.allocUnsafe(len)
                        let totalRead = 0
                        while (totalRead < len) {
                            const { bytesRead } = await handle.read(
                                chunk,
                                totalRead,
                                len - totalRead,
                                chunkOffset + totalRead,
                            )
                            if (!bytesRead) {
                                throw new GfsUploadError(-1, '待上传文件读取提前结束')
                            }
                            totalRead += bytesRead
                        }
                        const frame = buildHighwayFrame({
                            uin: Number(bot.uin),
                            subid,
                            seq: seq++,
                            cmd: 71,
                            size,
                            offset: chunkOffset,
                            chunk,
                            fileMd5: md5,
                            ticket,
                            ext,
                            includeTimestamp: false,
                        })
                        const rsp = await new Promise<any>((res, rej) => {
                            if (settled) {
                                rej(new GfsUploadError(-1, 'highway tcp upload aborted'))
                                return
                            }
                            pendingResolver = res
                            pendingRejecter = rej
                            socket.write(frame, (writeErr) => {
                                if (writeErr) {
                                    rej(writeErr)
                                }
                            })
                        })
                        const rspCode = Number(rsp?.[3] ?? 0)
                        if (rspCode !== 0) {
                            throw new GfsUploadError(rspCode, `highway tcp upload failed (code: ${rspCode})`)
                        }
                        chunkOffset += len
                        if (rsp?.[7]?.toBuffer?.()?.length > 0) {
                            onProgress?.('100.00')
                            finish()
                            return
                        }
                        onProgress?.(((chunkOffset / size) * 100).toFixed(2))
                    }
                    if (!settled) {
                        finish()
                    }
                } catch (err) {
                    fail(err instanceof Error ? err : new Error(String(err)))
                }
            })
        })
    } finally {
        await handle.close().catch(() => {})
    }
}

export interface GfsUploadDeps {
    httpPost?: HighwayHttpPost
    sleepFn?: (ms: number) => Promise<void>
}

export async function uploadGroupFileReliable(
    bot: any,
    gid: number,
    filePath: string,
    pid = '/',
    fileName?: string,
    callback?: (percentage: string) => void,
    deps: GfsUploadDeps = {},
): Promise<any> {
    const sleepFn = deps.sleepFn ?? defaultSleep
    const effectiveName = fileName ? String(fileName) : path.basename(filePath)
    const { size, md5, sha1 } = await hashFileMd5Sha1(filePath)

    const initBody = pb.encode({
        1: {
            1: gid,
            2: 0,
            3: 102,
            4: 5,
            5: String(pid || '/'),
            6: effectiveName,
            7: '/storage/emulated/0/Pictures/files/s/' + effectiveName,
            8: size,
            9: sha1,
            11: md5,
            15: 1,
        },
    })
    const initBlob = await bot.sendOidb('OidbSvc.0x6d6_0', initBody)
    const initRsp = pb.decode(initBlob)?.[4]?.[1]
    if (!initRsp) {
        throw new GfsUploadError(-1, '0x6d6_0 empty response')
    }
    if (initRsp[1]) {
        throw new GfsUploadError(Number(initRsp[1]), String(initRsp[2] || '0x6d6_0 failed'))
    }

    const busid = initRsp[6]
    const fid = String(initRsp[7] ?? '')
    const fileExist = Boolean(initRsp[10])
    const checkKey = initRsp[9]
    const uploadIp = initRsp[12]
    const uploadPort = initRsp[14]
    const subid = Number(bot?.apk?.subid ?? 537067735)

    const ext = pb.encode({
        1: 100,
        2: 1,
        3: 0,
        100: {
            100: {
                1: busid,
                100: bot.uin,
                200: gid,
                400: gid,
            },
            200: {
                100: size,
                200: md5,
                300: sha1,
                600: fid,
                700: checkKey,
            },
            300: {
                100: 2,
                200: String(subid),
                300: 2,
                400: '9e9c09dc',
                600: 4,
            },
            400: {
                100: effectiveName,
            },
            500: {
                200: {
                    1: {
                        1: 1,
                        2: uploadIp,
                    },
                    2: uploadPort,
                },
            },
        },
    })

    let transport: 'skipped-exist' | 'http' | 'tcp' = 'skipped-exist'
    let uploadMs = 0

    const performHighwayUpload = async () => {
        const startedAt = Date.now()
        try {
            await uploadGroupFileViaHighwayHttp({
                bot,
                filePath,
                size,
                md5,
                ext,
                onProgress: callback,
                httpPost: deps.httpPost,
                sleepFn,
            })
            transport = 'http'
        } catch (httpErr) {
            console.warn('[gfsUpload] highway http upload failed, falling back to tcp:', {
                gid,
                fileName: effectiveName,
                fid,
                error: httpErr instanceof Error ? httpErr.message : String(httpErr),
            })
            await uploadGroupFileViaHighwayTcp({
                bot,
                filePath,
                size,
                md5,
                ext,
                onProgress: callback,
            })
            transport = 'tcp'
        } finally {
            uploadMs = Date.now() - startedAt
        }
    }

    if (!fileExist) {
        await performHighwayUpload()
    } else {
        callback?.('100.00')
    }

    const sendFeedOnce = async (): Promise<ParsedFeedResponse> => {
        const feedBody = pb.encode({
            5: {
                1: gid,
                2: 4,
                3: {
                    1: busid,
                    2: fid,
                    3: crypto.randomBytes(4).readUInt32BE(),
                    5: 1,
                },
            },
        })
        const feedBlob = await bot.sendOidb('OidbSvc.0x6d9_4', feedBody)
        const outer = pb.decode(feedBlob)?.[4]?.[5]
        return parseFeedResponse(outer)
    }

    let forcedUploadDone = false
    let parsed = await sendFeedOnce()
    if (!parsed.ok && parsed.outerCode === -1002) {
        console.warn('[gfsUpload] 0x6d9_4 feed failed', {
            gid,
            fileName: effectiveName,
            size,
            fileExist,
            busid,
            fid,
            transport,
            uploadMs,
            ...parsed,
        })
        if (fileExist && !forcedUploadDone && checkKey && uploadIp) {
            forcedUploadDone = true
            console.warn('[gfsUpload] fast-upload feed failed with -1002, forcing highway upload', {
                gid,
                fileName: effectiveName,
                fid,
            })
            await performHighwayUpload()
            parsed = await sendFeedOnce()
        }
        const retryBackoffs = [600, 1500]
        for (const delayMs of retryBackoffs) {
            if (parsed.ok || parsed.outerCode !== -1002) break
            await sleepFn(delayMs)
            parsed = await sendFeedOnce()
        }
    }

    if (!parsed.ok) {
        console.warn('[gfsUpload] 0x6d9_4 feed permanently failed', {
            gid,
            fileName: effectiveName,
            size,
            fileExist,
            forcedUploadDone,
            busid,
            fid,
            transport,
            uploadMs,
            ...parsed,
        })
        throw new GfsUploadError(
            parsed.outerCode || parsed.failedItem?.code || -1,
            parsed.errorMessage,
            parsed.failedItem?.code,
            parsed.failedItem?.detail,
        )
    }

    const resultFid = parsed.resolvedFid || fid
    if (typeof bot.acquireGfs === 'function') {
        try {
            const gfs = bot.acquireGfs(gid)
            if (gfs && typeof gfs.stat === 'function') {
                return await gfs.stat(resultFid)
            }
        } catch {
            // 群文件已完成发送，stat 仅用于补充元信息
        }
    }
    return {
        fid: resultFid,
        busid,
        name: effectiveName,
        size,
    }
}
