import BilibiliMiniApp from '@icalingua/types/BilibiliMiniApp'
import LastMessage from '@icalingua/types/LastMessage'
import Message from '@icalingua/types/Message'
import StructMessageCard from '@icalingua/types/StructMessageCard'
import { AtElem, FriendInfo, GroupMessageEventData, MemberBaseInfo, MessageElem } from 'oicq-icalingua-plus-plus'
import path from 'path'
import getImageUrlByMd5 from '../../utils/getImageUrlByMd5'
import mime from '../../utils/mime'
import oicq from '../adapters/oicqAdapter'
import { getConfig } from './configManager'
import errorHandler from './errorHandler'
import silkDecode, { silkDecodeBuffer } from './silkDecode'
import logger from './winstonLogger'
import sleep from '../../utils/sleep'
import { encodeIcalinguaAt } from '../../utils/icalinguaAt'
import zlib from 'zlib'
import { HIKARIA_MIRAI_MAX_MARKDOWN_CHARS, HIKARIA_NAMESPACE_KEYS } from '../../utils/miraiMessage'

const HIKARIA_MIRAI_MAX_JSON_BYTES = 24_576
const HIKARIA_MIRAI_MAX_CHUNKS = 24
const HIKARIA_MIRAI_MAX_DECOMPRESSED_BYTES = 32_768

const isPlainObj = (value: unknown): value is Record<string, unknown> =>
    Boolean(value && typeof value === 'object' && !Array.isArray(value))

const extractHikariaNamespace = (decoded: unknown): Record<string, unknown> | null => {
    if (!isPlainObj(decoded)) return null
    for (const key of HIKARIA_NAMESPACE_KEYS) {
        if (isPlainObj(decoded[key])) return decoded[key] as Record<string, unknown>
    }
    return null
}

const inflateHikariaMarkdown = (encoded: string): string | null => {
    const trimmed = encoded.trim()
    if (!trimmed || trimmed.length > HIKARIA_MIRAI_MAX_JSON_BYTES * 2) return null
    try {
        const compressed = Buffer.from(trimmed, 'base64')
        if (compressed.length === 0) return null
        return zlib
            .inflateRawSync(compressed, { maxOutputLength: HIKARIA_MIRAI_MAX_DECOMPRESSED_BYTES })
            .toString('utf8')
    } catch {
        return null
    }
}

const normalizeHikariaPayload = (ns: Record<string, unknown> | null) => {
    if (!ns) return null
    const rawVersion = ns.v ?? ns.version
    const v = typeof rawVersion === 'number' && Number.isInteger(rawVersion) && rawVersion > 0 ? rawVersion : 1
    let rawMarkdown: string | null = null
    if (typeof ns.markdown === 'string') {
        rawMarkdown = ns.markdown
    } else if (typeof ns.z === 'string' && !('id' in ns) && !('n' in ns)) {
        rawMarkdown = inflateHikariaMarkdown(ns.z)
    }
    if (typeof rawMarkdown !== 'string' || rawMarkdown.trim().length === 0) return null
    return { v, markdown: rawMarkdown.slice(0, HIKARIA_MIRAI_MAX_MARKDOWN_CHARS) }
}

const parseHikariaChunk = (decoded: unknown) => {
    const ns = extractHikariaNamespace(decoded)
    if (!ns) return null
    const { id, i, n } = ns
    if (typeof id !== 'string' || id.length === 0 || id.length > 32) return null
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 2 || n > HIKARIA_MIRAI_MAX_CHUNKS) return null
    if (typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i >= n) return null
    const rawVersion = ns.v ?? ns.version
    const v = typeof rawVersion === 'number' && Number.isInteger(rawVersion) && rawVersion > 0 ? rawVersion : 1
    if (typeof ns.z === 'string' && ns.z.length > 0) return { v, id, i, n, encoding: 'z' as const, data: ns.z }
    if (typeof ns.c === 'string' && ns.c.length > 0) return { v, id, i, n, encoding: 'c' as const, data: ns.c }
    return null
}

class HikariaChunkAssembler {
    private readonly groups = new Map<
        string,
        { v: number; n: number; encoding: 'z' | 'c'; parts: Array<string | undefined> }
    >()

    push(chunk: NonNullable<ReturnType<typeof parseHikariaChunk>>) {
        let entry = this.groups.get(chunk.id)
        if (!entry) {
            entry = {
                v: chunk.v,
                n: chunk.n,
                encoding: chunk.encoding,
                parts: new Array<string | undefined>(chunk.n).fill(undefined),
            }
            this.groups.set(chunk.id, entry)
        }
        if (entry.n !== chunk.n || entry.encoding !== chunk.encoding) return null
        entry.parts[chunk.i] = chunk.data
        if (entry.parts.some((p) => p === undefined)) return null
        this.groups.delete(chunk.id)
        const joined = entry.parts.join('')
        const markdown = entry.encoding === 'z' ? inflateHikariaMarkdown(joined) : joined
        return markdown ? normalizeHikariaPayload({ v: entry.v, markdown }) : null
    }
}

/** 语音异步解码完成后的落库/推送回调，由 adapter 在 storage 初始化后注册 */
type SilkDecodeCompleter = {
    replaceMessage: (roomId: number, messageId: string | number, message: Message) => Promise<any>
    renewMessage: (roomId: number, messageId: string, message: Partial<Message>) => void
    getMessage?: (roomId: number, messageId: string) => Promise<Message | null>
}

const base64decode = (str: string): string => {
    if (typeof str !== 'string') {
        throw new Error('Input value must be a string.')
    }
    return Buffer.from(str, 'base64').toString('utf8')
}

const getErrorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

let silkDecodeCompleter: SilkDecodeCompleter | null = null

export const registerSilkDecodeCompleter = (completer: SilkDecodeCompleter) => {
    silkDecodeCompleter = completer
}

const AUDIO_DECODING_PLACEHOLDER = '[语音解码中]'
const AUDIO_DECODING_FILE = 'decoding'

const buildAudioFile = (fileName: string, fid?: string) => {
    const file = {
        type: 'audio/ogg',
        url: fileName,
        name: fileName,
    } as Message['file']
    if (fid) file.fid = fid
    return file
}

const clearDecodingPlaceholderContent = (content: string) => {
    if (!content) return ''
    if (content === AUDIO_DECODING_PLACEHOLDER) return ''
    return content.split(AUDIO_DECODING_PLACEHOLDER).join('').replace(/^\n+/, '').replace(/\n+$/, '')
}

const isDecodingPlaceholderFile = (file?: Message['file'] | null) =>
    Boolean(file && (file.name === AUDIO_DECODING_FILE || file.url === AUDIO_DECODING_FILE))

const clearFailedDecodingFile = (message: Message, fileIndex: number) => {
    if (Array.isArray(message.files)) {
        const targetIndex = isDecodingPlaceholderFile(message.files[fileIndex])
            ? fileIndex
            : message.files.findIndex(isDecodingPlaceholderFile)
        if (targetIndex !== -1) {
            message.files.splice(targetIndex, 1)
        }
    }
    if (isDecodingPlaceholderFile(message.file)) {
        // 显式置为 null，确保客户端更新时能覆盖原有的 decoding 占位
        message.file = message.files?.length ? message.files[message.files.length - 1] : null
    }
}

const waitForPersistedMessage = async (completer: SilkDecodeCompleter, roomId: number, messageId: string | number) => {
    // 等待消息落库，避免 replace 早于 insert
    if (completer.getMessage) {
        const deadline = Date.now() + 3000
        while (Date.now() < deadline) {
            const existing = await completer.getMessage(roomId, String(messageId))
            if (existing) break
            await sleep(20)
        }
    } else {
        await sleep(50)
    }
}

const shiftMediaOrders = (message: Message, removedLength: number) => {
    for (const file of message.files || []) {
        if (Number.isInteger(file.order)) file.order = Math.max(0, file.order - removedLength)
    }
}

/**
 * 后台解码 silk，不阻塞消息入库。
 * 等消息写入 DB 后再 replace + renew，避免与 addMessage 竞态。
 */
const scheduleAsyncSilkDecode = (
    roomId: number,
    message: Message,
    source: string | Buffer,
    fileIndex: number,
    fid?: string,
) => {
    const messageId = message._id
    if (messageId === undefined || messageId === null || messageId === '') return

    const decodeAudio = () => (Buffer.isBuffer(source) ? silkDecodeBuffer(source) : silkDecode(source))
    const errSuffix = Buffer.isBuffer(source) ? '' : '\n' + source

    setImmediate(async () => {
        const completer = silkDecodeCompleter
        if (!completer) {
            // 未注册 completer 时退回同步语义：至少尝试解码并改内存对象
            try {
                const fileName = await decodeAudio()
                const file = buildAudioFile(fileName, fid)
                message.file = file
                message.files[fileIndex] = file
                message.content = clearDecodingPlaceholderContent(message.content)
            } catch (e) {
                errorHandler(e, true)
                clearFailedDecodingFile(message, fileIndex)
                message.content = '[语音转换失败]' + getErrorMessage(e) + errSuffix
            }
            return
        }

        try {
            const fileName = await decodeAudio()
            const file = buildAudioFile(fileName, fid)

            await waitForPersistedMessage(completer, roomId, messageId)

            message.file = file
            if (fileIndex >= 0 && fileIndex < message.files.length) {
                message.files[fileIndex] = file
            } else {
                message.files.push(file)
            }
            message.content = clearDecodingPlaceholderContent(message.content)

            await completer.replaceMessage(roomId, messageId, message)
            completer.renewMessage(roomId, String(messageId), {
                file,
                files: message.files,
                content: message.content,
            })
        } catch (e) {
            errorHandler(e, true)
            try {
                await waitForPersistedMessage(completer, roomId, messageId)
                clearFailedDecodingFile(message, fileIndex)
                message.content = '[语音转换失败]' + getErrorMessage(e) + errSuffix
                await completer.replaceMessage(roomId, messageId, message)
                completer.renewMessage(roomId, String(messageId), {
                    content: message.content,
                    file: message.file,
                    files: message.files,
                })
            } catch (err) {
                errorHandler(err, true)
            }
        }
    })
}

const processMessage = async (
    oicqMessage: MessageElem[],
    message: Message,
    lastMessage: LastMessage,
    roomId = null,
) => {
    if (!Array.isArray(oicqMessage)) oicqMessage = [oicqMessage]

    lastMessage.content = lastMessage.content ?? '' // 初始化最近信息内容

    let lastType
    let lastReply = false
    let replyAnonymous = false
    let markdown = ''
    let button_rows: Message['button_rows'] = []
    const hikariaChunkAssembler = new HikariaChunkAssembler()
    for (let i = 0; i < oicqMessage.length; i++) {
        const m = oicqMessage[i] || { type: 'unknown', data: {} }
        let appurl
        let url
        switch (m.type) {
            case 'at':
                if (lastType === 'reply' && !replyAnonymous) {
                    lastReply = true
                    break
                }
                if (!m.data.text && (m.data.qq == 0 || m.data.qq == 'all')) {
                    m.data.text = '@全体成员'
                    m.data.qq = 'all'
                } else if (!m.data.text || m.data.text === '@') {
                    m.data.text = `@${String(m.data.qq)}`
                }
            // noinspection FallThroughInSwitchStatementJS 确信
            case 'text':
                // PCQQ 发送的消息的换行符是 \r，统一转成 \n
                let text = m.data.text.split('\r\n').join('\n').split('\r').join('\n')
                // 去除 \x00 字符，防止 postgreSQL 存储失败
                text = text.split('\x00').join('')
                if (lastReply) {
                    lastReply = false
                    text = text.replace(/^ /, '')
                }
                lastMessage.content += text
                if ((m as AtElem).data.qq === 'all' && message.senderId !== 2854196310) {
                    message.at = 'all'
                } else if ((m as AtElem).data.qq == oicq.getUin()) {
                    message.at = true
                }
                if (m.type === 'at') {
                    const atQQ = m.data.qq === 'all' ? 1 : Number(m.data.qq)
                    // 仅在存在有效目标 QQ 或全体标记时编码为 IcaAt，避免把未知用户写成 qq=0
                    if (m.data.qq === 'all' || (Number.isFinite(atQQ) && atQQ > 0)) {
                        text = encodeIcalinguaAt(atQQ, text)
                    }
                }
                message.content += text
                break
            case 'flash':
                message.flash = true
            // noinspection FallThroughInSwitchStatementJS 确信
            case 'image':
                lastMessage.content += '[Image]'
                url = m.data.url || ''
                if (typeof m.data.file !== 'string' && !url) {
                    const md5 = require('crypto').createHash('md5').update(m.data.file).digest('hex')
                    url = getImageUrlByMd5(md5)
                }
                if (typeof m.data.file === 'string' && !url) url = m.data.file
                if (
                    url &&
                    typeof url === 'string' &&
                    (url.startsWith('base64://') || /^data:[^;]*;base64,/i.test(url))
                ) {
                    const base64 = url.startsWith('base64://') ? url.slice(9) : url.slice(url.indexOf(',') + 1)
                    const md5 = require('crypto').createHash('md5').update(Buffer.from(base64, 'base64')).digest('hex')
                    url = getImageUrlByMd5(md5)
                }
                if (typeof m.data.file === 'string' && url.includes('c2cpicdw.qpic.cn')) {
                    const md5 = m.data.file.substr(0, 32)
                    ;/^([a-f\d]{32}|[A-F\d]{32})$/.test(md5) && (url = getImageUrlByMd5(md5))
                }
                const rawImageData = m.data as Record<string, any>
                message.file = {
                    type: 'image/jpeg',
                    url,
                    order: message.content.length,
                    isFace:
                        m.data.type === 'face' ||
                        Boolean(rawImageData.asface) ||
                        rawImageData.sub_type === 1 ||
                        rawImageData.sub_type === 'sticker' ||
                        rawImageData.subType === 1 ||
                        rawImageData.subType === 'sticker',
                    ...(typeof rawImageData.height === 'number' ? { height: rawImageData.height } : {}),
                    ...(typeof rawImageData.width === 'number' ? { width: rawImageData.width } : {}),
                }
                message.files.push(message.file)
                break
            case 'bface':
                lastMessage.content += '[Sticker]' + m.data.text
                url = `https://gxh.vip.qq.com/club/item/parcel/item/${m.data.file.substr(0, 2)}/${m.data.file.substr(
                    0,
                    32,
                )}/raw${m.data.width || m.data.height || 300}.${m.data.type || 'gif'}`
                message.file = {
                    type: 'image/webp',
                    url,
                    order: message.content.length,
                    isFace: true,
                }
                message.files.push(message.file)
                break
            case 'file':
                lastMessage.content += '[File]' + m.data.name
                message.content += m.data.name
                message.file = {
                    type: mime(path.extname(m.data.name)),
                    size: m.data.size,
                    url: m.data.url,
                    name: m.data.name,
                    fid: m.data.fid,
                }
                message.files.push(message.file)
                break
            case 'share':
                lastMessage.content += '[Link]' + m.data.title
                message.content += m.data.url
                break
            case 'reply':
                let user_id: number, time: number
                const parsed = Buffer.from(m.data.id, 'base64')
                if (parsed.length === 21) {
                    // Group
                    user_id = parsed.readUInt32BE(4)
                    time = parsed.readUInt32BE(16)
                } else if (parsed.length === 17) {
                    // C2C
                    user_id = parsed.readUInt32BE(0)
                    time = parsed.readUInt32BE(12)
                }
                if (user_id === 80000000) replyAnonymous = true
                let replyMessage: Message
                if (roomId) {
                    replyMessage = await oicq.getMessageFromStorage(roomId, m.data.id)
                }
                if (!replyMessage) {
                    //get the message
                    let getRet
                    if (m.data.message) {
                        getRet = {
                            data: {
                                sender: {
                                    nickname: String(user_id),
                                    user_id,
                                },
                                message: m.data.message,
                            },
                        }
                    } else {
                        getRet = await oicq.getMsg(m.data.id)
                    }
                    if (getRet.data) {
                        //获取到库里面还没有的历史消息
                        //暂时先不加回库里了
                        const data = getRet.data
                        const senderName =
                            'group_id' in data
                                ? (data as GroupMessageEventData).anonymous
                                    ? (data as GroupMessageEventData).anonymous.name
                                    : oicq.getUin() === data.sender.user_id
                                      ? 'You'
                                      : (data.sender as MemberBaseInfo).card || data.sender.nickname
                                : (data.sender as FriendInfo).remark || data.sender.nickname
                        replyMessage = {
                            _id: '',
                            date: '',
                            senderId: 0,
                            timestamp: '',
                            username: senderName,
                            content: '',
                            files: [],
                        }
                        await processMessage(data.message, replyMessage, {})
                    }
                }
                if (replyMessage) {
                    message.replyMessage = {
                        _id: m.data.id,
                        username: replyMessage.username,
                        content: replyMessage.content,
                        markdown: replyMessage.markdown,
                        files: [],
                    }
                    if (replyMessage.file) {
                        //兼容旧版本
                        message.replyMessage.file = replyMessage.file
                    }
                    if (replyMessage.files) {
                        message.replyMessage.files = replyMessage.files
                    }
                    if (replyMessage.senderId === oicq.getUin()) message.at = true
                } else {
                    try {
                        message.replyMessage = {
                            _id: m.data.id,
                            username: user_id === oicq.getUin() ? 'You' : String(user_id),
                            content: `无法找到原消息(${m.data.id})(${time})`,
                            files: [],
                        }
                        if (m.data.text) {
                            message.replyMessage.content = m.data.text
                        }
                    } catch (err) {
                        logger.error(err)
                    }
                }
                break
            case 'json':
                let json: string = m.data.data
                message.code = json
                if (!json) break
                const jsonObj = JSON.parse(json)
                json = JSON.stringify(jsonObj)
                if (jsonObj.app === 'com.tencent.mannounce') {
                    try {
                        const title = base64decode(jsonObj.meta.mannounce.title)
                        const content = base64decode(jsonObj.meta.mannounce.text)
                        lastMessage.content = `[${title}]`
                        message.content = title + '\n\n' + content
                        if (jsonObj.meta.mannounce.pic) {
                            for (const pic of jsonObj.meta.mannounce.pic) {
                                if (!pic.url) continue
                                message.file = {
                                    type: 'image/jpeg',
                                    url: `https://gdynamic.qpic.cn/gdynamic/${pic.url}/0`,
                                }
                                message.files.push(message.file)
                            }
                        }
                        break
                    } catch (err) {}
                } else if (jsonObj.app === 'com.tencent.multimsg') {
                    try {
                        const resId = jsonObj.meta?.detail?.resid
                        const fileName = jsonObj.meta?.detail?.uniseq
                        if (resId) {
                            lastMessage.content += '[Forward multiple messages]'
                            message.content = `[Forward: ${resId}]`
                            break
                        } else if (fileName) {
                            lastMessage.content += '[Forward multiple messages]'
                            message.content = `[NestedForward: ${fileName}]`
                            break
                        }
                    } catch (err) {}
                }
                const biliRegex = /(https?:\\?\/\\?\/b23\.tv\\?\/\w*)\??/
                const zhihuRegex = /(https?:\\?\/\\?\/\w*\.?zhihu\.com\\?\/[^?"=]*)\??/
                const biliRegex2 = /(https?:\\?\/\\?\/\w*\.?bilibili\.com\\?\/[^?"=]*)\??/
                //const jsonLinkRegex = /{.*"app":"com.tencent.structmsg".*"jumpUrl":"(https?:\\?\/\\?\/[^",]*)".*}/
                const jsonAppLinkRegex = /"contentJumpUrl": ?"(https?:\\?\/\\?\/[^",]*)"/
                if (biliRegex.test(json)) appurl = json.match(biliRegex)[1].replace(/\\\//g, '/')
                else if (biliRegex2.test(json)) appurl = json.match(biliRegex2)[1].replace(/\\\//g, '/')
                else if (zhihuRegex.test(json)) appurl = json.match(zhihuRegex)[1].replace(/\\\//g, '/')
                //else if (jsonLinkRegex.test(json)) appurl = json.match(jsonLinkRegex)[1].replace(/\\\//g, '/')
                else if (jsonAppLinkRegex.test(json)) appurl = json.match(jsonAppLinkRegex)[1].replace(/\\\//g, '/')
                else {
                    //作为一般通过小程序解析内部 URL，像腾讯文档就可以
                    try {
                        const meta = (<BilibiliMiniApp>jsonObj).meta.detail_1
                        appurl = meta.qqdocurl
                    } catch (e) {}
                }
                if (appurl) {
                    try {
                        const meta = (<BilibiliMiniApp>jsonObj).meta.detail_1 || (<StructMessageCard>jsonObj).meta.news
                        lastMessage.content = meta.title + ' ' + meta.desc + ' '
                        message.content = meta.title + '\n\n' + meta.desc + '\n\n'

                        let previewUrl = meta.preview
                        if (!previewUrl.toLowerCase().startsWith('http')) {
                            previewUrl = 'https://' + previewUrl
                        }
                        message.file = {
                            type: 'image/jpeg',
                            url: previewUrl,
                        }
                        message.files.push(message.file)
                    } catch (e) {}

                    lastMessage.content += appurl
                    message.content += appurl
                } else if (jsonObj.app === 'com.tencent.groupphoto' || jsonObj.app === 'com.tencent.qzone.albumShare') {
                    try {
                        const pics = jsonObj.meta.albumData.pics
                        pics.forEach((pic: any) => {
                            let pUrl = pic.url
                            if (!pUrl.toLowerCase().startsWith('http')) {
                                pUrl = 'https://' + pUrl
                            }
                            message.file = {
                                type: 'image/jpeg',
                                url: pUrl,
                            }
                            message.files.push(message.file)
                        })
                    } catch (e) {}

                    lastMessage.content += '[群相册]' + jsonObj.prompt
                    message.content += '[群相册]' + jsonObj.prompt
                } else {
                    lastMessage.content = '[JSON]' + (jsonObj.prompt || '')
                    message.content = '[JSON]' + (jsonObj.prompt || '') + '\n\n'
                    try {
                        const urlRegex = /"jumpUrl": *"([^"]+)"/i
                        const previewRegex = /"preview": *"([^"]+)"/i
                        const pcUrlRegex = /"pcJumpUrl": *"([^"]+)"/i
                        const jumpUrl = json.match(urlRegex)
                        const pcJumpUrl = json.match(pcUrlRegex)
                        if (pcJumpUrl && pcJumpUrl[1])
                            message.content += pcJumpUrl[1].replace(/\\\//g, '/').replace(/&amp;/g, '&')
                        else if (jumpUrl && jumpUrl[1])
                            message.content += jumpUrl[1].replace(/\\\//g, '/').replace(/&amp;/g, '&')
                        const preview = json.match(previewRegex)
                        if (preview && preview[1]) {
                            message.file = {
                                type: 'image/jpeg',
                                url: preview[1].replace(/\\\//g, '/').replace(/&amp;/g, '&'),
                            }
                            message.files.push(message.file)
                        }
                    } catch (e) {}
                }
                break
            case 'xml':
                message.code = m.data.data
                const urlRegex = /url="([^"]+)"/
                const md5ImageRegex = /image [^<>]*md5="([A-F\d]{32})"/
                if (urlRegex.test(m.data.data)) appurl = m.data.data.match(urlRegex)[1].replace(/\\\//g, '/')
                if (m.data.data.includes('action="viewMultiMsg"')) {
                    lastMessage.content += '[Forward multiple messages]'
                    message.content += '[Forward multiple messages]'
                    const resIdRegex = /m_resid="([\w+=/]+)"/
                    const fileNameRegex = /m_fileName="([\w+-=/]+)"/
                    if (resIdRegex.test(m.data.data)) {
                        const resId = m.data.data.match(resIdRegex)[1]
                        console.log(resId)
                        message.content = `[Forward: ${resId}]`
                    } else if (fileNameRegex.test(m.data.data)) {
                        const fileName = m.data.data.match(fileNameRegex)[1]
                        console.log(fileName)
                        message.content = `[NestedForward: ${fileName}]`
                    }
                } else if (appurl) {
                    appurl = appurl.replace(/&amp;/g, '&')
                    lastMessage.content = appurl
                    message.content = appurl
                } else if (md5ImageRegex.test(m.data.data)) {
                    const imgMd5 = (appurl = m.data.data.match(md5ImageRegex)[1])
                    lastMessage.content += '[Image]'
                    url = getImageUrlByMd5(imgMd5)
                    message.file = {
                        type: 'image/jpeg',
                        url,
                    }
                    message.files.push(message.file)
                } else {
                    const brief_reg = m.data.data.match(/brief="([^"]+)"/)
                    lastMessage.content += '[XML]'
                    message.content += '[XML]'
                    if (brief_reg && brief_reg[1]) {
                        lastMessage.content += brief_reg[1]
                        message.content += brief_reg[1]
                    }
                }
                break
            case 'face':
                message.content += `[Face: ${m.data.id}]`
                lastMessage.content += `[${m.data.text ? m.data.text : '表情'}]`
                if (m.data.qlottie && oicqMessage.length === 1) {
                    let qlottie = m.data.qlottie.replace(/\D/g, '')
                    if (!qlottie) qlottie = '0'
                    message.content = `[QLottie: ${qlottie},${m.data.id}]`
                    if (m.data.extra) {
                        try {
                            const extra = JSON.parse(m.data.extra)
                            if (extra.resultId && Number(extra.resultId)) {
                                message.content = `[QLottie: ${qlottie},${m.data.id},${Number(extra.resultId)}]`
                            }
                        } catch (e) {}
                    }
                }
                break
            case 'video':
                message.content = ''
                lastMessage.content = `[Video]`
                message.file = {
                    type: 'video/mp4',
                    url: m.data.url || m.data.file,
                    fid: m.data.file,
                }
                message.files.push(message.file)
                break
            case 'record': {
                lastMessage.content = '[Audio]'
                const recordUrl = m.data.url
                const rawFile = m.data.file as unknown
                const recordFid = typeof rawFile === 'string' ? rawFile : undefined
                const recordBuf = Buffer.isBuffer(rawFile)
                    ? rawFile
                    : rawFile instanceof Uint8Array
                      ? Buffer.from(rawFile)
                      : rawFile instanceof ArrayBuffer
                        ? Buffer.from(new Uint8Array(rawFile))
                        : undefined
                const decodeSource: string | Buffer | undefined =
                    recordUrl || (recordBuf && recordBuf.length > 0 ? recordBuf : undefined)
                if (!decodeSource) {
                    message.content += '[语音下载失败]undefined'
                    break
                }

                // 主消息（有 _id + roomId）异步解码，避免阻塞收消息热路径
                // 回复引用等嵌套消息没有稳定 _id，仍同步解码
                const canAsyncDecode =
                    roomId != null && message._id !== undefined && message._id !== null && message._id !== ''

                if (canAsyncDecode) {
                    message.file = buildAudioFile(AUDIO_DECODING_FILE, recordFid)
                    message.files.push(message.file)
                    scheduleAsyncSilkDecode(roomId, message, decodeSource, message.files.length - 1, recordFid)
                } else {
                    try {
                        const fileName = Buffer.isBuffer(decodeSource)
                            ? await silkDecodeBuffer(decodeSource)
                            : await silkDecode(decodeSource)
                        message.file = buildAudioFile(fileName, recordFid)
                        message.files.push(message.file)
                    } catch (e) {
                        errorHandler(e, true)
                        const errSuffix = Buffer.isBuffer(decodeSource) ? '' : '\n' + decodeSource
                        message.content = '[语音转换失败]' + getErrorMessage(e) + errSuffix
                    }
                }
                break
            }
            case 'mirai':
                try {
                    const parsedMirai = JSON.parse(m.data.data)
                    if (!isPlainObj(parsedMirai)) break
                    const hikariaChunk = parseHikariaChunk(parsedMirai)
                    const hikariaPayload = hikariaChunk
                        ? hikariaChunkAssembler.push(hikariaChunk)
                        : normalizeHikariaPayload(extractHikariaNamespace(parsedMirai))
                    const hasEqq = isPlainObj(parsedMirai.eqq)
                    if (!hasEqq && !hikariaPayload) {
                        if (!hikariaChunk && !message.mirai) message.mirai = null
                        break
                    }
                    const mergedMirai = {
                        ...(message.mirai || {}),
                        ...(hasEqq ? { eqq: parsedMirai.eqq } : {}),
                        ...(hikariaPayload ? { hikaria: hikariaPayload } : {}),
                    }
                    message.mirai = mergedMirai
                    if (!hasEqq) {
                        break
                    } else if (mergedMirai.eqq.type === 'tg' && mergedMirai.eqq.version === 2) {
                        if (mergedMirai.eqq.noSplitSender) break
                        const index = message.content.indexOf(': \n')
                        let sender = ''
                        if (index > -1) {
                            sender = message.content.substring(0, index)
                            message.content = message.content.substring(index + 3)
                            shiftMediaOrders(message, index + 3)
                        } else {
                            //是图片之类没有真实文本内容的
                            //去除尾部：
                            sender = message.content.substring(0, message.content.length - 2)
                            message.content = ''
                            shiftMediaOrders(message, Number.MAX_SAFE_INTEGER)
                        }
                        message.username = lastMessage.username = sender
                        lastMessage.content = lastMessage.content.substring(sender.length + 3)
                    } else if (mergedMirai.eqq.type === 'tg') {
                        const index = message.content.indexOf('：\n')
                        let sender = ''
                        if (index > -1) {
                            sender = message.content.substr(0, index)
                            message.content = message.content.substr(index + 2)
                            shiftMediaOrders(message, index + 2)
                        } else {
                            //是图片之类没有真实文本内容的
                            //去除尾部：
                            sender = message.content.substr(0, message.content.length - 1)
                            message.content = ''
                            shiftMediaOrders(message, Number.MAX_SAFE_INTEGER)
                        }
                        message.username = lastMessage.username = sender
                        lastMessage.content = lastMessage.content.substr(sender.length + 1)
                    }
                } catch (e) {}
                break
            case 'rps':
                const rps = ['石头', '剪刀', '布']
                lastMessage.content += '[猜拳]'
                message.content += '[猜拳]' + rps[m.data.id - 1]
                break
            case 'dice':
                lastMessage.content += '[随机骰子]'
                message.content += '[随机骰子]点数' + m.data.id
                break
            case 'shake':
                lastMessage.content += '[窗口抖动]'
                message.content += '[窗口抖动]'
                break
            case 'poke':
                const pokemap = {
                    0: '回戳',
                    1: '戳一戳',
                    2: '比心',
                    3: '点赞',
                    4: '心碎',
                    5: '666',
                    6: '放大招',
                    2000: '敲门',
                    2001: '抓一下',
                    2002: '碎屏',
                    2003: '勾引',
                    2004: '手雷',
                    2005: '结印',
                    2006: '召唤术',
                    2007: '玫瑰花',
                    2009: '让你皮',
                    2011: '宝贝球',
                }
                lastMessage.content += '[' + (pokemap[m.data.type] || pokemap[m.data.id]) + ']'
                message.content += '[' + (pokemap[m.data.type] || pokemap[m.data.id]) + ']'
                break
            case 'sface':
                lastMessage.content += '[sFace: ' + m.data.text + '(' + m.data.id + ')]'
                message.content += '[sFace: ' + m.data.text + '(' + m.data.id + ')]'
                break
            case 'markdown':
                markdown += m.data.markdown
                break
            case 'button':
                try {
                    if (m.data.rows && Array.isArray(m.data.rows)) {
                        for (const row of m.data.rows) {
                            const rowButtons = []
                            if (row.buttons && Array.isArray(row.buttons)) {
                                for (const button of row.buttons) {
                                    let url = ''
                                    if (button.action.type === 0) {
                                        // URL
                                        url = button.action.data || ''
                                    } else if (button.action.type === 1) {
                                        // callback
                                        let msg_seq = 0
                                        try {
                                            const msgIdBuffer = Buffer.from(String(message._id || ''), 'base64')
                                            if (msgIdBuffer.length === 21) {
                                                msg_seq = msgIdBuffer.readUInt32BE(8)
                                            } else if (msgIdBuffer.length === 17) {
                                                msg_seq = msgIdBuffer.readUInt32BE(4)
                                            }
                                        } catch (e) {
                                            logger.error(e)
                                        }
                                        url = `icalingua://button/callback?command=${encodeURIComponent(button.action.data || '')}&id=${button.id}&appid=${m.data.appid}&group_id=${Math.abs(roomId || 0)}&msg_seq=${msg_seq}`
                                    } else if (button.action.type === 2) {
                                        // command
                                        url = `mqqapi://aio/inlinecmd?command=${encodeURIComponent(button.action.data || '')}&enter=${button.action.enter}&reply=${button.action.reply}`
                                    }
                                    rowButtons.push({
                                        label: button.render_data.label,
                                        visited_label: button.render_data.visited_label,
                                        url: url,
                                    })
                                }
                            }
                            button_rows.push(rowButtons)
                        }
                    }
                } catch (e) {
                    errorHandler(e, true)
                }
                break
            case 'qfile':
                break
            default:
                console.log('[无法解析的消息]', m)
                if (!getConfig().debugmode) break
                lastMessage.content += '[无法解析的消息]'
                message.content += '[无法解析的消息]'
                message.code += JSON.stringify(m)
                break
        }
        lastType = m.type
    }
    if (markdown) {
        try {
            const imageRegex = /!\[.*?\]\((.*?)\)/g
            const imageUrl = markdown.match(imageRegex)
            if (imageUrl) {
                for (const url of imageUrl) {
                    const imgUrl = url.match(/\((.*?)\)/)[1]
                    message.file = {
                        type: 'image/jpeg',
                        url: imgUrl,
                    }
                    message.files.push(message.file)
                }
            }
        } catch (e) {}
        message.markdown = true
        message.content = markdown
    }
    if (button_rows.length) message.button_rows = button_rows
    return { message, lastMessage }
}

export default processMessage
