const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const {
    StickerSyncManager,
    normalizeRelativeStickerPath,
    normalizeStickerDirName,
} = require('../utils/stickerSyncManager.ts')

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])
const GIF_BYTES = Buffer.from('GIF89a123456')

test('路径校验拒绝穿越与非法目录字符', () => {
    assert.equal(normalizeRelativeStickerPath('a.png'), 'a.png')
    assert.equal(normalizeRelativeStickerPath('猫猫/b.webp'), '猫猫/b.webp')
    assert.equal(normalizeStickerDirName('番剧'), '番剧')

    for (const bad of [
        '',
        '/a.png',
        'a/',
        '../a.png',
        'a/../b.png',
        '.hidden.png',
        'a/.hidden.png',
        'a/b/c.png',
        'a\\b.png',
        'foo.tmp',
        '~syncthing~a.png',
    ]) {
        assert.throws(() => normalizeRelativeStickerPath(bad), `expected reject: ${bad}`)
    }
    for (const badDir of ['', '.', '..', '.stfolder', 'a/b', 'a\\b', 'bad:name']) {
        assert.throws(() => normalizeStickerDirName(badDir), `expected reject dir: ${badDir}`)
    }
})

test('StickerSyncManager manifest、写入、读取、删除与 token 吊销', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sticker_sync_mgr_'))
    try {
        const manager = new StickerSyncManager(tmpRoot)
        const broadcasts = []
        manager.setBroadcastHandler((revision, sourceSocketId) => {
            broadcasts.push({ revision, sourceSocketId })
        })

        // token 绑定与吊销
        const t1 = manager.issueToken('sock-1')
        const t2 = manager.issueToken('sock-2')
        assert.deepEqual(manager.verifyToken(t1), { socketId: 'sock-1' })
        manager.revokeSocketTokens('sock-1')
        assert.equal(manager.verifyToken(t1), null)
        assert.deepEqual(manager.verifyToken(t2), { socketId: 'sock-2' })

        // 写入文件（含无扩展名图片）并保留 mtime
        const meta1 = await manager.writeFile('root.png', PNG_BYTES, 1700000000000, 'sock-2')
        assert.equal(meta1.path, 'root.png')
        assert.equal(meta1.size, PNG_BYTES.length)

        const meta2 = await manager.writeFile('猫猫/noext', GIF_BYTES, 1700000005000, 'sock-2')
        assert.equal(meta2.path, '猫猫/noext')
        await manager.createDirs(['空分组', '猫猫'], 'sock-2')

        // 放置隐藏/临时文件，扫描时应自动忽略
        fs.writeFileSync(path.join(tmpRoot, '.DS_Store'), PNG_BYTES)
        fs.writeFileSync(path.join(tmpRoot, '.syncthing.tmp'), PNG_BYTES)
        fs.mkdirSync(path.join(tmpRoot, '.stfolder'))

        const manifest = await manager.getManifest()
        assert.deepEqual(manifest.dirs, ['猫猫', '空分组'].sort())
        assert.deepEqual(
            manifest.files.map((f) => f.path),
            ['root.png', '猫猫/noext'].sort(),
        )

        const readRes = await manager.readFile('猫猫/noext')
        assert.equal(Buffer.compare(readRes.bytes, GIF_BYTES), 0)
        assert.equal(readRes.meta.sha256, meta2.sha256)

        // 尝试删除非空目录应保持不误删，删除空目录和文件则生效
        await manager.deleteEntries(['root.png'], ['猫猫', '空分组'], 'sock-2')
        const afterDelete = await manager.getManifest()
        assert.deepEqual(afterDelete.dirs, ['猫猫'])
        assert.deepEqual(
            afterDelete.files.map((f) => f.path),
            ['猫猫/noext'],
        )
        assert.ok(broadcasts.length >= 3)
        assert.equal(broadcasts[0].sourceSocketId, 'sock-2')
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})
