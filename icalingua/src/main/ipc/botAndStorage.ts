import { registerMarketEmoticonIpc } from './marketEmoticons'
import { registerFavoriteMediaIpc } from './favoriteMedia'
import { registerFlashTransferIpc } from './flashTransfer'
import Adapter, { CookiesDomain } from '@icalingua/types/Adapter'
import AtCacheItem from '@icalingua/types/AtCacheElem'
import Cookies from '@icalingua/types/cookies'
import GroupOfFriend from '@icalingua/types/GroupOfFriend'
import IgnoreChatInfo from '@icalingua/types/IgnoreChatInfo'
import LoginForm from '@icalingua/types/LoginForm'
import type { MessageReactionRequest } from '@icalingua/types/Message'
import MessagePageOptions, { MessagePagination, MessageSearchPagination } from '@icalingua/types/MessagePage'
import SearchableFriend from '@icalingua/types/SearchableFriend'
import type { StickerSearchPage } from '@icalingua/types/StickerSearch'
import { safeFavoriteUrl as safeImageUrl } from '../../utils/favoriteImageLink'
import { FavoriteRequest, FavoriteResponse } from '@icalingua/types/Favorites'
import { ipcMain, screen, shell } from 'electron'
import getCharCount from '../../utils/getCharCount'
import getWinUrl from '../../utils/getWinUrl'
import { newIcalinguaWindow } from '../../utils/IcalinguaWindow'
import oicqAdapter from '../adapters/oicqAdapter'
import socketIoAdapter, { uploadGroupFileToBridge } from '../adapters/socketIoAdapter'
import readOnlyAdapter from '../adapters/readOnlyAdapter'
import atCache from '../utils/atCache'
import { getConfig } from '../utils/configManager'
import errorHandler from '../utils/errorHandler'
import getFriends from '../utils/getFriends'
import * as themes from '../utils/themes'
import ChatGroup from '@icalingua/types/ChatGroup'
import { spacingSendMessage } from '../../utils/panguSpacing'
import silkEncode from '../utils/silkEncode'
import fs from 'fs'
import path from 'path'
import axios from 'axios'
import ui from '../utils/ui'
import {
    openChatWindow,
    isRoomInChatWindow,
    focusChatWindow,
    recordWindowActivityByWebContents,
} from '../utils/windowManager'
import removeGroupNameEmotes from '../../utils/removeGroupNameEmotes'
import { loadForwardMessages } from '../utils/forwardMessages'
import type { ForwardResId } from '../utils/forwardMessages'
import { safeFavoriteUrl } from '../../utils/favoriteImageLink'

let adapter: Adapter
let fileUploadQueue: Promise<void> = Promise.resolve()
if (getConfig().adapter === 'oicq') adapter = oicqAdapter
else if (getConfig().adapter === 'socketIo') adapter = socketIoAdapter
else if (getConfig().adapter === 'readOnly') adapter = readOnlyAdapter

export const {
    canSyncStickers,
    setBridgeStickerSyncEnabled,
    syncStickersNow,
    canUseNotifyMode,
    canSyncNotificationSettings,
    setRoomNotifyMode,
    syncNotificationSettings,
    sendMessage,
    createBot,
    getMsgNewURL,
    getGroupMemberInfo,
    getGroupMembers,
    getUnreadRooms,
    requestGfsToken,
    getBkn,
    getUin,
    getNickname,
    getGroupFileMeta,
    getUnreadCount,
    getFirstUnreadRoom,
    getFriend,
    getGroup,
    getGroups,
    getSelectedRoom,
    getRoom,
    setOnlineStatus,
    logOut,
    sendOnlineData,
    getFriendsFallback,
    clearCurrentRoomUnread,
    clearRoomUnread,
    markRoomUnread,
    markMessageUnread,
    setRoomPriority,
    setRoomAutoDownload,
    setRoomAutoDownloadPath,
    pinRoom,
    ignoreChat,
    removeChat,
    deleteMessage,
    removeMessages,
    hideMessage,
    revealMessage,
    renewMessage,
    renewMessageURL,
    fetchHistory,
    fetch7DaysHistory,
    stopFetchingHistory,
    makeForward,
    submitSmsCode,
    reLogin,
    randomDevice,
    sendPacket,
    sendGroupSign,
    getDisabledFeatures,
    sendGroupPoke,
    sendButtonCallback,
    getPrivateFileUrl,
} = adapter

export const canValidateMessageSearchIndex = () => adapter?.isMessageSearchIndexReady?.() === true

export const validateMessageSearchIndex = async () => {
    await adapter?.validateMessageSearchIndex?.()
}

export const canMigrateLegacyAtMessages = () =>
    typeof adapter?.migrateLegacyAtMessages === 'function' && adapter?.isMessageSearchIndexReady?.() === true

export const migrateLegacyAtMessages = async () => {
    await adapter?.migrateLegacyAtMessages?.()
}

export const triggerSyncNotificationSettings = async () => {
    const res = await syncNotificationSettings()
    if (res?.ok) {
        ui.message(`已同步 QQ 通知设置（更新 ${res.syncedGroups ?? 0} 个群聊）`)
    } else {
        ui.notifyError({
            title: '同步 QQ 通知设置失败',
            message: res?.error || '同步 QQ 通知设置失败',
        })
    }
    return res
}

export const fetchLatestHistory = (roomId: number) => {
    let buffer: Buffer
    let uid = roomId
    if (roomId < 0) {
        buffer = Buffer.alloc(21)
        uid = -uid
    } else buffer = Buffer.alloc(17)
    buffer.writeUInt32BE(uid, 0)
    fetchHistory(buffer.toString('base64'), roomId)
}
export const getCookies = async (domain: CookiesDomain): Promise<Cookies> => {
    const strCookies = await adapter.getCookies(domain)
    // 好家伙，原先那依托竟然也是我自己写的
    return Object.fromEntries(strCookies.split('; ').map((pair) => pair.replace(/;$/, '').split('=')))
}

type GuaranteeResponse = {
    ErrorCode?: number | string
    ErrorInfo?: string
    str_url?: string
}

const guaranteeApiUrl = 'https://accounts.qq.com/safe/verify/proxy/domain/oidb.tim.qq.com/v3/oidbinterface/oidb_0xc9e_8'
const guaranteeApiHeaders = {
    'Qname-Service': '1104449:131072',
    'Qname-Space': 'Production',
    'Content-Type': 'application/json',
}

const decodeGuaranteeValue = (value: string) => {
    try {
        return decodeURIComponent(value)
    } catch {
        return value
    }
}

const getGuaranteeLoginInfo = (verifyUrl: string, fallbackUin?: string | number) => {
    if (typeof verifyUrl !== 'string' || !verifyUrl) throw new Error('验证地址无效')

    let parsedUrl: URL
    try {
        parsedUrl = new URL(verifyUrl.replace(/&amp;/g, '&'))
    } catch {
        throw new Error('验证地址无效')
    }

    const sig = decodeGuaranteeValue(parsedUrl.searchParams.get('sig') || parsedUrl.searchParams.get('login_sig') || '')
    const uin = parsedUrl.searchParams.get('uin') || (fallbackUin == null ? '' : String(fallbackUin))
    if (!sig) throw new Error('验证地址缺少登录签名')
    if (!uin) throw new Error('验证地址缺少账号')
    return { sig, uin }
}

const getGuaranteeQrUrl = (strUrl: string, uin: string) => {
    const trimmedStrUrl = strUrl.trim()
    if (/^https?:\/\//i.test(trimmedStrUrl)) return trimmedStrUrl

    const decodedStrUrl = decodeGuaranteeValue(trimmedStrUrl)
    if (/^https?:\/\//i.test(decodedStrUrl)) return decodedStrUrl

    const params = new URLSearchParams({
        _wv: '3',
        _wwv: '1',
        str_url: decodedStrUrl,
        envfrom: 'double-check',
        verify_id: 'undefined',
        verify_scene: 'undefined',
        uin,
    })
    return `https://accounts.qq.com/safe/scanresult?${params.toString()}`
}

const createGuaranteeQrCode = async (verifyUrl: string, fallbackUin?: string | number) => {
    const { sig, uin } = getGuaranteeLoginInfo(verifyUrl, fallbackUin)
    const response = await axios.post<GuaranteeResponse>(
        `${guaranteeApiUrl}?uid=${encodeURIComponent(uin)}&getqrcode=1&sdkappid=39998&actype=2`,
        {
            str_dev_auth_token: sig,
            uint32_flag: 1,
        },
        {
            headers: guaranteeApiHeaders,
            timeout: 10000,
        },
    )
    const data = response.data || {}
    const errorCodeValue = Number(data.ErrorCode ?? 0)
    const errorCode = Number.isFinite(errorCodeValue) ? errorCodeValue : -1
    if (errorCode !== 0) throw new Error(data.ErrorInfo || `CreateGuarantee 请求失败 (${data.ErrorCode})`)

    const rawStrUrl = String(data.str_url || '').trim()
    if (!rawStrUrl) throw new Error('CreateGuarantee 未返回二维码地址')
    const qrUrl = getGuaranteeQrUrl(rawStrUrl, uin)
    if (!qrUrl) throw new Error('CreateGuarantee 未返回二维码地址')
    return { qrUrl }
}

ipcMain.handle('getDisabledFeatures', () => getDisabledFeatures())
ipcMain.handle('getUin', () => getUin())
ipcMain.handle('getNick', () => getNickname())
ipcMain.handle('getNTPicURLbyFileid', async (_, fileId: string, appid: string) => {
    const timeoutPromise = new Promise<string>((resolve) => {
        const timeout = setTimeout(() => {
            resolve('')
        }, 5000)
    })
    return Promise.race([adapter.getNTPicURLbyFileid(fileId, appid), timeoutPromise])
})
ipcMain.handle(
    'uploadGroupFile',
    async (event, requestId: string, groupId: number, filePath: string, pid: string, fileName: string) => {
        if (!Number.isSafeInteger(Number(groupId)) || Number(groupId) <= 0) throw new Error('群号无效')
        if (typeof filePath !== 'string' || !filePath) throw new Error('文件路径无效')
        const stat = await fs.promises.stat(filePath)
        if (!stat.isFile()) throw new Error('只能上传文件')
        const targetPid = typeof pid === 'string' && pid ? pid : '/'
        const targetName =
            String(fileName || path.basename(filePath))
                .replace(/[\\/]/g, '_')
                .replace(/\u0000/g, '_')
                .trim() || 'file'
        const reportProgress = (progress: number) => event.sender.send('uploadGroupFileProgress', requestId, progress)
        reportProgress(0)
        if (getConfig().adapter === 'socketIo') {
            await uploadGroupFileToBridge(Number(groupId), filePath, targetPid, targetName, reportProgress)
        } else if (getConfig().adapter === 'oicq') {
            await oicqAdapter
                .acquireGfs(Number(groupId))
                .upload(filePath, targetPid, targetName, (progress) => reportProgress(Number(progress)))
        } else {
            throw new Error('当前适配器不支持群文件上传')
        }
        reportProgress(100)
        return { ok: true }
    },
)
ipcMain.on('createBot', (event, form: LoginForm) => createBot(form))
ipcMain.on('randomDevice', (event, username: number) => {
    randomDevice(username)
})
ipcMain.on('submitSmsCode', (event, smsCode: string) => submitSmsCode(smsCode))
ipcMain.handle('createQRCodeVerify', async (_, verifyUrl: string, uin?: string | number) => {
    return await createGuaranteeQrCode(verifyUrl, uin)
})
ipcMain.handle('getFriendsAndGroups', async () => {
    const groups = await getGroups()
    let friends: GroupOfFriend[]
    let friendsFallback: SearchableFriend[]
    try {
        friends = await getFriends()
    } catch (e) {
        errorHandler(e, true)
        friends = null
        friendsFallback = await getFriendsFallback()
    }
    return { groups, friends, friendsFallback }
})
ipcMain.on('sendMessage', async (event, data) => {
    recordWindowActivityByWebContents(event.sender)
    const isOrdinaryFileUpload = Boolean(
        data.file && (!data.file.type || (!data.file.type.includes('image') && !data.file.type.startsWith('audio'))),
    )

    if (isOrdinaryFileUpload) {
        // 普通文件（含视频）按添加顺序串行上传，且不消耗 @ 缓存或对文件名做空格改写。
        data.at = []
        fileUploadQueue = fileUploadQueue.then(async () => {
            try {
                await sendMessage(data)
            } catch (e) {
                console.error(e)
                errorHandler(e, true)
            }
        })
        return
    }

    data.at = atCache.get()
    atCache.clear()
    if (getConfig().usePanguJsSend) {
        data.content = spacingSendMessage(data.content, data.at)
    }
    if (getConfig().sendSilkAudio) {
        if (data.file && data.file.type && data.file.type.startsWith('audio')) {
            const filepath = data.file.path
            // Memory-backed recordings may not have a local path. Their media
            // payload can still be sent, but they cannot be silk-encoded here.
            if (filepath && fs.existsSync(filepath)) {
                const fd = await fs.promises.open(filepath, 'r')
                const head = Buffer.alloc(7)
                await fd.read(head, 0, head.length, 0)
                await fd.close()
                const header = head.toString('ascii')
                if (!header.includes('SILK') && !header.includes('AMR')) {
                    ui.message('正在尝试编码高清语音...')
                    try {
                        const silkFilePath = await silkEncode(data.file.path)
                        const buffer = fs.readFileSync(silkFilePath)
                        data.file.path = silkFilePath
                        data.file.type = 'audio/silk'
                        data.media = [{ b64: `data:audio;base64,${buffer.toString('base64')}` }]
                        ui.messageSuccess('高清语音编码成功，正在发送...')
                    } catch (e) {
                        console.error(e)
                        ui.messageError('高清语音编码失败，将发送普通语音')
                    }
                }
            }
        }
    }
    sendMessage(data)
})
ipcMain.on('deleteMessage', (_, roomId: number, messageId: string) => deleteMessage(roomId, messageId))
ipcMain.handle('removeMessages', async (_, roomId: number, messageIds: (string | number)[]) => {
    return removeMessages(roomId, messageIds)
})
ipcMain.on('hideMessage', (_, roomId: number, messageId: string) => hideMessage(roomId, messageId))
ipcMain.handle('fetchMessage', (_, { roomId, options }: { roomId: number; options: MessagePageOptions }) => {
    !options?.before && !options?.after && getConfig().fetchHistoryOnChatOpen && fetchLatestHistory(roomId)
    return adapter.fetchMessages(roomId, options || {})
})
export const fetchImageMessages = (roomId: number, pagination: MessagePagination, endTime?: number) =>
    adapter.fetchImageMessages(roomId, pagination, endTime)

ipcMain.handle(
    'fetchImageMessages',
    (_, { roomId, pagination, endTime }: { roomId: number; pagination: MessagePagination; endTime?: number }) => {
        return fetchImageMessages(roomId, pagination, endTime)
    },
)
ipcMain.handle(
    'fetchMessagesAround',
    (_, { roomId, messageId, before, after }: { roomId: number; messageId: string; before: number; after: number }) => {
        return adapter.fetchMessagesAround(roomId, messageId, before, after)
    },
)
ipcMain.handle(
    'resolveUnreadTargetMessageId',
    (_, { roomId, unreadCount }: { roomId: number; unreadCount: number }) => {
        return adapter.resolveUnreadTargetMessageId(roomId, unreadCount)
    },
)
ipcMain.handle(
    'fetchMessagesBySender',
    async (
        _,
        {
            roomId,
            senderId,
            pagination,
            snapshotTime,
        }: { roomId: number; senderId: number; pagination: MessagePagination; snapshotTime?: number },
    ) => {
        const messages = await adapter.fetchMessagesBySender(roomId, senderId, pagination, snapshotTime)
        if (roomId === 0) {
            // 所有群模式：为每条消息附加群头像和群名
            for (const msg of messages) {
                const msgRoomId = (msg as any).roomId
                if (msgRoomId && msgRoomId < 0) {
                    try {
                        const room = await adapter.getRoom(msgRoomId)
                        if (room) {
                            ;(msg as any)._roomName = getConfig().removeGroupNameEmotes
                                ? removeGroupNameEmotes(room.roomName)
                                : room.roomName
                        }
                    } catch (e) {}
                    ;(msg as any)._roomAvatar = `https://p.qlogo.cn/gh/${-msgRoomId}/${-msgRoomId}/0`
                }
            }
        }
        return messages
    },
)
ipcMain.handle(
    'searchMessages',
    async (
        _,
        {
            roomId,
            keyword,
            pagination,
            senderId,
            startTime,
            endTime,
        }: {
            roomId: number
            keyword: string
            pagination: MessageSearchPagination
            senderId?: number
            startTime?: number
            endTime?: number
        },
    ) => {
        const messages = await adapter.searchMessages(roomId, keyword, pagination, senderId, startTime, endTime)
        if (roomId === 0) {
            const roomIds = Array.from(
                new Set(
                    messages
                        .map((message) => message.roomId)
                        .filter((messageRoomId): messageRoomId is number => messageRoomId !== undefined),
                ),
            )
            const roomEntries = await Promise.all(
                roomIds.map(async (messageRoomId) => {
                    try {
                        return [messageRoomId, await adapter.getRoom(messageRoomId)] as const
                    } catch (e) {
                        return [messageRoomId, null] as const
                    }
                }),
            )
            const rooms = new Map(roomEntries)
            return messages.map((message) => {
                if (message.roomId === undefined) return message
                const room = rooms.get(message.roomId)
                return {
                    ...message,
                    _roomName: room
                        ? message.roomId < 0 && getConfig().removeGroupNameEmotes
                            ? removeGroupNameEmotes(room.roomName)
                            : room.roomName
                        : `${message.roomId < 0 ? '群聊' : '私聊'} ${Math.abs(message.roomId)}`,
                }
            })
        }
        return messages
    },
)
ipcMain.on('openMemberHistory', async (_, senderId: number, roomId: number, senderName: string) => {
    const size = screen.getPrimaryDisplay().size
    let width = size.width - 300
    if (width > 1440) width = 900
    const win = newIcalinguaWindow({
        height: size.height - 200,
        width,
        backgroundColor: themes.getThemeBackgroundColor(),
        autoHideMenuBar: true,
        webPreferences: {
            nodeIntegration: true,
            webSecurity: false,
            contextIsolation: false,
        },
    })
    win.loadURL(getWinUrl() + '#/memberHistory')
    win.webContents.on('did-finish-load', function () {
        win.webContents.send('theme:sync-theme-data', themes.getThemeData())
        win.webContents.setZoomFactor(getConfig().zoomFactor / 100)
        win.webContents.setWindowOpenHandler((details) => {
            shell.openExternal(details.url)
            return { action: 'deny' }
        })
        win.webContents.send('initMemberHistory', { senderId, roomId, senderName })
    })
})
ipcMain.on('sliderLogin', (_, ticket: string) => adapter.sliderLogin(ticket))
ipcMain.on('reLogin', adapter.reLogin)
ipcMain.on('updateRoom', (_, roomId: number, room: object) => adapter.updateRoom(roomId, room))
ipcMain.on('updateChatGroup', (_, name: string, chatGroup: ChatGroup) => adapter.updateChatGroup(name, chatGroup))
ipcMain.on('updateMessage', (_, roomId: number, messageId: string, message: object) =>
    adapter.updateMessage(roomId, messageId, message),
)
export const canSearchEmoticons = () => adapter.canSearchEmoticons()

ipcMain.handle('SearchEmoticons', async (_, keyword: string, cursor = ''): Promise<StickerSearchPage> => {
    if (!canSearchEmoticons()) throw new Error('当前适配器不支持表情搜索')
    const page = await adapter.searchEmoticons(keyword, cursor)
    return {
        nextCursor: page.nextCursor,
        items: page.items.flatMap(({ url, thumbnail }) => {
            const preview = safeImageUrl(thumbnail)
            const original = safeImageUrl(url) || preview
            return original ? [{ url: original, thumbnail: preview || original }] : []
        }),
    }
})

export const canSetMessageReaction = () => adapter.canSetMessageReaction?.() ?? !!adapter.setMessageReaction

ipcMain.handle('CanSetMessageReaction', canSetMessageReaction)
ipcMain.handle('SetMessageReaction', (_, request: MessageReactionRequest) => {
    if (!canSetMessageReaction()) throw new Error('当前适配器不支持表情回应')
    return adapter.setMessageReaction(request)
})
ipcMain.on('sendGroupPoke', (_, gin, uin) => adapter.sendGroupPoke(gin, uin))
ipcMain.on('addRoom', (_, room) => adapter.addRoom(room))
ipcMain.on('addChatGroup', (_, chatGroup) => adapter.addChatGroup(chatGroup))
ipcMain.on('openForward', (_, resId: ForwardResId, fileName?: string, fallbackResId?: string) => {
    const size = screen.getPrimaryDisplay().size
    let width = size.width - 300
    if (width > 1440) width = 900
    const win = newIcalinguaWindow(
        {
            height: size.height - 200,
            width,
            backgroundColor: themes.getThemeBackgroundColor(),
            autoHideMenuBar: true,
            webPreferences: {
                nodeIntegration: true,
                webSecurity: false,
                contextIsolation: false,
            },
        },
        { stableTitle: 'Icalingua++ ForwardView' },
    )
    win.loadURL(getWinUrl() + '#/history')
    const messages = loadForwardMessages(adapter, resId, fileName, fallbackResId)
    win.webContents.on('did-finish-load', async function () {
        // theme
        win.webContents.send('theme:sync-theme-data', themes.getThemeData())
        win.webContents.setZoomFactor(getConfig().zoomFactor / 100)
        win.webContents.setWindowOpenHandler((details) => {
            shell.openExternal(details.url)
            return {
                action: 'deny',
            }
        })
        // load messages
        const loaded = await messages
        win.webContents.send('loadMessages', loaded.messages)
        win.webContents.send('setResId', loaded.resId)
    })
})
ipcMain.handle('getIgnoredChats', adapter.getIgnoredChats)
ipcMain.on('removeChat', (_, roomId) => adapter.removeChat(roomId))
ipcMain.on('removeChatGroup', (_, name) => adapter.removeChatGroup(name))
ipcMain.on('removeIgnoredChat', (_, roomId) => adapter.removeIgnoredChat(roomId))
ipcMain.on('stopFetchMessage', () => adapter.stopFetchingHistory())
ipcMain.handle('getRoamingStamp', async (_, no_cache) => await adapter.getRoamingStamp(no_cache))
ipcMain.on('setGroupNick', (_, group, nick) => adapter.setGroupNick(group, nick))
ipcMain.on('setGroupKick', (_, gin, uin) => adapter.setGroupKick(gin, uin))
ipcMain.on('setGroupLeave', (_, gin) => adapter.setGroupLeave(gin))
ipcMain.on('setGroupBan', (_, gin, uin, duration?) => adapter.setGroupBan(gin, uin, duration))
ipcMain.on('setGroupAnonymousBan', (_, gin, flag, duration?) => adapter.setGroupAnonymousBan(gin, flag, duration))
ipcMain.on('setGroupRemark', (_, gin, remark) => adapter.setGroupRemark(gin, remark))
ipcMain.on('setFriendRemark', (_, uin, remark) => adapter.setFriendRemark(uin, remark))
ipcMain.on('makeForward', (_, fakes, dm, origin, target) => adapter.makeForward(fakes, dm, origin, target))
ipcMain.handle('getSystemMsg', async () => await adapter.getSystemMsg())
ipcMain.on('handleRequest', (_, type: 'friend' | 'group', flag: string, accept: boolean = true) =>
    adapter.handleRequest(type, flag, accept),
)
ipcMain.handle('getAccount', () => {
    const localAccount = getConfig().account
    const adapterAccount = adapter.getAccount()
    return {
        ...localAccount,
        ...adapterAccount,
    }
})
ipcMain.handle('getUserProfile', (_, uin: number) => adapter.getUserProfile(uin))
ipcMain.handle('getSelfProfile', () => adapter.getSelfProfile())
ipcMain.handle('setSelfNickname', (_, nickname: string) => adapter.setSelfNickname(nickname))
ipcMain.handle('setSelfSignature', (_, signature: string) => adapter.setSelfSignature(signature))
ipcMain.handle('setSelfAvatar', (_, file: Uint8Array | string) =>
    adapter.setSelfAvatar(typeof file === 'string' ? file : Buffer.from(file)),
)
ipcMain.handle('setGroupCard', (_, group: number, member: number, card: string) =>
    adapter.setGroupCard(group, member, card),
)
ipcMain.handle('setGroupAdmin', (_, group: number, member: number, enable: boolean) =>
    adapter.setGroupAdmin(group, member, enable),
)
ipcMain.handle('setGroupSpecialTitle', (_, group: number, member: number, title: string, duration?: number) =>
    adapter.setGroupSpecialTitle(group, member, title, duration),
)
ipcMain.handle('setGroupName', (_, group: number, name: string) => adapter.setGroupName(group, name))
ipcMain.handle(
    'setGroupEssence',
    (_, group: number, messageId: string, isSet: boolean, seq?: number, random?: number) =>
        adapter.setGroupEssence(group, messageId, isSet, seq, random),
)
ipcMain.handle('getGroupEssenceMessages', (_, group: number, pageIndex?: number, pageSize?: number) =>
    adapter.getGroupEssenceMessages(group, pageIndex, pageSize),
)
ipcMain.handle('getGroupHonorInfo', (_, group: number, type?: string) => adapter.getGroupHonorInfo(group, type))

ipcMain.handle('getFriend', (_, uin: number) => adapter.getFriend(uin))
ipcMain.handle('getGroup', (_, gin: number) => adapter.getGroup(gin))
ipcMain.handle('getGroupMembers', (_, gin: number) => adapter.getGroupMembers(gin))
ipcMain.handle('getGroups', () => adapter.getGroups())
ipcMain.handle('isMessageSearchIndexReady', () => canValidateMessageSearchIndex())
ipcMain.handle('validateMessageSearchIndex', async () => {
    if (!canValidateMessageSearchIndex()) throw new Error('消息搜索索引尚未就绪')
    await validateMessageSearchIndex()
})
ipcMain.handle('pushAtCache', (_, at: AtCacheItem) => atCache.push(at))
ipcMain.handle('migrateLegacyAtMessages', async () => {
    if (!canMigrateLegacyAtMessages()) throw new Error('消息搜索索引尚未就绪')
    await migrateLegacyAtMessages()
})
ipcMain.on('ignoreChat', (_, data: IgnoreChatInfo) => adapter.ignoreChat(data))
ipcMain.on('requestOnlineData', adapter.sendOnlineData)
ipcMain.on('OpenFavoriteLink', (_, value: string) => {
    const url = safeFavoriteUrl(value)
    if (url) shell.openExternal(url)
})

ipcMain.handle('FavoritesRequest', async (_, request: FavoriteRequest): Promise<FavoriteResponse> => {
    return adapter.favoritesRequest(request)
})

ipcMain.handle('getLoginDevices', async () => await adapter.getLoginDevices())
ipcMain.on('deleteLoginDevice', async (_, flag) => await adapter.deleteLoginDevice(flag))

// ==================== 独立聊天窗口相关 IPC ====================

/** 打开独立聊天窗口 */
ipcMain.on('openRoomInNewWindow', async (_, roomId: number) => {
    const room = await adapter.getRoom(roomId)
    if (room) {
        const roomName =
            room.roomId < 0 && getConfig().removeGroupNameEmotes ? removeGroupNameEmotes(room.roomName) : room.roomName
        await openChatWindow(roomId, roomName)
        // 如果主窗口当前选中的是这个会话，取消选中
        if (ui.getSelectedRoomId() === roomId) {
            ui.chroom(0)
        }
    }
})

/** 检查会话是否在独立窗口打开 */
ipcMain.handle('isRoomInChatWindow', (_, roomId: number) => {
    return isRoomInChatWindow(roomId)
})

/** 聚焦独立聊天窗口 */
ipcMain.on('focusChatWindow', (_, roomId: number) => {
    focusChatWindow(roomId)
})

/** 获取房间信息（供独立窗口使用） */
ipcMain.handle('getRoomInfo', async (_, roomId: number) => {
    return await adapter.getRoom(roomId)
})

/** 独立窗口清除未读 */
ipcMain.on('clearChatWindowUnread', async (_, roomId: number) => {
    await clearRoomUnread(roomId)
})

registerFlashTransferIpc(adapter)
registerFavoriteMediaIpc(adapter)
registerMarketEmoticonIpc(adapter)
