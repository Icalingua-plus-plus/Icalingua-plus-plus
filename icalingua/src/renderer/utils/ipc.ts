import type Adapter from '@icalingua/types/Adapter'
import type {
    FlashTransferDownload,
    FlashTransferEntry,
    FlashTransferRequest,
    FlashTransferResponse,
} from '@icalingua/types/FlashTransfer'
import Aria2Config from '@icalingua/types/Aria2Config'
import type AllConfig from '@icalingua/types/AllConfig'
import type { Wallpaper, WallpaperAction } from '@icalingua/types/AllConfig'
import AtCacheItem from '@icalingua/types/AtCacheElem'
import ChatGroup from '@icalingua/types/ChatGroup'
import IgnoreChatInfo from '@icalingua/types/IgnoreChatInfo'
import Message, { MessageReactionRequest } from '@icalingua/types/Message'
import MessagePageOptions, { MessagePagination, MessageSearchPagination } from '@icalingua/types/MessagePage'
import RoamingStamp from '@icalingua/types/RoamingStamp'
import Room from '@icalingua/types/Room'
import GroupMenuContext from '@icalingua/types/GroupMenuContext'
import SearchableGroup from '@icalingua/types/SearchableGroup'
import type { MarketEmoticonPack, MarketEmoticonSearchPage } from '@icalingua/types/MarketEmoticon'
import type { StickerSearchPage } from '@icalingua/types/StickerSearch'
import { FavoriteRequest, FavoriteResponse } from '@icalingua/types/Favorites'
import { ipcRenderer, webUtils } from 'electron'
import { FakeMessage, FriendInfo, GroupInfo, MemberInfo } from 'oicq-icalingua-plus-plus'
import SpecialFeature from '@icalingua/types/SpecialFeature'
import DatabaseUpgradeProgress from '@icalingua/types/DatabaseUpgradeProgress'
import type { ImageViewerHistoryContext } from '../../utils/imageViewerHistory'

type SettingsPatch = Omit<Partial<AllConfig>, 'account'> & {
    account?: Partial<AllConfig['account']>
    hideTitleBar?: boolean
}

const ipc = {
    getUserProfile(uin: number): ReturnType<Adapter['getUserProfile']> {
        return ipcRenderer.invoke('getUserProfile', uin)
    },
    getSelfProfile(): ReturnType<Adapter['getSelfProfile']> {
        return ipcRenderer.invoke('getSelfProfile')
    },
    setSelfNickname(nickname: string): ReturnType<Adapter['setSelfNickname']> {
        return ipcRenderer.invoke('setSelfNickname', nickname)
    },
    setSelfSignature(signature: string): ReturnType<Adapter['setSelfSignature']> {
        return ipcRenderer.invoke('setSelfSignature', signature)
    },
    setSelfAvatar(file: Buffer | string): ReturnType<Adapter['setSelfAvatar']> {
        return ipcRenderer.invoke('setSelfAvatar', file)
    },
    setGroupCard(group: number, member: number, card: string): ReturnType<Adapter['setGroupCard']> {
        return ipcRenderer.invoke('setGroupCard', group, member, card)
    },
    setGroupAdmin(group: number, member: number, enable: boolean): ReturnType<Adapter['setGroupAdmin']> {
        return ipcRenderer.invoke('setGroupAdmin', group, member, enable)
    },
    setGroupSpecialTitle(
        group: number,
        member: number,
        title: string,
        duration?: number,
    ): ReturnType<Adapter['setGroupSpecialTitle']> {
        return ipcRenderer.invoke('setGroupSpecialTitle', group, member, title, duration)
    },
    setGroupName(group: number, name: string): ReturnType<Adapter['setGroupName']> {
        return ipcRenderer.invoke('setGroupName', group, name)
    },
    setGroupEssence(
        group: number,
        messageId: string,
        isSet: boolean,
        seq?: number,
        random?: number,
    ): ReturnType<Adapter['setGroupEssence']> {
        return ipcRenderer.invoke('setGroupEssence', group, messageId, isSet, seq, random)
    },
    getGroupEssenceMessages(
        group: number,
        pageIndex?: number,
        pageSize?: number,
    ): ReturnType<Adapter['getGroupEssenceMessages']> {
        return ipcRenderer.invoke('getGroupEssenceMessages', group, pageIndex, pageSize)
    },
    getGroupHonorInfo(group: number, type?: string): ReturnType<Adapter['getGroupHonorInfo']> {
        return ipcRenderer.invoke('getGroupHonorInfo', group, type)
    },

    openFlashTransfer() {
        ipcRenderer.send('OpenFlashTransfer')
    },
    openFlashTransferDetail(input = '') {
        ipcRenderer.send('OpenFlashTransferDetail', input)
    },
    async selectFlashTransferFiles(directory = false): Promise<FlashTransferEntry[]> {
        return ipcRenderer.invoke('SelectFlashTransferFiles', directory)
    },
    async collectFlashTransferFiles(files: File[]): Promise<FlashTransferEntry[]> {
        const paths = files.map((file) => webUtils.getPathForFile(file))
        if (paths.some((file) => !file)) throw new Error('请拖入本机文件或目录')
        return ipcRenderer.invoke('CollectFlashTransferFiles', paths)
    },
    async flashTransferRequest<T = any>(request: FlashTransferRequest): Promise<FlashTransferResponse<T>> {
        return ipcRenderer.invoke('FlashTransferRequest', request)
    },
    async copyFlashTransferText(text: string): Promise<void> {
        return ipcRenderer.invoke('CopyFlashTransferText', text)
    },
    async openFlashTransferWebsite(url: string): Promise<void> {
        return ipcRenderer.invoke('OpenFlashTransferWebsite', url)
    },
    async downloadFlashTransferFiles(
        files: FlashTransferDownload[],
    ): Promise<{ canceled: boolean; queued: number; failed: { path: string; error: string }[] }> {
        return ipcRenderer.invoke('DownloadFlashTransferFiles', files)
    },
    sendMessage(data) {
        return ipcRenderer.send('sendMessage', data)
    },
    async isOnline(): Promise<boolean> {
        return await ipcRenderer.invoke('isOnline')
    },
    async getDisabledFeatures(): Promise<SpecialFeature[]> {
        return await ipcRenderer.invoke('getDisabledFeatures')
    },
    async getNick(): Promise<string> {
        return await ipcRenderer.invoke('getNick')
    },
    async getNTPicURLbyFileid(fileId: string, appid: string): Promise<string> {
        return await ipcRenderer.invoke('getNTPicURLbyFileid', fileId, appid)
    },
    async wallpaper(action: WallpaperAction): Promise<Wallpaper> {
        return ipcRenderer.invoke('wallpaper:action', action)
    },
    async getSettings(): Promise<AllConfig> {
        return await ipcRenderer.invoke('getSettings')
    },
    async updateSettings(patch: SettingsPatch): Promise<AllConfig> {
        return await ipcRenderer.invoke('updateSettings', patch)
    },
    async chooseDownloadPath(): Promise<string | null> {
        return await ipcRenderer.invoke('chooseDownloadPath')
    },
    async resetDownloadPath(): Promise<string> {
        return await ipcRenderer.invoke('resetDownloadPath')
    },
    async getAria2Settings(): Promise<Aria2Config> {
        return (await this.getSettings()).aria2
    },
    async getlinkifySetting(): Promise<boolean> {
        return (await this.getSettings()).linkify
    },
    async getDisableChatGroupsSetting(): Promise<boolean> {
        return (await this.getSettings()).disableChatGroups
    },
    async getDebugSetting(): Promise<boolean> {
        return (await this.getSettings()).debugmode
    },
    async getOptimizeMethodSetting(): Promise<string> {
        return (await this.getSettings()).optimizeMethod || 'infinite-loading'
    },
    async getRoomPanelSetting(): Promise<{ roomPanelAvatarOnly: boolean; roomPanelWidth: number }> {
        return await ipcRenderer.invoke('getRoomPanelSetting')
    },
    async getMessgeTypeSetting(): Promise<string> {
        return (await ipcRenderer.invoke('getMessgeTypeSetting')) || 'text'
    },
    setRoomPanelSetting(roomPanelAvatarOnly: boolean, roomPanelWidth: number) {
        ipcRenderer.send('setRoomPanelSetting', roomPanelAvatarOnly, roomPanelWidth)
    },
    setStickerPanelHeight(height: number) {
        ipcRenderer.send('setStickerPanelHeight', height)
    },
    async getClearRoomsBehavior(): Promise<'AllUnpined' | '1WeekAgo' | '1DayAgo' | '1HourAgo'> {
        return await ipcRenderer.invoke('getClearRoomsBehavior')
    },
    async getKeyToSendMessage(): Promise<'Enter' | 'CtrlEnter' | 'ShiftEnter'> {
        return await ipcRenderer.invoke('getKeyToSendMessage')
    },
    async getStorePath(): Promise<string> {
        return await ipcRenderer.invoke('getStorePath')
    },
    async getUin(): Promise<number> {
        return await ipcRenderer.invoke('getUin')
    },
    async fetchMessage(roomId: number, options: MessagePageOptions = {}): Promise<Array<Message>> {
        return await ipcRenderer.invoke('fetchMessage', { roomId, options })
    },
    async fetchImageMessages(roomId: number, pagination: MessagePagination, endTime?: number): Promise<Array<Message>> {
        return await ipcRenderer.invoke('fetchImageMessages', { roomId, pagination, endTime })
    },
    async fetchMessagesAround(
        roomId: number,
        messageId: string,
        before: number,
        after: number,
    ): Promise<Array<Message>> {
        return await ipcRenderer.invoke('fetchMessagesAround', { roomId, messageId, before, after })
    },
    async resolveUnreadTargetMessageId(roomId: number, unreadCount: number): Promise<string | null> {
        return await ipcRenderer.invoke('resolveUnreadTargetMessageId', { roomId, unreadCount })
    },
    async fetchMessagesBySender(
        roomId: number,
        senderId: number,
        pagination: MessagePagination,
        snapshotTime?: number,
    ): Promise<Array<Message>> {
        return await ipcRenderer.invoke('fetchMessagesBySender', { roomId, senderId, pagination, snapshotTime })
    },
    async searchMessages(
        roomId: number,
        keyword: string,
        pagination: MessageSearchPagination,
        senderId?: number,
        startTime?: number,
        endTime?: number,
    ): Promise<Array<Message>> {
        return await ipcRenderer.invoke('searchMessages', { roomId, keyword, pagination, senderId, startTime, endTime })
    },
    openGlobalMessageSearch() {
        ipcRenderer.send('openGlobalMessageSearch')
    },
    openSettings() {
        ipcRenderer.send('openSettings')
    },
    openIgnoreManage() {
        ipcRenderer.send('openIgnoreManage')
    },
    openAria2Settings() {
        ipcRenderer.send('openAria2Settings')
    },
    openSetLockPassword() {
        ipcRenderer.send('openSetLockPassword')
    },
    openMakeForwardDebug() {
        ipcRenderer.send('openMakeForwardDebug')
    },
    openNotificationHelp() {
        ipcRenderer.send('openNotificationHelp')
    },
    openMemberHistory(senderId: number, roomId: number, senderName: string) {
        ipcRenderer.send('openMemberHistory', senderId, roomId, senderName)
    },
    gotoMessage(roomId: number, messageId: string) {
        ipcRenderer.send('gotoMessage', roomId, messageId)
    },
    stopFetchMessage() {
        ipcRenderer.send('stopFetchMessage')
    },
    setSelectedRoom(roomId: number, name: string) {
        ipcRenderer.send('setSelectedRoom', roomId, name)
    },
    async getAccount() {
        return await ipcRenderer.invoke('getAccount')
    },
    async getPriority() {
        return await ipcRenderer.invoke('getPriority')
    },
    //todo 这俩玩意要封装的更细的说
    updateRoom(roomId: number, room: object) {
        ipcRenderer.send('updateRoom', roomId, room)
    },
    async updateMessage(roomId: number, messageId: string, message: object) {
        return await ipcRenderer.invoke('updateMessage', roomId, messageId, message)
    },
    updateChatGroup(name: string, chatGroup: ChatGroup) {
        ipcRenderer.send('updateChatGroup', name, chatGroup)
    },
    async getVersion(): Promise<string> {
        return await ipcRenderer.invoke('getVersion')
    },
    async getBuildInfo(): Promise<{ version: string; isProduction: boolean }> {
        return await ipcRenderer.invoke('getBuildInfo')
    },
    async getDbUpgradeProgress(): Promise<DatabaseUpgradeProgress> {
        return await ipcRenderer.invoke('getDbUpgradeProgress')
    },
    async isMessageSearchIndexReady(): Promise<boolean> {
        return await ipcRenderer.invoke('isMessageSearchIndexReady')
    },
    async validateMessageSearchIndex(): Promise<void> {
        return await ipcRenderer.invoke('validateMessageSearchIndex')
    },
    async migrateLegacyAtMessages(): Promise<void> {
        return await ipcRenderer.invoke('migrateLegacyAtMessages')
    },
    download(url: string, out: string, dir?: string) {
        ipcRenderer.send('download', url, out, dir)
    },
    openImage(
        url: string,
        external = false,
        urlList: string[] = [],
        historyContext?: ImageViewerHistoryContext | null,
    ) {
        ipcRenderer.send('openImage', url, external, urlList, historyContext)
    },
    openVideo(url: string | undefined, messageId?: string | number): Promise<boolean | 'expired'> {
        return ipcRenderer.invoke('openVideo', url, messageId)
    },
    downloadImage(url: string) {
        ipcRenderer.send('downloadImage', url)
    },
    downloadFileByMessageData(data: { action: string; message: Message; room: Room }) {
        ipcRenderer.send('downloadFileByMessageData', data)
    },
    cancelDownload(id: string) {
        ipcRenderer.send('cancelDownload', id)
    },
    openDownloadedFile(filePath: string) {
        ipcRenderer.send('openDownloadedFile', filePath)
    },
    searchMarketEmoticons(keyword: string, cursor: string): Promise<MarketEmoticonSearchPage> {
        return ipcRenderer.invoke('SearchMarketEmoticons', keyword, cursor)
    },
    getMarketEmoticonPack(id: number, type = 3): Promise<MarketEmoticonPack | null> {
        return ipcRenderer.invoke('GetMarketEmoticonPack', id, type)
    },
    getStickerGroups(): Promise<string[]> {
        return ipcRenderer.invoke('GetStickerGroups')
    },
    saveMarketEmoticonPack(id: number, type: number, group: string): Promise<{ total: number; failed: number }> {
        return ipcRenderer.invoke('SaveMarketEmoticonPack', id, type, group)
    },
    searchEmoticons(keyword: string, cursor?: string): Promise<StickerSearchPage> {
        return ipcRenderer.invoke('SearchEmoticons', keyword, cursor)
    },
    saveSticker(url: string) {
        ipcRenderer.send('saveSticker', url)
    },
    canSetMessageReaction(): Promise<boolean> {
        return ipcRenderer.invoke('CanSetMessageReaction')
    },
    setMessageReaction(request: MessageReactionRequest): Promise<void> {
        return ipcRenderer.invoke('SetMessageReaction', request)
    },
    sendGroupPoke(gin: number, uin: number) {
        ipcRenderer.send('sendGroupPoke', gin, uin)
    },
    reLogin() {
        ipcRenderer.send('reLogin')
    },
    createQRCodeVerify(verifyUrl: string, uin?: string | number) {
        return ipcRenderer.invoke('createQRCodeVerify', verifyUrl, uin)
    },
    updatePriority(level: 1 | 2 | 3 | 4 | 5) {
        ipcRenderer.send('updatePriority', level)
    },
    popupRoomMenu(roomId: number, e) {
        ipcRenderer.send('popupRoomMenu', roomId, { x: e.screenX, y: e.screenY })
    },
    openGroupAnnouncements(roomId: number) {
        ipcRenderer.send('openGroupAnnouncements', roomId)
    },
    openGroupFiles(roomId: number) {
        ipcRenderer.send('openGroupFiles', roomId)
    },
    openGroupAlbum(roomId: number) {
        ipcRenderer.send('openGroupAlbum', roomId)
    },
    openGroupEssence(roomId: number) {
        ipcRenderer.send('openGroupEssence', roomId)
    },
    popupAvatarMenu(message: Message, room: Room, e) {
        ipcRenderer.send('popupAvatarMenu', message, room, { x: e.screenX, y: e.screenY })
    },
    popupTextAreaMenu(e) {
        ipcRenderer.send('popupTextAreaMenu', { text: e.target.value, x: e.screenX, y: e.screenY })
    },
    popupStickerMenu(e, closePanel: boolean = true) {
        ipcRenderer.send('popupStickerMenu', closePanel, { x: e.screenX, y: e.screenY })
    },
    popupStickerItemMenu(itemName: string, itemList: Array<string>, e) {
        ipcRenderer.send('popupStickerItemMenu', itemName, itemList, { x: e.screenX, y: e.screenY })
    },
    popupStickerDirMenu(dirName: string, e) {
        ipcRenderer.send('popupStickerDirMenu', dirName, { x: e.screenX, y: e.screenY })
    },
    popupContactMenu(e, remark?: string, name?: string, displayId?: number, groupContext?: GroupMenuContext) {
        ipcRenderer.send('popupContactMenu', { x: e.screenX, y: e.screenY }, remark, name, displayId, groupContext)
    },
    popupGroupMemberMenu(e, remark?: string, name?: string, displayId?: number, groupContext?: GroupMenuContext) {
        ipcRenderer.send('popupGroupMemberMenu', { x: e.screenX, y: e.screenY }, remark, name, displayId, groupContext)
    },
    popupMessageMenu(e, room: Room, message: Message, sect?: string, history?: boolean, canReact?: boolean) {
        const point = { x: e.screenX, y: e.screenY, clientX: e.clientX, clientY: e.clientY, canReact }
        ipcRenderer.send('popupMessageMenu', point, room, message, sect, history)
    },
    addRoom(room: Room) {
        ipcRenderer.send('addRoom', room)
    },
    addChatGroup(chatGroup: ChatGroup) {
        ipcRenderer.send('addChatGroup', chatGroup)
    },
    openForward(resId: string | any[], fileName?: string, fallbackResId?: string) {
        ipcRenderer.send('openForward', resId, fileName, fallbackResId)
    },
    makeForward(fakes: FakeMessage | Iterable<FakeMessage>, dm?: boolean, origin?: number, target?: number) {
        ipcRenderer.send('makeForward', fakes, dm, origin, target)
    },
    setAria2Config(config: Aria2Config) {
        ipcRenderer.send('setAria2Config', config)
    },
    getIgnoredChats(): Promise<IgnoreChatInfo[]> {
        return ipcRenderer.invoke('getIgnoredChats')
    },
    removeChat(roomId: number) {
        ipcRenderer.send('removeChat', roomId)
    },
    removeChatGroup(name: string) {
        ipcRenderer.send('removeChatGroup', name)
    },
    removeIgnoredChat(roomId: number) {
        ipcRenderer.send('removeIgnoredChat', roomId)
    },
    setLastUsedStickerType(type: 'remote' | 'stickers' | 'emojis') {
        ipcRenderer.send('setLastUsedStickerType', type)
    },
    setGroupNick(group: number, nick: string) {
        ipcRenderer.send('setGroupNick', group, nick)
    },
    async getRoamingStamp(no_cache?: boolean): Promise<RoamingStamp> {
        return await ipcRenderer.invoke('getRoamingStamp', no_cache)
    },
    async getLastUsedStickerType(): Promise<'face' | 'remote' | 'stickers' | 'emojis'> {
        return await ipcRenderer.invoke('getLastUsedStickerType')
    },
    async getSystemMsg() {
        return await ipcRenderer.invoke('getSystemMsg')
    },
    handleRequest(type: 'friend' | 'group', flag: string, accept: boolean = true): any {
        return ipcRenderer.send('handleRequest', type, flag, accept)
    },
    setGroupKick(gin: number, uin: number) {
        ipcRenderer.send('setGroupKick', gin, uin)
    },
    setGroupLeave(gin: number) {
        ipcRenderer.send('setGroupLeave', gin)
    },
    setGroupBan(gin: number, uin: number, duration?: number) {
        ipcRenderer.send('setGroupBan', gin, uin, duration)
    },
    setGroupAnonymousBan(gin: number, flag: string, duration?: number) {
        ipcRenderer.send('setGroupAnonymousBan', gin, flag, duration)
    },
    setGroupRemark(gin: number, remark: string) {
        ipcRenderer.send('setGroupRemark', gin, remark)
    },
    setFriendRemark(uin: number, remark: string) {
        ipcRenderer.send('setFriendRemark', uin, remark)
    },
    setCheckUpdate(enabled: boolean) {
        ipcRenderer.send('setCheckUpdate', enabled)
    },
    deleteMessage(roomId: number, messageId: string) {
        ipcRenderer.send('deleteMessage', roomId, messageId)
    },
    async removeMessages(
        roomId: number,
        messageIds: (string | number)[],
    ): Promise<{ ok: boolean; removedIds?: string[]; error?: string }> {
        return await ipcRenderer.invoke('removeMessages', roomId, messageIds)
    },
    async getFriend(uin: number): Promise<FriendInfo> {
        return await ipcRenderer.invoke('getFriend', uin)
    },
    async getGroup(gin: number): Promise<GroupInfo> {
        return await ipcRenderer.invoke('getGroup', gin)
    },
    async getGroupMembers(gin: number): Promise<MemberInfo[]> {
        return await ipcRenderer.invoke('getGroupMembers', gin)
    },
    async getGroups(): Promise<SearchableGroup[]> {
        return await ipcRenderer.invoke('getGroups')
    },
    async pushAtCache(at: AtCacheItem): Promise<number> {
        return await ipcRenderer.invoke('pushAtCache', at)
    },
    ignoreChat(data: IgnoreChatInfo) {
        ipcRenderer.send('ignoreChat', data)
    },
    async getHideChatImageByDefault(): Promise<boolean> {
        return (await this.getSettings()).hideChatImageByDefault
    },
    lock() {
        ipcRenderer.send('lock')
    },
    unlock(password: string) {
        ipcRenderer.send('unlock', password)
    },
    setLockPassword(password: string) {
        ipcRenderer.send('setLockPassword', password)
    },
    requestOnlineData() {
        ipcRenderer.send('requestOnlineData')
    },
    openFavoriteLink(url: string) {
        ipcRenderer.send('OpenFavoriteLink', url)
    },
    async downloadFavoriteFile(cid: string, fid?: string): Promise<FavoriteResponse> {
        return await ipcRenderer.invoke('DownloadFavoriteFile', cid, fid)
    },
    async getFavoriteVideoUrl(cid: string, fid?: string): Promise<FavoriteResponse<{ url: string }>> {
        return await ipcRenderer.invoke('GetFavoriteVideoUrl', cid, fid)
    },
    async favoritesRequest<T = unknown>(request: FavoriteRequest): Promise<FavoriteResponse<T>> {
        return await ipcRenderer.invoke('FavoritesRequest', request)
    },
    async getLoginDevices() {
        return await ipcRenderer.invoke('getLoginDevices')
    },
    deleteLoginDevice(flag: string): any {
        return ipcRenderer.send('deleteLoginDevice', flag)
    },

    // ==================== 独立聊天窗口相关 ====================

    /** 在新窗口中打开会话 */
    openRoomInNewWindow(roomId: number) {
        ipcRenderer.send('openRoomInNewWindow', roomId)
    },

    /** 检查会话是否在独立窗口打开 */
    async isRoomInChatWindow(roomId: number): Promise<boolean> {
        return await ipcRenderer.invoke('isRoomInChatWindow', roomId)
    },

    /** 聚焦独立聊天窗口 */
    focusChatWindow(roomId: number) {
        ipcRenderer.send('focusChatWindow', roomId)
    },

    /** 获取房间信息 */
    async getRoomInfo(roomId: number): Promise<Room> {
        return await ipcRenderer.invoke('getRoomInfo', roomId)
    },

    /** 独立窗口清除未读 */
    clearChatWindowUnread(roomId: number) {
        ipcRenderer.send('clearChatWindowUnread', roomId)
    },
    async getStickerSyncStatus(): Promise<{ supported: boolean }> {
        return await ipcRenderer.invoke('getStickerSyncStatus')
    },
    async syncStickersNow(): Promise<{
        ok: boolean
        uploaded?: number
        downloaded?: number
        deletedLocal?: number
        deletedRemote?: number
        error?: string
    }> {
        return await ipcRenderer.invoke('syncStickersNow')
    },
    async getNotificationStatus(): Promise<{
        supportsNotifyMode: boolean
        supportsNotificationSync: boolean
        effectiveMode: 'priority' | 'qq'
    }> {
        return await ipcRenderer.invoke('getNotificationStatus')
    },
    async syncNotificationSettings(): Promise<{ ok: boolean; syncedGroups: number; error?: string }> {
        return await ipcRenderer.invoke('syncNotificationSettings')
    },
}
export default ipc
