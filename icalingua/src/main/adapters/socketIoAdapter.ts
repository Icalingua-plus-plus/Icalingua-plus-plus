import { fileURLToPath } from 'url'
import { FlashTransfer } from 'oicq-icalingua-plus-plus'
import { buildFlashTransferFiles } from '../utils/flashTransfer'
import type {
    FlashTransferRequest,
    FlashTransferResponse,
    FlashTransferRemoteUpload,
} from '@icalingua/types/FlashTransfer'
import Adapter, { CookiesDomain } from '@icalingua/types/Adapter'
import SQLStorageProvider from '@icalingua/storage-providers/SQLStorageProvider'
import BridgeVersionInfo from '@icalingua/types/BridgeVersionInfo'
import DatabaseUpgradeProgress from '@icalingua/types/DatabaseUpgradeProgress'
import IgnoreChatInfo from '@icalingua/types/IgnoreChatInfo'
import LoginForm from '@icalingua/types/LoginForm'
import Message, { MessageReactionRequest } from '@icalingua/types/Message'
import MessagePageOptions, { MessagePagination, MessageSearchPagination } from '@icalingua/types/MessagePage'
import OnlineData from '@icalingua/types/OnlineData'
import RoamingStamp from '@icalingua/types/RoamingStamp'
import Room, { RoomNotifyMode } from '@icalingua/types/Room'
import SearchableFriend from '@icalingua/types/SearchableFriend'
import SendMessageParams from '@icalingua/types/SendMessageParams'
import type { StickerSearchPage } from '@icalingua/types/StickerSearch'
import { FavoriteRequest, FavoriteResponse } from '@icalingua/types/Favorites'
import axios from 'axios'
import { app, dialog, Notification as ElectronNotification } from 'electron'
import { fileTypeFromBuffer } from 'file-type'
import { Notification } from 'freedesktop-notifications'
import fs from 'fs'
import { sign } from '@noble/ed25519'
import {
    DeviceEventData,
    FakeMessage,
    FileElem,
    FriendInfo,
    GroupInfo,
    MemberInfo,
    LoginAuthEventData,
} from 'oicq-icalingua-plus-plus'
import path from 'path'
import { io, Socket } from 'socket.io-client'
import formatDate from '../../utils/formatDate'
import getAvatarUrl from '../../utils/getAvatarUrl'
import { newIcalinguaWindow } from '../../utils/IcalinguaWindow'
import { openSliderCaptcha } from '../utils/sliderCaptcha'
import { updateAppMenu } from '../ipc/menuManager'
import avatarCache from '../utils/avatarCache'
import { getConfig } from '../utils/configManager'
import errorHandler from '../utils/errorHandler'
import getBuildInfo from '../utils/getBuildInfo'
import isInlineReplySupported from '../utils/isInlineReplySupported'
import { createTray, updateTrayIcon, updateTrayMenu } from '../utils/trayManager'
import {
    getEffectiveNotificationMode,
    normalizeRoomNotifyMode,
    notifyModeToPriority,
    priorityToNotifyMode,
    shouldIncludeUnreadRoom,
    shouldNotifyIncoming,
} from '../../utils/notificationMode'
import ui from '../utils/ui'
import { checkUpdate, getCachedUpdate } from '../utils/updateChecker'
import {
    getLoginWindow,
    getMainWindow,
    isAppLocked,
    loadMainWindow,
    sendDatabaseUpgradeProgress,
    sendToLoginWindow,
    showLoginWindow,
    tryToShowAllWindows,
} from '../utils/windowManager'
import { updateNoctaliaOnlineData, updateNoctaliaRooms } from '../utils/noctaliaServer'
import ChatGroup from '@icalingua/types/ChatGroup'
import SpecialFeature from '@icalingua/types/SpecialFeature'
import removeGroupNameEmotes from '../../utils/removeGroupNameEmotes'
import { spacingNotification } from '../../utils/panguSpacing'
import crypto from 'crypto'
import si from 'systeminformation'
import { getStickersDir } from '../utils/stickerGroups'
import { StickerSyncController } from '../utils/stickerSyncEngine'

// 这是所对应服务端协议的版本号，如果协议有变动比如说调整了 API 才会更改。
// 如果只是功能上的变动的话就不会改这个版本号，混用协议版本相同的服务端完全没有问题
const EXCEPTED_PROTOCOL_VERSION = '2.26.10'

let socket: Socket
let uin = 0
let bkn = 0
let nickname = ''
let currentLoadedMessagesCount = 0
let cachedOnlineData: OnlineData & { serverInfo: string }
let versionInfo: BridgeVersionInfo
let rooms: Room[] = []
let chatGroups: ChatGroup[] = []
let loggedIn = false
let account: LoginForm
let disabledFeatures: SpecialFeature[]
let localStorage: SQLStorageProvider
let localStorageUin = 0
let localStorageInit: Promise<SQLStorageProvider | null>
let localStorageWriteQueue = Promise.resolve()
let localStorageClosePromise: Promise<void>
let remoteMessageSearchIndexReady = false
let remoteSupportsSearchCursor = false
let remoteSupportsHistoryCursor = false
let remoteSupportsStickerSync = false
let remoteSupportsNotifyMode = false
let remoteSupportsNotificationSync = false
let stickerSyncController: StickerSyncController | null = null
const FETCH_MESSAGES_BY_SENDER_TIMEOUT = 30_000
const readRoomState = { unreadCount: 0, at: false, atMessageId: null }

const ensureStickerSyncController = () => {
    if (!stickerSyncController) {
        stickerSyncController = new StickerSyncController(
            getStickersDir(),
            path.join(app.getPath('userData'), 'sticker_sync_baseline.json'),
        )
    }
    return stickerSyncController
}

const syncStickerControllerConfig = () => {
    ensureStickerSyncController().configure({
        enabled: getConfig().bridgeStickerSync === true,
        socket: socket?.connected ? socket : null,
        serverUrl: getConfig().server || '',
        supported: remoteSupportsStickerSync,
    })
}

const hasUnread = (room: Room) => !!(room.unreadCount || room.at || room.atMessageId)

const ensureLocalStorage = (accountUin = uin): Promise<SQLStorageProvider | null> => {
    if (!getConfig().bridgeLocalDatabaseSync || !accountUin) return Promise.resolve(null)
    if (localStorage && localStorageUin === accountUin) return Promise.resolve(localStorage)
    if (localStorageInit && localStorageUin === accountUin) return localStorageInit

    localStorageUin = accountUin
    localStorageInit = (async () => {
        if (localStorage) await localStorage.close()
        const storage = new SQLStorageProvider(
            `${accountUin}`,
            'sqlite3',
            {
                dataPath: path.join(app.getPath('userData'), 'data'),
            },
            errorHandler,
        )
        storage.onUpgradeProgress = (progress) => {
            sendDatabaseUpgradeProgress(progress)
            if (!progress.active) void updateAppMenu()
        }
        await storage.connect()
        localStorage = storage
        console.log(`Bridge 本地数据库同步已启用：${accountUin}`)
        return storage
    })().catch((error) => {
        localStorage = null
        localStorageInit = null
        localStorageUin = 0
        errorHandler(error, true)
        ui.messageError('Bridge 本地数据库初始化失败')
        return null
    })
    return localStorageInit
}

const queueLocalStorageWrite = (write: (storage: SQLStorageProvider) => Promise<any> | any) => {
    if (!getConfig().bridgeLocalDatabaseSync || !uin) return
    const accountUin = uin
    localStorageWriteQueue = localStorageWriteQueue
        .then(async () => {
            if (!getConfig().bridgeLocalDatabaseSync || accountUin !== uin) return
            const storage = await ensureLocalStorage(accountUin)
            if (storage) await write(storage)
        })
        .catch((error) => errorHandler(error, true))
}

const rememberRoom = (room: Room) => {
    const index = rooms.findIndex((entry) => entry.roomId === room.roomId)
    if (index === -1) rooms.unshift(room)
    else rooms[index] = { ...rooms[index], ...room }
    updateNoctaliaRooms(rooms)
}

const clearCachedRoomUnread = (roomId: number): boolean => {
    ui.clearRoomUnread(roomId)
    const room = rooms.find((entry) => entry.roomId === roomId)
    if (room && !hasUnread(room)) return false
    if (room) rememberRoom({ ...room, ...readRoomState })
    queueLocalStorageWrite((storage) => storage.updateRoom(roomId, readRoomState))
    return true
}

const upsertLocalChatGroup = async (storage: SQLStorageProvider, chatGroup: ChatGroup) => {
    const existing = (await storage.getAllChatGroups()).some(({ name }) => name === chatGroup.name)
    if (existing) await storage.updateChatGroup(chatGroup.name, chatGroup)
    else await storage.addChatGroup(chatGroup)
}

const persistLocalMessages = async (storage: SQLStorageProvider, roomId: number, messages: Message[] = []) => {
    const messagesByRoom = new Map<number, Message[]>()
    for (const message of messages) {
        const messageRoomId = (message as Message & { roomId?: number }).roomId ?? roomId
        // “所有群”搜索结果只有携带原始 roomId 时才能安全写入，避免把消息错误归入 room 0。
        if (!messageRoomId) continue
        if (!messagesByRoom.has(messageRoomId)) messagesByRoom.set(messageRoomId, [])
        messagesByRoom.get(messageRoomId).push(message)
    }
    await Promise.all(
        Array.from(messagesByRoom.entries()).map(([messageRoomId, roomMessages]) =>
            storage.addMessages(messageRoomId, roomMessages),
        ),
    )
}

const persistLocalMessageUpdate = async (
    storage: SQLStorageProvider,
    roomId: number,
    messageId: string | number,
    message: Partial<Message>,
) => {
    const existing = await storage.getMessage(roomId, String(messageId))
    if (existing) {
        await storage.replaceMessage(roomId, messageId, {
            ...existing,
            ...message,
            _id: messageId,
        })
    } else if (message._id !== undefined && message.files) {
        await storage.addMessage(roomId, message as Message)
    }
}

const closeLocalStorage = () => {
    if (localStorageClosePromise) return localStorageClosePromise
    localStorageClosePromise = (async () => {
        await localStorageWriteQueue
        const storage = localStorage || (localStorageInit && (await localStorageInit))
        if (storage) await storage.close()
        localStorage = null
        localStorageInit = null
        localStorageUin = 0
    })()
    return localStorageClosePromise
}

const attachSocketEvents = () => {
    socket.off('connect_error')
    socket.on('connect_error', (e) => {
        ui.setOffline(`与服务器连接断开：${e.message}`)
    })
    socket.on('connect', () => ui.setOnline())
    socket.on('disconnect', () => {
        remoteMessageSearchIndexReady = false
        sendDatabaseUpgradeProgress({ active: false, step: 0, total: 0, message: '' }, 'bridge')
        void updateAppMenu()
    })
    socket.on('stickerSyncUpdated', () => {
        if (getConfig().bridgeStickerSync && remoteSupportsStickerSync) {
            ensureStickerSyncController().scheduleSync(200)
        }
    })
    socket.on('dbUpgradeProgress', (progress: DatabaseUpgradeProgress) => {
        remoteMessageSearchIndexReady = !progress.active
        sendDatabaseUpgradeProgress(progress, 'bridge')
        if (!progress.active) void updateAppMenu()
    })
    socket.on('updateRoom', (room: Room, markRead = true) => {
        const window = getMainWindow()
        if (
            markRead &&
            hasUnread(room) &&
            room.roomId === ui.getSelectedRoomId() &&
            window &&
            !window.isDestroyed() &&
            window.isFocused() &&
            window.isVisible()
        ) {
            socket.emit('updateRoom', room.roomId, readRoomState)
            room = { ...room, ...readRoomState }
        }
        rememberRoom(room)
        ui.updateRoom(room)
        queueLocalStorageWrite((storage) => storage.syncBridgeSnapshot({ rooms: [room] }))
    })
    socket.on('addMessage', ({ roomId, message }: { roomId: number; message: Message }) => {
        ui.addMessage(roomId, message)
        queueLocalStorageWrite((storage) => storage.addMessage(roomId, message))
        if (
            typeof message._id === 'string' &&
            roomId === ui.getSelectedRoomId() &&
            getMainWindow().isFocused() &&
            getMainWindow().isVisible()
        )
            adapter.reportRead(message._id)
    })
    socket.on('deleteMessage', (messageId: string | number) => {
        ui.deleteMessage(messageId)
        queueLocalStorageWrite((storage) =>
            storage.updateMessage(0, messageId, {
                deleted: true,
                reveal: false,
            }),
        )
    })
    socket.on('removeMessages', (payload: { roomId?: number; messageIds?: (string | number)[] } | null) => {
        const roomId = Number(payload?.roomId || 0)
        const messageIds = Array.isArray(payload?.messageIds) ? payload.messageIds : []
        if (!messageIds.length) return
        ui.removeMessages(roomId, messageIds)
        if (Number.isSafeInteger(roomId) && roomId !== 0) {
            queueLocalStorageWrite((storage) => storage.removeMessages(roomId, messageIds))
        }
    })
    socket.on('setOnline', ui.setOnline)
    socket.on('setOffline', ui.setOffline)
    socket.on('onlineData', async (data: OnlineData & { sysInfo: string }) => {
        uin = data.uin
        bkn = data.bkn
        nickname = data.nick
        cachedOnlineData = {
            ...data,
            priority: getConfig().priority,
            serverInfo: data.sysInfo,
            updateCheck: getConfig().updateCheck,
        }
        if (getConfig().bridgeLocalDatabaseSync) ensureLocalStorage(data.uin)
        syncStickerControllerConfig()
        if (getConfig().bridgeStickerSync && remoteSupportsStickerSync) {
            ensureStickerSyncController().scheduleSync(300)
        }
        if (!loggedIn) {
            loggedIn = true
            await loadMainWindow()
            await createTray()
        }
        if (getLoginWindow()) getLoginWindow().close()
        adapter.sendOnlineData()
        updateNoctaliaOnlineData(data.uin, data.nick)
        await updateTrayIcon(true)
        await updateAppMenu()
    })
    socket.on('setShutUp', ui.setShutUp)
    socket.on('message', ui.message)
    socket.on('messageError', ui.messageError)
    socket.on('messageSuccess', ui.messageSuccess)
    socket.on('addMessageText', ui.addMessageText)
    socket.on('notifyMessage', ui.notify)
    socket.on('setAllRooms', (serverRooms: Room[] = []) => {
        rooms = serverRooms.slice()
        ui.setAllRooms(rooms)
        updateNoctaliaRooms(rooms)
        queueLocalStorageWrite((storage) => storage.syncBridgeSnapshot({ rooms: serverRooms }))
    })
    socket.on('setAllChatGroups', (serverChatGroups: ChatGroup[] = []) => {
        chatGroups = serverChatGroups.map((group) => ({ ...group }))
        ui.setAllChatGroups(chatGroups)
        queueLocalStorageWrite((storage) => storage.syncBridgeSnapshot({ chatGroups: serverChatGroups }))
    })
    socket.on('closeLoading', ui.closeLoading)
    socket.on('notifyError', ui.notifyError)
    socket.on(
        'renewMessage',
        ({ roomId, messageId, message }: { roomId: number; messageId: string; message: Partial<Message> }) => {
            ui.renewMessage(roomId, messageId, message)
            queueLocalStorageWrite((storage) => persistLocalMessageUpdate(storage, roomId, messageId, message))
        },
    )
    socket.on('renewMessageURL', ({ messageId, URL }: { messageId: string | number; URL: string }) => {
        ui.renewMessageURL(messageId, URL)
    })
    socket.on('syncRead', clearCachedRoomUnread)
    socket.on('setMessages', ({ roomId, messages }: { roomId: number; messages: Message[] }) => {
        if (roomId === ui.getSelectedRoomId()) ui.setMessages(messages)
        queueLocalStorageWrite((storage) => persistLocalMessages(storage, roomId, messages))
    })
    let notif: ElectronNotification
    let isSteamVrRunning = false
    setInterval(async () => {
        const processes = await si.processes()
        isSteamVrRunning = processes.list.some((e) => e.name.toLowerCase() === 'vrserver.exe')
    }, 60 * 1000)
    socket.on(
        'notify',
        async (data: {
            priority: 1 | 2 | 3 | 4 | 5
            notifyMode?: RoomNotifyMode
            roomId: number
            at: string | boolean
            data: { title: string; body: string; hasReply: boolean; replyPlaceholder: string }
            isSelfMsg: boolean
            image?: string
        }) => {
            const cfg = getConfig()
            const mode = getEffectiveNotificationMode(cfg.notificationMode, remoteSupportsNotifyMode)
            if (
                !isAppLocked() &&
                (!getMainWindow().isFocused() ||
                    !getMainWindow().isVisible() ||
                    data.roomId !== ui.getSelectedRoomId() ||
                    isSteamVrRunning) &&
                shouldNotifyIncoming(
                    { roomId: data.roomId, priority: data.priority, notifyMode: data.notifyMode, at: data.at },
                    { mode, globalPriority: cfg.priority, disableAtAll: cfg.disableAtAll },
                ) &&
                !data.isSelfMsg &&
                !cfg.disableNotification
            ) {
                if (data.data.body === '[窗口抖动]') {
                    tryToShowAllWindows()
                    ui.chroom(data.roomId)
                }
                // notification
                const notifRoomName =
                    data.roomId < 0 && getConfig().removeGroupNameEmotes
                        ? removeGroupNameEmotes(data.data.title)
                        : data.data.title
                if (getConfig().usePanguJsRecv) {
                    const index = data.data.body.indexOf(': ')
                    if (index == -1) {
                        data.data.body = spacingNotification(data.data.body)
                    } else {
                        const username = data.data.body.slice(0, index)
                        const content = data.data.body.slice(index + 2)
                        data.data.body = username + ': ' + spacingNotification(content)
                    }
                }
                if (process.platform === 'darwin') {
                    if (!ElectronNotification.isSupported()) return
                    if (notif) {
                        notif.close()
                    }
                    notif = new ElectronNotification({
                        title: notifRoomName,
                        body: data.data.body,
                        hasReply: data.data.hasReply,
                        replyPlaceholder: data.data.replyPlaceholder,
                        icon: await avatarCache(getAvatarUrl(data.roomId, true)),
                        actions: [
                            {
                                text: '标为已读',
                                type: 'button',
                            },
                        ],
                    })
                    notif.on('click', () => {
                        notif.close()
                        tryToShowAllWindows()
                        ui.chroom(data.roomId)
                    })
                    notif.on('action', () => adapter.clearRoomUnread(data.roomId))
                    notif.on('reply', (e, r) => {
                        adapter.clearRoomUnread(data.roomId)
                        adapter.sendMessage({
                            content: r,
                            roomId: data.roomId,
                            at: [],
                        })
                    })
                    notif.show()
                } else if (process.platform === 'win32') {
                    if (!ElectronNotification.isSupported()) return
                    if (notif) {
                        notif.close()
                    }
                    const { showWinToast } = await import('../utils/winToast')
                    notif = showWinToast({
                        title: notifRoomName,
                        body: data.data.body,
                        icon: await avatarCache(getAvatarUrl(data.roomId, true)),
                        image: data.image ? await avatarCache(data.image) : undefined,
                        roomId: data.roomId,
                        hasReply: data.data.hasReply,
                        replyPlaceholder: data.data.replyPlaceholder,
                    })
                } else {
                    const actions = {
                        default: '',
                        read: '标为已读',
                    }
                    if (await isInlineReplySupported()) actions['inline-reply'] = '回复...'

                    const notifParams = {
                        ...data.data,
                        summary: notifRoomName,
                        appName: 'Icalingua++',
                        category: 'im.received',
                        'desktop-entry': 'icalingua',
                        urgency: 1,
                        timeout: 5000,
                        icon: await avatarCache(getAvatarUrl(data.roomId, true)),
                        'x-kde-reply-placeholder-text': '发送到 ' + notifRoomName,
                        'x-kde-reply-submit-button-text': '发送',
                        actions,
                    }
                    if (data.image) notifParams['x-kde-urls'] = await avatarCache(data.image)
                    const notif = new Notification(notifParams)
                    notif.on('action', (action: string) => {
                        switch (action) {
                            case 'default':
                                tryToShowAllWindows()
                                ui.chroom(data.roomId)
                                break
                            case 'read':
                                adapter.clearRoomUnread(data.roomId)
                                break
                        }
                    })
                    notif.on('reply', (r: string) => {
                        adapter.clearRoomUnread(data.roomId)
                        adapter.sendMessage({
                            content: r,
                            roomId: data.roomId,
                            at: [],
                        })
                    })
                    notif.push()
                }
            }
        },
    )
    socket.on('requestSetup', async (data: LoginForm) => {
        console.log('bridge 未登录')
        const previousOnlineData = cachedOnlineData
        account = data
        const disabledFeatures = await adapter.getDisabledFeatures()
        if (cachedOnlineData === previousOnlineData) showLoginWindow(true, disabledFeatures.includes('IdLogin'))
    })
    socket.on('fatal', async (message: string) => {
        socket.off('connect_error')
        await dialog.showMessageBox(getMainWindow(), {
            title: '服务端错误',
            message,
            type: 'error',
        })
        app.quit()
    })
    socket.on('login-verify', async (data: LoginAuthEventData) => {
        console.log(data)
        const veriWin = newIcalinguaWindow({
            height: 500,
            width: 500,
            webPreferences: {
                nodeIntegration: false,
                contextIsolation: false,
            },
        })
        veriWin.on('close', () => {
            socket.emit('login-verify-reLogin')
        })
        const inject = `window.__INITIAL_STATE__.deviceInfo = ${JSON.stringify(data.device)};`
        veriWin.webContents.on('did-finish-load', function () {
            veriWin.webContents.executeJavaScript(inject)
        })
        veriWin.loadURL(data.url)
    })
    socket.on('login-qrcodeLogin', (url: string) => {
        sendToLoginWindow('qrcodeLogin', url)
    })
    socket.on('login-smsCodeVerify', (data: DeviceEventData) => {
        showLoginWindow(true)
        sendToLoginWindow('smsCodeVerify', JSON.stringify(data))
    })
    socket.on('login-error', (message: string) => {
        showLoginWindow(true)
        sendToLoginWindow('error', message)
    })
    socket.on('login-slider', (url: string) => {
        openSliderCaptcha(url, (ticket) => socket.emit('login-slider-ticket', ticket)).catch((error) =>
            errorHandler(error, true),
        )
    })
}

type BridgeUploadResponse = {
    allSuccess: boolean
    uploaded: number[]
}

let uploadProgressSeq = 0

const uploadFileToBridge = async (
    filePath: string,
    fileName = path.basename(filePath),
    onProgress?: (value: number) => void,
) => {
    const fileSize = fs.statSync(filePath).size
    const fileHash = await new Promise<string>((resolve, reject) => {
        const hash = crypto.createHash('sha256')
        const stream = fs.createReadStream(filePath)
        stream.on('data', (chunk) => hash.update(chunk))
        stream.on('end', () => resolve(hash.digest('hex')))
        stream.on('error', reject)
    })
    const chunkSize = 512 * 1024
    const totalChunks = Math.ceil(fileSize / chunkSize)
    const readChunk = (offset: number, length: number): Promise<Buffer> => {
        return new Promise((resolve, reject) => {
            const buffer = Buffer.alloc(length)
            fs.open(filePath, 'r', (err, fd) => {
                if (err) return reject(err)
                fs.read(fd, buffer, 0, length, offset, (err) => {
                    fs.close(fd, () => {})
                    if (err) return reject(err)
                    resolve(buffer)
                })
            })
        })
    }
    const requestUpload = (): Promise<BridgeUploadResponse> => {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('requestUpload 响应超时')), 30000)
            socket.emit('requestUpload', fileName, fileHash, fileSize, (result: BridgeUploadResponse) => {
                clearTimeout(timer)
                resolve(result)
            })
        })
    }
    const uploadChunk = (offset: number, chunk: Buffer, chunkHash: string): Promise<boolean> => {
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('uploadFile 响应超时')), 60000)
            socket.emit('uploadFile', fileHash, offset, chunk, chunkHash, (result: boolean) => {
                clearTimeout(timer)
                resolve(result)
            })
        })
    }
    const response = await requestUpload()
    if (!response.allSuccess) {
        const uploadedOffsets = response.uploaded || []
        let uploadedChunks = uploadedOffsets.length
        if (totalChunks) onProgress?.((uploadedChunks / totalChunks) * 100)
        for (let i = 0; i < totalChunks; i++) {
            if (uploadedOffsets.includes(i * chunkSize)) continue
            const offset = i * chunkSize
            const length = Math.min(chunkSize, fileSize - offset)
            const chunk = await readChunk(offset, length)
            const chunkHash = crypto.createHash('sha256').update(chunk).digest('hex')
            let success = false
            let retry = 0
            while (!success && retry < 3) {
                success = await uploadChunk(offset, chunk, chunkHash)
                retry++
            }
            if (!success) throw new Error('文件上传 bridge 失败')
            uploadedChunks++
            onProgress?.(totalChunks ? (uploadedChunks / totalChunks) * 100 : 100)
        }
    }
    onProgress?.(100)
    return fileHash
}

export const uploadGroupFileToBridge = async (
    groupId: number,
    filePath: string,
    pid: string,
    fileName: string,
    onProgress?: (value: number) => void,
) => {
    const fileHash = await uploadFileToBridge(filePath, fileName, onProgress)
    return await new Promise<{ ok: boolean; error?: string }>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('群文件上传响应超时')), 10 * 60 * 1000)
        socket.emit('uploadGroupFile', fileHash, groupId, pid, fileName, (result: { ok: boolean; error?: string }) => {
            clearTimeout(timer)
            if (!result?.ok) {
                reject(new Error(result?.error || '群文件上传失败'))
                return
            }
            resolve(result)
        })
    })
}

const adapter: Adapter = {
    getUserProfile: (uin) => socket.timeout(30000).emitWithAck('getUserProfile', uin),
    getSelfProfile: () => socket.timeout(30000).emitWithAck('getSelfProfile'),
    setSelfNickname: (nickname) => socket.timeout(30000).emitWithAck('setSelfNickname', nickname),
    setSelfSignature: (signature) => socket.timeout(30000).emitWithAck('setSelfSignature', signature),
    async setSelfAvatar(file) {
        if (typeof file === 'string' && !file.startsWith('base64://')) {
            const filePath = file.startsWith('file://') ? fileURLToPath(file) : file
            if ((await fs.promises.stat(filePath)).size > 10 * 1024 * 1024)
                throw new Error('头像文件过大（最大支持 10MB）')
            const fileHash = await uploadFileToBridge(filePath, 'avatar')
            return socket.timeout(30000).emitWithAck('setSelfAvatar', fileHash)
        }
        const bytes = Buffer.isBuffer(file) ? file : Buffer.from(file.slice(9), 'base64')
        if (bytes.length > 10 * 1024 * 1024) throw new Error('头像文件过大（最大支持 10MB）')
        const tempDir = await fs.promises.mkdtemp(path.join(app.getPath('temp'), 'icalingua-avatar-'))
        const filePath = path.join(tempDir, 'avatar')
        try {
            await fs.promises.writeFile(filePath, bytes)
            const fileHash = await uploadFileToBridge(filePath, 'avatar')
            return await socket.timeout(30000).emitWithAck('setSelfAvatar', fileHash)
        } finally {
            await fs.promises.rm(filePath, { force: true })
            await fs.promises.rmdir(tempDir)
        }
    },
    setGroupCard: (group, member, card) => socket.timeout(30000).emitWithAck('setGroupCard', group, member, card),
    setGroupAdmin: (group, member, enable) => socket.timeout(30000).emitWithAck('setGroupAdmin', group, member, enable),
    setGroupSpecialTitle: (group, member, title, duration = -1) =>
        socket.timeout(30000).emitWithAck('setGroupSpecialTitle', group, member, title, duration),
    setGroupName: (group, name) => socket.timeout(30000).emitWithAck('setGroupName', group, name),
    setGroupEssence: (group, messageId, isSet, seq, random) =>
        socket.timeout(30000).emitWithAck('setGroupEssence', group, messageId, isSet, seq, random),
    getGroupEssenceMessages: (group, pageIndex = 0, pageSize = 20) =>
        socket.timeout(30000).emitWithAck('getGroupEssenceMessages', group, pageIndex, pageSize),
    getGroupHonorInfo: (group, type = 'all') => socket.timeout(30000).emitWithAck('getGroupHonorInfo', group, type),
    isMessageSearchIndexReady: () =>
        (loggedIn && remoteMessageSearchIndexReady) || localStorage?.isMessageSearchIndexReady?.() === true,
    validateMessageSearchIndex: () => {
        if (loggedIn && remoteMessageSearchIndexReady) {
            remoteMessageSearchIndexReady = false
            return new Promise<void>((resolve, reject) => {
                socket.emit('validateMessageSearchIndex', (result?: { ok?: boolean; error?: string }) => {
                    if (result?.ok === false) {
                        reject(new Error(result.error || '消息搜索索引校验失败'))
                        return
                    }
                    resolve()
                })
            })
        }
        return localStorage?.validateMessageSearchIndex?.() || Promise.resolve()
    },
    migrateLegacyAtMessages: () => {
        if (loggedIn && remoteMessageSearchIndexReady) {
            remoteMessageSearchIndexReady = false
            return new Promise<void>((resolve, reject) => {
                socket.emit('migrateLegacyAtMessages', (result?: { ok?: boolean; error?: string }) => {
                    if (result?.ok === false) {
                        reject(new Error(result.error || '旧版 @ 消息迁移失败'))
                        return
                    }
                    resolve()
                })
            })
        }
        return localStorage?.migrateLegacyAtMessages?.() || Promise.resolve()
    },
    async getMsgNewURL(id: string): Promise<string> {
        if (!socket?.connected) return 'error'
        return socket
            .timeout(5000)
            .emitWithAck('getMsgNewURL', id)
            .catch(() => 'error')
    },
    getNTPicURLbyFileid(fileId: string, appid: string): Promise<string> {
        return new Promise((resolve) => socket.emit('getNTPicURLbyFileid', fileId, appid, resolve))
    },
    getFriend(uin: number): Promise<FriendInfo> {
        return new Promise((resolve) => {
            socket.emit('getFriend', uin, resolve)
        })
    },
    getGroup(gin: number): Promise<GroupInfo> {
        return new Promise((resolve) => {
            socket.emit('getGroup', gin, resolve)
        })
    },
    requestGfsToken(gin: number): Promise<string> {
        return new Promise((resolve) => socket.emit('requestGfsToken', gin, resolve))
    },
    async getUnreadRooms(): Promise<Room[]> {
        const cfg = getConfig()
        const mode = getEffectiveNotificationMode(cfg.notificationMode, remoteSupportsNotifyMode)
        return rooms.filter((room) =>
            shouldIncludeUnreadRoom(room, {
                mode,
                globalPriority: cfg.priority,
                countAtAll: !cfg.disableAtAll,
                includeAtInPriority: false,
            }),
        )
    },
    setGroupKick(gin: number, uin: number): any {
        socket.emit('setGroupKick', gin, uin)
    },
    setGroupLeave(gin: number): any {
        socket.emit('setGroupLeave', gin)
    },
    setGroupBan(gin: number, uin: number, duration?: number): any {
        socket.emit('setGroupBan', gin, uin, duration)
    },
    setGroupAnonymousBan(gin: number, flag: string, duration?: number): any {
        socket.emit('setGroupAnonymousBan', gin, flag, duration)
    },
    setGroupRemark(gin: number, remark: string): any {
        socket.emit('setGroupRemark', gin, remark)
    },
    setFriendRemark(uin: number, remark: string): any {
        socket.emit('setFriendRemark', uin, remark)
    },
    makeForward(fakes: FakeMessage | Iterable<FakeMessage>, dm?: boolean, origin?: number, target?: number): any {
        socket.emit('makeForward', fakes, dm, origin, target)
    },
    reportRead(messageId: string): any {
        socket.emit('reportRead', messageId)
    },
    getGroupMembers(group: number): Promise<MemberInfo[]> {
        return new Promise((resolve) => socket.emit('getGroupMembers', group, resolve))
    },
    setGroupNick(group: number, nick: string): any {
        socket.emit('setGroupNick', group, nick)
    },
    getGroupMemberInfo(group: number, member: number, noCache = true): Promise<MemberInfo> {
        return new Promise((resolve) => socket.emit('getGroupMemberInfo', group, member, noCache, resolve))
    },
    _getGroupMemberInfo(group: number, member: number, noCache = true): Promise<MemberInfo> {
        return new Promise((resolve) => socket.emit('getGroupMemberInfo', group, member, noCache, resolve))
    },
    async sendOnlineData() {
        if (!cachedOnlineData) return
        let sysInfo = getBuildInfo()
        const updateInfo = getCachedUpdate()
        if (updateInfo && updateInfo.hasUpdate) {
            if (sysInfo) sysInfo += '\n\n'
            sysInfo += '新版本可用: ' + updateInfo.latestVersion
        }
        if (formatDate('MM-dd') === '11-20') {
            if (sysInfo) sysInfo += '\n\n'
            sysInfo += '11月20日是跨性别纪念日，纪念那些因暴力而不幸逝世的跨性别者们\n愿你也能被他人温柔以待'
        }
        if (sysInfo) sysInfo += '\n\n'
        sysInfo += cachedOnlineData.serverInfo
        cachedOnlineData.sysInfo = sysInfo
        const processes = await si.processes()
        ui.sendOnlineData({
            ...cachedOnlineData,
            isSteamVrRunning: processes.list.some((e) => e.name.toLowerCase() === 'vrserver.exe'),
        })
        ui.setAllRooms(rooms)
        ui.setAllChatGroups(chatGroups)
        if (!updateInfo) {
            checkUpdate().then(adapter.sendOnlineData)
        }
    },
    getIgnoredChats(): Promise<IgnoreChatInfo[]> {
        return new Promise((resolve) =>
            socket.emit('getIgnoredChats', (ignoredChats: IgnoreChatInfo[]) => {
                queueLocalStorageWrite(async (storage) => {
                    const localIgnoredChatIds = new Set((await storage.getIgnoredChats()).map(({ id }) => id))
                    await Promise.all(
                        ignoredChats
                            .filter(({ id }) => !localIgnoredChatIds.has(id))
                            .map((ignoredChat) => storage.addIgnoredChat(ignoredChat)),
                    )
                })
                resolve(ignoredChats)
            }),
        )
    },
    getFriendsFallback(): Promise<SearchableFriend[]> {
        return new Promise((resolve) => socket.emit('getFriendsFallback', resolve))
    },
    removeIgnoredChat(roomId: number): any {
        socket.emit('removeIgnoredChat', roomId)
        queueLocalStorageWrite((storage) => storage.removeIgnoredChat(roomId))
    },
    getCookies(domain: CookiesDomain): Promise<string> {
        return new Promise((resolve, reject) => {
            socket.emit('getCookies', domain, resolve)
        })
    },
    addRoom(room: Room) {
        rememberRoom(room)
        ui.updateRoom(room)
        socket.emit('addRoom', room)
        queueLocalStorageWrite((storage) => storage.syncBridgeSnapshot({ rooms: [room] }))
    },
    addChatGroup(chatGroup: ChatGroup) {
        chatGroups.unshift(chatGroup)
        socket.emit('addChatGroup', chatGroup)
        queueLocalStorageWrite((storage) => upsertLocalChatGroup(storage, chatGroup))
    },
    clearCurrentRoomUnread() {
        if (!ui.getSelectedRoomId()) return
        adapter.clearRoomUnread(ui.getSelectedRoomId())
    },
    clearRoomUnread(roomId: number) {
        if (!socket) return
        if (clearCachedRoomUnread(roomId)) socket.emit('updateRoom', roomId, readRoomState)
    },
    markRoomUnread(roomId: number) {
        if (!socket) return
        const room = rooms.find((e) => e.roomId === roomId)
        if (!room) return
        const unread = { ...readRoomState, unreadCount: Math.max(room.unreadCount || 0, 1) }
        adapter.updateRoom(roomId, unread)
    },
    markMessageUnread(roomId: number, messageId: string) {
        if (!socket) return
        socket.emit('markMessageUnread', roomId, messageId, (unreadCount: number) => {
            const count = Math.max(0, Math.trunc(Number(unreadCount) || 0))
            if (!count) return
            const room = rooms.find((e) => e.roomId === roomId)
            if (!room || (room.unreadCount === count && !room.at && !room.atMessageId)) return
            const unread = { ...readRoomState, unreadCount: count }
            const updated = { ...room, ...unread }
            rememberRoom(updated)
            ui.updateRoom(updated)
            queueLocalStorageWrite((storage) => storage.updateRoom(roomId, unread))
        })
    },
    async createBot(form: LoginForm) {
        if (account) {
            //是登录远端
            socket.emit('login', form)
        } else {
            //是初始化程序
            socket = io(getConfig().server, {
                transports: ['websocket'],
            })
            let versionPromptActive = false
            let authFailedDuringVersionPrompt = false
            let retryAuthAfterVersionPrompt = false
            let acceptedProtocolVersion: string | undefined
            let currentAuthChallenge = ''
            let authStopped = false

            const reconnectForAuth = () => {
                if (authStopped) return
                authFailedDuringVersionPrompt = false
                retryAuthAfterVersionPrompt = false
                currentAuthChallenge = ''
                if (socket.connected) socket.disconnect()
                socket.connect()
            }

            socket.once('connect_error', async (e) => {
                errorHandler(e, true)
                await dialog.showMessageBox(getMainWindow(), {
                    title: '错误',
                    message: e && e.message ? e.message : '连接失败',
                    type: 'error',
                })
                app.quit()
            })
            socket.on('requireAuth', async (salt: string, version: BridgeVersionInfo) => {
                currentAuthChallenge = salt
                versionInfo = version

                if (
                    version.protocolVersion !== EXCEPTED_PROTOCOL_VERSION &&
                    !getConfig().disableBridgeVersionCheck &&
                    acceptedProtocolVersion !== version.protocolVersion
                ) {
                    versionPromptActive = true
                    const action = await dialog.showMessageBox(getMainWindow(), {
                        title: '提示',
                        message: `当前版本的 Icalingua++ 要求 Bridge 的协议版本为 ${EXCEPTED_PROTOCOL_VERSION}，而服务器的协议版本为 ${version.protocolVersion}`,
                        buttons: ['继续', '退出'],
                        defaultId: 1,
                    })
                    versionPromptActive = false
                    if (action.response === 1) {
                        authStopped = true
                        currentAuthChallenge = ''
                        socket.disconnect()
                        app.quit()
                        return
                    }
                    acceptedProtocolVersion = version.protocolVersion
                    retryAuthAfterVersionPrompt = true
                }

                if (authStopped || authFailedDuringVersionPrompt || !socket.connected) {
                    if (authFailedDuringVersionPrompt || !socket.connected) reconnectForAuth()
                    return
                }

                const signature = await sign(salt, getConfig().privateKey)
                if (authStopped || currentAuthChallenge !== salt || !socket.connected) {
                    if (!authStopped && currentAuthChallenge !== salt) return
                    if (!authStopped) reconnectForAuth()
                    return
                }
                socket.emit('auth', signature, 'main', true)
                console.log('已向服务端提交身份验证')
            })
            socket.on(
                'authSucceed',
                (capabilities?: {
                    searchCursor?: boolean
                    historyCursor?: boolean
                    stickerSync?: boolean
                    notifyMode?: boolean
                    syncNotificationSettings?: boolean
                }) => {
                    remoteSupportsSearchCursor = capabilities?.searchCursor === true
                    remoteSupportsHistoryCursor = capabilities?.historyCursor === true
                    remoteSupportsStickerSync = capabilities?.stickerSync === true
                    remoteSupportsNotifyMode = capabilities?.notifyMode === true
                    remoteSupportsNotificationSync = capabilities?.syncNotificationSettings === true
                    syncStickerControllerConfig()
                    ui.updateNotificationCapabilities({
                        supportsNotifyMode: remoteSupportsNotifyMode,
                        supportsNotificationSync: remoteSupportsNotificationSync,
                    })
                    void updateAppMenu()
                    void updateTrayMenu()
                    void updateTrayIcon()
                },
            )
            socket.once('authSucceed', () => {
                retryAuthAfterVersionPrompt = false
                authFailedDuringVersionPrompt = false
                attachSocketEvents()
            })
            socket.on('authFailed', async () => {
                if (versionPromptActive || retryAuthAfterVersionPrompt) {
                    authFailedDuringVersionPrompt = true
                    if (!versionPromptActive) reconnectForAuth()
                    return
                }
                await dialog.showMessageBox(getMainWindow(), {
                    title: '错误',
                    message: '认证失败',
                    type: 'error',
                })
                app.quit()
            })
            socket.on('disconnect', () => {
                remoteSupportsSearchCursor = false
                remoteSupportsHistoryCursor = false
                remoteSupportsStickerSync = false
                remoteSupportsNotifyMode = false
                remoteSupportsNotificationSync = false
                syncStickerControllerConfig()
                ui.updateNotificationCapabilities({
                    supportsNotifyMode: false,
                    supportsNotificationSync: false,
                })
                void updateAppMenu()
                void updateTrayMenu()
                void updateTrayIcon()
                if (versionPromptActive) authFailedDuringVersionPrompt = true
            })
        }
    },
    randomDevice(username: number) {
        socket.emit('randomDevice', username)
    },
    submitSmsCode(smsCode: string) {
        socket.emit('submitSmsCode', smsCode)
    },
    deleteMessage(roomId: number, messageId: string) {
        socket.emit('deleteMessage', roomId, messageId)
        queueLocalStorageWrite((storage) =>
            storage.updateMessage(roomId, messageId, {
                deleted: true,
                reveal: false,
            }),
        )
    },
    async removeMessages(
        roomId: number,
        messageIds: (string | number)[],
    ): Promise<{ ok: boolean; removedIds?: string[]; error?: string }> {
        const normalizedIds = Array.from(
            new Set(
                (Array.isArray(messageIds) ? messageIds : [])
                    .filter((id) => id !== undefined && id !== null && String(id) !== '')
                    .map((id) => String(id)),
            ),
        )
        if (!normalizedIds.length) return { ok: false, error: '未指定要删除的消息' }
        if (!socket?.connected) return { ok: false, error: 'Bridge 未连接' }
        try {
            const res: { ok: boolean; removedIds?: string[]; error?: string } = await socket
                .timeout(10000)
                .emitWithAck('removeMessages', { roomId, messageIds: normalizedIds })
            if (res?.ok) {
                const syncIds = Array.from(new Set([...normalizedIds, ...(res.removedIds || [])]))
                ui.removeMessages(roomId, syncIds)
                queueLocalStorageWrite((storage) => storage.removeMessages(roomId, syncIds))
            }
            return res || { ok: false, error: 'Bridge 未返回删除结果' }
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
    },
    hideMessage(roomId: number, messageId: string) {
        ui.hideMessage(messageId, roomId)
        socket.emit('hideMessage', roomId, messageId)
        queueLocalStorageWrite((storage) =>
            storage.updateMessage(roomId, messageId, {
                hide: true,
                reveal: false,
            }),
        )
    },
    fetchHistory(messageId: string, roomId?: number) {
        if (!roomId) roomId = ui.getSelectedRoomId()
        socket.emit('fetchHistory', messageId, roomId, currentLoadedMessagesCount)
    },
    stopFetchingHistory() {
        socket.emit('stopFetchingHistory')
    },
    fetch7DaysHistory() {
        socket.emit('fetch7DaysHistory')
    },
    fetchMessages(roomId: number, options: MessagePageOptions): Promise<Message[]> {
        const initialPage = !options?.before && !options?.after
        if (initialPage) clearCachedRoomUnread(roomId)
        return new Promise((resolve, reject) => {
            socket.emit('fetchMessages', roomId, options || {}, (messages: Message[]) => {
                if (initialPage) currentLoadedMessagesCount = messages.length
                else if (options?.before) currentLoadedMessagesCount += messages.length
                queueLocalStorageWrite((storage) => persistLocalMessages(storage, roomId, messages))
                resolve(messages)
            })
        })
    },
    fetchImageMessages(roomId: number, pagination: MessagePagination, endTime?: number): Promise<Message[]> {
        return new Promise((resolve, reject) => {
            const page = typeof pagination === 'number' || remoteSupportsHistoryCursor ? pagination : pagination.offset
            socket.emit('fetchImageMessages', roomId, page, endTime, (messages: Message[]) => {
                queueLocalStorageWrite((storage) => persistLocalMessages(storage, roomId, messages))
                resolve(messages)
            })
        })
    },
    fetchMessagesAround(roomId: number, messageId: string, before: number, after: number): Promise<Message[]> {
        return new Promise((resolve, reject) => {
            socket.emit('fetchMessagesAround', roomId, messageId, before, after, (messages: Message[]) => {
                queueLocalStorageWrite((storage) => persistLocalMessages(storage, roomId, messages))
                resolve(messages)
            })
        })
    },
    resolveUnreadTargetMessageId(roomId: number, unreadCount: number): Promise<string | null> {
        return new Promise((resolve) => {
            socket.emit('resolveUnreadTargetMessageId', roomId, unreadCount, resolve)
        })
    },
    fetchMessagesBySender(
        roomId: number,
        senderId: number,
        pagination: MessagePagination,
        snapshotTime?: number,
    ): Promise<Message[]> {
        return new Promise((resolve, reject) => {
            let settled = false
            const timer = setTimeout(() => {
                settled = true
                reject(new Error('fetchMessagesBySender 响应超时'))
            }, FETCH_MESSAGES_BY_SENDER_TIMEOUT)
            const page = typeof pagination === 'number' || remoteSupportsHistoryCursor ? pagination : pagination.offset
            socket.emit('fetchMessagesBySender', roomId, senderId, page, snapshotTime, (messages: Message[]) => {
                if (settled) return
                settled = true
                clearTimeout(timer)
                queueLocalStorageWrite((storage) => persistLocalMessages(storage, roomId, messages))
                resolve(messages)
            })
        })
    },
    searchMessages(
        roomId: number,
        keyword: string,
        pagination: MessageSearchPagination,
        senderId?: number,
        startTime?: number,
        endTime?: number,
    ): Promise<Message[]> {
        return new Promise((resolve, reject) => {
            const handleMessages = (messages: Message[]) => {
                queueLocalStorageWrite((storage) => persistLocalMessages(storage, roomId, messages))
                resolve(messages)
            }
            const page = typeof pagination === 'number' || remoteSupportsSearchCursor ? pagination : pagination.offset
            socket.emit('searchMessages', roomId, keyword, page, senderId, startTime, endTime, handleMessages)
        })
    },
    async getFirstUnreadRoom(): Promise<Room> {
        const unread = await adapter.getUnreadRooms()
        return unread.reduce<Room>((latest, room) => (!latest || room.utime > latest.utime ? room : latest), null)
    },
    getForwardMsg(resId: string, fileName?: string) {
        return new Promise((resolve, reject) => {
            socket.emit('getForwardMsg', resId, fileName, resolve)
        })
    },
    getGroups() {
        return new Promise((resolve, reject) => {
            socket.emit('getGroups', resolve)
        })
    },
    getGroupFileMeta(gin: number, fid: string): Promise<FileElem['data']> {
        return new Promise((resolve, reject) => {
            socket.emit('getGroupFileMeta', gin, fid, resolve)
        })
    },
    async getRoom(roomId: number): Promise<Room> {
        return rooms.find((e) => e.roomId === roomId)
    },
    getSelectedRoom(): Promise<Room> {
        return adapter.getRoom(ui.getSelectedRoomId())
    },
    getBkn: () => bkn,
    getUin: () => uin,
    getNickname: () => nickname,
    getAccount: () => account,
    async getUnreadCount(): Promise<number> {
        return (await adapter.getUnreadRooms()).length
    },
    ignoreChat(data: IgnoreChatInfo) {
        socket.emit('ignoreChat', data)
        queueLocalStorageWrite(async (storage) => {
            if (!(await storage.isChatIgnored(data.id))) await storage.addIgnoredChat(data)
            await storage.removeRoom(data.id)
        })
    },
    logOut() {
        stickerSyncController?.stop()
        socket?.disconnect()
        return closeLocalStorage()
    },
    pinRoom(roomId: number, pin: boolean) {
        socket.emit('pinRoom', roomId, pin)
        queueLocalStorageWrite((storage) => storage.updateRoom(roomId, { index: pin ? 1 : 0 }))
    },
    reLogin(): void {
        if (socket.disconnected) socket.connect()
        else socket.emit('reLogin')
    },
    removeChat(roomId: number) {
        socket.emit('removeChat', roomId)
        queueLocalStorageWrite((storage) => storage.removeRoom(roomId))
        ui.chroom(0)
    },
    removeChatGroup(name: string) {
        socket.emit('removeChatGroup', name)
        queueLocalStorageWrite((storage) => storage.removeChatGroup(name))
    },
    revealMessage(roomId: number, messageId: string | number) {
        ui.revealMessage(messageId, roomId)
        socket.emit('revealMessage', roomId, messageId)
        queueLocalStorageWrite((storage) =>
            storage.updateMessage(roomId, messageId, {
                hide: false,
                reveal: true,
            }),
        )
    },
    renewMessage(roomId: number, messageId: string, message: Message) {
        socket.emit('renewMessage', roomId, messageId, message)
    },
    renewMessageURL(roomId: number, messageId: string | number, URL: string) {
        socket.emit('renewMessageURL', roomId, messageId, URL)
    },
    canSearchEmoticons: () => cachedOnlineData?.canSearchEmoticons === true,
    async searchEmoticons(keyword: string, cursor = ''): Promise<StickerSearchPage> {
        if (!socket?.connected) throw new Error('Bridge 未连接')
        const page: StickerSearchPage | { error: string } = await socket
            .timeout(10000)
            .emitWithAck('searchEmoticons', keyword, cursor)
        if (!page) throw new Error('Bridge 返回了无效的表情搜索结果')
        if ('error' in page) throw new Error(page.error)
        return page
    },
    canSetMessageReaction: () => cachedOnlineData?.canSetMessageReaction === true,
    async setMessageReaction(request: MessageReactionRequest) {
        if (!socket?.connected) throw new Error('Bridge 未连接')
        const error: string | null = await socket.timeout(10000).emitWithAck('setMessageReaction', request)
        if (error) throw new Error(error)
    },
    sendGroupPoke(gin: number, uin: number) {
        socket.emit('sendGroupPoke', gin, uin)
    },
    sendGroupSign(gin: number) {
        socket.emit('sendGroupSign', gin)
    },
    sendButtonCallback(groupId: number, msgSeq: number, appid: number, id: string, data: string): any {
        socket.emit('sendButtonCallback', groupId, msgSeq, appid, id, data)
    },
    async sendMessage(data: SendMessageParams) {
        if (!data.roomId && !data.room) data.roomId = ui.getSelectedRoomId()
        // 将本地路径转为 base64
        if (data.media && data.media.length) {
            for (const img of data.media) {
                // 收到的语音使用协议资源 fid 直接 +1，不要尝试读取本地解码缓存文件。
                if (img.type?.startsWith('audio/') && img.fid) continue
                if (img.url && !img.b64 && !/^https?:\/\//.test(img.url)) {
                    const fileContent = fs.readFileSync(img.url)
                    const type = await fileTypeFromBuffer(fileContent)
                    img.b64 = 'data:' + type.mime + ';base64,' + fileContent.toString('base64')
                    img.url = null
                }
            }
        }
        if (data.file && data.file.type.startsWith('audio/')) {
            socket.emit('requestToken', (token: string) =>
                axios
                    .post(getConfig().server + `/api/${token}/sendMessage`, data, {
                        proxy: false,
                    })
                    .catch((e) => {
                        errorHandler(e, true)
                        if (e.response.status === 413) {
                            ui.messageError('语音过大，无法发送')
                        } else {
                            ui.messageError('语音上传失败，请检查日志')
                        }
                    }),
            )
            return
        }
        if (data.media && data.media.some((i) => i.b64)) {
            socket.emit('requestToken', (token: string) =>
                axios
                    .post(getConfig().server + `/api/${token}/sendMessage`, data, {
                        proxy: false,
                    })
                    .catch((e) => {
                        errorHandler(e, true)
                        if (e.response.status === 413) {
                            ui.messageError('图片过大，无法发送')
                        } else {
                            ui.messageError('图片上传失败，请检查日志')
                        }
                    }),
            )
            return
        } else if (data.file) {
            const fileName = data.file.path.split('\\').pop().split('/').pop()
            const progress = ui.notifyProgress(
                `uploadFile-${++uploadProgressSeq}-${data.file.path}`,
                '正在上传到 bridge: ' + fileName,
            )
            try {
                data.file.path = await uploadFileToBridge(data.file.path, fileName, (value) => progress.value(value))
            } catch (e) {
                ui.messageError('文件上传 bridge 失败')
                console.error('文件上传 bridge 失败')
                errorHandler(e, true)
                return
            } finally {
                progress.close()
            }
        } else {
        }
        console.log(data.file)
        socket.emit('sendMessage', data)
    },
    setOnlineStatus(status: number) {
        socket.emit('setOnlineStatus', status)
    },
    setRoomAutoDownload(roomId: number, autoDownload: boolean) {
        socket.emit('setRoomAutoDownload', roomId, autoDownload)
        queueLocalStorageWrite((storage) => storage.updateRoom(roomId, { autoDownload }))
    },
    setRoomAutoDownloadPath(roomId: number, downloadPath: string) {
        socket.emit('setRoomAutoDownloadPath', roomId, downloadPath)
        queueLocalStorageWrite((storage) => storage.updateRoom(roomId, { downloadPath }))
    },
    setRoomPriority(roomId: number, priority: 1 | 2 | 3 | 4 | 5) {
        socket.emit('setRoomPriority', roomId, priority)
        const existing = rooms.find((entry) => entry.roomId === roomId)
        const notifyMode = priorityToNotifyMode(priority, existing?.notifyMode)
        queueLocalStorageWrite((storage) => storage.updateRoom(roomId, { priority, notifyMode }))
    },
    canUseNotifyMode: () => !!socket?.connected && remoteSupportsNotifyMode,
    canSyncNotificationSettings: () => !!socket?.connected && remoteSupportsNotificationSync,
    setRoomNotifyMode(roomId: number, notifyMode: RoomNotifyMode) {
        const isGroup = roomId < 0
        const normalized = normalizeRoomNotifyMode(notifyMode, isGroup)
        if (normalized === undefined) return
        socket.emit('setRoomNotifyMode', roomId, normalized)
        const priority = notifyModeToPriority(normalized, isGroup)
        queueLocalStorageWrite((storage) => storage.updateRoom(roomId, { notifyMode: normalized, priority }))
    },
    syncNotificationSettings(): Promise<{ ok: boolean; syncedGroups: number; error?: string }> {
        if (!socket?.connected) {
            return Promise.resolve({ ok: false, syncedGroups: 0, error: 'Bridge 未连接，请连接后重试' })
        }
        if (!remoteSupportsNotificationSync) {
            return Promise.resolve({ ok: false, syncedGroups: 0, error: '当前协议适配器不支持同步 QQ 通知设置' })
        }
        return new Promise((resolve) => {
            let settled = false
            const timer = setTimeout(() => {
                if (settled) return
                settled = true
                resolve({ ok: false, syncedGroups: 0, error: '同步 QQ 通知设置超时，请重试' })
            }, 30_000)
            socket.emit('syncNotificationSettings', (res?: { ok: boolean; syncedGroups: number; error?: string }) => {
                if (settled) return
                settled = true
                clearTimeout(timer)
                resolve(res || { ok: false, syncedGroups: 0, error: '服务端未返回有效结果' })
            })
        })
    },
    sliderLogin(ticket: string): void {
        socket.emit('login-slider-ticket', ticket)
    },
    updateMessage(roomId: number, messageId: string, message: object) {
        socket.emit('updateMessage', roomId, messageId, message)
        queueLocalStorageWrite((storage) => persistLocalMessageUpdate(storage, roomId, messageId, message))
    },
    updateRoom(roomId: number, room: Partial<Room>) {
        const existing = rooms.find((entry) => entry.roomId === roomId)
        if (existing) {
            const updated = { ...existing, ...room }
            rememberRoom(updated)
            if (room.unreadCount !== undefined) ui.updateRoom(updated)
        }
        socket.emit('updateRoom', roomId, room)
        queueLocalStorageWrite((storage) => storage.updateRoom(roomId, room))
    },
    updateChatGroup(name: string, chatGroup: ChatGroup) {
        try {
            Object.assign(
                chatGroups.find((e) => e.name === name),
                chatGroup,
            )
        } catch (e) {
            errorHandler(e, true)
        }
        // TODO
        socket.emit('updateChatGroup', name, chatGroup)
        queueLocalStorageWrite((storage) => storage.updateChatGroup(name, chatGroup))
    },
    getRoamingStamp(no_cache?: boolean): Promise<RoamingStamp[]> {
        return new Promise((resolve, reject) => {
            socket.emit('getRoamingStamp', no_cache, resolve)
        })
    },
    getSystemMsg(): any {
        return new Promise((resolve, reject) => {
            socket.emit('getSystemMsg', resolve)
        })
    },
    handleRequest(type: 'friend' | 'group', flag: string, accept?: boolean): any {
        socket.emit('handleRequest', type, flag, accept)
    },
    sendPacket(type: string, cmd: string, body: Object): Promise<Buffer> {
        return new Promise((resolve, reject) => {
            socket.emit('sendPacket', type, cmd, body, resolve)
        })
    },
    getDisabledFeatures(): Promise<SpecialFeature[]> {
        if (disabledFeatures) return Promise.resolve(disabledFeatures)
        return new Promise((resolve, reject) => {
            socket.emit('getDisabledFeatures', (features) => {
                disabledFeatures = features
                resolve(features)
            })
        })
    },
    async flashTransferRequest(
        request: FlashTransferRequest,
        onProgress?: (progress: number) => void,
    ): Promise<FlashTransferResponse> {
        const connection = socket
        if (!connection?.connected) return { ok: false, error: 'Bridge 未连接，请连接后重试' }
        const send = (payload: FlashTransferRequest): Promise<FlashTransferResponse> => {
            if (!connection.connected) return Promise.resolve({ ok: false, error: 'Bridge 已断开连接，请重新上传' })
            return new Promise((resolve) => {
                connection
                    .timeout(120000)
                    .emit('flashTransferRequest', payload, (error: Error, response: FlashTransferResponse) => {
                        if (error) resolve({ ok: false, error: 'Bridge 闪传请求超时，请检查连接及 Bridge 版本' })
                        else resolve(response || { ok: false, error: 'Bridge 返回了无效的闪传响应' })
                    })
            })
        }
        if (request.action !== 'upload') return send(request)
        if (typeof FlashTransfer?.upload !== 'function')
            return { ok: false, error: '当前 oicq 不支持闪传客户端直传，请更新 oicq' }
        try {
            const capability = await send({ action: 'capabilities' })
            if (!capability.ok) return capability
            if (capability.data?.client_upload_version !== 2)
                return { ok: false, error: 'Bridge 不支持闪传客户端直传，请更新 Bridge 及其 oicq' }
            const call = async (payload: FlashTransferRequest) => {
                const response = await send(payload)
                if (!response.ok)
                    throw Object.assign(new Error(response.error || '闪传控制操作失败'), { code: response.code })
                return response.data
            }
            const data = await FlashTransfer.upload<FlashTransferRemoteUpload>(
                buildFlashTransferFiles(request.entries),
                {
                    create: (name, options) => call({ action: 'create', name, options }),
                    async addFiles(task, files) {
                        const added = []
                        for (let index = 0; index < files.length; index += 100)
                            added.push(
                                ...(await call({
                                    action: 'add_files',
                                    task,
                                    metadata: files.slice(index, index + 100),
                                    metadata_offset: index,
                                    metadata_total: files.length,
                                })),
                            )
                        return added
                    },
                    applyUpload: (task, file, source) =>
                        call({
                            action: 'apply_upload',
                            task,
                            file,
                            source: {
                                name: source.name,
                                size: source.size,
                                md5: Buffer.isBuffer(source.md5) ? source.md5.toString('hex') : source.md5,
                                sha1: Buffer.isBuffer(source.sha1) ? source.sha1.toString('hex') : source.sha1,
                            },
                        }),
                    completeFile: (ticket) => call({ action: 'complete_file', upload_id: ticket.upload_id }),
                    submit: (task_id) => call({ action: 'submit', task_id }),
                },
                request.name?.trim() || undefined,
                (value) => onProgress?.(Number(value)),
                { timeout: 120000 },
            )
            return { ok: true, data }
        } catch (error) {
            if (error.task?.task_id && connection.connected)
                connection.emit(
                    'flashTransferRequest',
                    { action: 'release_upload', task_id: error.task.task_id },
                    () => {},
                )
            return { ok: false, error: error instanceof Error ? error.message : String(error), code: error?.code }
        }
    },

    favoritesRequest(request: FavoriteRequest): Promise<FavoriteResponse> {
        if (!socket?.connected) return Promise.resolve({ ok: false, error: 'Bridge 未连接，请连接后重试' })
        return new Promise((resolve) => {
            socket
                .timeout(request.action === 'fileUrl' ? 35000 : 20000)
                .emit('favoritesRequest', request, (error: Error, response: FavoriteResponse) => {
                    if (error) resolve({ ok: false, error: 'Bridge 收藏请求超时，请确认 Bridge 已更新且连接正常' })
                    else resolve(response || { ok: false, error: 'Bridge 返回了无效的收藏响应' })
                })
        })
    },
    getLoginDevices(): any {
        return new Promise((resolve, reject) => {
            socket.emit('getLoginDevices', resolve)
        })
    },
    deleteLoginDevice(flag: string): any {
        socket.emit('deleteLoginDevice', flag)
    },
    getPrivateFileUrl(fileId: string): Promise<string> {
        return new Promise((resolve, reject) => {
            socket.emit('getPrivateFileUrl', fileId, resolve)
        })
    },
    canSyncStickers: () => !!socket?.connected && remoteSupportsStickerSync,
    setBridgeStickerSyncEnabled(enabled: boolean) {
        syncStickerControllerConfig()
        if (enabled && socket?.connected && remoteSupportsStickerSync) {
            ensureStickerSyncController().scheduleSync(100)
        }
    },
    async syncStickersNow() {
        syncStickerControllerConfig()
        return await ensureStickerSyncController().syncNow()
    },
}

export default adapter
