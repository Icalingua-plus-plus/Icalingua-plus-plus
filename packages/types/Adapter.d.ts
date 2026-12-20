import type { StickerSearchPage } from './StickerSearch'
import type { FlashTransferRequest, FlashTransferResponse } from './FlashTransfer'
import SendMessageParams from './SendMessageParams'
import LoginForm from './LoginForm'
import Message, { MessageReactionRequest } from './Message'
import { FakeMessage, FileElem, FriendInfo, GroupInfo, MemberInfo, UserProfile } from 'oicq-icalingua-plus-plus'
import Room, { RoomNotifyMode } from './Room'
import IgnoreChatInfo from './IgnoreChatInfo'
import SearchableGroup from './SearchableGroup'
import RoamingStamp from './RoamingStamp'
import SearchableFriend from './SearchableFriend'
import ChatGroup from './ChatGroup'
import SpecialFeature from './SpecialFeature'
import MessagePageOptions, { MessagePagination, MessageSearchPagination } from './MessagePage'
import { FavoriteRequest, FavoriteResponse } from './Favorites'
import { SelfProfileActionResult, SelfProfileResponse } from './SelfProfile'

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

/** New or changed methods are required; unsupported operations must explicitly report that they are unavailable. */
export default interface Adapter {
    getMsgNewURL(id: string): Promise<string>

    getFriend(gin: number): Promise<FriendInfo>

    getGroup(gin: number): Promise<GroupInfo>

    getAccount(): LoginForm

    randomDevice(username: number): void

    sendPacket(type: string, cmd: string, body: Object): Promise<Buffer>

    clearRoomUnread(roomId: number): any

    getUnreadRooms(): Promise<Room[]>

    reportRead(messageId: string): any

    getGroupMembers(group: number): Promise<MemberInfo[]>

    setGroupNick(group: number, nick: string): any

    getGroupMemberInfo(group: number, member: number, noCache?: boolean): Promise<MemberInfo>

    _getGroupMemberInfo(group: number, member: number, noCache?: boolean): Promise<MemberInfo>

    sendMessage(data: SendMessageParams): any

    createBot(form: LoginForm): any

    submitSmsCode(smsCode: string): any

    getGroups(): Promise<SearchableGroup[]>

    getFriendsFallback(): Promise<SearchableFriend[]>

    fetchMessages(roomId: number, options: MessagePageOptions): Promise<Message[]>

    fetchImageMessages(roomId: number, pagination: MessagePagination, endTime?: number): Promise<Message[]>

    fetchMessagesAround(roomId: number, messageId: string, before: number, after: number): Promise<Message[]>

    resolveUnreadTargetMessageId(roomId: number, unreadCount: number): Promise<string | null>

    fetchMessagesBySender(
        roomId: number,
        senderId: number,
        pagination: MessagePagination,
        snapshotTime?: number,
    ): Promise<Message[]>

    /** Use roomId 0 to search all conversations. Pass senderId to restrict results to one sender. */
    searchMessages(
        roomId: number,
        keyword: string,
        pagination: MessageSearchPagination,
        senderId?: number,
        startTime?: number,
        endTime?: number,
    ): Promise<Message[]>

    isMessageSearchIndexReady?(): boolean

    validateMessageSearchIndex?(): Promise<void>

    migrateLegacyAtMessages?(): Promise<void>

    sliderLogin(ticket: string): void

    reLogin(): void

    updateRoom(roomId: number, room: object): any

    updateChatGroup(name: string, chatGroup: ChatGroup): any

    updateMessage(roomId: number, messageId: string, message: object): any

    canSearchEmoticons(): boolean

    searchEmoticons(keyword: string, cursor: string): Promise<StickerSearchPage>

    canSetMessageReaction?(): boolean
    setMessageReaction?(request: MessageReactionRequest): Promise<void>

    sendGroupPoke(gin: number, uin: number): any

    sendGroupSign(gin: number): any

    sendButtonCallback(groupId: number, msgSeq: number, appid: number, id: string, data: string): any

    addRoom(room: Room): any

    addChatGroup(chatGroup: ChatGroup): any

    getForwardMsg(resId: string, fileName?: string): Promise<Message[]>

    makeForward(fakes: FakeMessage | Iterable<FakeMessage>, dm?: boolean, origin?: number, target?: number): any

    getBkn(): number

    getUin(): number

    getNickname(): string

    getGroupFileMeta(gin: number, fid: string): Promise<FileElem['data']>

    getUnreadCount(): Promise<number>

    getFirstUnreadRoom(): Promise<Room>

    getSelectedRoom(): Promise<Room>

    getRoom(roomId: number): Promise<Room>

    setOnlineStatus(status: number): any

    logOut(): void

    clearCurrentRoomUnread(): any

    markRoomUnread(roomId: number): any

    markMessageUnread(roomId: number, messageId: string): any

    setRoomPriority(roomId: number, priority: 1 | 2 | 3 | 4 | 5): any

    setRoomNotifyMode(roomId: number, notifyMode: RoomNotifyMode): any

    syncNotificationSettings(): Promise<{ ok: boolean; syncedGroups: number; error?: string }>

    supportsNotificationSync?: boolean

    canUseNotifyMode(): boolean

    canSyncNotificationSettings(): boolean

    setRoomAutoDownload(roomId: number, autoDownload: boolean): any

    setRoomAutoDownloadPath(roomId: number, downloadPath: string): any

    pinRoom(roomId: number, pin: boolean): any

    ignoreChat(data: IgnoreChatInfo): any

    removeChat(roomId: number): any

    removeChatGroup(name: string): any

    deleteMessage(roomId: number, messageId: string): any

    removeMessages(
        roomId: number,
        messageIds: (string | number)[],
    ): Promise<{ ok: boolean; removedIds?: string[]; error?: string }>

    hideMessage(roomId: number, messageId: string): any

    revealMessage(roomId: number, messageId: string | number): any

    renewMessage(roomId: number, messageId: string, message: Message): any

    renewMessageURL(roomId: number, messageId: string | number, URL: string): any

    fetchHistory(messageId: string, roomId?: number): any

    fetch7DaysHistory(): any

    stopFetchingHistory(): any

    getCookies(domain: CookiesDomain): Promise<string>

    getIgnoredChats(): Promise<IgnoreChatInfo[]>

    removeIgnoredChat(roomId: number): any

    getRoamingStamp(no_cache?: boolean): Promise<RoamingStamp[]>

    sendOnlineData(): any

    getSystemMsg(): any

    handleRequest(
        type: 'friend' | 'group',
        flag: string,
        accept?: boolean,
        cb?: (res: { ok: boolean; code?: number; error?: string }) => void,
    ): any

    setGroupKick(gin: number, uin: number, rejectAddRequest?: boolean): any

    setGroupLeave(gin: number, isDismiss?: boolean): any

    setGroupBan(gin: number, uin: number, duration?: number): any

    setGroupCard(gin: number, uin: number, card: string): Promise<{ ok: boolean; error?: string }>

    setGroupAdmin(gin: number, uin: number, enable: boolean): Promise<{ ok: boolean; error?: string }>

    setGroupSpecialTitle(
        gin: number,
        uin: number,
        title: string,
        duration?: number,
    ): Promise<{ ok: boolean; error?: string }>

    setGroupName(gin: number, name: string): Promise<{ ok: boolean; error?: string }>

    setGroupEssence(
        gin: number,
        messageId: string,
        isSet: boolean,
        msgSeq?: number,
        msgRandom?: number,
    ): Promise<{ ok: boolean; error?: string }>

    getGroupEssenceMessages(
        gin: number,
        pageIndex?: number,
        pageSize?: number,
    ): Promise<{ ok: boolean; messages?: any[]; isEnd?: boolean; error?: string }>

    getGroupHonorInfo(gin: number, type?: string): Promise<{ ok: boolean; data?: any; error?: string }>

    setGroupAnonymousBan(gin: number, flag: string, duration?: number): any

    setGroupRemark(gin: number, remark: string): any

    setFriendRemark(uin: number, remark: string): any

    requestGfsToken(gin: number): Promise<string>

    getDisabledFeatures(): Promise<SpecialFeature[]>

    flashTransferRequest?(
        request: FlashTransferRequest,
        progress?: (value: number) => void,
    ): Promise<FlashTransferResponse>

    favoritesRequest(request: FavoriteRequest): Promise<FavoriteResponse>

    getLoginDevices(): any

    deleteLoginDevice(flag: string): any

    getPrivateFileUrl(fileId: string): Promise<string>

    getNTPicURLbyFileid(fileId: string, appid: string): Promise<string>

    getSelfProfile(): Promise<SelfProfileResponse>

    getUserProfile(uin: number): Promise<UserProfile | null>

    setSelfNickname(nickname: string): Promise<SelfProfileActionResult>

    setSelfSignature(signature: string): Promise<SelfProfileActionResult>

    setSelfAvatar(file: Buffer | string): Promise<SelfProfileActionResult>

    canSyncStickers(): boolean

    syncStickersNow(): Promise<{
        ok: boolean
        uploaded?: number
        downloaded?: number
        deletedLocal?: number
        deletedRemote?: number
        error?: string
    }>

    setBridgeStickerSyncEnabled(enabled: boolean): void
}
