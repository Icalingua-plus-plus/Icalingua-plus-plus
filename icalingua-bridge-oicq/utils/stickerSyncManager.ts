import crypto from 'crypto'
import fs from 'fs'
import path from 'path'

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

const MAX_STICKER_BYTES = 15 * 1024 * 1024
const SUPPORTED_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])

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

const isSupportedStickerFilename = (name: string): boolean => {
    const ext = path.extname(name).toLowerCase()
    return SUPPORTED_EXTENSIONS.has(ext)
}

const isIgnoredEntryName = (name: string): boolean =>
    !name || name.startsWith('.') || name.startsWith('~syncthing~') || name.toLowerCase().endsWith('.tmp')

const isValidSegment = (segment: string): boolean => {
    if (!segment || segment === '.' || segment === '..') return false
    if (isIgnoredEntryName(segment)) return false
    if (segment.includes('/') || segment.includes('\\') || segment.includes('\0')) return false
    if (/[<>:"|?*\x00-\x1f]/.test(segment)) return false
    return true
}

export const normalizeRelativeStickerPath = (rawPath: string): string => {
    if (typeof rawPath !== 'string') throw new Error('表情路径无效')
    if (
        !rawPath ||
        rawPath.startsWith('/') ||
        rawPath.endsWith('/') ||
        rawPath.includes('\\') ||
        rawPath.includes('\0')
    ) {
        throw new Error('表情路径格式无效')
    }
    const parts = rawPath.split('/')
    if (parts.length < 1 || parts.length > 2) {
        throw new Error('表情路径层级无效')
    }
    for (const part of parts) {
        if (!isValidSegment(part)) {
            throw new Error(`表情路径包含非法片段: ${part}`)
        }
    }
    return parts.join('/')
}

export const normalizeStickerDirName = (rawDir: string): string => {
    if (typeof rawDir !== 'string') throw new Error('表情分组目录名无效')
    if (rawDir.includes('/') || rawDir.includes('\\') || rawDir.includes('\0')) {
        throw new Error('表情分组目录名不能包含路径分隔符')
    }
    if (!isValidSegment(rawDir)) {
        throw new Error(`表情分组目录名无效: ${rawDir}`)
    }
    return rawDir
}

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
    // 兼容无扩展名的早期 Icalingua 表情图片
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

export type BroadcastFn = (revision: number, sourceSocketId?: string) => void

export class StickerSyncManager {
    private rootDir: string
    private revision = 1
    private hashCache = new Map<string, { size: number; mtime: number; sha256: string }>()
    private tokenMap = new Map<string, { socketId: string; createdAt: number }>()
    private broadcastHandler: BroadcastFn | null = null

    constructor(rootDir: string) {
        this.rootDir = path.resolve(rootDir)
    }

    getRootDir(): string {
        return this.rootDir
    }

    setRootDir(dir: string): void {
        const nextRoot = path.resolve(dir)
        if (nextRoot !== this.rootDir) {
            this.rootDir = nextRoot
            this.hashCache.clear()
        }
    }

    setBroadcastHandler(handler: BroadcastFn | null): void {
        this.broadcastHandler = handler
    }

    issueToken(socketId: string): string {
        const token = crypto.randomBytes(24).toString('hex')
        this.tokenMap.set(token, { socketId, createdAt: Date.now() })
        return token
    }

    verifyToken(token: string | undefined): { socketId: string } | null {
        if (!token || typeof token !== 'string') return null
        const entry = this.tokenMap.get(token)
        if (!entry) return null
        return { socketId: entry.socketId }
    }

    revokeSocketTokens(socketId: string): void {
        for (const [token, info] of this.tokenMap.entries()) {
            if (info.socketId === socketId) {
                this.tokenMap.delete(token)
            }
        }
    }

    private resolveInsideRoot(relPath: string): string {
        const normalized = normalizeRelativeStickerPath(relPath)
        const target = path.resolve(this.rootDir, normalized)
        const prefix = this.rootDir.endsWith(path.sep) ? this.rootDir : this.rootDir + path.sep
        if (!target.startsWith(prefix)) {
            throw new Error('越界路径被拒绝')
        }
        return target
    }

    private resolveDirInsideRoot(dirName: string): string {
        const normalized = normalizeStickerDirName(dirName)
        const target = path.resolve(this.rootDir, normalized)
        const prefix = this.rootDir.endsWith(path.sep) ? this.rootDir : this.rootDir + path.sep
        if (!target.startsWith(prefix)) {
            throw new Error('越界目录被拒绝')
        }
        return target
    }

    private async getCachedSha256(relPath: string, fullPath: string, size: number, mtime: number): Promise<string> {
        const cached = this.hashCache.get(relPath)
        if (cached && cached.size === size && cached.mtime === mtime) {
            return cached.sha256
        }
        const sha256 = await computeFileSha256(fullPath)
        this.hashCache.set(relPath, { size, mtime, sha256 })
        return sha256
    }

    async getManifest(): Promise<StickerSyncManifest> {
        await fs.promises.mkdir(this.rootDir, { recursive: true })
        const entries = await fs.promises.readdir(this.rootDir, { withFileTypes: true })
        const files: StickerSyncFileMeta[] = []
        const dirs: string[] = []
        const seenPaths = new Set<string>()

        for (const entry of entries) {
            if (isIgnoredEntryName(entry.name)) continue
            const entryPath = path.join(this.rootDir, entry.name)
            let stat: fs.Stats
            try {
                stat = await fs.promises.stat(entryPath)
            } catch {
                continue
            }

            if (stat.isDirectory()) {
                if (!isValidSegment(entry.name)) continue
                dirs.push(entry.name)
                let subEntries: fs.Dirent[]
                try {
                    subEntries = await fs.promises.readdir(entryPath, { withFileTypes: true })
                } catch {
                    continue
                }
                for (const sub of subEntries) {
                    if (isIgnoredEntryName(sub.name) || !isValidSegment(sub.name)) continue
                    const subPath = path.join(entryPath, sub.name)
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
                    const sha256 = await this.getCachedSha256(relPath, subPath, subStat.size, mtime)
                    seenPaths.add(relPath)
                    files.push({ path: relPath, sha256, size: subStat.size, mtime })
                }
            } else if (stat.isFile()) {
                if (!isValidSegment(entry.name)) continue
                if (stat.size <= 0 || stat.size > MAX_STICKER_BYTES) continue
                if (!(await isStickerImageFile(entryPath, entry.name))) continue
                const relPath = entry.name
                const mtime = Math.round(stat.mtimeMs)
                const sha256 = await this.getCachedSha256(relPath, entryPath, stat.size, mtime)
                seenPaths.add(relPath)
                files.push({ path: relPath, sha256, size: stat.size, mtime })
            }
        }

        for (const key of this.hashCache.keys()) {
            if (!seenPaths.has(key)) this.hashCache.delete(key)
        }

        files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
        dirs.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
        return {
            revision: this.revision,
            files,
            dirs,
        }
    }

    async readFile(relPath: string): Promise<{ bytes: Buffer; meta: StickerSyncFileMeta }> {
        const target = this.resolveInsideRoot(relPath)
        const normalized = normalizeRelativeStickerPath(relPath)
        const stat = await fs.promises.stat(target)
        if (!stat.isFile()) throw new Error('目标不是文件')
        if (stat.size > MAX_STICKER_BYTES) throw new Error('单张表情超过 15 MiB 限制')
        const bytes = await fs.promises.readFile(target)
        const sha256 = crypto.createHash('sha256').update(bytes).digest('hex')
        const mtime = Math.round(stat.mtimeMs)
        this.hashCache.set(normalized, { size: bytes.length, mtime, sha256 })
        return {
            bytes,
            meta: { path: normalized, sha256, size: bytes.length, mtime },
        }
    }

    async writeFile(
        relPath: string,
        bytes: Buffer,
        mtimeMs?: number,
        sourceSocketId?: string,
    ): Promise<StickerSyncFileMeta> {
        if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
            throw new Error('文件内容为空')
        }
        if (bytes.length > MAX_STICKER_BYTES) {
            throw new Error('单张表情不能超过 15 MiB')
        }
        const normalized = normalizeRelativeStickerPath(relPath)
        const baseName = path.posix.basename(normalized)
        if (!isSupportedStickerFilename(baseName) && (baseName.includes('.') || !hasKnownImageMagic(bytes))) {
            throw new Error('不支持的表情文件格式')
        }

        const target = this.resolveInsideRoot(normalized)
        const parentDir = path.dirname(target)
        await fs.promises.mkdir(parentDir, { recursive: true })

        const tmpPath = path.join(parentDir, `.sticker_sync_${crypto.randomBytes(6).toString('hex')}.tmp`)
        try {
            await fs.promises.writeFile(tmpPath, bytes)
            const targetTimeSec =
                Number.isFinite(mtimeMs) && (mtimeMs as number) > 0 ? (mtimeMs as number) / 1000 : Date.now() / 1000
            await fs.promises.utimes(tmpPath, targetTimeSec, targetTimeSec)
            await fs.promises.rename(tmpPath, target)
        } catch (err) {
            await fs.promises.unlink(tmpPath).catch(() => {})
            throw err
        }

        const stat = await fs.promises.stat(target)
        const mtime = Math.round(stat.mtimeMs)
        const sha256 = crypto.createHash('sha256').update(bytes).digest('hex')
        this.hashCache.set(normalized, { size: bytes.length, mtime, sha256 })
        this.bumpRevision(sourceSocketId)
        return { path: normalized, sha256, size: bytes.length, mtime }
    }

    async createDirs(dirs: string[], sourceSocketId?: string): Promise<number> {
        await fs.promises.mkdir(this.rootDir, { recursive: true })
        let changed = false
        for (const rawDir of dirs) {
            const target = this.resolveDirInsideRoot(rawDir)
            if (!fs.existsSync(target)) {
                await fs.promises.mkdir(target, { recursive: true })
                changed = true
            }
        }
        if (changed) {
            this.bumpRevision(sourceSocketId)
        }
        return this.revision
    }

    async deleteEntries(
        pathsToDelete: string[] = [],
        dirsToDelete: string[] = [],
        sourceSocketId?: string,
    ): Promise<number> {
        let changed = false
        for (const relPath of pathsToDelete) {
            const normalized = normalizeRelativeStickerPath(relPath)
            const target = this.resolveInsideRoot(normalized)
            try {
                await fs.promises.unlink(target)
                this.hashCache.delete(normalized)
                changed = true
            } catch (err: any) {
                if (err?.code !== 'ENOENT') throw err
            }
        }
        for (const dirName of dirsToDelete) {
            const target = this.resolveDirInsideRoot(dirName)
            try {
                const remaining = await fs.promises.readdir(target)
                const active = remaining.filter((name) => !isIgnoredEntryName(name))
                if (active.length === 0) {
                    await fs.promises.rm(target, { recursive: true, force: true })
                    changed = true
                }
            } catch (err: any) {
                if (err?.code !== 'ENOENT') throw err
            }
        }
        if (changed) {
            this.bumpRevision(sourceSocketId)
        }
        return this.revision
    }

    private bumpRevision(sourceSocketId?: string): void {
        this.revision += 1
        this.broadcastHandler?.(this.revision, sourceSocketId)
    }
}

let defaultInstance: StickerSyncManager | null = null

export const getStickerSyncManager = (configuredDir?: string): StickerSyncManager => {
    if (!defaultInstance) {
        const resolved = configuredDir?.trim() ? path.resolve(configuredDir.trim()) : path.resolve('data', 'stickers')
        defaultInstance = new StickerSyncManager(resolved)
    } else if (configuredDir?.trim()) {
        defaultInstance.setRootDir(path.resolve(configuredDir.trim()))
    }
    return defaultInstance
}
