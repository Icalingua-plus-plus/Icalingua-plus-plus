import assert from 'node:assert/strict'
import test from 'node:test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
    executeStickerSyncOnce,
    planStickerSync,
    type StickerSyncBaseline,
    type StickerSyncFileMeta,
    type StickerSyncManifest,
    type StickerSyncTransport,
} from './stickerSyncEngine'

const PNG_A = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01])
const PNG_B = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x02])
const sha = (buf: Buffer) => crypto.createHash('sha256').update(buf).digest('hex')

test('planStickerSync 三路双向合并与删除传播', () => {
    const emptyBase: StickerSyncBaseline = { bridgeKey: 'http://localhost:6789', files: {}, dirs: [] }
    // 首次同步：双端并集合并，各自保留新增，冲突按较新 mtime 胜出
    const initialPlan = planStickerSync(
        [
            { path: 'local_only.png', sha256: 'h1', size: 10, mtime: 1000 },
            { path: 'conflict.png', sha256: 'h_local', size: 10, mtime: 2000 },
        ],
        ['本地目录'],
        [
            { path: 'remote_only.png', sha256: 'h2', size: 10, mtime: 1000 },
            { path: 'conflict.png', sha256: 'h_remote', size: 10, mtime: 3000 },
        ],
        ['远端目录'],
        emptyBase,
    )
    assert.deepEqual(
        initialPlan.uploadFiles.map((f) => f.path),
        ['local_only.png'],
    )
    assert.deepEqual(
        initialPlan.downloadFiles.map((f) => f.path),
        ['conflict.png', 'remote_only.png'],
    )
    assert.deepEqual(initialPlan.deleteLocalFiles, [])
    assert.deepEqual(initialPlan.deleteRemoteFiles, [])
    assert.deepEqual(initialPlan.createRemoteDirs, ['本地目录'])
    assert.deepEqual(initialPlan.createLocalDirs, ['远端目录'])

    // 后续同步：本地删除 -> 删远端；远端删除 -> 删本地；修改优先于删除
    const base: StickerSyncBaseline = {
        bridgeKey: 'http://localhost:6789',
        files: {
            'deleted_locally.png': { sha256: 'h_del_l', size: 10, mtime: 1000 },
            'deleted_remotely.png': { sha256: 'h_del_r', size: 10, mtime: 1000 },
            'modified_vs_deleted.png': { sha256: 'h_old', size: 10, mtime: 1000 },
        },
        dirs: ['deleted_dir_locally', 'deleted_dir_remotely'],
    }
    const nextPlan = planStickerSync(
        [
            { path: 'deleted_remotely.png', sha256: 'h_del_r', size: 10, mtime: 1000 },
            { path: 'modified_vs_deleted.png', sha256: 'h_new', size: 12, mtime: 2000 },
        ],
        ['deleted_dir_remotely'],
        [{ path: 'deleted_locally.png', sha256: 'h_del_l', size: 10, mtime: 1000 }],
        ['deleted_dir_locally'],
        base,
    )
    assert.deepEqual(nextPlan.deleteRemoteFiles, ['deleted_locally.png'])
    assert.deepEqual(nextPlan.deleteLocalFiles, ['deleted_remotely.png'])
    assert.deepEqual(
        nextPlan.uploadFiles.map((f) => f.path),
        ['modified_vs_deleted.png'],
    )
    assert.deepEqual(nextPlan.deleteRemoteDirs, ['deleted_dir_locally'])
    assert.deepEqual(nextPlan.deleteLocalDirs, ['deleted_dir_remotely'])
})

test('executeStickerSyncOnce 支持双端端到端同步、基线持久化与删除传播', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sticker_sync_e2e_'))
    try {
        const client1Dir = path.join(tmp, 'client1_stickers')
        const client1Base = path.join(tmp, 'client1_baseline.json')
        const client2Dir = path.join(tmp, 'client2_stickers')
        const client2Base = path.join(tmp, 'client2_baseline.json')

        fs.mkdirSync(path.join(client1Dir, '猫猫'), { recursive: true })
        fs.writeFileSync(path.join(client1Dir, '猫猫/a.png'), PNG_A)
        fs.mkdirSync(client2Dir, { recursive: true })
        fs.writeFileSync(path.join(client2Dir, 'b.png'), PNG_B)

        const remoteFiles = new Map<string, { bytes: Buffer; mtime: number }>()
        const remoteDirs = new Set<string>()
        let revision = 1

        const transport: StickerSyncTransport = {
            async requestToken() {
                return 'tok'
            },
            async fetchManifest(): Promise<StickerSyncManifest> {
                const files: StickerSyncFileMeta[] = Array.from(remoteFiles.entries()).map(([p, v]) => ({
                    path: p,
                    sha256: sha(v.bytes),
                    size: v.bytes.length,
                    mtime: v.mtime,
                }))
                return { revision, files, dirs: Array.from(remoteDirs) }
            },
            async createDirs(dirs) {
                dirs.forEach((d) => remoteDirs.add(d))
                revision++
            },
            async deleteEntries(paths, dirs) {
                paths.forEach((p) => remoteFiles.delete(p))
                dirs.forEach((d) => remoteDirs.delete(d))
                revision++
            },
            async downloadFile(_token, relPath) {
                const item = remoteFiles.get(relPath)
                if (!item) throw new Error('missing ' + relPath)
                return item
            },
            async uploadFile(_token, relPath, bytes, mtime) {
                const slash = relPath.indexOf('/')
                if (slash > 0) remoteDirs.add(relPath.slice(0, slash))
                remoteFiles.set(relPath, { bytes: Buffer.from(bytes), mtime })
                revision++
                return { path: relPath, sha256: sha(bytes), size: bytes.length, mtime }
            },
        }

        // Client 1 同步 -> 上传 猫猫/a.png
        const r1 = await executeStickerSyncOnce({
            stickersDir: client1Dir,
            baselineFile: client1Base,
            bridgeKey: 'http://bridge:6789',
            transport,
        })
        assert.equal(r1.ok, true)
        assert.equal(r1.uploaded, 1)

        // Client 2 同步 -> 上传 b.png 并下载 猫猫/a.png
        const r2 = await executeStickerSyncOnce({
            stickersDir: client2Dir,
            baselineFile: client2Base,
            bridgeKey: 'http://bridge:6789',
            transport,
        })
        assert.equal(r2.ok, true)
        assert.equal(r2.uploaded, 1)
        assert.equal(r2.downloaded, 1)
        assert.ok(fs.existsSync(path.join(client2Dir, '猫猫/a.png')))

        // Client 1 再次同步 -> 下载 b.png
        const r1b = await executeStickerSyncOnce({
            stickersDir: client1Dir,
            baselineFile: client1Base,
            bridgeKey: 'http://bridge:6789',
            transport,
        })
        assert.equal(r1b.downloaded, 1)
        assert.ok(fs.existsSync(path.join(client1Dir, 'b.png')))

        // Client 2 删除 猫猫/a.png -> 同步后远端与 Client 1 也删除
        fs.unlinkSync(path.join(client2Dir, '猫猫/a.png'))
        await executeStickerSyncOnce({
            stickersDir: client2Dir,
            baselineFile: client2Base,
            bridgeKey: 'http://bridge:6789',
            transport,
        })
        assert.equal(remoteFiles.has('猫猫/a.png'), false)

        const r1c = await executeStickerSyncOnce({
            stickersDir: client1Dir,
            baselineFile: client1Base,
            bridgeKey: 'http://bridge:6789',
            transport,
        })
        assert.equal(r1c.deletedLocal, 1)
        assert.equal(fs.existsSync(path.join(client1Dir, '猫猫/a.png')), false)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
