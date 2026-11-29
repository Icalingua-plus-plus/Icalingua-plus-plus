import axios from 'axios'
import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import type { Socket } from 'socket.io-client'

export type StickerSyncFileMeta = {
    path: string
    sha256: string
    size: number
    mtime: number
}

export type StickerSyncManifest = {
    revision: number
    files: StickerSyncFileMeta[]
    dirs: string[]
}

export type StickerSyncBaselineFile = {
    sha256: string
    size: number
    mtime: number
}

export type StickerSyncBaseline = {
    bridgeKey: string
    files: Record<string, StickerSyncBaselineFile>
    dirs: string[]
}

export type StickerSyncPlan = {
    createLocalDirs: string[]
    createRemoteDirs: string[]
    uploadFiles: StickerSyncFileMeta[]
    downloadFiles: StickerSyncFileMeta[]
    deleteLocalFiles: string[]
    deleteRemoteFiles: string[]
    deleteLocalDirs: string[]
    deleteRemoteDirs: string[]
}

export type StickerSyncResult = {
    ok: boolean
    uploaded?: number
    downloaded?: number
    deletedLocal?: number
    deletedRemote?: number
    error?: string
}

const MAX_STICKER_BYTES = 15 * 1024 * 1024
const SUPPORTED_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])

const isIgnoredEntryName = (name: string): boolean =>
    !name || name.startsWith('.') || name.startsWith('~syncthing~') || name.toLowerCase().endsWith('.tmp')

const isValidSegment = (segment: string): boolean => {
    if (!segment || segment === '.' || segment === '..') return false
    if (isIgnoredEntryName(segment)) return false
    if (segment.includes('/') || segment.includes('\\') || segment.includes('\0')) return false
    if (/[<>:"|?*\x00-\x1f]/.test(segment)) return false
    return true
}

const hasKnownImageMagic = (bytes: Buffer): boolean => {
    if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
        return true
    }
    if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
        return true
    }
    if (
        bytes.length >= 12 &&
        bytes[0] === 0x52 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x46 &&
        bytes[8] === 0x57 &&
        bytes[9] === 0x45 &&
        bytes[10] === 0x42 &&
        bytes[11] === 0x50
    ) {
        return true
    }
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        return true
    }
    return false
}

const isSupportedStickerFilename = (name: string): boolean => SUPPORTED_EXTENSIONS.has(path.extname(name).toLowerCase())

const readHeaderMagic = async (filePath: string): Promise<Buffer | null> => {
    try {
        const fh = await fs.promises.open(filePath, 'r')
        try {
            const buf = Buffer.alloc(12)
            const { bytesRead } = await fh.read(buf, 0, 12, 0)
            return bytesRead > 0 ? buf.subarray(0, bytesRead) : null
        } finally {
            await fh.close()
        }
    } catch {
        return null
    }
}

const isStickerImageFile = async (filePath: string, name: string): Promise<boolean> => {
    if (isIgnoredEntryName(name)) return false
    if (isSupportedStickerFilename(name)) return true
    if (!name.includes('.')) {
        const head = await readHeaderMagic(filePath)
        return head !== null && hasKnownImageMagic(head)
    }
    return false
}

const computeFileSha256 = (filePath: string): Promise<string> =>
    new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256')
        const stream = fs.createReadStream(filePath)
        stream.on('data', (chunk) => hash.update(chunk))
        stream.on('end', () => resolve(hash.digest('hex')))
        stream.on('error', reject)
    })

export const normalizeBridgeSyncKey = (serverUrl: string): string => {
    const trimmed = String(serverUrl || '').trim()
    return trimmed.replace(/\/+$/, '')
}

export const normalizeSafeStickerPath = (rawPath: string): string | null => {
    if (typeof rawPath !== 'string') return null
    if (
        !rawPath ||
        rawPath.startsWith('/') ||
        rawPath.endsWith('/') ||
        rawPath.includes('\\') ||
        rawPath.includes('\0')
    ) {
        return null
    }
    const parts = rawPath.split('/')
    if (parts.length < 1 || parts.length > 2) return null
    for (const part of parts) {
        if (!isValidSegment(part)) return null
    }
    return parts.join('/')
}

export const normalizeSafeStickerDir = (rawDir: string): string | null => {
    if (typeof rawDir !== 'string') return null
    if (!isValidSegment(rawDir)) return null
    return rawDir
}

/**
 * 纯三路双向同步决策（不执行 IO）
 */
export const planStickerSync = (
    localFiles: StickerSyncFileMeta[],
    localDirs: string[],
    remoteFiles: StickerSyncFileMeta[],
    remoteDirs: string[],
    baseline: StickerSyncBaseline,
): StickerSyncPlan => {
    const localMap = new Map(localFiles.map((f) => [f.path, f]))
    const remoteMap = new Map(remoteFiles.map((f) => [f.path, f]))
    const baseFiles = baseline.files || {}

    const allPaths = new Set<string>([...localMap.keys(), ...remoteMap.keys(), ...Object.keys(baseFiles)])

    const uploadFiles: StickerSyncFileMeta[] = []
    const downloadFiles: StickerSyncFileMeta[] = []
    const deleteLocalFiles: string[] = []
    const deleteRemoteFiles: string[] = []
    const survivingDirs = new Set<string>()

    const recordParentIfNested = (relPath: string) => {
        const slashIdx = relPath.indexOf('/')
        if (slashIdx > 0) {
            survivingDirs.add(relPath.slice(0, slashIdx))
        }
    }

    for (const relPath of Array.from(allPaths).sort()) {
        const L = localMap.get(relPath)
        const R = remoteMap.get(relPath)
        const B = baseFiles[relPath]

        if (L && R) {
            recordParentIfNested(relPath)
            if (L.sha256 === R.sha256) {
                continue
            }
            const localMatchesBase = !!B && L.sha256 === B.sha256
            const remoteMatchesBase = !!B && R.sha256 === B.sha256
            if (localMatchesBase && !remoteMatchesBase) {
                downloadFiles.push(R)
            } else if (!localMatchesBase && remoteMatchesBase) {
                uploadFiles.push(L)
            } else if (L.mtime >= R.mtime) {
                uploadFiles.push(L)
            } else {
                downloadFiles.push(R)
            }
        } else if (L && !R) {
            if (B && L.sha256 === B.sha256) {
                deleteLocalFiles.push(relPath)
            } else {
                uploadFiles.push(L)
                recordParentIfNested(relPath)
            }
        } else if (!L && R) {
            if (B && R.sha256 === B.sha256) {
                deleteRemoteFiles.push(relPath)
            } else {
                downloadFiles.push(R)
                recordParentIfNested(relPath)
            }
        }
    }

    const localDirSet = new Set(localDirs)
    const remoteDirSet = new Set(remoteDirs)
    const baseDirSet = new Set(baseline.dirs || [])
    const allDirs = new Set<string>([...localDirSet, ...remoteDirSet, ...baseDirSet])

    const createLocalDirs: string[] = []
    const createRemoteDirs: string[] = []
    const deleteLocalDirs: string[] = []
    const deleteRemoteDirs: string[] = []

    for (const dir of Array.from(allDirs).sort()) {
        const hasLocal = localDirSet.has(dir)
        const hasRemote = remoteDirSet.has(dir)
        const inBase = baseDirSet.has(dir)
        const hasSurvivingFiles = survivingDirs.has(dir)

        if (hasLocal && !hasRemote) {
            if (inBase && !hasSurvivingFiles) {
                deleteLocalDirs.push(dir)
            } else {
                createRemoteDirs.push(dir)
            }
        } else if (!hasLocal && hasRemote) {
            if (inBase && !hasSurvivingFiles) {
                deleteRemoteDirs.push(dir)
            } else {
                createLocalDirs.push(dir)
            }
        }
    }

    return {
        createLocalDirs,
        createRemoteDirs,
        uploadFiles,
        downloadFiles,
        deleteLocalFiles,
        deleteRemoteFiles,
        deleteLocalDirs,
        deleteRemoteDirs,
    }
}

export const scanLocalStickerTree = async (
    stickersDir: string,
    baselineFiles: Record<string, StickerSyncBaselineFile> = {},
): Promise<{ files: StickerSyncFileMeta[]; dirs: string[] }> => {
    await fs.promises.mkdir(stickersDir, { recursive: true })
    const entries = await fs.promises.readdir(stickersDir, { withFileTypes: true })
    const files: StickerSyncFileMeta[] = []
    const dirs: string[] = []

    for (const entry of entries) {
        if (isIgnoredEntryName(entry.name)) continue
        const fullPath = path.join(stickersDir, entry.name)
        let stat: fs.Stats
        try {
            stat = await fs.promises.stat(fullPath)
        } catch {
            continue
        }

        if (stat.isDirectory()) {
            if (!isValidSegment(entry.name)) continue
            dirs.push(entry.name)
            let subEntries: fs.Dirent[]
            try {
                subEntries = await fs.promises.readdir(fullPath, { withFileTypes: true })
            } catch {
                continue
            }
            for (const sub of subEntries) {
                if (isIgnoredEntryName(sub.name) || !isValidSegment(sub.name)) continue
                const subPath = path.join(fullPath, sub.name)
                let subStat: fs.Stats
                try {
                    subStat = await fs.promises.stat(subPath)
                } catch {
                    continue
                }
                if (!subStat.isFile() || subStat.size <= 0 || subStat.size > MAX_STICKER_BYTES) continue
                if (!(await isStickerImageFile(subPath, sub.name))) continue
                const relPath = `${entry.name}/${sub.name}`
                const mtime = Math.round(subStat.mtimeMs)
                const base = baselineFiles[relPath]
                const sha256 =
                    base && base.size === subStat.size && base.mtime === mtime
                        ? base.sha256
                        : await computeFileSha256(subPath)
                files.push({ path: relPath, sha256, size: subStat.size, mtime })
            }
        } else if (stat.isFile()) {
            if (!isValidSegment(entry.name)) continue
            if (stat.size <= 0 || stat.size > MAX_STICKER_BYTES) continue
            if (!(await isStickerImageFile(fullPath, entry.name))) continue
            const mtime = Math.round(stat.mtimeMs)
            const base = baselineFiles[entry.name]
            const sha256 =
                base && base.size === stat.size && base.mtime === mtime
                    ? base.sha256
                    : await computeFileSha256(fullPath)
            files.push({ path: entry.name, sha256, size: stat.size, mtime })
        }
    }

    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    dirs.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    return { files, dirs }
}

export const readStickerSyncBaseline = async (
    baselineFile: string,
    bridgeKey: string,
): Promise<StickerSyncBaseline> => {
    try {
        const raw = await fs.promises.readFile(baselineFile, 'utf8')
        const parsed = JSON.parse(raw)
        if (!parsed || parsed.bridgeKey !== bridgeKey || typeof parsed.files !== 'object') {
            return { bridgeKey, files: {}, dirs: [] }
        }
        return {
            bridgeKey,
            files: parsed.files || {},
            dirs: Array.isArray(parsed.dirs) ? parsed.dirs.filter((d: unknown) => typeof d === 'string') : [],
        }
    } catch {
        return { bridgeKey, files: {}, dirs: [] }
    }
}

export const writeStickerSyncBaseline = async (baselineFile: string, baseline: StickerSyncBaseline): Promise<void> => {
    await fs.promises.mkdir(path.dirname(baselineFile), { recursive: true })
    const tmpFile = `${baselineFile}.tmp`
    await fs.promises.writeFile(tmpFile, JSON.stringify(baseline), 'utf8')
    await fs.promises.rename(tmpFile, baselineFile)
}

export interface StickerSyncTransport {
    requestToken(): Promise<string>
    fetchManifest(): Promise<StickerSyncManifest>
    createDirs(dirs: string[]): Promise<void>
    deleteEntries(paths: string[], dirs: string[]): Promise<void>
    downloadFile(token: string, relPath: string): Promise<{ bytes: Buffer; mtime?: number }>
    uploadFile(token: string, relPath: string, bytes: Buffer, mtime: number): Promise<StickerSyncFileMeta>
}

export const runWithConcurrency = async <T>(
    items: T[],
    concurrency: number,
    worker: (item: T) => Promise<void>,
): Promise<void> => {
    if (!items.length) return
    let idx = 0
    const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
        while (idx < items.length) {
            const current = items[idx++]
            await worker(current)
        }
    })
    await Promise.all(runners)
}

export const executeStickerSyncOnce = async (params: {
    stickersDir: string
    baselineFile: string
    bridgeKey: string
    transport: StickerSyncTransport
}): Promise<StickerSyncResult> => {
    const { stickersDir, baselineFile, bridgeKey, transport } = params
    const baseline = await readStickerSyncBaseline(baselineFile, bridgeKey)
    const localBefore = await scanLocalStickerTree(stickersDir, baseline.files)
    const remote = await transport.fetchManifest()

    const safeRemoteFiles = remote.files.filter((f) => normalizeSafeStickerPath(f.path) !== null)
    const safeRemoteDirs = remote.dirs.filter((d) => normalizeSafeStickerDir(d) !== null)

    const plan = planStickerSync(localBefore.files, localBefore.dirs, safeRemoteFiles, safeRemoteDirs, baseline)

    const nextBaseFiles: Record<string, StickerSyncBaselineFile> = { ...baseline.files }
    const nextBaseDirs = new Set<string>(baseline.dirs)

    const localMap = new Map(localBefore.files.map((f) => [f.path, f]))
    const remoteMap = new Map(safeRemoteFiles.map((f) => [f.path, f]))
    for (const [p, L] of localMap.entries()) {
        const R = remoteMap.get(p)
        if (R && L.sha256 === R.sha256) {
            nextBaseFiles[p] = { sha256: L.sha256, size: L.size, mtime: L.mtime }
        }
    }
    const localDirSet = new Set(localBefore.dirs)
    for (const d of safeRemoteDirs) {
        if (localDirSet.has(d)) nextBaseDirs.add(d)
    }

    for (const dir of plan.createLocalDirs) {
        const safeDir = normalizeSafeStickerDir(dir)
        if (!safeDir) continue
        await fs.promises.mkdir(path.join(stickersDir, safeDir), { recursive: true })
        nextBaseDirs.add(safeDir)
    }

    if (plan.createRemoteDirs.length) {
        await transport.createDirs(plan.createRemoteDirs)
        for (const dir of plan.createRemoteDirs) nextBaseDirs.add(dir)
    }

    const needTransfer = plan.uploadFiles.length > 0 || plan.downloadFiles.length > 0
    const token = needTransfer ? await transport.requestToken() : ''

    let uploaded = 0
    let downloaded = 0
    let deletedLocal = 0
    let deletedRemote = 0
    let firstError: string | undefined

    await runWithConcurrency(plan.uploadFiles, 4, async (meta) => {
        try {
            const fullPath = path.join(stickersDir, meta.path)
            const bytes = await fs.promises.readFile(fullPath)
            await transport.uploadFile(token, meta.path, bytes, meta.mtime)
            nextBaseFiles[meta.path] = { sha256: meta.sha256, size: meta.size, mtime: meta.mtime }
            uploaded += 1
        } catch (err: any) {
            if (!firstError) firstError = err instanceof Error ? err.message : String(err)
        }
    })

    await runWithConcurrency(plan.downloadFiles, 4, async (meta) => {
        try {
            const safePath = normalizeSafeStickerPath(meta.path)
            if (!safePath) return
            const { bytes, mtime } = await transport.downloadFile(token, safePath)
            const targetPath = path.join(stickersDir, safePath)
            const parentDir = path.dirname(targetPath)
            await fs.promises.mkdir(parentDir, { recursive: true })
            const tmpPath = path.join(parentDir, `.sticker_sync_${crypto.randomBytes(6).toString('hex')}.tmp`)
            try {
                await fs.promises.writeFile(tmpPath, bytes)
                const targetMtimeMs = mtime && mtime > 0 ? mtime : meta.mtime
                if (targetMtimeMs > 0) {
                    const sec = targetMtimeMs / 1000
                    await fs.promises.utimes(tmpPath, sec, sec)
                }
                await fs.promises.rename(tmpPath, targetPath)
            } catch (err) {
                await fs.promises.unlink(tmpPath).catch(() => {})
                throw err
            }
            const stat = await fs.promises.stat(targetPath)
            const sha256 = crypto.createHash('sha256').update(bytes).digest('hex')
            nextBaseFiles[safePath] = { sha256, size: stat.size, mtime: Math.round(stat.mtimeMs) }
            downloaded += 1
        } catch (err: any) {
            if (!firstError) firstError = err instanceof Error ? err.message : String(err)
        }
    })

    for (const relPath of plan.deleteLocalFiles) {
        const safePath = normalizeSafeStickerPath(relPath)
        if (!safePath) continue
        try {
            await fs.promises.unlink(path.join(stickersDir, safePath))
            delete nextBaseFiles[safePath]
            deletedLocal += 1
        } catch (err: any) {
            if (err?.code === 'ENOENT') {
                delete nextBaseFiles[safePath]
            } else if (!firstError) {
                firstError = err instanceof Error ? err.message : String(err)
            }
        }
    }

    if (plan.deleteRemoteFiles.length || plan.deleteRemoteDirs.length) {
        try {
            await transport.deleteEntries(plan.deleteRemoteFiles, plan.deleteRemoteDirs)
            for (const relPath of plan.deleteRemoteFiles) {
                delete nextBaseFiles[relPath]
                deletedRemote += 1
            }
            for (const dir of plan.deleteRemoteDirs) {
                nextBaseDirs.delete(dir)
            }
        } catch (err: any) {
            if (!firstError) firstError = err instanceof Error ? err.message : String(err)
        }
    }

    for (const dir of plan.deleteLocalDirs) {
        const safeDir = normalizeSafeStickerDir(dir)
        if (!safeDir) continue
        const targetDir = path.join(stickersDir, safeDir)
        try {
            const remaining = await fs.promises.readdir(targetDir)
            if (remaining.filter((n) => !isIgnoredEntryName(n)).length === 0) {
                await fs.promises.rm(targetDir, { recursive: true, force: true })
                nextBaseDirs.delete(safeDir)
            }
        } catch (err: any) {
            if (err?.code === 'ENOENT') nextBaseDirs.delete(safeDir)
        }
    }

    await writeStickerSyncBaseline(baselineFile, {
        bridgeKey,
        files: nextBaseFiles,
        dirs: Array.from(nextBaseDirs).sort(),
    })

    return {
        ok: !firstError,
        uploaded,
        downloaded,
        deletedLocal,
        deletedRemote,
        ...(firstError ? { error: firstError } : {}),
    }
}

export class SocketStickerSyncTransport implements StickerSyncTransport {
    constructor(
        private readonly socket: Socket,
        private readonly serverUrl: string,
    ) {}

    private emitWithAck<T>(event: string, ...args: unknown[]): Promise<T> {
        return new Promise((resolve, reject) => {
            if (!this.socket?.connected) {
                reject(new Error('Bridge 未连接'))
                return
            }
            this.socket.timeout(30000).emit(event, ...args, (err: Error | null, res: T) => {
                if (err) reject(err)
                else resolve(res)
            })
        })
    }

    async requestToken(): Promise<string> {
        const res = await this.emitWithAck<{ ok: boolean; token?: string; error?: string }>('stickerSync:requestToken')
        if (!res?.ok || !res.token) throw new Error(res?.error || '获取表情同步凭证失败')
        return res.token
    }

    async fetchManifest(): Promise<StickerSyncManifest> {
        const res = await this.emitWithAck<StickerSyncManifest & { ok: boolean; error?: string }>(
            'stickerSync:manifest',
        )
        if (!res?.ok) throw new Error(res?.error || '获取远端表情目录清单失败')
        return {
            revision: res.revision || 0,
            files: Array.isArray(res.files) ? res.files : [],
            dirs: Array.isArray(res.dirs) ? res.dirs : [],
        }
    }

    async createDirs(dirs: string[]): Promise<void> {
        const res = await this.emitWithAck<{ ok: boolean; error?: string }>('stickerSync:mkdir', { dirs })
        if (!res?.ok) throw new Error(res?.error || '创建远端表情目录失败')
    }

    async deleteEntries(paths: string[], dirs: string[]): Promise<void> {
        const res = await this.emitWithAck<{ ok: boolean; error?: string }>('stickerSync:delete', { paths, dirs })
        if (!res?.ok) throw new Error(res?.error || '删除远端表情失败')
    }

    async downloadFile(token: string, relPath: string): Promise<{ bytes: Buffer; mtime?: number }> {
        const base = normalizeBridgeSyncKey(this.serverUrl)
        const res = await axios.get<ArrayBuffer>(`${base}/api/sticker-sync/file`, {
            params: { path: relPath },
            headers: { 'X-Sticker-Token': token },
            responseType: 'arraybuffer',
            proxy: false,
            timeout: 30000,
        })
        const mtimeHeader = Number(res.headers['x-sticker-mtime'])
        return {
            bytes: Buffer.from(res.data),
            mtime: Number.isFinite(mtimeHeader) ? mtimeHeader : undefined,
        }
    }

    async uploadFile(token: string, relPath: string, bytes: Buffer, mtime: number): Promise<StickerSyncFileMeta> {
        const base = normalizeBridgeSyncKey(this.serverUrl)
        const res = await axios.put<{ ok: boolean; file?: StickerSyncFileMeta; error?: string }>(
            `${base}/api/sticker-sync/file`,
            bytes,
            {
                params: { path: relPath, mtime },
                headers: {
                    'X-Sticker-Token': token,
                    'Content-Type': 'application/octet-stream',
                },
                proxy: false,
                maxBodyLength: 16 * 1024 * 1024,
                timeout: 30000,
            },
        )
        if (!res.data?.ok || !res.data.file) {
            throw new Error(res.data?.error || '上传表情失败')
        }
        return res.data.file
    }
}

export class StickerSyncController {
    private rootWatcher: fs.FSWatcher | null = null
    private subWatchers = new Map<string, fs.FSWatcher>()
    private debounceTimer: NodeJS.Timeout | null = null
    private suppressUntil = 0
    private isSyncing = false
    private pendingResync = false
    private enabled = false
    private socket: Socket | null = null
    private serverUrl = ''

    constructor(
        private readonly stickersDir: string,
        private readonly baselineFile: string,
    ) {}

    configure(params: { enabled: boolean; socket: Socket | null; serverUrl: string; supported: boolean }): void {
        this.enabled = params.enabled && params.supported && !!params.socket
        this.socket = params.socket
        this.serverUrl = normalizeBridgeSyncKey(params.serverUrl)
        if (this.enabled) {
            this.startWatching()
        } else {
            this.stopWatching()
        }
    }

    stop(): void {
        this.enabled = false
        this.socket = null
        this.stopWatching()
        if (this.debounceTimer) {
            clearTimeout(this.debounceTimer)
            this.debounceTimer = null
        }
    }

    scheduleSync(delayMs = 800): void {
        if (!this.enabled) return
        if (this.debounceTimer) clearTimeout(this.debounceTimer)
        this.debounceTimer = setTimeout(() => {
            this.debounceTimer = null
            void this.syncNow()
        }, delayMs)
    }

    async syncNow(): Promise<StickerSyncResult> {
        if (!this.enabled || !this.socket || !this.socket.connected || !this.serverUrl) {
            return { ok: false, error: '当前未连接支持表情同步的 Bridge 或未开启同步' }
        }
        if (this.isSyncing) {
            this.pendingResync = true
            return { ok: true, uploaded: 0, downloaded: 0, deletedLocal: 0, deletedRemote: 0 }
        }

        this.isSyncing = true
        let finalResult: StickerSyncResult = { ok: true, uploaded: 0, downloaded: 0, deletedLocal: 0, deletedRemote: 0 }
        try {
            do {
                this.pendingResync = false
                this.suppressUntil = Date.now() + 60_000
                const transport = new SocketStickerSyncTransport(this.socket, this.serverUrl)
                finalResult = await executeStickerSyncOnce({
                    stickersDir: this.stickersDir,
                    baselineFile: this.baselineFile,
                    bridgeKey: this.serverUrl,
                    transport,
                })
                await this.refreshSubWatchers()
            } while (this.pendingResync && this.enabled && this.socket?.connected)
            return finalResult
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
        } finally {
            this.suppressUntil = Date.now() + 500
            this.isSyncing = false
        }
    }

    private startWatching(): void {
        if (this.rootWatcher) return
        try {
            fs.mkdirSync(this.stickersDir, { recursive: true })
            this.rootWatcher = fs.watch(this.stickersDir, () => {
                void this.refreshSubWatchers()
                this.onFsChange()
            })
            this.rootWatcher.on('error', () => this.stopWatching())
            void this.refreshSubWatchers()
        } catch {
            // 忽略目录监听异常，手动/定时连接同步仍可用
        }
    }

    private async refreshSubWatchers(): Promise<void> {
        if (!this.enabled) return
        try {
            const entries = await fs.promises.readdir(this.stickersDir, { withFileTypes: true })
            const currentDirs = new Set(
                entries.filter((e) => e.isDirectory() && isValidSegment(e.name)).map((e) => e.name),
            )
            for (const [dirName, watcher] of this.subWatchers.entries()) {
                if (!currentDirs.has(dirName)) {
                    watcher.close()
                    this.subWatchers.delete(dirName)
                }
            }
            for (const dirName of currentDirs) {
                if (this.subWatchers.has(dirName)) continue
                try {
                    const watcher = fs.watch(path.join(this.stickersDir, dirName), () => this.onFsChange())
                    watcher.on('error', () => {
                        watcher.close()
                        this.subWatchers.delete(dirName)
                    })
                    this.subWatchers.set(dirName, watcher)
                } catch {}
            }
        } catch {}
    }

    private stopWatching(): void {
        this.rootWatcher?.close()
        this.rootWatcher = null
        for (const watcher of this.subWatchers.values()) {
            watcher.close()
        }
        this.subWatchers.clear()
    }

    private onFsChange(): void {
        if (!this.enabled) return
        if (Date.now() < this.suppressUntil) return
        this.scheduleSync(800)
    }
}
