import { createServer } from 'http'
import { Server } from 'socket.io'
import { verify } from '@noble/ed25519'
import { randomBytes } from 'crypto'
import { config, userConfig } from './configManager'
import registerSocketHandlers from '../handlers/registerSocketHandlers'
import md5 from 'md5'
import { app, initExpress } from './expressProvider'
import { version, protocolVersion } from '../package.json'
import registerFileMgrHandler from '../handlers/registerFileMgrHandler'
import gfsTokenManager from '../utils/gfsTokenManager'
import { getStickerSyncManager } from '../utils/stickerSyncManager'
import fs from 'fs'
import type oicqAdapter from '../adapters/oicqAdapter'
import DatabaseUpgradeProgress from '@icalingua/types/DatabaseUpgradeProgress'
import Room from '@icalingua/types/Room'

type ClientRoles = 'main' | 'fileMgr'

const httpServer = createServer(app)
const io = new Server(httpServer, {
    // 512 KiB 的上传分片以 JSON 字节数组发送时最多约 2 MiB，预留参数及封包余量。
    maxHttpBufferSize: 4 * 1024 * 1024,
    cors: {
        allowedHeaders: ['GET', 'POST'],
        origin: '*',
    },
})

const port = config.port || 6789
const host = config.host || '0.0.0.0'
const roomSettingsClients = 'room-settings'
let latestDatabaseUpgradeProgress: DatabaseUpgradeProgress = {
    active: false,
    step: 0,
    total: 0,
    message: '',
}

export const init = (adapter: typeof oicqAdapter) => {
    console.log('initExpress')
    initExpress(adapter)
    getStickerSyncManager(config.stickerSyncDir).setBroadcastHandler((revision, sourceSocketId) => {
        const target = sourceSocketId ? io.to('authed').except(sourceSocketId) : io.to('authed')
        target.emit('stickerSyncUpdated', { revision })
    })
    io.on('connection', (socket) => {
        console.log('new client connected')
        // 客户端对每个连接的随机 challenge 用私钥签名
        const salt = md5(new Date().getTime().toString() + randomBytes(16).toString('hex'))
        //socket.onAny(console.log)
        socket.emit('requireAuth', salt, {
            version,
            protocolVersion,
        })
        const authTimeout = setTimeout(() => {
            console.log('客户端验证超时')
            socket.emit('authFailed')
            socket.disconnect()
        }, 30 * 1000)
        socket.once('disconnect', () => clearTimeout(authTimeout))
        socket.once('auth', async (sign: string, role: ClientRoles = 'main', supportsRoomSettings = false) => {
            try {
                clearTimeout(authTimeout)
                switch (role) {
                    case 'main':
                        if (await verify(sign, salt, config.pubKey)) {
                            console.log('客户端验证成功')
                            socket.join(supportsRoomSettings === true ? ['authed', roomSettingsClients] : 'authed')
                            registerSocketHandlers(io, socket, adapter)
                            socket.emit('authSucceed', {
                                searchCursor: true,
                                historyCursor: true,
                                stickerSync: true,
                                notifyMode: true,
                                syncNotificationSettings: adapter.supportsNotificationSync === true,
                            })
                            socket.emit('dbUpgradeProgress', latestDatabaseUpgradeProgress)
                            if (adapter.loggedIn) {
                                void adapter
                                    .sendOnlineData(socket)
                                    .catch((error) => console.error('sendOnlineData:', error))
                            } else socket.emit('requestSetup', userConfig.account)
                        } else {
                            console.log('客户端验证失败')
                            socket.emit('authFailed')
                            socket.disconnect()
                        }
                        break
                    case 'fileMgr':
                        const gin = gfsTokenManager.verify(sign)
                        if (gin) {
                            registerFileMgrHandler(io, socket, gin, adapter)
                            console.log('客户端验证成功')
                            adapter.getGroup(gin, (group) => socket.emit('authSucceed', gin, group))
                        } else {
                            console.log('客户端验证失败')
                            socket.emit('authFailed')
                            socket.disconnect()
                        }
                        break
                    default:
                        console.log('客户端验证失败')
                        socket.emit('authFailed')
                        socket.disconnect()
                        break
                }
            } catch (e) {
                console.log(e)
                socket.emit('authFailed')
                socket.disconnect()
            }
        })
    })
    if (config.unix) {
        if (fs.existsSync(config.unix)) fs.unlinkSync(config.unix)
        httpServer.listen(config.unix, () => console.log(`listening on Unix socket: ${config.unix}`))
    } else {
        httpServer.listen(port, host, () => console.log(`listening on http://${host}:${port}`))
    }
}

export const broadcast = (channel: string, ...args: unknown[]) => io.to('authed').emit(channel, ...args)
export const broadcastRoomSettings = (room: Room) => io.to(roomSettingsClients).emit('updateRoom', room, false)
export const getLegacyRoomSettingsTarget = () => {
    const rooms = io.sockets.adapter.rooms
    if ((rooms.get('authed')?.size || 0) > (rooms.get(roomSettingsClients)?.size || 0)) {
        return io.to('authed').except(roomSettingsClients)
    }
}
export const broadcastDatabaseUpgradeProgress = (progress: DatabaseUpgradeProgress) => {
    latestDatabaseUpgradeProgress = { ...progress }
    io.to('authed').emit('dbUpgradeProgress', latestDatabaseUpgradeProgress)
}
export const getClientsCount = () => io.sockets.sockets.size
