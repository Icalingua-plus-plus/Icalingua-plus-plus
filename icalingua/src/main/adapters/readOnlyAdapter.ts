import MongoStorageProvider from '@icalingua/storage-providers/MongoStorageProvider'
import RedisStorageProvider from '@icalingua/storage-providers/RedisStorageProvider'
import SQLStorageProvider from '@icalingua/storage-providers/SQLStorageProvider'
import Adapter, { CookiesDomain } from '@icalingua/types/Adapter'
import IgnoreChatInfo from '@icalingua/types/IgnoreChatInfo'
import LoginForm from '@icalingua/types/LoginForm'
import Message from '@icalingua/types/Message'
import MessagePageOptions, { MessagePagination, MessageSearchPagination } from '@icalingua/types/MessagePage'
import RoamingStamp from '@icalingua/types/RoamingStamp'
import Room from '@icalingua/types/Room'
import SearchableFriend from '@icalingua/types/SearchableFriend'
import SendMessageParams from '@icalingua/types/SendMessageParams'
import StorageProvider from '@icalingua/types/StorageProvider'
import ChatGroup from '@icalingua/types/ChatGroup'
import SpecialFeature from '@icalingua/types/SpecialFeature'
import { FavoriteRequest, FavoriteResponse } from '@icalingua/types/Favorites'
import { app, dialog } from 'electron'
import path from 'path'
import axios from 'axios'
import { FakeMessage, FriendInfo, GroupInfo, MemberInfo, FileElem } from 'oicq-icalingua-plus-plus'
import { getConfig, saveConfigFile } from '../utils/configManager'
import { createTray, updateTrayIcon } from '../utils/trayManager'
import {
    getMainWindow,
    loadMainWindow,
    sendDatabaseUpgradeProgress,
    sendToLoginWindow,
    showLoginWindow,
} from '../utils/windowManager'
import errorHandler from '../utils/errorHandler'
import getBuildInfo from '../utils/getBuildInfo'
import ui from '../utils/ui'
import { checkUpdate, getCachedUpdate } from '../utils/updateChecker'
import { updateAppMenu } from '../ipc/menuManager'

let storage: StorageProvider
let loginForm: LoginForm
let loggedIn = false

/**
 * 只读模式 Adapter
 * 仅连接数据库，以只读方式浏览历史聊天记录
 */

// ==================== Rkey 管理 ====================

const RKEY_SERVICES = ['https://ss.xingzhige.com/music_card/rkey', 'https://secret-service.bietiaop.com/rkeys']

interface RkeyResponse {
    private_rkey: string
    group_rkey: string
    expired_time: number
    name?: string
}

let rkeyData: RkeyResponse | null = null

/**
 * 从多个服务并行获取 rkey，取最快返回的结果
 */
const fetchRkey = async (): Promise<RkeyResponse | null> => {
    try {
        // 使用 Promise.race 配合错误处理来模拟 Promise.any 的行为
        const result = await new Promise<RkeyResponse>((resolve, reject) => {
            let rejected = 0
            const errors: Error[] = []
            RKEY_SERVICES.forEach((url) => {
                axios
                    .get<RkeyResponse>(url, { timeout: 5000 })
                    .then((res) => resolve(res.data))
                    .catch((e) => {
                        errors.push(e)
                        rejected++
                        if (rejected === RKEY_SERVICES.length) {
                            reject(new Error('All rkey services failed'))
                        }
                    })
            })
        })
        console.log('Rkey 已获取:', result.name || 'unknown')
        return result
    } catch (e) {
        console.error('获取 Rkey 失败:', e)
        return null
    }
}

/**
 * 刷新 rkey（如果快过期或未获取）
 */
const refreshRkeyIfNeeded = async () => {
    const now = Math.floor(Date.now() / 1000)
    // 如果没有 rkey 或者距离过期不足 10 分钟，则刷新
    if (!rkeyData || rkeyData.expired_time - now < 600) {
        rkeyData = await fetchRkey()
    }
}

/**
 * 替换 URL 中的 rkey
 */
const replaceRkey = (url: string): string => {
    if (!url) return url
    if (!rkeyData) return url
    if (
        !url.startsWith('https://multimedia.nt.qq.com.cn/download') &&
        !url.startsWith('https://gchat.qpic.cn/download')
    ) {
        return url
    }

    try {
        const u = new URL(url)
        let r = ''
        switch (u.searchParams.get('appid')) {
            case '1406': // private
                r = rkeyData.private_rkey
                break
            case '1407': // group
                r = rkeyData.group_rkey
                break
            default:
                return url
        }
        if (!r) return url
        // rkey 可能带有 &rkey= 前缀，需要去掉
        if (r.startsWith('&rkey=')) r = r.slice('&rkey='.length)
        u.searchParams.set('rkey', r)
        return u.toString()
    } catch (e) {
        return url
    }
}

/**
 * 处理消息中的所有图片 URL，替换 rkey
 */
const processMessageRkey = (message: Message): void => {
    if (message.file?.url) {
        message.file.url = replaceRkey(message.file.url)
    }
    if (Array.isArray(message.files)) {
        for (const file of message.files) {
            if (file.url) {
                file.url = replaceRkey(file.url)
            }
        }
    }
    if (message.replyMessage?.file?.url) {
        message.replyMessage.file.url = replaceRkey(message.replyMessage.file.url)
    }
}

const initStorage = async () => {
    try {
        switch (loginForm.storageType) {
            case 'mdb':
                storage = new MongoStorageProvider(
                    loginForm.mdbConnStr,
                    loginForm.username,
                    path.join(app.getPath('userData'), 'data'),
                )
                break
            case 'redis':
                storage = new RedisStorageProvider(
                    loginForm.rdsHost,
                    `${loginForm.username}`,
                    path.join(app.getPath('userData'), 'data'),
                )
                break
            case 'sqlite':
                storage = new SQLStorageProvider(
                    `${loginForm.username}`,
                    'sqlite3',
                    {
                        dataPath: path.join(app.getPath('userData'), 'data'),
                    },
                    errorHandler,
                )
                break
            case 'mysql':
                storage = new SQLStorageProvider(
                    `${loginForm.username}`,
                    'mysql',
                    {
                        searchDataPath: path.join(app.getPath('userData'), 'data'),
                        host: loginForm.sqlHost,
                        user: loginForm.sqlUsername,
                        password: loginForm.sqlPassword,
                        database: loginForm.sqlDatabase,
                    },
                    errorHandler,
                )
                break
            case 'pg':
                storage = new SQLStorageProvider(
                    `${loginForm.username}`,
                    'pg',
                    {
                        searchDataPath: path.join(app.getPath('userData'), 'data'),
                        host: loginForm.sqlHost,
                        user: loginForm.sqlUsername,
                        password: loginForm.sqlPassword,
                        database: loginForm.sqlDatabase,
                    },
                    errorHandler,
                )
                break
            default:
                break
        }
        if (storage) {
            storage.onUpgradeProgress = (progress) => {
                sendDatabaseUpgradeProgress(progress)
                if (!progress.active) void updateAppMenu()
            }
        }
        await storage.connect()
    } catch (err) {
        errorHandler(err, true)
        getConfig().account.autologin = false
        saveConfigFile()
        await dialog.showMessageBox(getMainWindow(), {
            title: '错误',
            message: '无法连接数据库',
            type: 'error',
        })
        app.quit()
    }
}

const unsupported = async (): Promise<never> => {
    throw new Error('只读模式不支持此操作')
}

const adapter: Adapter = {
    getUserProfile: unsupported,
    getSelfProfile: unsupported,
    setSelfNickname: unsupported,
    setSelfSignature: unsupported,
    setSelfAvatar: unsupported,
    setGroupCard: unsupported,
    setGroupAdmin: unsupported,
    setGroupSpecialTitle: unsupported,
    setGroupName: unsupported,
    setGroupEssence: unsupported,
    getGroupEssenceMessages: unsupported,
    getGroupHonorInfo: unsupported,
    setRoomNotifyMode: unsupported,
    syncNotificationSettings: unsupported,
    canSyncStickers: () => false,
    syncStickersNow: unsupported,
    setBridgeStickerSyncEnabled(enabled) {
        if (enabled) throw new Error('只读模式不支持 Bridge 表情包同步')
    },
    isMessageSearchIndexReady: () => storage?.isMessageSearchIndexReady?.() === true,
    validateMessageSearchIndex: () => storage?.validateMessageSearchIndex?.() || Promise.resolve(),
    // ==================== 需要实现的读取方法 ====================

    async createBot(form: LoginForm) {
        loginForm = form
        await initStorage()

        if (!loggedIn) {
            loggedIn = true
            await loadMainWindow()
            await createTray()
        }

        // 初始化 rkey
        await refreshRkeyIfNeeded()

        // 发送在线数据
        adapter.sendOnlineData()
        await updateTrayIcon(true)
        await updateAppMenu()
    },

    async sendOnlineData() {
        let sysInfo = getBuildInfo()
        const updateInfo = getCachedUpdate()
        if (updateInfo && updateInfo.hasUpdate) {
            if (sysInfo) sysInfo += '\n\n'
            sysInfo += '新版本可用: ' + updateInfo.latestVersion
        }
        if (sysInfo) sysInfo += '\n\n'
        sysInfo += '只读模式 - 仅可浏览历史消息'

        ui.sendOnlineData({
            online: true,
            nick: '只读模式',
            uin: Number(loginForm.username) || 0,
            priority: getConfig().priority,
            sysInfo,
            updateCheck: getConfig().updateCheck,
        })

        // 设置禁言状态以隐藏输入框
        ui.setShutUp(true)

        // 加载所有房间和分组
        await ui.loadAllRooms(() => storage.getAllRooms())
        ui.setAllChatGroups(await storage.getAllChatGroups())

        if (!updateInfo) {
            checkUpdate().then(adapter.sendOnlineData)
        }
    },

    async fetchMessages(roomId: number, options: MessagePageOptions): Promise<Message[]> {
        // 只读模式始终禁言
        if (!options?.before && !options?.after) {
            ui.setShutUp(true)
        }

        // 刷新 rkey（如果需要）
        await refreshRkeyIfNeeded()

        const messages = (await storage.fetchMessages(roomId, options || {}, 20)) || []

        // 替换消息中的 rkey
        for (const message of messages) {
            processMessageRkey(message)
        }

        return messages
    },
    async fetchMessagesBySender(
        roomId: number,
        senderId: number,
        pagination: MessagePagination,
        snapshotTime?: number,
    ): Promise<Message[]> {
        await refreshRkeyIfNeeded()
        const messages =
            (await storage.fetchMessagesBySender(roomId, String(senderId), pagination, 20, snapshotTime)) || []
        for (const message of messages) {
            processMessageRkey(message)
        }
        return messages
    },
    async searchMessages(
        roomId: number,
        keyword: string,
        pagination: MessageSearchPagination,
        senderId?: number,
        startTime?: number,
        endTime?: number,
    ): Promise<Message[]> {
        await refreshRkeyIfNeeded()
        const messages =
            (await storage.searchMessages(
                roomId,
                keyword,
                pagination,
                20,
                senderId === undefined ? undefined : String(senderId),
                startTime,
                endTime,
            )) || []
        for (const message of messages) {
            processMessageRkey(message)
        }
        return messages
    },

    async fetchImageMessages(roomId: number, pagination: MessagePagination, endTime?: number): Promise<Message[]> {
        // 刷新 rkey（如果需要）
        await refreshRkeyIfNeeded()

        const messages = (await storage.fetchImageMessages(roomId, pagination, 30, endTime)) || []

        // 替换消息中的 rkey
        for (const message of messages) {
            processMessageRkey(message)
        }

        return messages
    },

    async fetchMessagesAround(roomId: number, messageId: string, before: number, after: number): Promise<Message[]> {
        // 刷新 rkey（如果需要）
        await refreshRkeyIfNeeded()

        const messages = (await storage.fetchMessagesAround(roomId, messageId, before, after)) || []

        // 替换消息中的 rkey
        for (const message of messages) {
            processMessageRkey(message)
        }

        return messages
    },

    resolveUnreadTargetMessageId(roomId: number, unreadCount: number): Promise<string | null> {
        return storage.resolveUnreadTargetMessageId(roomId, unreadCount)
    },

    async getRoom(roomId: number): Promise<Room> {
        return await storage.getRoom(roomId)
    },

    async getSelectedRoom(): Promise<Room> {
        return await adapter.getRoom(ui.getSelectedRoomId())
    },

    async getUnreadCount(): Promise<number> {
        return await storage.getUnreadCount(getConfig().priority)
    },

    async getUnreadRooms(): Promise<Room[]> {
        const rooms = await storage.getAllRooms()
        return rooms.filter((e) => e.unreadCount && e.priority >= getConfig().priority)
    },

    async getFirstUnreadRoom(): Promise<Room> {
        return await storage.getFirstUnreadRoom(getConfig().priority)
    },

    getIgnoredChats(): Promise<IgnoreChatInfo[]> {
        return storage.getIgnoredChats()
    },

    async getForwardMsg(resId: string, fileName?: string): Promise<Message[]> {
        // 只读模式无法获取转发消息（需要在线）
        return []
    },

    // ==================== 返回默认值/空实现的方法 ====================

    getMsgNewURL(id: string): Promise<string> {
        return Promise.resolve('error')
    },
    getNTPicURLbyFileid(fileId: string, appid: string): Promise<string> {
        return Promise.resolve(replaceRkey(`https://multimedia.nt.qq.com.cn/download?appid=${appid}&fileid=${fileId}`))
    },

    getFriend(uin: number): Promise<FriendInfo> {
        return Promise.resolve(null)
    },

    getGroup(gin: number): Promise<GroupInfo> {
        return Promise.resolve(null)
    },

    requestGfsToken(gin: number): Promise<string> {
        return Promise.resolve('')
    },

    setGroupKick(gin: number, uin: number): any {},
    setGroupLeave(gin: number): any {},
    setGroupBan(gin: number, uin: number, duration?: number): any {},
    setGroupAnonymousBan(gin: number, flag: string, duration?: number): any {},
    setGroupRemark(gin: number, remark: string): any {},
    setFriendRemark(uin: number, remark: string): any {},

    makeForward(fakes: FakeMessage | Iterable<FakeMessage>, dm?: boolean, origin?: number, target?: number): any {},

    reportRead(messageId: string): any {},

    async getGroupMembers(group: number): Promise<MemberInfo[]> {
        return []
    },

    setGroupNick(group: number, nick: string): any {},

    async getGroupMemberInfo(group: number, member: number, noCache?: boolean): Promise<MemberInfo> {
        return null
    },

    async _getGroupMemberInfo(group: number, member: number, noCache?: boolean): Promise<MemberInfo> {
        return null
    },

    async getFriendsFallback(): Promise<SearchableFriend[]> {
        return []
    },

    removeIgnoredChat(roomId: number): any {
        // 只读模式不允许修改
    },

    async getCookies(domain: CookiesDomain): Promise<string> {
        return ''
    },

    sendMessage(data: SendMessageParams): any {
        // 只读模式不允许发送消息
    },

    randomDevice(username: number): void {},

    submitSmsCode(smsCode: string): any {},

    async getGroups(): Promise<any[]> {
        return []
    },

    sliderLogin(ticket: string): void {},

    reLogin(): void {
        // 只读模式重新加载数据
        if (storage) {
            adapter.sendOnlineData()
        }
    },

    updateRoom(roomId: number, room: object): any {
        // 只读模式不允许修改
    },

    updateChatGroup(name: string, chatGroup: ChatGroup): any {
        // 只读模式不允许修改
    },

    updateMessage(roomId: number, messageId: string, message: object): any {
        // 只读模式不允许修改
    },

    sendGroupPoke(gin: number, uin: number): any {},
    sendGroupSign(gin: number): any {},
    sendButtonCallback(groupId: number, msgSeq: number, appid: number, id: string, data: string): any {
        ui.messageError('暂不支持此功能')
    },

    addRoom(room: Room): any {
        // 只读模式不允许添加
    },

    addChatGroup(chatGroup: ChatGroup): any {
        // 只读模式不允许添加
    },

    getBkn: () => 0,
    getUin: () => Number(loginForm?.username) || 0,
    getNickname: () => '只读模式',
    getAccount: () => loginForm,

    getGroupFileMeta(gin: number, fid: string): Promise<FileElem['data']> {
        return Promise.resolve(null)
    },

    setOnlineStatus(status: number): any {},

    logOut() {
        return storage?.close()
    },

    clearCurrentRoomUnread(): any {},

    clearRoomUnread(roomId: number): any {
        // 只读模式可以清除未读（本地操作）
        ui.clearRoomUnread(roomId)
    },

    async markRoomUnread(roomId: number): Promise<void> {
        const room = await storage.getRoom(roomId)
        if (!room) return
        room.unreadCount = Math.max(room.unreadCount || 0, 1)
        room.at = false
        room.atMessageId = null
        await storage.updateRoom(roomId, { unreadCount: room.unreadCount, at: false, atMessageId: null })
        ui.updateRoom(room)
    },

    async markMessageUnread(roomId: number, messageId: string): Promise<void> {
        const room = await storage.getRoom(roomId)
        if (!room) return
        const unreadCount = await storage.countUnreadMessagesFrom(roomId, messageId)
        if (!unreadCount) return
        room.unreadCount = unreadCount
        room.at = false
        room.atMessageId = null
        await storage.updateRoom(roomId, { unreadCount, at: false, atMessageId: null })
        ui.updateRoom(room)
    },

    setRoomPriority(roomId: number, priority: 1 | 2 | 3 | 4 | 5): any {
        // 只读模式不允许修改
    },

    setRoomAutoDownload(roomId: number, autoDownload: boolean): any {
        // 只读模式不允许修改
    },

    setRoomAutoDownloadPath(roomId: number, downloadPath: string): any {
        // 只读模式不允许修改
    },

    pinRoom(roomId: number, pin: boolean): any {
        // 只读模式不允许修改
    },

    ignoreChat(data: IgnoreChatInfo): any {
        // 只读模式不允许修改
    },

    removeChat(roomId: number): any {
        // 只读模式不允许删除
    },

    removeChatGroup(name: string): any {
        // 只读模式不允许删除
    },

    deleteMessage(roomId: number, messageId: string): any {
        // 只读模式不允许删除
    },

    async removeMessages(): Promise<{ ok: boolean; error: string }> {
        return { ok: false, error: '只读模式不支持删除消息' }
    },

    hideMessage(roomId: number, messageId: string): any {
        // 只读模式不允许修改
    },

    revealMessage(roomId: number, messageId: string | number): any {
        // 只读模式不允许修改
    },

    renewMessage(roomId: number, messageId: string, message: Message): any {
        // 只读模式不允许修改
    },

    renewMessageURL(roomId: number, messageId: string | number, URL: string): any {
        // 只读模式不允许修改
    },

    fetchHistory(messageId: string, roomId?: number): any {
        // 只读模式无法拉取历史（需要在线）
    },

    fetch7DaysHistory(): any {
        // 只读模式无法拉取历史（需要在线）
    },

    stopFetchingHistory(): any {},

    getRoamingStamp(no_cache?: boolean): Promise<RoamingStamp[]> {
        return Promise.resolve([])
    },

    getSystemMsg(): any {
        return Promise.resolve(null)
    },

    handleRequest(type: 'friend' | 'group', flag: string, accept?: boolean): any {},

    sendPacket(type: string, cmd: string, body: Object): Promise<Buffer> {
        return Promise.resolve(Buffer.alloc(0))
    },

    getDisabledFeatures(): Promise<SpecialFeature[]> {
        // 只读模式禁用所有特殊功能
        return Promise.resolve([])
    },
    canUseNotifyMode: () => false,
    canSyncNotificationSettings: () => false,

    canSearchEmoticons: () => false,
    async searchEmoticons() {
        throw new Error('只读模式不支持表情搜索')
    },
    async favoritesRequest(_request: FavoriteRequest): Promise<FavoriteResponse> {
        return { ok: false, error: '只读模式不支持 QQ 收藏管理，请连接 oicq 或 Bridge' }
    },

    getLoginDevices(): any {
        return Promise.resolve([])
    },

    deleteLoginDevice(flag: string): any {},

    getPrivateFileUrl(fileId: string): Promise<string> {
        return Promise.resolve('')
    },
}

export default adapter
