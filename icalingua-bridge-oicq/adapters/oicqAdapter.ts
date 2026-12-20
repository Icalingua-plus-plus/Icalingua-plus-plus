import type {
    FlashTransferProtocolClient,
    FlashTransferRequest,
    FlashTransferResponse,
} from '@icalingua/types/FlashTransfer'
import { flashTransferRequest as runFlashTransferRequest } from '../utils/flashTransfer'
import MongoStorageProvider from '@icalingua/storage-providers/MongoStorageProvider'
import RedisStorageProvider from '@icalingua/storage-providers/RedisStorageProvider'
import SQLStorageProvider from '@icalingua/storage-providers/SQLStorageProvider'
import {
    applyGroupReaction,
    notifyGroupMessageSave,
    readGroupReactions,
    sendGroupReaction,
} from '@icalingua/storage-providers/MessageReactions'
import { createRecentPrivateMessageDeduplicator } from '@icalingua/storage-providers/MessageId'
import { removeMessagesFromStorage } from '../utils/removeMessagesHelper'
import BilibiliMiniApp from '@icalingua/types/BilibiliMiniApp'
import IgnoreChatInfo from '@icalingua/types/IgnoreChatInfo'
import LoginForm from '@icalingua/types/LoginForm'
import type Adapter from '@icalingua/types/Adapter'
import Message, { MessageReactionRequest } from '@icalingua/types/Message'
import MessagePageOptions, { MessagePagination, MessageSearchPagination } from '@icalingua/types/MessagePage'
import RoamingStamp from '@icalingua/types/RoamingStamp'
import Room, { RoomNotifyMode } from '@icalingua/types/Room'
import SearchableFriend from '@icalingua/types/SearchableFriend'
import SendMessageParams from '@icalingua/types/SendMessageParams'
import StorageProvider from '@icalingua/types/StorageProvider'
import StructMessageCard from '@icalingua/types/StructMessageCard'
import { faceIdToLottie } from '@icalingua/types/LottieFaceType'
import type { StickerSearchPage } from '@icalingua/types/StickerSearch'
import { FavoriteRequest, FavoriteResponse, FavoriteProtocolClient } from '@icalingua/types/Favorites'
import { SelfProfileActionResult, SelfProfileResponse } from '@icalingua/types/SelfProfile'
import fs from 'fs'
import crypto from 'crypto'
import {
    Client,
    createClient,
    DeviceEventData,
    FakeMessage,
    FriendAddEventData,
    FriendDecreaseEventData,
    FriendIncreaseEventData,
    FriendInfo,
    FriendPokeEventData,
    FriendMessageRefreshEventData,
    FriendRecallEventData,
    GroupAddEventData,
    GroupAdminEventData,
    GroupEssenceEventData,
    GroupInfo,
    GroupInviteEventData,
    GroupMessageEventData,
    GroupMuteEventData,
    GroupPokeEventData,
    GroupReactionEventData,
    GroupRecallEventData,
    GroupSettingEventData,
    GroupSignEventData,
    GroupTitleEventData,
    GroupTransferEventData,
    LoginErrorEventData,
    MemberBaseInfo,
    MemberDecreaseEventData,
    MemberIncreaseEventData,
    MemberInfo,
    MessageElem,
    MessageEventData,
    OfflineEventData,
    jce,
    pb,
    PrivateMessageEventData,
    QrcodeEventData,
    Ret,
    Sendable,
    SliderEventData,
    SyncMessageEventData,
    SyncReadedEventData,
    SyncRemarkEventData,
    LoginAuthEventData,
} from 'oicq-icalingua-plus-plus'
import path from 'path'
import { Socket } from 'socket.io'
import { config, saveUserConfig, userConfig } from '../providers/configManager'
import { broadcast, broadcastDatabaseUpgradeProgress } from '../providers/socketIoProvider'
import clients from '../utils/clients'
import createRoom from '../utils/createRoom'
import formatDate from '../utils/formatDate'
import getImageUrlByMd5 from '../utils/getImageUrlByMd5'
import getSysInfo from '../utils/getSysInfo'
import createProcessMessage, { registerSilkDecodeCompleter } from '../utils/processMessage'
import {
    getMediaPartIndex,
    shiftMediaOrdersAfterTextReplacement,
    splitContentByMediaOrder,
} from '../utils/messageMediaOrder'
import sleep from '../utils/sleep'
import { convertLegacyIcalinguaAt, decodeIcalinguaAtName, findIcalinguaAtMarkup } from '../utils/icalinguaAt'
import ChatGroup from '@icalingua/types/ChatGroup'
import SpecialFeature from '@icalingua/types/SpecialFeature'
import formatDuration from '../utils/formatDuration'
import { deleteUploadedFile, getUploadedFilePath, getUploadedFileName } from '../utils/uploadFileManager'
import { uploadGroupFileReliable } from '../utils/gfsUpload'
import { cleanProfileText } from '../utils/cleanProfileText'
import { inferNotifyMode, normalizeNotifyMode, notifyModeToPriority, priorityToNotifyMode } from '../utils/notifyMode'
import { encodeAudioBufferToSilk } from '../utils/silkEncode'
import md5 from 'md5'

let bot: Client
let storage: StorageProvider
let loginForm: LoginForm
let loginError: boolean = false
let _sendPrivateMsg: {
    (user_id: number, message: Sendable, auto_escape?: boolean): Promise<Ret<{ message_id: string }>>
}

let lastReceivedMessageInfo = {
    timestamp: 0,
    id: 0,
}

let isAutoFetching = false
const recentPrivateMessageDeduplicator = createRecentPrivateMessageDeduplicator()

const isValidOicqMessageId = (messageId: unknown): messageId is string => {
    if (typeof messageId !== 'string') return false
    const trimmed = messageId.trim()
    if (!trimmed || /\s/.test(trimmed)) return false
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) return false
    const len = Buffer.from(trimmed, 'base64').length
    return len === 17 || len === 21
}

const assertOicqRet = (ret: any, fallbackMessage: string) => {
    if (ret && typeof ret === 'object' && (ret.error || ('retcode' in ret && ret.retcode !== 0 && ret.retcode !== 1))) {
        throw new Error(ret.error?.message || `${fallbackMessage} (${ret.retcode})`)
    }
}

const sendOnlineState = (target?: Socket) => {
    clients.sendOnlineData(
        {
            online: bot.isOnline(),
            canSearchEmoticons: typeof bot.searchEmoticons === 'function',
            canSetMessageReaction: true,
            nick: bot.nickname,
            uin: bot.uin,
            sysInfo: getSysInfo(),
            bkn: bot.bkn,
        },
        target,
    )
}

// 群成员信息缓存
const MEMBER_CACHE_TTL = 5 * 60 * 1000 // 5分钟
const memberInfoCache = new Map<string, { info: MemberInfo; timestamp: number }>()
const groupMsgMaskCache = new Map<number, RoomNotifyMode>()

const fetchQQGroupMsgMasks = async (): Promise<Map<number, RoomNotifyMode>> => {
    if (!bot || !bot.isOnline()) return new Map()
    const masks = new Map<number, RoomNotifyMode>()
    let cookie: Buffer | null = null
    const maxPages = 20
    for (let page = 0; page < maxPages; page++) {
        const GetTroopListReqV2Simplify = jce.encodeStruct([bot.uin, 0, cookie, [], 1, 8, 0, 1, 1], undefined)
        const extra = {
            req_id: ((bot as any).seq_id || 0) + 1,
            service: 'mqq.IMService.FriendListServiceServantObj',
            method: 'GetTroopListReqV2Simplify',
        }
        const body = jce.encodeWrapper({ GetTroopListReqV2Simplify }, extra as any)
        const blob = await bot.sendUni('friendlist.GetTroopListReqV2', body, 10)
        const nested = jce.decode(blob)
        const list = Array.isArray(nested?.[5]) ? nested[5] : []
        for (const v of list) {
            const groupId = Number(v?.[1])
            const rawMask = Number(v?.[30])
            if (!Number.isFinite(groupId) || groupId <= 0) continue
            const mode = normalizeNotifyMode(rawMask, true)
            if (mode !== undefined) {
                masks.set(groupId, mode)
                groupMsgMaskCache.set(groupId, mode)
            }
        }
        const nextCookie = nested?.[6]
        if (!Buffer.isBuffer(nextCookie) || nextCookie.length === 0) break
        cookie = nextCookie
    }
    return masks
}

const syncQQNotificationSettings = async (): Promise<{ ok: boolean; syncedGroups: number; error?: string }> => {
    if (!bot || !bot.isOnline() || !storage) {
        return { ok: false, syncedGroups: 0, error: '当前未登录或存储未就绪' }
    }
    try {
        const masks = await fetchQQGroupMsgMasks()
        const dist: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0 }
        for (const mode of masks.values()) {
            dist[mode] = (dist[mode] || 0) + 1
        }
        const rooms = await storage.getAllRooms()
        let syncedGroups = 0
        for (const room of rooms) {
            if (room.roomId >= 0) continue
            const groupId = -room.roomId
            const mask = masks.get(groupId)
            if (mask !== undefined && room.notifyMode !== mask) {
                await storage.updateRoom(room.roomId, {
                    notifyMode: mask,
                    priority: notifyModeToPriority(mask, true),
                })
                syncedGroups++
            }
        }
        console.log(
            `[syncQQNotificationSettings] fetched=${masks.size} dist=${JSON.stringify(dist)} updated=${syncedGroups}`,
        )
        if (syncedGroups > 0) {
            await clients.refreshRooms(storage)
        }
        return { ok: true, syncedGroups }
    } catch (error) {
        console.error('同步 QQ 通知设置失败:', error)
        return { ok: false, syncedGroups: 0, error: error instanceof Error ? error.message : String(error) }
    }
}

const toPbArray = (val: any): any[] => (Array.isArray(val) ? val : val ? [val] : [])

const pbValueToBuffer = (val: any): Buffer => {
    if (Buffer.isBuffer(val)) return val
    if (val && typeof val.toBuffer === 'function') return val.toBuffer()
    if (typeof val === 'string') return Buffer.from(val, 'utf8')
    return Buffer.alloc(0)
}

const parseOidb0xfe1Profile = async (
    uin: number,
): Promise<{ nickname?: string; signature?: string; sex?: string; age?: number; birthday?: string }> => {
    try {
        const body = pb.encode({
            1: uin,
            3: {
                1: [102, 20002, 20009, 20031],
            },
        })
        const rsp = await (bot as any).sendOidbSvcTrpcTcp('OidbSvcTrpcTcp.0xfe1_2', body)
        const fields = rsp?.[1]?.[2]
        if (!fields) return {}

        let nickname = ''
        let signature = ''
        let sex = ''
        let age = 0
        let birthday = ''

        for (const item of toPbArray(fields[1])) {
            const key = Number(item?.[1])
            const val = Number(item?.[2])
            if (key === 20009) {
                if (val === 1) sex = 'male'
                else if (val === 2) sex = 'female'
            }
        }

        for (const item of toPbArray(fields[2])) {
            const key = Number(item?.[1])
            const buf = pbValueToBuffer(item?.[2])
            if (!buf.length) continue
            if (key === 102) {
                signature = cleanProfileText(buf.toString('utf8'))
            } else if (key === 20002) {
                nickname = cleanProfileText(buf.toString('utf8'))
            } else if (key === 20031 && buf.length >= 4) {
                const year = (buf[0] << 8) | buf[1]
                const month = buf[2]
                const day = buf[3]
                if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
                    const currentYear = new Date().getFullYear()
                    if (year >= 1900 && year <= currentYear) {
                        birthday = `${year}年${month}月${day}日`
                        const now = new Date()
                        let calcAge = now.getFullYear() - year
                        if (now.getMonth() + 1 < month || (now.getMonth() + 1 === month && now.getDate() < day)) {
                            calcAge -= 1
                        }
                        if (calcAge > 0 && calcAge < 150) {
                            age = calcAge
                        }
                    } else {
                        birthday = `${month}月${day}日`
                    }
                }
            }
        }

        return { nickname, signature, sex, age, birthday }
    } catch {
        return {}
    }
}

type CookiesDomain =
    | 'tenpay.com'
    | 'docs.qq.com'
    | 'office.qq.com'
    | 'connect.qq.com'
    | 'vip.qq.com'
    | 'mail.qq.com'
    | 'qzone.qq.com'
    | 'gamecenter.qq.com'
    | 'mma.qq.com'
    | 'game.qq.com'
    | 'qqweb.qq.com'
    | 'openmobile.qq.com'
    | 'qun.qq.com'
    | 'ti.qq.com'

//region event handlers
const eventHandlers = {
    async onQQMessage(data: MessageEventData | SyncMessageEventData) {
        if (!recentPrivateMessageDeduplicator.claim(data.message_id)) return
        if (data.time !== lastReceivedMessageInfo.timestamp) {
            lastReceivedMessageInfo.timestamp = data.time
            lastReceivedMessageInfo.id = 0
        }
        const now = new Date(data.time * 1000)
        const groupId = (data as GroupMessageEventData).group_id
        const senderId = data.sender.user_id
        let roomId = groupId ? -groupId : data.user_id
        if (await storage.isChatIgnored(roomId)) return
        const isSelfMsg = bot.uin === senderId
        let senderName: string
        if (groupId && (<GroupMessageEventData>data).anonymous)
            senderName = (<GroupMessageEventData>data).anonymous.name
        else if (groupId && isSelfMsg) senderName = 'You'
        else if (groupId) senderName = (data.sender as MemberBaseInfo).card || data.sender.nickname
        else senderName = (data.sender as FriendInfo).remark || data.sender.nickname
        let roomName = 'group_name' in data ? data.group_remark || data.group_name : senderName

        const message: Message = {
            senderId: senderId,
            username: senderName,
            content: '',
            timestamp: formatDate('hh:mm:ss', now),
            date: formatDate('yyyy/MM/dd', now),
            _id: data.message_id,
            ...readGroupReactions(data),
            role: (data.sender as MemberBaseInfo).role,
            title: groupId && (<GroupMessageEventData>data).anonymous ? '匿名' : (data.sender as MemberBaseInfo).title,
            files: [],
            anonymousId:
                groupId && (<GroupMessageEventData>data).anonymous ? (<GroupMessageEventData>data).anonymous.id : null,
            anonymousflag:
                groupId && (<GroupMessageEventData>data).anonymous
                    ? (<GroupMessageEventData>data).anonymous.flag
                    : null,
            bubble_id: data.bubble_id,
            subid: data.sender['subid'],
        }

        let room = await storage.getRoom(roomId)
        if (!room) {
            if (groupId) {
                const group = bot.gl.get(groupId)
                if (group) {
                    roomName = group.group_remark || group.group_name
                }
            } else if (data.post_type === 'sync') {
                const info = await adapter.getFriendInfo(data.user_id)
                roomName = info.remark || info.nickname
            }
            // create room
            room = createRoom(roomId, roomName)
            if (groupId && config.autoSyncNotificationSettings === true) {
                const initialMode = groupMsgMaskCache.get(groupId) ?? ((data as GroupMessageEventData).block ? 3 : 1)
                room.notifyMode = initialMode
                room.priority = notifyModeToPriority(initialMode, true)
            }
            await storage.addRoom(room)
        } else {
            if (!room.roomName.startsWith(roomName) && data.post_type === 'message') {
                room.roomName = roomName
            }
        }

        //begin process msg
        const lastMessage = {
            content: '',
            timestamp: formatDate('hh:mm', now),
            username: senderName,
            userId: senderId,
        }
        ////process message////
        await processMessage(data.message, message, lastMessage, roomId)

        // 鬼知道服务器改了什么，收到的语言消息有时候没有 url，尝试重新获取
        if (message.content === '[无法处理的语音]undefined') {
            const regetMsg = await adapter.getMsg(data.message_id)
            if (!regetMsg.error && regetMsg.data) {
                message.content = ''
                Object.assign(message, readGroupReactions(regetMsg.data))
                await processMessage(regetMsg.data.message, message, lastMessage, roomId)
            }
        }

        // 自动回复消息作为小通知短暂显示
        if ('auto_reply' in data && data.auto_reply) {
            clients.message(message.content)
            return
        }

        const at = message.at
        if (at) {
            room.at = at
            room.atMessageId = String(message._id)
        }

        if (!room.priority) {
            room.priority = groupId ? 2 : 4
        }

        //可能要发通知，所以由客户端来决定
        let image
        if (message.file && message.file.type.startsWith('image/')) image = message.file.url
        broadcast('notify', {
            priority: room.priority,
            notifyMode: inferNotifyMode(room),
            roomId,
            at,
            isSelfMsg,
            image,
            data: {
                title: room.roomName,
                body: (groupId ? senderName + ': ' : '') + lastMessage.content,
                hasReply: true,
                replyPlaceholder: 'Reply to ' + room.roomName,
            },
        })

        if (isSelfMsg) {
            room.unreadCount = 0
            room.at = false
        } else room.unreadCount++
        if (!room.at) room.atMessageId = null
        // 加上同一秒收到消息的id，防止消息乱序
        room.utime = data.time * 1000 + lastReceivedMessageInfo.id
        room.lastMessage = lastMessage
        message.time = data.time * 1000 + lastReceivedMessageInfo.id
        lastReceivedMessageInfo.id++
        if (await storage.isChatIgnored(senderId)) message.hide = true
        clients.addMessage(room.roomId, message)
        await storage.updateRoom(roomId, room)
        clients.updateRoom(room)
        const saveMessage = storage.addMessage(roomId, message)
        if ('group_id' in data && data.group_id && data.seqid)
            notifyGroupMessageSave(storage, data.group_id, data.seqid, saveMessage).catch((error) =>
                console.error(error),
            )
        if (config.custom && data.post_type === 'message') {
            try {
                require('../custom').onMessage(data, bot, { storage, ui: clients })
            } catch (e) {
                clients.messageError('自定义插件出错')
                console.error(e)
            }
        }
    },
    async onQQMessageRefresh({ message: data }: FriendMessageRefreshEventData) {
        try {
            const roomId = data.user_id
            if (await storage.isChatIgnored(roomId)) return
            const existing = await storage.getMessage(roomId, data.message_id)
            if (!existing) return

            const messageId = String(existing._id)
            const message: Message = {
                ...existing,
                content: '',
                markdown: false,
                files: [],
                file: null,
                button_rows: [],
            }
            await processMessage(data.message, message, {}, roomId)
            const { content, markdown, files, file, button_rows } = message
            const patch = { content, markdown, files, file, button_rows }
            await storage.updateMessage(roomId, messageId, patch)
            clients.renewMessage(roomId, messageId, patch)
        } catch (error) {
            console.error(error)
        }
    },
    friendRecall(data: FriendRecallEventData) {
        const recallInfo = {
            time: Date.now(),
            operator_id: String(data.operator_id),
        }
        //clients.deleteMessage(data.message_id)
        clients.renewMessage(data.user_id, data.message_id, {
            deleted: true,
            reveal: false,
            recallInfo: JSON.stringify(recallInfo),
        })
        storage.updateMessage(data.user_id, data.message_id, {
            deleted: true,
            reveal: false,
            recallInfo: JSON.stringify(recallInfo),
        })
    },
    async groupRecall(data: GroupRecallEventData) {
        const operator = (await bot.getGroupMemberInfo(data.group_id, data.operator_id)).data
        const recallInfo = {
            time: Date.now(),
            operator_id: String(data.operator_id),
        }
        if (operator) {
            recallInfo.operator_id = `${operator.card || operator.nickname}(${data.operator_id})`
        }
        //clients.deleteMessage(data.message_id)
        clients.renewMessage(-data.group_id, data.message_id, {
            deleted: true,
            reveal: false,
            recallInfo: JSON.stringify(recallInfo),
        })
        storage.updateMessage(-data.group_id, data.message_id, {
            deleted: true,
            reveal: false,
            recallInfo: JSON.stringify(recallInfo),
        })
    },
    groupReaction(data: GroupReactionEventData) {
        applyGroupReaction(storage, bot.uin, data, clients.renewMessage, (id) => bot.getMsg(id)).catch((error) =>
            console.error(error),
        )
    },
    online() {
        clients.setOnline()
    },
    onOffline(data: OfflineEventData) {
        clients.setOffline(data.message)
        const onlineInterval = setInterval(() => {
            if (bot.isOnline()) {
                clients.setOnline()
                clearInterval(onlineInterval)
            }
        }, 1000 * 10)
    },
    async friendPoke(data: FriendPokeEventData) {
        const roomId = data.operator_id == bot.uin ? data.user_id : data.operator_id
        if (await storage.isChatIgnored(roomId)) return
        const room = await storage.getRoom(roomId)
        if (room) {
            room.utime = data.time * 1000
            let msg = ''
            if (data.operator_id != bot.uin) msg += room.roomName
            else msg += '你'
            msg += data.action
            if (data.operator_id == data.target_id) msg += '自己'
            else if (data.target_id != bot.uin) msg += room.roomName
            else msg += '你'
            if (data.suffix) msg += data.suffix
            room.lastMessage = {
                content: msg,
                username: null,
                timestamp: formatDate('hh:mm'),
                userId: data.operator_id,
            }
            const message: Message = {
                username: '',
                content: msg,
                senderId: data.operator_id,
                timestamp: formatDate('hh:mm:ss'),
                date: formatDate('yyyy/MM/dd'),
                _id: data.time,
                system: true,
                time: data.time * 1000,
                files: [],
            }
            clients.addMessage(roomId, message)
            clients.updateRoom(room)
            storage.updateRoom(room.roomId, room)
            storage.addMessage(roomId, message)
        }
    },
    async groupPoke(data: GroupPokeEventData) {
        if (await storage.isChatIgnored(-data.group_id)) return
        const room = await storage.getRoom(-data.group_id)
        if (room) {
            room.utime = data.time * 1000
            const operatorObj = (await bot.getGroupMemberInfo(data.group_id, data.operator_id, false)).data
            const operator = operatorObj
                ? operatorObj.card
                    ? operatorObj.card
                    : operatorObj.nickname
                : data.operator_id
            const userObj = (await bot.getGroupMemberInfo(data.group_id, data.user_id, false)).data
            const user = userObj ? (userObj.card ? userObj.card : userObj.nickname) : data.user_id
            let msg = ''
            if (data.operator_id !== bot.uin) msg += operator
            else msg += '你'
            msg += data.action
            if (data.user_id !== bot.uin) msg += user
            else if (data.operator_id === bot.uin) msg += '自己'
            else msg += '你'
            if (data.suffix) msg += data.suffix
            room.lastMessage = {
                content: msg,
                username: null,
                timestamp: formatDate('hh:mm'),
                userId: data.operator_id,
            }
            const message: Message = {
                username: '',
                content: msg,
                senderId: data.operator_id,
                timestamp: formatDate('hh:mm:ss'),
                date: formatDate('yyyy/MM/dd'),
                _id: `poke-${data.time * 1000}-${data.group_id}-${data.user_id}`,
                system: true,
                time: data.time * 1000,
                files: [],
            }
            clients.addMessage(room.roomId, message)
            clients.updateRoom(room)
            storage.updateRoom(room.roomId, room)
            storage.addMessage(room.roomId, message)
        }
    },
    async groupSign(data: GroupSignEventData) {
        console.log(data)
        if (await storage.isChatIgnored(-data.group_id)) return
        const room = await storage.getRoom(-data.group_id)
        if (room) {
            room.utime = data.time * 1000
            let msg = `${data.nickname} (${data.user_id}) ${data.sign_text}`
            room.lastMessage = {
                content: msg,
                username: null,
                timestamp: formatDate('hh:mm'),
                userId: data.user_id,
            }
            const message: Message = {
                username: '',
                content: msg,
                senderId: data.user_id,
                timestamp: formatDate('hh:mm:ss'),
                date: formatDate('yyyy/MM/dd'),
                _id: `sign-${data.time * 1000}-${data.group_id}-${data.user_id}`,
                system: true,
                time: data.time * 1000,
                files: [],
            }
            clients.addMessage(room.roomId, message)
            clients.updateRoom(room)
            storage.updateRoom(room.roomId, room)
            storage.addMessage(room.roomId, message)
        }
    },
    async groupEssence(data: GroupEssenceEventData) {
        console.log(data)
        if (await storage.isChatIgnored(-data.group_id)) return
        const room = await storage.getRoom(-data.group_id)
        if (room) {
            room.utime = data.time * 1000
            let msg = `${data.user_name} (${data.user_id}) 的消息被 ${data.operator_name} (${data.operator_id}) ${
                data.add ? '设为' : '移出'
            }精华消息`
            room.lastMessage = {
                content: msg,
                username: null,
                timestamp: formatDate('hh:mm'),
                userId: data.user_id,
            }
            const message: Message = {
                username: '',
                content: msg,
                senderId: 10000,
                timestamp: formatDate('hh:mm:ss'),
                date: formatDate('yyyy/MM/dd'),
                _id: `essence-${data.time * 1000}-${data.group_id}-${data.user_id}-${data.seq}`,
                system: true,
                time: data.time * 1000,
                files: [],
            }
            clients.addMessage(room.roomId, message)
            clients.updateRoom(room)
            storage.updateRoom(room.roomId, room)
            storage.addMessage(room.roomId, message)
        }
    },
    async groupMemberIncrease(data: MemberIncreaseEventData) {
        const now = new Date(data.time * 1000)
        const groupId = data.group_id
        const senderId = data.user_id
        const roomId = -groupId
        if (await storage.isChatIgnored(roomId)) return
        const message: Message = {
            _id: `${now.getTime()}-${groupId}-${senderId}`,
            content: `${data.nickname} (${data.user_id}) 加入了本群`,
            username: data.nickname,
            senderId,
            time: data.time * 1000,
            timestamp: formatDate('hh:mm:ss', now),
            date: formatDate('yyyy/MM/dd', now),
            system: true,
            files: [],
        }
        let room = await storage.getRoom(roomId)
        if (!room) {
            const group = bot.gl.get(groupId)
            let roomName = groupId.toString()
            if (group && (group.group_remark || group.group_name)) {
                roomName = group.group_remark || group.group_name
            }
            // create room
            room = createRoom(roomId, roomName)
            await storage.addRoom(room)
        }
        room.utime = data.time * 1000
        room.lastMessage = {
            content: message.content,
            username: '',
            timestamp: formatDate('hh:mm', now),
            userId: senderId,
        }
        clients.addMessage(roomId, message)
        clients.updateRoom(room)
        storage.updateRoom(roomId, room)
        storage.addMessage(roomId, message)
    },
    async groupMemberDecrease(data: MemberDecreaseEventData) {
        const now = new Date(data.time * 1000)
        const groupId = data.group_id
        const senderId = data.user_id
        const operator = (await bot.getGroupMemberInfo(groupId, data.operator_id)).data
        let roomId = -groupId
        if (await storage.isChatIgnored(roomId)) return
        const message: Message = {
            _id: `${now.getTime()}-${groupId}-${senderId}`,
            content: data.dismiss
                ? '群解散了'
                : (data.member ? (data.member.card ? data.member.card : data.member.nickname) : data.user_id) +
                  (data.operator_id === data.user_id
                      ? ` (${data.user_id}) 离开了本群`
                      : ` (${data.user_id}) 被 ${
                            operator ? (operator.card ? operator.card : operator.nickname) : data.operator_id
                        } (${data.operator_id}) 踢了`),
            username: data.member
                ? data.member.card
                    ? data.member.card
                    : data.member.nickname
                : data.user_id.toString(),
            senderId: data.operator_id,
            time: data.time * 1000,
            timestamp: formatDate('hh:mm:ss', now),
            date: formatDate('yyyy/MM/dd', now),
            system: true,
            files: [],
        }
        let room = await storage.getRoom(roomId)
        if (!room) {
            const group = bot.gl.get(groupId)
            let roomName = groupId.toString()
            if (group && (group.group_remark || group.group_name)) {
                roomName = group.group_remark || group.group_name
            }
            // create room
            room = createRoom(roomId, roomName)
            await storage.addRoom(room)
        }
        room.utime = data.time * 1000
        room.lastMessage = {
            content: message.content,
            username: '',
            timestamp: formatDate('hh:mm', now),
            userId: data.operator_id,
        }
        clients.addMessage(roomId, message)
        clients.updateRoom(room)
        storage.updateRoom(roomId, room)
        storage.addMessage(roomId, message)
    },
    async groupMute(data: GroupMuteEventData) {
        console.log(data)
        const roomId = -data.group_id
        if (await storage.isChatIgnored(roomId)) return
        const now = new Date(data.time * 1000)
        const operator = (await bot.getGroupMemberInfo(data.group_id, data.operator_id)).data
        let mutedUserName: string
        let muteAll = false
        if (data.user_id === 0) muteAll = true
        else if (data.user_id === 80000000) mutedUserName = data.nickname
        else {
            const mutedUser = (await bot.getGroupMemberInfo(data.group_id, data.user_id)).data
            mutedUserName = mutedUser ? mutedUser.card || mutedUser.nickname : data.user_id.toString()
        }
        let content = `${operator ? operator.card || operator.nickname : data.operator_id}(${data.operator_id}) `
        if (muteAll && data.duration > 0) content += '开启了全员禁言'
        else if (muteAll) content += '关闭了全员禁言'
        else if (data.duration === 0) content += `将 ${mutedUserName}(${data.user_id}) 解除禁言`
        else content += `禁言 ${mutedUserName}(${data.user_id}) ${formatDuration(data.duration)}`
        const message: Message = {
            _id: `mute-${now.getTime()}-${data.user_id}-${data.operator_id}`,
            content,
            username: operator ? operator.card || operator.nickname : data.operator_id.toString(),
            senderId: data.operator_id,
            time: data.time * 1000,
            timestamp: formatDate('hh:mm:ss', now),
            date: formatDate('yyyy/MM/dd', now),
            system: true,
            files: [],
        }
        let room = await storage.getRoom(roomId)
        if (!room) {
            const group = bot.gl.get(data.group_id)
            let roomName = data.group_id.toString()
            if (group && (group.group_remark || group.group_name)) {
                roomName = group.group_remark || group.group_name
            }
            // create room
            room = createRoom(roomId, roomName)
            await storage.addRoom(room)
        }
        room.utime = data.time * 1000
        room.lastMessage = {
            content: message.content,
            username: '',
            timestamp: formatDate('hh:mm', new Date(data.time)),
            userId: data.operator_id,
        }
        clients.addMessage(roomId, message)
        clients.updateRoom(room)
        storage.updateRoom(roomId, room)
        storage.addMessage(roomId, message)
    },
    async groupSetting(data: GroupSettingEventData) {
        console.log(data)
        const roomId = -data.group_id
        if (await storage.isChatIgnored(roomId)) return
        const enableMap = new Map<string, string>([
            ['enable_guest', '游客查看消息'],
            ['enable_anonymous', '群内匿名聊天'],
            ['enable_upload_album', '群员上传相册'],
            ['enable_upload_file', '群员上传文件'],
            ['enable_temp_chat', '群内临时会话'],
            ['enable_new_group', '群员发起新群'],
            ['enable_show_honor', '显示群员荣誉'],
            ['enable_show_level', '显示群员等级'],
            ['enable_show_title', '显示群员头衔'],
            ['enable_confess', '群内坦白说'],
        ])
        const now = new Date(data.time * 1000)
        const enableKeys = Object.keys(data).filter((key) => enableMap.has(key))
        let content = '管理员修改了群设置:'
        if (data.user_id) {
            try {
                const operator = (await bot.getGroupMemberInfo(data.group_id, data.user_id)).data
                content = `${operator ? operator.card || operator.nickname : data.user_id}(${
                    data.user_id
                }) 修改了群设置:`
            } catch (e) {}
        }
        let keys = ''
        for (const key of enableKeys) {
            content += ` ${data[key] ? '允许' : '禁止'}${enableMap.get(key)}`
            keys += key
        }
        if (data.avatar) {
            content += ' 群头像已变更'
        }
        const message: Message = {
            _id: `setting-${now.getTime()}-${data.group_id}-${keys}`,
            content,
            username: '群系统信息',
            senderId: 10000,
            time: data.time * 1000,
            timestamp: formatDate('hh:mm:ss', now),
            date: formatDate('yyyy/MM/dd', now),
            system: true,
            files: [],
        }
        let room = await storage.getRoom(roomId)
        const group = bot.gl.get(data.group_id)
        if (!room) {
            let roomName = data.group_id.toString()
            if (group && (group.group_remark || group.group_name)) {
                roomName = group.group_remark || group.group_name
            }
            // create room
            room = createRoom(roomId, roomName)
            await storage.addRoom(room)
        }
        if (data.group_name && data.group_name !== room.roomName) {
            room.roomName = (group && group.group_remark) || data.group_name
            message.content += ` 群名变更为 ${data.group_name}`
        } else if (data.group_name && data.group_name === room.roomName) return
        room.utime = data.time * 1000
        room.lastMessage = {
            content: message.content,
            username: '',
            timestamp: formatDate('hh:mm', new Date(data.time)),
        }
        clients.addMessage(roomId, message)
        clients.updateRoom(room)
        storage.updateRoom(roomId, room)
        storage.addMessage(roomId, message)
    },
    async groupTitle(data: GroupTitleEventData) {
        console.log(data)
        const roomId = -data.group_id
        if (await storage.isChatIgnored(roomId)) return
        const now = new Date(data.time * 1000)
        let content = `恭喜 ${data.nickname}(${data.user_id}) 获得群主授予的 ${data.title} 头衔`
        const message: Message = {
            _id: `title-${now.getTime()}-${data.group_id}-${data.user_id}`,
            content,
            username: '群系统信息',
            senderId: 10000,
            time: data.time * 1000,
            timestamp: formatDate('hh:mm:ss', now),
            date: formatDate('yyyy/MM/dd', now),
            system: true,
            files: [],
        }
        let room = await storage.getRoom(roomId)
        if (!room) {
            const group = bot.gl.get(data.group_id)
            let roomName = data.group_id.toString()
            if (group && (group.group_remark || group.group_name)) {
                roomName = group.group_remark || group.group_name
            }
            // create room
            room = createRoom(roomId, roomName)
            await storage.addRoom(room)
        }
        room.utime = data.time * 1000
        room.lastMessage = {
            content: message.content,
            username: '',
            timestamp: formatDate('hh:mm', now),
        }
        clients.addMessage(roomId, message)
        clients.updateRoom(room)
        storage.updateRoom(roomId, room)
        storage.addMessage(roomId, message)
    },
    async groupAdmin(data: GroupAdminEventData) {
        console.log(data)
        const roomId = -data.group_id
        if (await storage.isChatIgnored(roomId)) return
        const now = new Date(data.time * 1000)
        const newAdmin = (await bot.getGroupMemberInfo(data.group_id, data.user_id)).data
        let content = data.set
            ? `群主设置 ${newAdmin ? newAdmin.card || newAdmin.nickname : data.user_id} 为管理员`
            : `群主取消了 ${newAdmin ? newAdmin.card || newAdmin.nickname : data.user_id} 的管理员资格`
        const message: Message = {
            _id: `admin-${now.getTime()}-${data.group_id}-${data.user_id}`,
            content,
            username: '群系统信息',
            senderId: 10000,
            time: data.time * 1000,
            timestamp: formatDate('hh:mm:ss', now),
            date: formatDate('yyyy/MM/dd', now),
            system: true,
            files: [],
        }
        let room = await storage.getRoom(roomId)
        if (!room) {
            const group = bot.gl.get(data.group_id)
            let roomName = data.group_id.toString()
            if (group && (group.group_remark || group.group_name)) {
                roomName = group.group_remark || group.group_name
            }
            // create room
            room = createRoom(roomId, roomName)
            await storage.addRoom(room)
        }
        room.utime = data.time * 1000
        room.lastMessage = {
            content: message.content,
            username: '',
            timestamp: formatDate('hh:mm', new Date(data.time)),
        }
        clients.addMessage(roomId, message)
        clients.updateRoom(room)
        storage.updateRoom(roomId, room)
        storage.addMessage(roomId, message)
    },
    async groupTransfer(data: GroupTransferEventData) {
        console.log(data)
        const roomId = -data.group_id
        if (await storage.isChatIgnored(roomId)) return
        const now = new Date(data.time * 1000)
        const operator = (await bot.getGroupMemberInfo(data.group_id, data.operator_id)).data
        const transferredUser = (await bot.getGroupMemberInfo(data.group_id, data.user_id)).data
        let content = `${operator ? operator.card || operator.nickname : data.operator_id}(${
            data.operator_id
        }) 将群转让给了 ${transferredUser ? transferredUser.card || transferredUser.nickname : data.user_id}(${
            data.user_id
        })`
        const message: Message = {
            _id: `transfer-${now.getTime()}-${data.user_id}-${data.operator_id}`,
            content,
            username: operator ? operator.card || operator.nickname : data.operator_id.toString(),
            senderId: data.operator_id,
            time: data.time * 1000,
            timestamp: formatDate('hh:mm:ss', now),
            date: formatDate('yyyy/MM/dd', now),
            system: true,
            files: [],
        }
        let room = await storage.getRoom(roomId)
        if (!room) {
            const group = bot.gl.get(data.group_id)
            let roomName = data.group_id.toString()
            if (group && (group.group_remark || group.group_name)) {
                roomName = group.group_remark || group.group_name
            }
            // create room
            room = createRoom(roomId, roomName)
            await storage.addRoom(room)
        }
        room.utime = data.time * 1000
        room.lastMessage = {
            content: message.content,
            username: '',
            timestamp: formatDate('hh:mm', new Date(data.time)),
            userId: data.operator_id,
        }
        clients.addMessage(roomId, message)
        clients.updateRoom(room)
        storage.updateRoom(roomId, room)
        storage.addMessage(roomId, message)
    },
    async requestAdd(data: FriendAddEventData | GroupAddEventData | GroupInviteEventData) {
        //console.log(data)
        clients.sendAddRequest(data)
    },
    async syncRead(data: SyncReadedEventData) {
        const roomId = data.sub_type === 'group' ? -data.group_id : data.user_id
        await clients.clearRoomUnread(storage, roomId)
    },
    async syncRemark(data: SyncRemarkEventData) {
        if (data.sub_type === 'group') {
            const roomId = -data.group_id
            const room = await storage.getRoom(roomId)
            if (room) {
                room.roomName = data.remark || bot.gl.get(data.group_id).group_name
                clients.updateRoom(room)
                storage.updateRoom(roomId, room)
            }
        } else {
            const roomId = data.user_id
            const room = await storage.getRoom(roomId)
            if (room) {
                room.roomName = data.remark || bot.fl.get(data.user_id).nickname
                clients.updateRoom(room)
                storage.updateRoom(roomId, room)
            }
        }
    },
    //TODO 这里应该有好多重复代码的说，应该可以合并一下
    async friendIncrease(data: FriendIncreaseEventData) {
        const now = new Date(data.time * 1000)
        const senderId = data.user_id
        const roomId = senderId
        if (!roomId) return
        const roomName = data.nickname
        const message: Message = {
            _id: `${now.getTime()}-${senderId}-friendIncrease`,
            content: '你们成为了好友',
            username: data.nickname,
            senderId,
            time: data.time * 1000,
            timestamp: formatDate('hh:mm:ss', now),
            date: formatDate('yyyy/MM/dd', now),
            system: true,
            files: [],
        }
        let room = await storage.getRoom(roomId)
        if (!room) {
            // create room
            room = createRoom(roomId, roomName)
            await storage.addRoom(room)
        }
        room.utime = data.time * 1000
        room.lastMessage = {
            content: message.content,
            username: '',
            timestamp: formatDate('hh:mm', now),
            userId: senderId,
        }
        clients.addMessage(roomId, message)
        clients.updateRoom(room)
        storage.updateRoom(roomId, room)
        storage.addMessage(roomId, message)
    },
    async friendDecrease(data: FriendDecreaseEventData) {
        const now = new Date(data.time * 1000)
        const senderId = data.user_id
        const roomId = senderId
        if (!roomId) return
        const roomName = data.nickname
        const message: Message = {
            _id: `${now.getTime()}-${senderId}-friendIncrease`,
            content: '好友已删除',
            username: data.nickname,
            senderId,
            time: data.time * 1000,
            timestamp: formatDate('hh:mm:ss', now),
            date: formatDate('yyyy/MM/dd', now),
            system: true,
            files: [],
        }
        let room = await storage.getRoom(roomId)
        if (!room) {
            // create room
            room = createRoom(roomId, roomName)
            await storage.addRoom(room)
        }
        room.utime = data.time * 1000
        room.lastMessage = {
            content: message.content,
            username: '',
            timestamp: formatDate('hh:mm', now),
            userId: senderId,
        }
        clients.addMessage(roomId, message)
        clients.updateRoom(room)
        storage.updateRoom(roomId, room)
        storage.addMessage(roomId, message)
    },
}
let initializingStorage = false
const loginHandlers = {
    async onSucceed() {
        if (initializingStorage) return
        if (!adapter.loggedIn) {
            initializingStorage = true
            await initStorage()
            attachEventHandler()
            adapter.loggedIn = true
            initializingStorage = false
            setInterval(() => void adapter.sendOnlineData().catch(console.error), 1000 * 60)
            userConfig.account = loginForm
            saveUserConfig()
        }
        console.log('上线成功')
        void adapter.sendOnlineData().catch((error) => console.error('发送上线数据失败:', error))
        // 默认关闭自动同步，避免每次重连覆写用户本地的群通知优先级与模式配置
        if (config.autoSyncNotificationSettings === true) {
            void syncQQNotificationSettings()
        }
        if (loginForm.onlineStatus) {
            void bot.setOnlineStatus(loginForm.onlineStatus).catch((error) => console.error('设置在线状态失败:', error))
        }

        await sleep(3000)
        await adapter.fetch7DaysHistory()
    },
    verify(data: DeviceEventData) {
        console.log(data)
        broadcast('login-smsCodeVerify', data)
    },
    auth(data: LoginAuthEventData) {
        console.log(data)
        broadcast('login-verify', data)
    },
    qrcode(data: QrcodeEventData) {
        const url = 'data:image/png;base64,' + data.image.toString('base64')
        broadcast('login-qrcodeLogin', url)
    },
    slider(data: SliderEventData) {
        broadcast('login-slider', data.url)
    },
    onErr(data: LoginErrorEventData) {
        broadcast('login-error', data.message + ` (${data.code})`)
        loginError = true
    },
}
//endregion
//region utility functions
const initStorage = async () => {
    try {
        switch (loginForm.storageType) {
            case 'mdb':
                storage = new MongoStorageProvider(loginForm.mdbConnStr, loginForm.username)
                break
            case 'redis':
                storage = new RedisStorageProvider(loginForm.rdsHost, `${loginForm.username}`)
                break
            case 'sqlite':
                storage = new SQLStorageProvider(`${loginForm.username}`, 'sqlite3', {
                    dataPath: 'data',
                })
                break
            case 'mysql':
                storage = new SQLStorageProvider(`${loginForm.username}`, 'mysql', {
                    host: loginForm.sqlHost,
                    user: loginForm.sqlUsername,
                    password: loginForm.sqlPassword,
                    database: loginForm.sqlDatabase,
                })
                break
            case 'pg':
                storage = new SQLStorageProvider(`${loginForm.username}`, 'pg', {
                    host: loginForm.sqlHost,
                    user: loginForm.sqlUsername,
                    password: loginForm.sqlPassword,
                    database: loginForm.sqlDatabase,
                })
                break
            default:
                break
        }
        storage.onUpgradeProgress = (progress) => broadcastDatabaseUpgradeProgress(progress)
        await storage.connect()
        registerSilkDecodeCompleter({
            replaceMessage: (roomId, messageId, message) => storage.replaceMessage(roomId, messageId, message),
            renewMessage: (roomId, messageId, message) => clients.renewMessage(roomId, messageId, message),
            getMessage: (roomId, messageId) => storage.getMessage(roomId, messageId),
        })
        storage.getAllRooms().then((e) => {
            e.forEach((e) => {
                //更新群的名称
                if (e.roomId > -1) return
                const group = bot.gl.get(-e.roomId)
                if (group && (group.group_remark || group.group_name) !== e.roomName) {
                    storage.updateRoom(e.roomId, { roomName: group.group_remark || group.group_name })
                }
            })
        })
    } catch (err) {
        console.log(err)
        console.log('无法连接数据库')
        broadcast('fatal', '无法连接数据库')
        process.exit(2)
    }
}
const attachEventHandler = () => {
    bot.on('message', eventHandlers.onQQMessage)
    bot.on('notice.friend.message_refresh', eventHandlers.onQQMessageRefresh)
    bot.on('sync.message', eventHandlers.onQQMessage)
    bot.on('notice.friend.recall', eventHandlers.friendRecall)
    bot.on('notice.group.recall', eventHandlers.groupRecall)
    bot.on('notice.group.reaction', eventHandlers.groupReaction)
    bot.on('system.online', eventHandlers.online)
    bot.on('system.offline', eventHandlers.onOffline)
    bot.on('notice.friend.poke', eventHandlers.friendPoke)
    bot.on('notice.group.poke', eventHandlers.groupPoke)
    bot.on('notice.group.sign', eventHandlers.groupSign)
    bot.on('notice.group.essence', eventHandlers.groupEssence)
    bot.on('notice.group.increase', eventHandlers.groupMemberIncrease)
    bot.on('notice.group.decrease', eventHandlers.groupMemberDecrease)
    bot.on('notice.group.ban', eventHandlers.groupMute)
    bot.on('notice.group.setting', eventHandlers.groupSetting)
    bot.on('notice.group.title', eventHandlers.groupTitle)
    bot.on('notice.group.admin', eventHandlers.groupAdmin)
    bot.on('notice.group.transfer', eventHandlers.groupTransfer)
    bot.on('notice.friend.increase', eventHandlers.friendIncrease)
    bot.on('notice.friend.decrease', eventHandlers.friendDecrease)
    bot.on('request.friend.add', eventHandlers.requestAdd)
    bot.on('request.group.invite', eventHandlers.requestAdd)
    bot.on('request.group.add', eventHandlers.requestAdd)
    bot.on('sync.readed', eventHandlers.syncRead)
    bot.on('sync.remark', eventHandlers.syncRemark)
}
const attachLoginHandler = () => {
    bot.on('system.online', loginHandlers.onSucceed)
    bot.on('system.login.slider', loginHandlers.slider)
    bot.on('system.login.error', loginHandlers.onErr)
    bot.on('system.login.device', loginHandlers.verify)
    bot.on('system.login.qrcode', loginHandlers.qrcode)
    bot.on('system.login.auth', loginHandlers.auth)
}
//endregion

const replaceRkey = async (url: string): Promise<string> => {
    if (!url) return url
    if (
        !url.startsWith('https://multimedia.nt.qq.com.cn/download') &&
        !url.startsWith('https://gchat.qpic.cn/download')
    ) {
        return url
    }

    try {
        const u = new URL(url)
        switch (u.searchParams.get('appid')) {
            case '1406': // private
            case '1407': // group
                const ntPicURL = await bot.getNTPicURLbyFileid(u.searchParams.get('fileid'))
                if (!ntPicURL.error && ntPicURL.data) {
                    return ntPicURL.data
                }
            default:
                return url
        }
    } catch (e) {
        return url
    }
}

const processMessageRkey = async (message: Message): Promise<void> => {
    if (message.file?.url) {
        message.file.url = await replaceRkey(message.file.url)
    }
    if (Array.isArray(message.files)) {
        for (const file of message.files) {
            if (file.url) {
                file.url = await replaceRkey(file.url)
            }
        }
    }
    if (message.replyMessage?.file?.url) {
        message.replyMessage.file.url = await replaceRkey(message.replyMessage.file.url)
    }
}

const adapter = {
    isMessageSearchIndexReady: () => storage?.isMessageSearchIndexReady?.() === true,
    validateMessageSearchIndex: () => storage?.validateMessageSearchIndex?.() || Promise.resolve(),
    migrateLegacyAtMessages: () => storage?.migrateLegacyAtMessages?.() || Promise.resolve(),
    loggedIn: false,
    disabledFeatures: [] as SpecialFeature[],
    async getMsgNewURL(id: string, resolve): Promise<string> {
        const history = await adapter.getMsg(id)
        if (history.error) {
            console.log(history.error)
            resolve('error')
            return
        }
        const data = history.data
        if (data) {
            const message: Message = {
                senderId: data.sender.user_id,
                username: data.sender.nickname,
                content: '',
                timestamp: formatDate('hh:mm:ss', new Date(data.time * 1000)),
                date: formatDate('yyyy/MM/dd', new Date(data.time * 1000)),
                _id: id,
                time: data.time * 1000,
                files: [],
                bubble_id: data.bubble_id,
            }
            await processMessage(data.message, message, {})
            if (message.file) {
                resolve(message.file.url || 'error')
                return
            }
        }
        resolve('error')
        return
    },
    async getNTPicURLbyFileid(fileId: string, appid: string, resolve): Promise<string> {
        try {
            const res = await bot.getNTPicURLbyFileid(fileId)
            if (!res.error && res.data) {
                resolve(res.data)
                return
            }
            resolve('')
        } catch (e) {
            console.error(e)
            resolve('')
        }
    },
    getFriend(uin: number, resolve: (friend: FriendInfo) => any) {
        resolve(bot.fl.get(uin))
    },
    getGroup(gin: number, resolve: (group: GroupInfo) => any) {
        resolve(bot.gl.get(gin))
    },
    async setGroupKick(gin: number, uin: number, rejectAddRequest = false): Promise<{ ok: boolean; error?: string }> {
        try {
            const ret: any = await bot.setGroupKick(gin, uin, Boolean(rejectAddRequest))
            assertOicqRet(ret, '移出群成员失败')
            return { ok: true }
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
    },
    async setGroupLeave(gin: number, isDismiss = false): Promise<{ ok: boolean; error?: string }> {
        try {
            const ret: any = await bot.setGroupLeave(gin, Boolean(isDismiss))
            assertOicqRet(ret, '退群/解散失败')
            return { ok: true }
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
    },
    async setGroupBan(gin: number, uin: number, duration = 0): Promise<{ ok: boolean; error?: string }> {
        try {
            const ret: any =
                uin === 0 ? await bot.setGroupWholeBan(gin, duration > 0) : await bot.setGroupBan(gin, uin, duration)
            assertOicqRet(ret, '禁言操作失败')
            return { ok: true }
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
    },
    async setGroupCard(gin: number, uin: number, card: string): Promise<{ ok: boolean; error?: string }> {
        try {
            const ret: any = await bot.setGroupCard(gin, uin, typeof card === 'string' ? card : '')
            assertOicqRet(ret, '修改群名片失败')
            return { ok: true }
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
    },
    async setGroupAdmin(gin: number, uin: number, enable: boolean): Promise<{ ok: boolean; error?: string }> {
        try {
            const client = bot as any
            if (typeof client.setGroupAdmin !== 'function') {
                return { ok: false, error: '当前协议库不支持设置管理员' }
            }
            const ret: any = await client.setGroupAdmin(gin, uin, Boolean(enable))
            assertOicqRet(ret, '设置管理员失败')
            return { ok: true }
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
    },
    async setGroupSpecialTitle(
        gin: number,
        uin: number,
        title: string,
        duration = -1,
    ): Promise<{ ok: boolean; error?: string }> {
        try {
            const client = bot as any
            if (typeof client.setGroupSpecialTitle !== 'function') {
                return { ok: false, error: '当前协议库不支持设置群专属头衔' }
            }
            const ret: any = await client.setGroupSpecialTitle(
                gin,
                uin,
                typeof title === 'string' ? title : '',
                duration,
            )
            assertOicqRet(ret, '设置专属头衔失败')
            return { ok: true }
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
    },
    async setGroupName(gin: number, name: string): Promise<{ ok: boolean; error?: string }> {
        const clean = typeof name === 'string' ? name.trim() : ''
        if (!clean) return { ok: false, error: '群名称不能为空' }
        try {
            const client = bot as any
            if (typeof client.setGroupName !== 'function') {
                return { ok: false, error: '当前协议库不支持修改群名称' }
            }
            const ret: any = await client.setGroupName(gin, clean)
            assertOicqRet(ret, '修改群名称失败')
            return { ok: true }
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
    },
    async setGroupEssence(
        gin: number,
        messageId: string,
        isSet: boolean,
        msgSeq?: number,
        msgRandom?: number,
    ): Promise<{ ok: boolean; error?: string }> {
        try {
            let seqid = 0
            let random = 0
            const parsed = isValidOicqMessageId(messageId) ? Buffer.from(messageId.trim(), 'base64') : null
            if (typeof msgSeq === 'number' && Number.isFinite(msgSeq) && msgSeq > 0) {
                seqid = Math.trunc(msgSeq)
                if (typeof msgRandom === 'number' && Number.isFinite(msgRandom)) {
                    random = Math.trunc(msgRandom)
                } else if (parsed && parsed.length === 21) {
                    random = parsed.readUInt32BE(12)
                }
            } else {
                if (!parsed || parsed.length !== 21) {
                    return { ok: false, error: '无法解析消息编号，无法操作精华消息' }
                }
                seqid = parsed.readUInt32BE(8)
                random = parsed.readUInt32BE(12)
            }
            const retPacket = await bot.sendOidb(
                isSet ? 'OidbSvc.0xeac_1' : 'OidbSvc.0xeac_2',
                pb.encode({
                    1: Math.abs(gin),
                    2: seqid,
                    3: random,
                }),
            )
            const decoded = pb.decode(retPacket)
            const oidbCode = Number(decoded?.[3] ?? 0)
            if (oidbCode !== 0) {
                const outerMsg = decoded?.[5]
                const msg = Buffer.isBuffer(outerMsg) ? outerMsg.toString('utf8') : String(outerMsg || '')
                return { ok: false, error: msg || `操作精华消息失败 (${oidbCode})` }
            }
            const errField = decoded?.[4]?.[1]
            if (errField) {
                const msg = Buffer.isBuffer(errField) ? errField.toString('utf8') : String(errField)
                return { ok: false, error: msg || '操作精华消息失败' }
            }
            return { ok: true }
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
    },
    async getGroupEssenceMessages(
        _gin: number,
        _pageIndex = 0,
        _pageSize = 20,
    ): Promise<{ ok: boolean; messages?: any[]; isEnd?: boolean; error?: string }> {
        return { ok: false, error: '当前适配器不支持协议端查询精华消息' }
    },
    async getGroupHonorInfo(_gin: number, _type = 'all'): Promise<{ ok: boolean; data?: any; error?: string }> {
        return { ok: false, error: '当前适配器不支持协议端查询群荣誉' }
    },
    async sendButtonCallback(groupId: number, msgSeq: number, appid: number, id: string, data: string): Promise<void> {
        const ret = await bot.sendButtonCallback(groupId, msgSeq, appid, id, data)
        if (ret.error) {
            console.log(ret.error)
            clients.messageError('错误：' + ret.error.message)
        } else {
            clients.message('操作成功')
        }
    },
    setGroupAnonymousBan(gin: number, flag: string, duration?: number): any {
        bot.setGroupAnonymousBan(gin, flag, duration)
    },
    setGroupRemark(gin: number, remark: string): any {
        bot.setGroupRemark(gin, remark)
    },
    setFriendRemark(uin: number, remark: string): any {
        bot.setFriendRemark(uin, remark)
    },
    async makeForward(
        fakes: FakeMessage | Iterable<FakeMessage>,
        dm?: boolean,
        origin?: number,
        target?: number,
    ): Promise<any> {
        const xmlret = await bot.makeForwardMsg(fakes, dm, origin)
        if (xmlret.error) {
            console.log(xmlret.error)
            clients.messageError('错误：' + xmlret.error.message)
            return
        }
        if (!target) {
            clients.addMessageText(xmlret.data.data.data)
            clients.notify({
                title: '生成转发成功',
                message: '已在消息输入框中生成转发消息的 XML 对象，请使用鼠标中键单击发送按钮以发送此条转发消息。',
            })
        } else {
            adapter.sendMessage({
                content: xmlret.data.data.data,
                at: [],
                roomId: target,
                messageType: 'forward',
            })
        }
    },
    reportRead(messageId: string): any {
        bot.reportReaded(messageId)
    },
    async getGroupMembers(group: number, resolve) {
        const data = (await bot.getGroupMemberList(group, true)).data
        if (!data) {
            clients.messageError('获取群成员列表失败')
            resolve([])
            return
        }
        const values = data.values()
        let iter: IteratorResult<MemberInfo, MemberInfo> = values.next()
        const all: MemberInfo[] = []
        while (!iter.done) {
            all.push({
                ...iter.value,
                area: cleanProfileText(iter.value.area),
                sex: cleanProfileText(iter.value.sex) as MemberInfo['sex'],
            })
            iter = values.next()
        }
        resolve(all)
    },
    async setGroupNick(group: number, nick: string): Promise<{ ok: boolean; error?: string }> {
        return adapter.setGroupCard(group, bot.uin, nick)
    },
    async getGroupMemberInfo(group: number, member: number, noCache: boolean, resolve) {
        const res = await bot.getGroupMemberInfo(group, member, noCache)
        const info = res?.data
        if (!info) {
            resolve(null)
            return
        }
        let level = Number(info.level) > 0 ? Number(info.level) : 0
        if (noCache || !level) {
            try {
                const body = pb.encode({ 1: group, 2: member, 3: 1, 4: 1, 5: 1 })
                const blob = await (bot as any).sendUni('group_member_card.get_group_member_card_info', body)
                const card = pb.decode(blob)?.[3]
                const rawLevel = card?.[41]
                let realLevel = 0
                if (typeof rawLevel === 'number') {
                    realLevel = rawLevel
                } else if (rawLevel && typeof rawLevel === 'object') {
                    realLevel = Number(rawLevel[2] ?? rawLevel[1] ?? 0) || 0
                }
                if (realLevel > 0) {
                    level = realLevel
                    ;(info as { level: number }).level = realLevel
                }
            } catch {
                // 补充读取群聊等级失败时保留原有 level
            }
        }
        resolve({
            ...info,
            area: cleanProfileText(info.area),
            sex: cleanProfileText(info.sex) as MemberInfo['sex'],
            level,
        })
    },
    async _getGroupMemberInfo(group: number, member: number, noCache: boolean) {
        const cacheKey = `${group}:${member}`
        if (!noCache) {
            const cached = memberInfoCache.get(cacheKey)
            if (cached && Date.now() - cached.timestamp < MEMBER_CACHE_TTL) {
                return cached.info
            }
        }
        const data = (await bot.getGroupMemberList(group, noCache)).data
        if (!data) return
        const info = data.get(member)
        if (info) {
            memberInfoCache.set(cacheKey, { info, timestamp: Date.now() })
        }
        return info
    },
    async getFriendsFallback(cb) {
        const friends = bot.fl.values()
        let iterF: IteratorResult<FriendInfo, FriendInfo> = friends.next()
        const friendsAll: SearchableFriend[] = []
        while (!iterF.done) {
            const f: SearchableFriend = {
                ...iterF.value,
                uin: iterF.value.user_id,
                nick: iterF.value.nickname,
                sc: iterF.value.nickname + iterF.value.remark + iterF.value.user_id,
            }
            friendsAll.push(f)
            iterF = friends.next()
        }
        cb(friendsAll)
    },
    async getFriendInfo(user_id: number): Promise<FriendInfo> {
        const friend = bot.fl.get(user_id)
        return friend || ((await bot.getStrangerInfo(user_id)).data as FriendInfo)
    },
    async getUserProfile(uin: number, resolve: (profile: any) => any) {
        const friend = bot.fl.get(uin)
        const stranger = (await bot.getStrangerInfo(uin, true).catch(() => null))?.data as any
        const ntProfile = await parseOidb0xfe1Profile(uin)
        const strangerAge = Number(stranger?.age) > 0 ? Number(stranger.age) : 0
        resolve({
            user_id: uin,
            nickname: ntProfile.nickname || cleanProfileText(stranger?.nickname) || cleanProfileText(friend?.nickname),
            remark: cleanProfileText(friend?.remark),
            sex: cleanProfileText(ntProfile.sex) || cleanProfileText(stranger?.sex) || cleanProfileText(friend?.sex),
            age: ntProfile.age || strangerAge,
            birthday: ntProfile.birthday || '',
            area: cleanProfileText(stranger?.area),
            signature: ntProfile.signature || '',
            isFriend: Boolean(friend),
        })
    },
    async getIgnoredChats(resolve) {
        resolve(await storage.getIgnoredChats())
    },
    removeIgnoredChat(roomId: number): any {
        return storage.removeIgnoredChat(roomId)
    },
    async getCookies(domain: CookiesDomain, resolve) {
        try {
            resolve((await bot.getCookies(domain)).data.cookies)
        } catch (e) {
            resolve('')
        }
    },
    //roomId 和 room 必有一个
    async sendMessage({
        content,
        roomId,
        file,
        replyMessage,
        room,
        media,
        at,
        sticker,
        messageType,
    }: SendMessageParams) {
        if (!messageType) {
            messageType = 'text'
        }
        if (!room) room = await storage.getRoom(roomId)
        if (!roomId) roomId = room.roomId
        if (file && ((file.type && !file.type.includes('image') && !file.type.startsWith('audio')) || !file.type)) {
            const filePath = getUploadedFilePath(file.path)
            const fileName = getUploadedFileName(file.path)
            if (!filePath || !fileName) {
                const errMsg = '文件上传失败：找不到已上传的文件'
                clients.messageError(errMsg)
                clients.sendMessageFailed({ roomId, fileHash: file.path, error: errMsg })
                clients.closeLoading()
                return
            }
            //群文件
            if (roomId > 0) {
                bot.sendFile(roomId, filePath, fileName)
                    .then(async (data) => {
                        if (data.error) {
                            clients.notifyError({ title: '文件上传失败', message: data.error.message })
                            clients.sendMessageFailed({
                                roomId,
                                fileHash: file.path,
                                error: data.error.message || '文件上传失败',
                            })
                            clients.closeLoading()
                            return
                        }
                        clients.messageSuccess('文件上传成功')
                        if (!recentPrivateMessageDeduplicator.claim(data.data.message_id)) return
                        const message: Message = {
                            _id: data.data.message_id,
                            senderId: bot.uin,
                            username: 'You',
                            content,
                            timestamp: formatDate('hh:mm:ss'),
                            date: formatDate('yyyy/MM/dd'),
                            files: [],
                        }
                        message.file = {
                            type: file.type,
                            size: file.size,
                            url: '',
                            name: fileName,
                        }
                        message.files.push(message.file)
                        const parsed = Buffer.from(data.data.message_id, 'base64')
                        const _time = parsed.readUInt32BE(12)
                        if (_time !== lastReceivedMessageInfo.timestamp) {
                            lastReceivedMessageInfo.timestamp = _time
                            lastReceivedMessageInfo.id = 0
                        }
                        message.time = _time * 1000 + lastReceivedMessageInfo.id
                        message.timestamp = formatDate('hh:mm:ss', new Date(_time * 1000))
                        lastReceivedMessageInfo.id++
                        clients.addMessage(roomId, message)
                        storage.addMessage(roomId, message)
                    })
                    .catch((e) => {
                        console.error(e)
                        const errMsg = e?.code !== undefined ? `${e.message}(${e.code})` : String(e?.message || e)
                        clients.messageError(errMsg)
                        clients.sendMessageFailed({ roomId, fileHash: file.path, error: errMsg })
                    })
                    .finally(() => {
                        clients.closeLoading()
                        deleteUploadedFile(file.path)
                    })
            } else {
                uploadGroupFileReliable(bot, -roomId, filePath, '/', fileName)
                    .catch((e) => {
                        console.error(e)
                        const errMsg = e?.code !== undefined ? `${e.message}(${e.code})` : String(e?.message || e)
                        clients.messageError(errMsg)
                        clients.sendMessageFailed({ roomId, fileHash: file.path, error: errMsg })
                    })
                    .finally(() => {
                        clients.closeLoading()
                        deleteUploadedFile(file.path)
                    })
            }
            clients.message('文件上传中')
            return
        }

        const chain: MessageElem[] = []
        const consumedMedia = new Set<number>()
        const appendMedia = async (index: number): Promise<boolean> => {
            const img = media?.[index]
            if (!img || consumedMedia.has(index)) return true
            const rawB64 = img.b64 ? img.b64.replace(/^data:.+;base64,/, '') : null
            if (img.type?.startsWith('audio/') && img.fid) {
                chain.push({
                    type: 'record',
                    data: { file: img.fid },
                })
            } else if (rawB64 && (img.b64?.startsWith('data:audio') || img.type?.startsWith('audio/'))) {
                try {
                    const silkBuf = await encodeAudioBufferToSilk(Buffer.from(rawB64, 'base64'))
                    chain.push({
                        type: 'record',
                        data: { file: silkBuf },
                    })
                } catch (e) {
                    console.error('语音 SILK 编码失败:', e)
                    clients.notifyError({
                        title: '语音编码失败',
                        message: e instanceof Error ? e.message : String(e),
                    })
                    clients.closeLoading()
                    return false
                }
            } else if (img.b64) {
                chain.push({
                    type: 'image',
                    data: {
                        file: 'base64://' + rawB64,
                        type: sticker ? 'face' : 'image',
                        ...(img.url ? { url: img.url } : {}),
                    },
                })
            } else if (img.url) {
                chain.push({
                    type: 'image',
                    data: {
                        file: img.url,
                        type: sticker ? 'face' : 'image',
                        url: img.url.replace(/\\/g, '/'),
                    },
                })
            }
            consumedMedia.add(index)
            return true
        }

        if (messageType === 'anonymous') {
            if (roomId < 0)
                chain.push({
                    type: 'anonymous',
                    data: {
                        ignore: false, //匿名失败时不继续发送
                    },
                })
            messageType = 'text'
        }

        if (replyMessage) {
            chain.push({
                type: 'reply',
                data: {
                    id: replyMessage._id,
                    text: replyMessage.content,
                },
            })

            let replyUin = replyMessage.senderId
            if (!replyUin) {
                const parsed = Buffer.from(replyMessage._id, 'base64')
                replyUin = parsed.readUInt32BE(roomId < 0 ? 4 : 0)
            }

            if (roomId < 0 && replyUin !== 80000000)
                chain.push(
                    {
                        type: 'at',
                        data: {
                            qq: replyUin,
                        },
                    },
                    {
                        type: 'text',
                        data: {
                            text: ' ',
                        },
                    },
                )
        }
        if (content) {
            content = convertLegacyIcalinguaAt(content, (index, replacedLength, replacementLength) => {
                shiftMediaOrdersAfterTextReplacement(media, index, replacedLength, replacementLength)
            })
            // 转换 @ 标记
            let icalinguaAt = findIcalinguaAtMarkup(content)
            while (icalinguaAt) {
                const name = decodeIcalinguaAtName(icalinguaAt.encodedName)
                at.push({
                    id: icalinguaAt.qq === 1 ? 'all' : icalinguaAt.qq,
                    text: name,
                })
                shiftMediaOrdersAfterTextReplacement(media, icalinguaAt.index, icalinguaAt.raw.length, name.length)
                content = content.replace(icalinguaAt.raw, name)
                icalinguaAt = findIcalinguaAtMarkup(content)
            }
            //这里是处理@人和表情 markup 的逻辑
            const FACE_REGEX = /\[Face: (\d+)]/
            let splitContent = messageType === 'text' ? splitContentByMediaOrder(content, media || []) : [content]
            // 把 @xxx 的部分单独分割开
            // '喵@小A @小B呜' -> ['喵', '@小A', ' ', '@小B', '呜']
            for (const { text } of at) {
                if (!text) continue
                const newParts: string[] = []
                for (let part of splitContent) {
                    while (part.includes(text)) {
                        const index = part.indexOf(text)
                        const before = part.substr(0, index)
                        part = part.substr(index + text.length)
                        before && newParts.push(before)
                        newParts.push(text)
                    }
                    part && newParts.push(part)
                }
                splitContent = newParts
            }
            // 分离类似 [Face: 265] 的表情
            const newParts: string[] = []
            for (let part of splitContent) {
                if (at.find((e) => e.text === part)) {
                    // @的成分不做处理
                    newParts.push(part)
                    continue
                }
                while (FACE_REGEX.test(part)) {
                    const exec = FACE_REGEX.exec(part)
                    const index = exec.index
                    const before = part.substr(0, index)
                    const text = exec[0]
                    part = part.substr(index + text.length)
                    before && newParts.push(before)
                    newParts.push(text)
                }
                part && newParts.push(part)
            }
            splitContent = newParts
            // 最后根据每个 string 元素判断类型并且换成对应的 MessageElem
            for (const part of splitContent) {
                const mediaIndex = getMediaPartIndex(part)
                if (mediaIndex !== null) {
                    if (!(await appendMedia(mediaIndex))) {
                        if (content) clients.addMessageText(content)
                        return
                    }
                    continue
                }
                const atInfo = at.find((e) => e.text === part)
                const isFace = FACE_REGEX.test(part)
                let element: MessageElem
                if (atInfo)
                    element = {
                        type: 'at',
                        data: {
                            qq: atInfo.id,
                            text: atInfo.text,
                        },
                    }
                else if (isFace) {
                    var temp: string = FACE_REGEX.exec(part)[1]
                    element = {
                        type: 'face',
                        data: {
                            id: Number.parseInt(temp, 10),
                        },
                    }
                } else if (messageType === 'text') {
                    element = {
                        type: 'text',
                        data: {
                            text: part,
                        },
                    }
                } else if (messageType === 'json') {
                    chain.length = 0
                    chain.push({
                        type: 'json',
                        data: {
                            data: content,
                        },
                    })
                    break
                } else if (messageType === 'xml') {
                    chain.length = 0
                    chain.push({
                        type: 'xml',
                        data: {
                            data: content,
                        },
                    })
                    break
                } else if (messageType === 'forward') {
                    chain.length = 0
                    chain.push({
                        type: 'xml',
                        data: {
                            data: content,
                            type: 35,
                        },
                    })
                    break
                } else if (messageType === 'rps') {
                    chain.length = 0
                    chain.push({
                        type: 'rps',
                        data: {
                            id: parseInt(content),
                        },
                    })
                    break
                } else if (messageType === 'dice') {
                    chain.length = 0
                    chain.push({
                        type: 'dice',
                        data: {
                            id: parseInt(content),
                        },
                    })
                    break
                } else if (messageType === 'shake') {
                    chain.length = 0
                    chain.push({
                        type: 'shake',
                    })
                    break
                } else if (messageType === 'raw') {
                    // Only for debug
                    chain.length = 0
                    const rawMessage = JSON.parse(content)
                    chain.push(...rawMessage)
                    break
                }
                chain.push(element)
            }
        }
        if (media && media.length) {
            for (let index = 0; index < media.length; index++) {
                if (!(await appendMedia(index))) {
                    if (content) clients.addMessageText(content)
                    return
                }
            }
        } else if (file) {
            chain.push({
                type: 'image',
                data: {
                    file: file.path,
                    type: sticker ? 'face' : 'image',
                    url: file.path,
                },
            })
        }
        if (messageType === 'text') {
            const idReg =
                content.match(/\[QLottie: (\d+)\,(\d+)\]/) || content.match(/\[QLottie: (\d+)\,(\d+)\,(\d+)\]/)
            if (idReg && idReg.length >= 3 && content === idReg[0]) {
                const qlottie = idReg[1]
                const faceId = idReg[2]
                const resultId = idReg[3]
                const lottieFace = faceIdToLottie.get(Number.parseInt(faceId, 10)) || { packId: '1', lottieId: qlottie }
                const packId = lottieFace.packId
                let extra = {
                    lottieType: 1,
                    packId: packId,
                    resultId: '',
                }
                if (resultId) {
                    extra.lottieType = 2
                    extra.resultId = resultId
                }
                lottieFace.lottieId = qlottie
                Object.assign(extra, lottieFace)
                chain.length = chain[0].type === 'anonymous' ? 1 : 0
                chain.push({
                    type: 'face',
                    data: {
                        id: Number.parseInt(faceId, 10),
                        qlottie: qlottie,
                        extra: JSON.stringify(extra),
                    },
                })
            }
        }
        //发送消息链
        let data: Ret<{ message_id: string }>
        if (roomId > 0) data = await bot.sendPrivateMsg(roomId, chain, true)
        else data = await bot.sendGroupMsg(-roomId, chain, true)

        clients.closeLoading()
        if (data.error) {
            if (messageType === 'json') {
                const md5 = (data) => crypto.createHash('md5').update(data).digest()
                const hash = md5(md5(content).toString() + String(Math.abs(roomId))).toString()
                const retData = await bot.sendJsonMsg(Math.abs(roomId), content, roomId < 0, hash)
                if (retData.error) {
                    clients.notifyError({
                        title: 'Failed to send',
                        message: retData.error.message,
                    })
                    clients.addMessageText(content)
                }
                return
            }
            clients.notifyError({
                title: 'Failed to send',
                message: data.error.message,
            })
            clients.addMessageText(content)
            return
        }
    },
    createBot(form: LoginForm) {
        if (!bot || form.username != bot.uin || loginError) {
            loginError = false
            const filepath = path.join(require.main ? require.main.path : process.cwd(), 'data', String(form.username))
            const devicepath = path.join(filepath, `device-${String(form.username)}.json`)
            if (!fs.existsSync(devicepath)) adapter.randomDevice(Number(form.username))
            const apkInfo = form.apkInfo ? JSON.parse(form.apkInfo) : undefined
            if (apkInfo && apkInfo.sign) {
                apkInfo.sign = Buffer.from(apkInfo.sign, 'hex')
            }
            bot = createClient(Number(form.username), {
                platform: Number(form.protocol),
                ignore_self: false,
                brief: true,
                sign_api_addr: form.signAPIAddress,
                sign_api_key: form.signAPIKey,
                force_algo_T544: form.forceAlgoT544,
                useNT: form.useNT,
                forceWt: form.forceWt,
                apk_info: Number(form.protocol) === -1 ? apkInfo : undefined,
            })
            _sendPrivateMsg = bot.sendPrivateMsg
            bot.sendPrivateMsg = async (user_id: number, message: MessageElem[] | string, auto_escape?: boolean) => {
                if (typeof message === 'string') message = [{ type: 'text', data: { text: message } }]
                let data = await _sendPrivateMsg.call(bot, user_id, message, auto_escape)
                if (user_id === bot.uin || user_id === 3636666661 || data.error) return data
                if (!recentPrivateMessageDeduplicator.claim(data.data.message_id)) return data

                let custom_room = await storage.getRoom(user_id)
                if (!custom_room) {
                    // create room
                    const fl = bot.fl.get(user_id)
                    const roomName = fl ? fl.remark || fl.nickname : String(user_id)
                    custom_room = createRoom(user_id, roomName)
                    await storage.addRoom(custom_room)
                }
                const parsed = Buffer.from(data.data.message_id, 'base64')
                const _time = parsed.readUInt32BE(12)
                if (_time !== lastReceivedMessageInfo.timestamp) {
                    lastReceivedMessageInfo.timestamp = _time
                    lastReceivedMessageInfo.id = 0
                }
                const messageTime = _time * 1000 + lastReceivedMessageInfo.id
                lastReceivedMessageInfo.id++
                const messageDate = new Date(_time * 1000)

                const _message: Message = {
                    _id: data.data.message_id,
                    senderId: bot.uin,
                    username: 'You',
                    content: '',
                    time: messageTime,
                    timestamp: formatDate('hh:mm:ss', messageDate),
                    date: formatDate('yyyy/MM/dd', messageDate),
                    files: [],
                }
                const lastMessage = {
                    content: '',
                    timestamp: formatDate('hh:mm', messageDate),
                    username: 'You',
                    userId: bot.uin,
                }
                try {
                    await processMessage(message, _message, lastMessage, user_id)
                    if (_message.content === '[无法处理的语音]undefined') {
                        const regetMsg = await adapter.getMsg(data.data.message_id)
                        if (!regetMsg.error && regetMsg.data) {
                            _message.content = ''
                            _message.files = []
                            _message.file = null
                            lastMessage.content = ''
                            await processMessage(regetMsg.data.message, _message, lastMessage, user_id)
                        }
                    }
                } catch (e) {
                    console.error(e)
                }
                custom_room.lastMessage = lastMessage
                custom_room.utime = messageTime
                clients.updateRoom(custom_room)
                clients.addMessage(custom_room.roomId, _message)
                storage.addMessage(user_id, _message)
                storage.updateRoom(custom_room.roomId, {
                    utime: custom_room.utime,
                    lastMessage: custom_room.lastMessage,
                })
                return data
            }
            bot['euin'] = md5(md5(String(form.username) + 'icalingua') + 'icalingua++')
            bot.setMaxListeners(233)
            attachLoginHandler()
            if (config.custom) {
                try {
                    require('../custom').onCreated(bot)
                } catch (e) {
                    console.error(e)
                }
            }
        }
        loginForm = form
        bot.login(form.password)
    },
    async getGroups(resolve) {
        const groups = bot.gl.values()
        let iterG = groups.next()
        const groupsAll = [] as Array<GroupInfo & { sc: string }>
        while (!iterG.done) {
            const f = { ...iterG.value }
            f.sc = (f.group_name + f.group_remark + f.group_id).toUpperCase()
            groupsAll.push(f)
            iterG = groups.next()
        }
        resolve(groupsAll)
    },
    async fetchMessages(
        roomId: number,
        options: MessagePageOptions,
        client: Socket,
        callback: (arg0: Message[]) => void,
    ) {
        const initialPage = !options?.before && !options?.after
        if (initialPage) {
            void clients.clearRoomUnread(storage, roomId).catch(console.error)
            if (roomId < 0) {
                const gid = -roomId
                const group = bot.gl.get(gid)
                const currentTimeStamp = Math.floor(Date.now() / 1000)
                if (group)
                    client.emit('setShutUp', group.shutup_time_me !== 0 && group.shutup_time_me > currentTimeStamp)
                else {
                    client.emit('setShutUp', true)
                    client.emit('message', '你已经不是群成员了')
                }
            } else {
                client.emit('setShutUp', false)
            }
        }
        const messages = (await storage.fetchMessages(roomId, options || {}, 20)) || []
        // 替换消息中的 rkey
        for (const message of messages) {
            await processMessageRkey(message)
        }
        if (messages.length && initialPage && typeof messages[messages.length - 1]._id === 'string')
            adapter.reportRead(<string>messages[messages.length - 1]._id)
        callback(messages)
    },
    async fetchImageMessages(
        roomId: number,
        pagination: MessagePagination,
        endTime: number | undefined,
        client: Socket,
        callback: (arg0: Message[]) => void,
    ) {
        const messages = (await storage.fetchImageMessages(roomId, pagination, 30, endTime)) || []
        // 替换消息中的 rkey
        for (const message of messages) {
            await processMessageRkey(message)
        }
        callback(messages)
    },
    async fetchMessagesAround(
        roomId: number,
        messageId: string,
        before: number,
        after: number,
        client: Socket,
        callback: (arg0: Message[]) => void,
    ) {
        const messages = (await storage.fetchMessagesAround(roomId, messageId, before, after)) || []
        // 替换消息中的 rkey
        for (const message of messages) {
            await processMessageRkey(message)
        }
        callback(messages)
    },
    async markMessageUnread(roomId: number, messageId: string, callback: (unreadCount: number) => void) {
        try {
            const room = await storage.getRoom(roomId)
            if (!room) return callback(0)
            const unreadCount = await storage.countUnreadMessagesFrom(roomId, messageId)
            if (!unreadCount) return callback(0)
            const updated = await clients.updateRoomSettings(storage, roomId, {
                unreadCount,
                at: false,
                atMessageId: null,
            })
            callback(updated?.unreadCount || 0)
        } catch (error) {
            console.error('Failed to mark message unread', error)
            callback(0)
        }
    },
    async resolveUnreadTargetMessageId(
        roomId: number,
        unreadCount: number,
        callback: (messageId: string | null) => void,
    ) {
        callback(await storage.resolveUnreadTargetMessageId(roomId, unreadCount))
    },
    async fetchMessagesBySender(
        roomId: number,
        senderId: number,
        pagination: MessagePagination,
        snapshotTime: number | undefined,
        client: Socket,
        callback: (arg0: Message[]) => void,
    ) {
        const messages =
            (await storage.fetchMessagesBySender(roomId, String(senderId), pagination, 20, snapshotTime)) || []
        // 替换消息中的 rkey
        for (const message of messages) {
            await processMessageRkey(message)
        }
        callback(messages)
    },
    async searchMessages(
        roomId: number,
        keyword: string,
        pagination: MessageSearchPagination,
        senderId: number | undefined,
        startTime: number | undefined,
        endTime: number | undefined,
        client: Socket,
        callback: (arg0: Message[]) => void,
    ) {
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
        // 替换消息中的 rkey
        for (const message of messages) {
            await processMessageRkey(message)
        }
        callback(messages)
    },
    reLogin() {
        bot.login()
    },
    updateRoom(roomId: number, room: Partial<Room>) {
        return clients.applyRoomUpdate(storage, roomId, room)
    },
    async updateChatGroup(name: string, chatGroup: ChatGroup) {
        await storage.updateChatGroup(name, chatGroup)
        await clients.refreshChatGroups(storage)
    },
    updateMessage(roomId: number, messageId: string, message: object) {
        return storage.updateMessage(roomId, messageId, message)
    },
    async searchEmoticons(keyword: string, cursor: string): Promise<StickerSearchPage> {
        const response = await bot.searchEmoticons(keyword, {
            session_info: cursor ? Buffer.from(cursor, 'base64') : undefined,
        })
        if (response.status !== 'ok') throw new Error(response.error?.message || '搜索表情失败')
        const page = response.data
        return {
            items: page.items.map(({ image, thumbnail }) => ({ url: image.url, thumbnail: thumbnail.url })),
            nextCursor: page.has_more ? page.session_info.toString('base64') : '',
        }
    },
    setMessageReaction(request: MessageReactionRequest) {
        return sendGroupReaction(bot, request)
    },
    async sendGroupPoke(gin: number, uin: number) {
        const res = await bot.sendGroupPoke(gin, uin)
        if (res.error?.code === 1002) clients.messageError('对方已关闭头像双击功能')
    },
    async sendGroupSign(gin: number) {
        await bot.sendGroupSign(gin)
    },
    addRoom(room: Room) {
        return storage.addRoom(room)
    },
    async addChatGroup(chatGroup: ChatGroup) {
        await storage.addChatGroup(chatGroup)
        await clients.refreshChatGroups(storage)
    },
    async getForwardMsg(resId: string, fileName: string, resolve) {
        const history = await bot.getForwardMsg(resId, fileName || 'MultiMsg')
        if (history.error) {
            console.log(history.error)
            const res: [Message] = [
                {
                    senderId: 0,
                    username: '错误',
                    content: history.error.message,
                    timestamp: formatDate('hh:mm:ss'),
                    date: formatDate('yyyy/MM/dd'),
                    _id: 0,
                    time: 0,
                    files: [],
                },
            ]
            resolve(res)
            return
        }
        const messages = []
        for (let i = 0; i < history.data.length; i++) {
            const data = history.data[i]
            data.time = Number(data.time)
            let message: Message
            try {
                message = {
                    senderId: data.user_id,
                    username: data.nickname,
                    content: '',
                    timestamp: formatDate('hh:mm:ss', new Date(data.time * 1000)),
                    date: formatDate('yyyy/MM/dd', new Date(data.time * 1000)),
                    _id: String(data.group_id || -1) + '|' + data.seq,
                    time: data.time * 1000,
                    files: [],
                    bubble_id: data.bubble_id,
                    head_img: data.head_img,
                }
                await processMessage(data.message, message, {})
            } catch (e) {
                message = {
                    senderId: 0,
                    username: '错误',
                    content: JSON.stringify(data),
                    code: JSON.stringify(e),
                    timestamp: formatDate('hh:mm:ss'),
                    date: formatDate('yyyy/MM/dd'),
                    _id: Date.now(),
                    time: Date.now(),
                    files: [],
                }
                console.error(e)
            }
            messages.push(message)
        }
        resolve(messages)
    },

    getBkn: () => bot.bkn,
    getUin: () => bot.uin,
    getGroupFileMeta: async (gin: number, fid: string, resolve) => {
        try {
            const res = await bot.acquireGfs(gin).download(fid)
            resolve(res)
        } catch (e) {
            console.error(e)
            resolve({
                name: e.message + '(' + e.code + ')',
                url: 'error',
            })
        }
    },
    getUnreadCount: async (priority: 1 | 2 | 3 | 4 | 5, resolve) => resolve(await storage.getUnreadCount(priority)),
    getFirstUnreadRoom: async (priority: 1 | 2 | 3 | 4 | 5, resolve) =>
        resolve(await storage.getFirstUnreadRoom(priority)),
    getRoom: async (roomId: number, resolve) => resolve(await storage.getRoom(roomId)),

    setOnlineStatus: (status: number) => bot.setOnlineStatus(status),
    logOut() {
        if (bot) bot.logout()
        return storage?.close()
    },
    getMessageFromStorage: (roomId: number, msgId: string) => storage.getMessage(roomId, msgId),
    getMsg: (id: string) =>
        isValidOicqMessageId(id)
            ? bot.getMsg(id)
            : Promise.resolve({
                  retcode: -1,
                  status: 'failed',
                  data: null,
                  error: { code: -1, message: 'msg not exists' },
              } as any),

    async setRoomPriority(roomId: number, priority: 1 | 2 | 3 | 4 | 5) {
        const room = await storage.getRoom(roomId)
        const notifyMode = priorityToNotifyMode(priority, room?.notifyMode)
        if (roomId < 0) {
            groupMsgMaskCache.set(-roomId, notifyMode)
        }
        await clients.updateRoomSettings(storage, roomId, { priority, notifyMode })
    },
    async setRoomNotifyMode(roomId: number, notifyMode: RoomNotifyMode) {
        const isGroup = roomId < 0
        const normalized = normalizeNotifyMode(notifyMode, isGroup)
        if (!normalized) return
        if (isGroup) {
            groupMsgMaskCache.set(-roomId, normalized)
        }
        const priority = notifyModeToPriority(normalized, isGroup)
        await clients.updateRoomSettings(storage, roomId, { notifyMode: normalized, priority })
    },
    supportsNotificationSync: true,
    async syncNotificationSettings(resolve?: (result: { ok: boolean; syncedGroups: number; error?: string }) => void) {
        const result = await syncQQNotificationSettings()
        resolve?.(result)
    },
    async setRoomAutoDownload(roomId: number, autoDownload: boolean) {
        await storage.updateRoom(roomId, { autoDownload })
    },
    async setRoomAutoDownloadPath(roomId: number, downloadPath: string) {
        await storage.updateRoom(roomId, { downloadPath })
    },
    async pinRoom(roomId: number, pin: boolean) {
        await clients.updateRoomSettings(storage, roomId, { index: pin ? 1 : 0 })
    },
    async ignoreChat(data: IgnoreChatInfo) {
        await storage.addIgnoredChat(data)
        await adapter.removeChat(data.id)
    },
    async removeChat(roomId: number) {
        await storage.removeRoom(roomId)
        await clients.refreshRooms(storage)
    },
    async removeChatGroup(name: string) {
        await storage.removeChatGroup(name)
        await clients.refreshChatGroups(storage)
    },
    async deleteMessage(roomId: number, messageId: string) {
        const res = await bot.deleteMsg(messageId)
        if (!res.error) {
            clients.deleteMessage(messageId)
            await storage.updateMessage(roomId, messageId, { deleted: true, reveal: false })
        } else {
            clients.notifyError({
                title: 'Failed to delete message',
                message: res.error.message,
            })
        }
    },
    async hideMessage(roomId: number, messageId: string) {
        await storage.updateMessage(roomId, messageId, { hide: true, reveal: false })
    },
    async removeMessages(roomId: number, messageIds: (string | number)[]) {
        return removeMessagesFromStorage(storage, roomId, messageIds)
    },
    async renewMessage(roomId: number, messageId: string, message: Message) {
        if (!isValidOicqMessageId(messageId)) {
            return
        }
        let res = await adapter.getMsg(messageId)
        let messageIdBuf = Buffer.from(messageId, 'base64')
        if (res.error && roomId > 0 && messageIdBuf.length === 17) {
            const timestamp = messageIdBuf.readUInt32BE(12)
            const timeDiff = [2, 1, -1, -2]
            for (let j of timeDiff) {
                messageIdBuf.writeUInt32BE(timestamp + j, 12)
                res = await adapter.getMsg(messageIdBuf.toString('base64'))
                if (!res.error) break
            }
        }
        if (!res.error) {
            const data = res.data
            const newMessage: Message = {
                senderId: message.senderId,
                username: message.username,
                content: '',
                timestamp: message.timestamp,
                date: message.date,
                _id: messageId,
                ...readGroupReactions(data),
                time: message.time,
                role: message.role,
                title: message.title,
                files: [],
                anonymousId: message.anonymousId,
                anonymousflag: message.anonymousflag,
                bubble_id: message.bubble_id,
            }
            try {
                await processMessage(data.message, newMessage, {}, roomId)
                await storage.replaceMessage(roomId, messageId, newMessage)
                clients.renewMessage(roomId, messageId, newMessage)
            } catch (e) {
                console.error(e)
            }
        } else {
            if (message.files.length) {
                let flag = false
                for (let i in message.files) {
                    if (message.files[i].type.startsWith('image') && message.files[i].url.includes('fileid=')) {
                        const fileId = message.files[i].url.match(/fileid=([^&]+)/)[1]
                        const res = await bot.getNTPicURLbyFileid(fileId)
                        if (!res.error) {
                            message.files[i].url = res.data
                            flag = true
                        }
                    }
                }
                if (flag) {
                    message.file = message.files[message.files.length - 1]
                    await storage.replaceMessage(roomId, messageId, message)
                    clients.renewMessage(roomId, messageId, message)
                    if (res.error.message !== 'msg not exists')
                        clients.messageError('错误：' + res.error.message + '，但已尝试刷新图片链接。')
                    else clients.messageError('错误：该消息不存在，但已尝试刷新图片链接。')
                    return
                }
            }
            if (res.error.message !== 'msg not exists') clients.messageError('错误：' + res.error.message)
            else clients.messageError('错误：该消息不存在。')
        }
    },
    async renewMessageURL(roomId: number, messageId: string | number, URL) {
        clients.renewMessageURL(messageId, URL)
    },
    async revealMessage(roomId: number, messageId: string | number) {
        await storage.updateMessage(roomId, messageId, { hide: false, reveal: true })
    },
    async fetchHistory(messageId: string, roomId: number, currentLoadedMessagesCount: number) {
        if (!isValidOicqMessageId(messageId)) {
            clients.messageError('错误：该消息不支持拉取历史记录。')
            return
        }
        console.log(`${roomId} 开始拉取消息`)
        if (!isAutoFetching) clients.messageSuccess('开始拉取消息')
        const messages = []
        let lastMessage = {}
        let lastMessageTime = 0
        const minDate = config.fetchHistoryMinDate ? new Date(config.fetchHistoryMinDate).getTime() : null
        let reachedMinDate = false
        while (true) {
            const history = await bot.getChatHistory(messageId)
            if (history.error) {
                console.log(history.error)
                if (history.error.message !== 'msg not exists') clients.messageError('错误：' + history.error.message)
                break
            }
            const batchMessages: Message[] = []
            for (let i = 0; i < history.data.length; i++) {
                const data = history.data[i]
                // 检查日期限制
                if (minDate && data.time * 1000 < minDate) {
                    reachedMinDate = true
                    break
                }
                const message: Message = {
                    senderId: data.sender.user_id,
                    username: (<GroupMessageEventData>data).group_id
                        ? (<GroupMessageEventData>data).anonymous
                            ? (<GroupMessageEventData>data).anonymous.name
                            : (<GroupMessageEventData>data).sender.card || data.sender.nickname
                        : (<PrivateMessageEventData>data).sender.remark || data.sender.nickname,
                    content: '',
                    timestamp: formatDate('hh:mm:ss', new Date(data.time * 1000)),
                    date: formatDate('yyyy/MM/dd', new Date(data.time * 1000)),
                    _id: data.message_id,
                    ...readGroupReactions(data),
                    time: data.time * 1000,
                    role: (data.sender as MemberBaseInfo).role,
                    title:
                        (<GroupMessageEventData>data).group_id && (<GroupMessageEventData>data).anonymous
                            ? '匿名'
                            : (data.sender as MemberBaseInfo).title,
                    files: [],
                    anonymousId:
                        (<GroupMessageEventData>data).group_id && (<GroupMessageEventData>data).anonymous
                            ? (<GroupMessageEventData>data).anonymous.id
                            : null,
                    anonymousflag:
                        (<GroupMessageEventData>data).group_id && (<GroupMessageEventData>data).anonymous
                            ? (<GroupMessageEventData>data).anonymous.flag
                            : null,
                    bubble_id: (<GroupMessageEventData>data).bubble_id,
                }
                try {
                    const retData = await processMessage(data.message, message, {}, roomId, true)
                    if (await storage.isChatIgnored(message.senderId)) message.hide = true
                    messages.push(message)
                    batchMessages.push(message)
                    if (message.time > lastMessageTime) {
                        lastMessage = Object.assign(Object.assign({}, retData.message), retData.lastMessage, {
                            username: bot.uin == retData.message.senderId ? 'You' : retData.message.username,
                            timestamp: formatDate('hh:mm', new Date(message.time)),
                        })
                        lastMessageTime = retData.message.time
                    }
                } catch (e) {
                    console.error(e)
                }
            }
            // 检查第一条消息是否已存在（在存储之前检查）
            const firstMsgId = batchMessages[0]?._id as string
            const firstMsgExists = firstMsgId && (await storage.getMessage(roomId, firstMsgId))
            // 边拉边存：每批消息立即存入数据库
            if (batchMessages.length > 0) {
                await storage.addMessages(roomId, batchMessages)
            }
            if (reachedMinDate) break
            if (history.data.length < 2 || batchMessages.length === 0) break
            messageId = firstMsgId
            //todo 所有消息都过一遍，数据库里面都有才能结束
            if (firstMsgExists) break
            await sleep(100)
        }
        // 私聊消息去重
        let messagesLength = messages.length
        if (roomId > 0) {
            for (let i = 0; i < messagesLength; i++) {
                //if (messages[i].senderId != bot.uin) continue
                try {
                    let messageIdBuf = Buffer.from(messages[i]._id as string, 'base64')
                    if (messageIdBuf.length != 17) continue
                    let timestamp = messageIdBuf.readUInt32BE(12)
                    const timeDiff = [0, -1, 1, -2, 2]
                    for (let j of timeDiff) {
                        messageIdBuf.writeUInt32BE(timestamp + j, 12)
                        const mid = messageIdBuf.toString('base64')
                        if (await storage.getMessage(roomId, mid)) {
                            if (j !== 0) {
                                await storage.replaceMessage(roomId, mid, messages[i])
                                clients.renewMessage(roomId, mid, messages[i])
                            }
                            messages.splice(i, 1)
                            messagesLength--
                            i--
                            break
                        }
                    }
                } catch (e) {
                    console.error(e)
                }
            }
        }
        console.log(`${roomId} 已拉取 ${messages.length} 条消息`)
        let room = await storage.getRoom(roomId)
        if (!isAutoFetching) {
            clients.messageSuccess(`${room.roomName}(${Math.abs(roomId)}) 已拉取 ${messages.length} 条消息`)
        }
        storage
            .fetchMessages(roomId, {}, currentLoadedMessagesCount + 20)
            .then((messages) => clients.setMessages(roomId, messages))

        //刷新未读数量
        if (!isAutoFetching && roomId < 0) {
            try {
                const body = pb.encode({
                    1: bot['apk'].subid,
                    2: {
                        1: -roomId,
                        2: {
                            22: 0,
                            53: 0,
                        },
                    },
                })
                const blob = await bot.sendOidb('OidbSvc.0x88d_0', body)
                const o = pb.decode(blob)[4][1][3]
                const unread = parseInt(o[22]) - parseInt(o[53])
                await storage.updateRoom(roomId, { unreadCount: unread })
            } catch (e) {
                console.error(e)
            }
        }

        // 更新最近消息
        if (!messages.length) return
        room = await storage.getRoom(roomId)
        if (room.utime >= lastMessageTime) return
        room.lastMessage = lastMessage
        room.utime = lastMessageTime
        clients.updateRoom(room)
        await storage.updateRoom(roomId, {
            utime: room.utime,
            lastMessage: room.lastMessage,
        })
    },
    async fetch7DaysHistory() {
        if (isAutoFetching) return
        console.log('正在获取历史消息')
        const getSeqInfos = async (group_ids: number[]) => {
            try {
                const gids = group_ids.map((e) => ({ 1: e, 2: { 22: 0, 53: 0 } }))
                const body = pb.encode({
                    1: bot['apk'].subid,
                    2: gids,
                })
                const blob = await bot.sendOidb('OidbSvc.0x88d_0', body)
                let gInfos = pb.decode(blob)[4][1]
                const ret = []
                if (!Array.isArray(gInfos)) gInfos = [gInfos]
                for (const gInfo of gInfos) {
                    const gid = gInfo[1]
                    const o = gInfo[3]
                    if (!o) continue
                    ret.push({
                        groupId: gid,
                        lastSeq: parseInt(o[22]),
                        unread: parseInt(o[22]) - parseInt(o[53]),
                    })
                }
                return ret
            } catch (e) {
                console.error(e)
                return []
            }
        }
        const rooms = await storage.getAllRooms()
        const msgIds2Fetch: { id: string; roomId: number; unread?: number }[] = []
        isAutoFetching = true
        try {
            // 先私聊后群聊
            const now = Date.now() - 3000
            const dmRooms = rooms
                .filter((e) => e.roomId > 0 && now - e.utime <= 1000 * 60 * 60 * 24 * 7)
                .map((e) => e.roomId)
            for (const roomId of dmRooms) {
                const buffer = Buffer.alloc(17)
                const uin = roomId
                buffer.writeUInt32BE(uin, 0)
                buffer.writeUInt32BE(Math.floor(now / 1000), 12)
                msgIds2Fetch.push({
                    id: buffer.toString('base64'),
                    roomId,
                })
            }
            const gRooms = rooms
                .filter((e) => e.roomId < 0 && now - e.utime <= 1000 * 60 * 60 * 24 * 7)
                .map((e) => -e.roomId)
            // 每次取30个群的seq信息
            for (let i = 0; i < gRooms.length; i += 30) {
                const seqInfos = await getSeqInfos(gRooms.slice(i, i + 30))
                for (const j of seqInfos) {
                    const buffer = Buffer.alloc(21)
                    buffer.writeUInt32BE(j.groupId, 0)
                    buffer.writeUInt32BE(j.lastSeq, 8)
                    msgIds2Fetch.push({
                        id: buffer.toString('base64'),
                        roomId: -j.groupId,
                        unread: j.unread,
                    })
                }
                await sleep(50)
            }
            for (const i of msgIds2Fetch) {
                await adapter.fetchHistory(i.id, i.roomId, 0)
                if (i.unread) {
                    try {
                        const room = await storage.getRoom(i.roomId)
                        const unread_change_local =
                            room.unreadCount - rooms.find((e) => e.roomId === i.roomId).unreadCount
                        if (unread_change_local >= 0) {
                            room.unreadCount = i.unread + unread_change_local
                            clients.updateRoom(room)
                            storage.updateRoom(i.roomId, room)
                        }
                    } catch (e) {
                        console.error(e)
                    }
                }
                await sleep(100)
            }
            clients.messageSuccess('历史消息获取完成')
            console.log('历史消息获取完成')
        } finally {
            isAutoFetching = false
        }
    },
    async sendOnlineData(target?: Socket) {
        sendOnlineState(target)
        await clients.sendRoomSnapshot(storage, target)
    },
    async getRoamingStamp(no_cache: boolean | undefined, cb) {
        const roaming_stamp = (await bot.getRoamingStamp(no_cache)).data || []
        let stamps = []

        for (let index: number = roaming_stamp.length - 1; index >= 0; index--) {
            const stamp: RoamingStamp = {
                id: index,
                url: roaming_stamp[index],
            }

            stamps.push(stamp)
        }

        cb(stamps)
    },

    async getSystemMsg(cb) {
        const msgs = (await bot.getSystemMsg()).data
        let ret_msg = {}
        for (let index in msgs) {
            const flag = msgs[index].flag
            ret_msg[flag] = { ...msgs[index] }
            //ret_msg.push({flag: {...msgs[index]}})
        }

        cb(ret_msg)
    },

    async handleRequest(
        type: 'friend' | 'group',
        flag: string,
        accept: boolean = true,
        cb?: (res: { ok: boolean; code?: number; error?: string }) => void,
    ) {
        const ack = typeof cb === 'function' ? cb : undefined
        try {
            let res: any
            switch (type) {
                case 'friend':
                    res = await bot.setFriendAddRequest(flag, accept)
                    break
                case 'group':
                    res = await bot.setGroupAddRequest(flag, accept)
                    break
                default:
                    ack?.({ ok: false, error: `未知请求类型: ${type}` })
                    return null
            }
            const code =
                typeof res?.error?.code === 'number'
                    ? res.error.code
                    : typeof res?.retcode === 'number'
                      ? res.retcode
                      : typeof res?.result === 'number'
                        ? res.result
                        : 0
            if (res?.error || code !== 0) {
                const errMsg = res?.error?.message || res?.emsg || `错误码 ${code}`
                console.warn('handleRequest failed:', type, flag, accept, res)
                clients.messageError(`处理验证请求失败：${errMsg}`)
                ack?.({ ok: false, code, error: errMsg })
                return res
            }
            ack?.({ ok: true })
            return res
        } catch (e: any) {
            const errMsg = String(e?.message || e)
            console.error('handleRequest error:', type, flag, accept, e)
            clients.messageError(`处理验证请求失败：${errMsg}`)
            ack?.({ ok: false, error: errMsg })
            return null
        }
    },
    sliderLogin(ticket: string) {
        bot.sliderLogin(ticket)
    },

    acquireGfs(gin: number) {
        const gfs = bot.acquireGfs(gin)
        return new Proxy(gfs, {
            get(target, prop, receiver) {
                if (prop === 'upload') {
                    return (
                        file: string | Buffer | Uint8Array | ArrayBuffer | SharedArrayBuffer,
                        pid = '/',
                        name?: string,
                        callback?: (percentage: string) => void,
                    ) => {
                        if (typeof file === 'string') {
                            return uploadGroupFileReliable(bot, gin, file, pid, name, callback)
                        }
                        return target.upload(file, pid, name, callback)
                    }
                }
                const value = Reflect.get(target, prop, receiver)
                return typeof value === 'function' ? value.bind(target) : value
            },
        })
    },
    submitSmsCode(smsCode: string) {
        if (smsCode === 'sendSmsCode') bot.sendSMSCode()
        else bot.submitSMSCode(smsCode)
    },
    randomDevice(username: number) {
        const filepath = path.join(require.main ? require.main.path : process.cwd(), 'data', String(username))
        const devicepath = path.join(filepath, `device-${String(username)}.json`)
        const randomString = (length: number, num: boolean = false) => {
            let result = ''
            const map = num ? '0123456789' : '0123456789abcdef'
            for (let i = length; i > 0; --i) result += map[crypto.randomInt(0, map.length)]
            return result
        }
        const _genIMEI = () => {
            const imei = `86${randomString(12, true)}`
            function calcSP(imei: string) {
                let sum = 0
                for (let i = 0; i < imei.length; ++i) {
                    if (i % 2) {
                        let j = parseInt(imei[i]) * 2
                        sum += (j % 10) + Math.floor(j / 10)
                    } else {
                        sum += parseInt(imei[i])
                    }
                }
                return (100 - sum) % 10
            }
            return imei + calcSP(imei)
        }
        const imei = _genIMEI()
        const md5 = (data: string) => crypto.createHash('md5').update(data).digest()
        const device = `{
        "--begin--":    "该设备文件为尝试解决${username}的风控时随机生成。",
        "--version--":  2,
        "product":      "M2012K11AC",
        "device":       "alioth",
        "board":        "alioth",
        "brand":        "Redmi",
        "model":        "ILPP ${randomString(4).toUpperCase()}",
        "wifi_ssid":    "Redmi-${randomString(7).toUpperCase()}",
        "bootloader":   "U-boot",
        "android_ver":  "${randomString(4)}.${randomString(6, true)}.${randomString(4, true)}",
        "boot_id":      "${crypto.randomUUID()}",
        "proc_version": "Linux version 4.19.157-${randomString(13)} (android-build@xiaomi.com)",
        "mac_address":  "02:00:00:00:00:00",
        "ip_address":   "192.168.${randomString(2, true)}.${randomString(2, true)}",
        "imei":         "${imei}",
        "android_id":   "${md5(imei).toString('hex').slice(0, 16)}",
        "incremental":  "${randomString(10, true)}",
        "--end--":      "修改后可能需要重新验证设备。"
    }`
        if (fs.existsSync(filepath)) {
            fs.rmSync(filepath, { recursive: true, force: true })
        }
        fs.mkdirSync(filepath, { recursive: true, mode: 0o755 })
        fs.writeFileSync(devicepath, device, { mode: 0o600 })
    },
    async sendPacket(type: string, cmd: string, body: any, cb) {
        if (type === 'Uni') cb(await bot.sendUni(cmd, pb.encode(body)))
        else cb(await bot.sendOidb(cmd, pb.encode(body)))
    },
    async preloadImages(urls: string[]) {
        const ret = await bot.preloadImages(urls)
        if (ret.error) return false
        else return true
    },

    flashTransferRequest(
        request: FlashTransferRequest,
        progress?: (value: number) => void,
    ): Promise<FlashTransferResponse> {
        return runFlashTransferRequest(bot as unknown as FlashTransferProtocolClient, request, progress)
    },

    /** 透传收藏管理动作，并将协议错误转换为可跨 IPC / Bridge 传输的结果。 */
    async favoritesRequest(request: FavoriteRequest): Promise<FavoriteResponse> {
        const client = bot as unknown as FavoriteProtocolClient
        const operations = {
            list: ['getFavoriteList', [request?.options || {}]],
            get: ['getFavorite', [request?.cid]],
            add: ['addFavorite', [request?.favorite]],
            edit: ['editFavorite', [request?.cid, request?.changes]],
            delete: ['deleteFavorite', [request?.cid]],
            groups: ['getFavoriteGroups', []],
            addGroup: ['addFavoriteGroup', [request?.name]],
            editGroup: ['editFavoriteGroup', [request?.groupId, request?.name]],
            deleteGroup: ['deleteFavoriteGroup', [request?.groupId]],
            move: ['setFavoriteGroup', [request?.cid, request?.groupId]],
            space: ['getFavoriteSpace', []],
            fileUrl: ['getFavoriteFileUrl', [request?.cid, request?.fid]],
        } as const
        if (!request || !Object.prototype.hasOwnProperty.call(operations, request.action))
            return { ok: false, error: '无效的收藏操作' }
        const [method, args] = operations[request.action]
        if (!client || typeof client[method] !== 'function')
            return { ok: false, error: '当前协议库不支持收藏管理，请更新 oicq 后重新登录' }
        try {
            const result = await client[method].apply(client, args)
            if (result.retcode !== 0)
                return { ok: false, error: result.error?.message || '收藏操作失败', code: result.error?.code }
            return { ok: true, data: result.data }
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : '收藏操作失败' }
        }
    },

    async getLoginDevices(cb) {
        const devices = await bot.getDevLoginInfo()
        if (devices.error) {
            console.error(devices.error)
            cb([])
        }
        cb(devices.data)
    },
    async deleteLoginDevice(flag: string) {
        return await bot.delDevLoginInfo(flag)
    },

    getPrivateFileUrl(fileId: string, cb): any {
        throw new Error('Not implemented')
    },

    async getSelfProfile(): Promise<SelfProfileResponse> {
        try {
            const ntProfile = await parseOidb0xfe1Profile(bot.uin)
            let resolvedNickname = ntProfile.nickname || ''
            let resolvedSignature = ntProfile.signature || ''
            if (!resolvedNickname) {
                let res: Ret<any> | undefined
                try {
                    res = await (bot as any).getStrangerInfo(bot.uin, true)
                } catch {
                    res = await bot.getStrangerInfo(bot.uin).catch(() => undefined)
                }
                const data = res?.data as any
                resolvedNickname = cleanProfileText(data?.nickname) || cleanProfileText(bot.nickname)
                if (!resolvedSignature) {
                    resolvedSignature =
                        cleanProfileText(data?.signature) ||
                        cleanProfileText(data?.sign) ||
                        cleanProfileText(data?.description)
                }
            }
            return {
                ok: true,
                profile: {
                    uin: bot.uin,
                    nickname: resolvedNickname,
                    signature: resolvedSignature,
                },
            }
        } catch (error) {
            return {
                ok: false,
                error: error instanceof Error ? error.message : String(error),
            }
        }
    },
    async setSelfNickname(newNick: string): Promise<SelfProfileActionResult> {
        const clean = typeof newNick === 'string' ? newNick.trim() : ''
        if (!clean) return { ok: false, error: '昵称不能为空' }
        try {
            const ret = await (bot as any).setNickname(clean)
            assertOicqRet(ret, '设置昵称失败')
            // oicq.setNickname 不会自动刷新 bot.nickname 缓存，需同步更新后再广播
            ;(bot as any).nickname = clean
            sendOnlineState()
            return { ok: true }
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
    },
    async setSelfSignature(signature: string): Promise<SelfProfileActionResult> {
        try {
            const text = typeof signature === 'string' ? signature : ''
            const client = bot as any
            let ret: any
            if (typeof client.setSignature === 'function') {
                ret = await client.setSignature(text)
            } else if (typeof client.setDescription === 'function') {
                ret = await client.setDescription(text)
            } else {
                return { ok: false, error: '当前协议库不支持修改个性签名' }
            }
            assertOicqRet(ret, '设置个性签名失败')
            return { ok: true }
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
    },
    async setSelfAvatar(file: Buffer | string): Promise<SelfProfileActionResult> {
        try {
            let input: Buffer | string
            if (Buffer.isBuffer(file)) {
                input = file
            } else if (file.startsWith('base64://')) {
                input = Buffer.from(file.slice('base64://'.length), 'base64')
            } else if (/^https?:\/\//i.test(file)) {
                input = file
            } else {
                const filePath = file.startsWith('file://') ? new URL(file) : file
                input = await fs.promises.readFile(filePath)
            }
            const client = bot as any
            let ret: any
            if (typeof client.setPortrait === 'function') {
                ret = await client.setPortrait(input)
            } else if (typeof client.setAvatar === 'function') {
                ret = await client.setAvatar(input)
            } else {
                return { ok: false, error: '当前协议库不支持修改头像' }
            }
            assertOicqRet(ret, '设置头像失败')
            return { ok: true }
        } catch (error) {
            return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
    },
}

const processMessage = createProcessMessage(adapter)

export default adapter as Omit<typeof adapter, 'setMessageReaction'> & Pick<Adapter, 'setMessageReaction'>
