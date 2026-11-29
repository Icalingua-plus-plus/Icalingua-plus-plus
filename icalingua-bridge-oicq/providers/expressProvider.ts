import express from 'express'
import sendImgTokenManager from '../utils/sendImgTokenManager'
import { getStickerSyncManager } from '../utils/stickerSyncManager'
import { config } from './configManager'
import type oicqAdapter from '../adapters/oicqAdapter'
import { json } from 'body-parser'
import fs from 'fs'
import path from 'path'

export const app = express()
const parser = json({
    limit: '100mb',
})
const stickerRawParser = express.raw({
    type: '*/*',
    limit: '16mb',
})

const requireSendToken = (req, res, next) => {
    if (!sendImgTokenManager.verify(req.params.token)) {
        return res.sendStatus(403)
    }
    next()
}

const requireStickerSyncToken = (req, res, next) => {
    const token = req.get('X-Sticker-Token')
    const session = getStickerSyncManager(config.stickerSyncDir).verifyToken(token)
    if (!session) {
        return res.status(403).json({ ok: false, error: '表情同步凭证无效或已失效' })
    }
    req.stickerSocketId = session.socketId
    next()
}

export const initExpress = (adapter: typeof oicqAdapter) => {
    const stickerSync = getStickerSyncManager(config.stickerSyncDir)

    app.post('/api/:token/sendMessage', requireSendToken, parser, (req, res) => {
        adapter.sendMessage(req.body)
        res.sendStatus(202).end()
    })

    app.get('/api/sticker-sync/file', requireStickerSyncToken, async (req, res) => {
        const relPath = typeof req.query.path === 'string' ? req.query.path : ''
        try {
            const { bytes, meta } = await stickerSync.readFile(relPath)
            res.setHeader('Content-Type', 'application/octet-stream')
            res.setHeader('Cache-Control', 'no-store')
            res.setHeader('X-Sticker-Sha256', meta.sha256)
            res.setHeader('X-Sticker-Mtime', String(meta.mtime))
            res.status(200).send(bytes)
        } catch (error: any) {
            const status = error?.code === 'ENOENT' ? 404 : 400
            res.status(status).json({ ok: false, error: error instanceof Error ? error.message : String(error) })
        }
    })

    app.put('/api/sticker-sync/file', requireStickerSyncToken, stickerRawParser, async (req: any, res) => {
        const relPath = typeof req.query.path === 'string' ? req.query.path : ''
        const rawMtime = typeof req.query.mtime === 'string' ? Number(req.query.mtime) : undefined
        const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
        try {
            const meta = await stickerSync.writeFile(relPath, body, rawMtime, req.stickerSocketId)
            res.status(200).json({ ok: true, file: meta })
        } catch (error) {
            res.status(400).json({ ok: false, error: error instanceof Error ? error.message : String(error) })
        }
    })
}

const runtimeRoots = [path.resolve(__dirname, '..'), path.resolve(__dirname), require.main?.path, process.cwd()].filter(
    Boolean,
) as string[]
const runtimeRoot =
    runtimeRoots.find((root) => fs.existsSync(path.join(root, 'static', 'file-manager'))) ||
    runtimeRoots[0] ||
    process.cwd()

app.use('/file-manager', express.static(path.join(runtimeRoot, 'static', 'file-manager')))
app.use('/records', express.static(path.join(require.main ? require.main.path : process.cwd(), 'data', 'records')))
app.get('/ping', (req, res) => {
    res.json({
        code: '200',
        status: 'success',
        data: 'pong',
    })
})
