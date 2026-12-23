import IgnoreChatInfo from '@icalingua/types/IgnoreChatInfo'
import Message from '@icalingua/types/Message'
import OnlineData from '@icalingua/types/OnlineData'
import Room from '@icalingua/types/Room'
import ChatGroup from '@icalingua/types/ChatGroup'
import { BrowserWindow, ipcMain } from 'electron'
import { updateAppMenu } from '../ipc/menuManager'
import { getConfig } from './configManager'
import { updateTrayIcon } from './trayManager'
import {
    recordWindowActivityByWebContents,
    sendToMainWindow,
    sendToRequestWindow,
    sendToChatWindow,
    sendToSettingsWindow,
    isRoomInChatWindow,
    sendToAllChatWindows,
    sendToWindow,
} from './windowManager'
import removeGroupNameEmotes from '../../utils/removeGroupNameEmotes'
import { getEffectiveNotificationMode, NotificationMode, shouldIncludeUnreadRoom } from '../../utils/notificationMode'

let selectedRoomId = 0
let selectedRoomName = ''
let supportsNotifyMode = getConfig().adapter === 'oicq'
const unreadRooms = new Map<number, Room>()
const readState = { unreadCount: 0, at: false, atMessageId: null }
let roomChangesDuringLoad: Map<number, Room | typeof readState>

ipcMain.on('setSelectedRoom', (event, id: number, name: string) => {
    selectedRoomId = id
    selectedRoomName = name
    if (id !== 0) recordWindowActivityByWebContents(event.sender, { triggerResume: false })
    updateAppMenu()
    void updateTrayIcon()
})

const ui = {
    openGroupMemberPanel(shown: boolean, gin: number = 0) {
        sendToMainWindow('openGroupMemberPanel', { shown, gin })
    },
    startForward(_id: string) {
        sendToMainWindow('startForward', _id)
    },
    confirmDeleteMessage(roomId: number, messageId: string) {
        sendToMainWindow('confirmDeleteMessage', { roomId, messageId })
    },
    confirmIgnoreChat(data: IgnoreChatInfo) {
        sendToMainWindow('confirmIgnoreChat', data)
    },
    confirmDeleteSticker(filename: string) {
        sendToMainWindow('confirmDeleteSticker', filename)
    },
    moveSticker(filename: string) {
        sendToMainWindow('moveSticker', filename)
    },
    confirmDeleteStickerDir(dirname: string) {
        sendToMainWindow('confirmDeleteStickerDir', dirname)
    },
    sendRps() {
        sendToMainWindow('sendRps')
    },
    sendDice() {
        sendToMainWindow('sendDice')
    },
    closeLoading() {
        sendToMainWindow('closeLoading')
    },
    notify(data: { title: string; message: string }) {
        sendToMainWindow('notify', data)
    },
    notifyError(data: { title: string; message: string }) {
        sendToMainWindow('notifyError', data)
    },
    notifySuccess(data: { title: string; message: string }) {
        sendToMainWindow('notifySuccess', data)
    },
    notifyProgress(id: string, string: string) {
        sendToMainWindow('notifyProgress', { id, string })
        return {
            value: (value: number) => sendToMainWindow('notifyProgressValue', { id, value }),
            close: () => sendToMainWindow('notifyProgressClose', id),
        }
    },
    notifyDownloadComplete(fileName: string, filePath: string) {
        sendToMainWindow('notifyDownloadComplete', { fileName, filePath })
    },
    message(string: string) {
        if (getConfig().silentFetchHistory && string.endsWith(' 条消息')) return
        sendToMainWindow('message', string)
    },
    messageError(string: string) {
        sendToMainWindow('messageError', string)
    },
    messageSuccess(string: string) {
        if (getConfig().silentFetchHistory && (string.endsWith(' 条消息') || string === '开始拉取消息')) return
        if (getConfig().removeGroupNameEmotes && string.endsWith(' 条消息')) string = removeGroupNameEmotes(string)
        sendToMainWindow('messageSuccess', string)
    },
    updateRoom(room: Room) {
        const snapshot = { ...room }
        roomChangesDuringLoad?.set(room.roomId, snapshot)
        if (room.unreadCount > 0) {
            unreadRooms.set(room.roomId, snapshot)
            void updateTrayIcon()
        } else if (unreadRooms.delete(room.roomId)) {
            void updateTrayIcon()
        }
        sendToMainWindow('updateRoom', room)
    },
    setShutUp(isShutUp: boolean, roomId?: number) {
        sendToMainWindow('setShutUp', isShutUp)
        // 如果提供了 roomId，也发送到对应的独立窗口
        if (roomId && isRoomInChatWindow(roomId)) {
            sendToChatWindow(roomId, 'setShutUp', isShutUp)
        }
    },
    addMessage(roomId: number, message: Message) {
        // 发送到独立聊天窗口（如果存在）
        if (isRoomInChatWindow(roomId)) {
            sendToChatWindow(roomId, 'addMessage', { roomId, message })
        }
        // 发送到主窗口（如果是当前选中的会话）
        if (roomId === selectedRoomId) {
            sendToMainWindow('addMessage', { roomId, message })
        }
    },
    chroom(roomId: number) {
        sendToMainWindow('chroom', roomId)
    },
    deleteMessage(messageId: string | number, roomId?: number) {
        sendToMainWindow('deleteMessage', messageId)
        // 如果提供了 roomId，也发送到对应的独立窗口
        if (roomId && isRoomInChatWindow(roomId)) {
            sendToChatWindow(roomId, 'deleteMessage', messageId)
        } else {
            // 如果没有提供 roomId，则尝试在所有独立窗口中删除
            sendToAllChatWindows('deleteMessage', messageId)
        }
    },
    removeMessages(roomId: number, messageIds: (string | number)[]) {
        const normalizedIds = Array.from(
            new Set((messageIds || []).filter((id) => id !== undefined && id !== null && String(id) !== '')),
        )
        if (!normalizedIds.length) return
        sendToMainWindow('removeMessages', { roomId, messageIds: normalizedIds })
        if (roomId && isRoomInChatWindow(roomId)) {
            sendToChatWindow(roomId, 'removeMessages', { roomId, messageIds: normalizedIds })
        } else {
            sendToAllChatWindows('removeMessages', { roomId, messageIds: normalizedIds })
        }
    },
    hideMessage(messageId: string | number, roomId?: number) {
        sendToMainWindow('hideMessage', messageId)
        if (roomId && isRoomInChatWindow(roomId)) {
            sendToChatWindow(roomId, 'hideMessage', messageId)
        }
    },
    revealMessage(messageId: string | number, roomId?: number) {
        sendToMainWindow('revealMessage', messageId)
        if (roomId && isRoomInChatWindow(roomId)) {
            sendToChatWindow(roomId, 'revealMessage', messageId)
        }
    },
    renewMessage(roomId: number, messageId: string, message: Partial<Message>) {
        sendToMainWindow('renewMessage', { roomId, messageId, message })
        // 也发送到独立窗口
        if (isRoomInChatWindow(roomId)) {
            sendToChatWindow(roomId, 'renewMessage', { roomId, messageId, message })
        }
    },
    renewMessageURL(messageId: string | number, URL: string) {
        sendToMainWindow('renewMessageURL', { messageId, URL })
    },
    setOnline() {
        sendToMainWindow('setOnline')
    },
    setOffline(message: string) {
        sendToMainWindow('setOffline', message)
    },
    clearCurrentRoomUnread() {
        sendToMainWindow('clearCurrentRoomUnread')
    },
    clearRoomUnread(roomId: number) {
        if (roomChangesDuringLoad) {
            const previous = roomChangesDuringLoad.get(roomId)
            roomChangesDuringLoad.set(roomId, { ...previous, ...readState })
        }
        if (unreadRooms.delete(roomId)) void updateTrayIcon()
        sendToMainWindow('clearRoomUnread', roomId)
    },
    setAllRooms(rooms: Room[]) {
        unreadRooms.clear()
        for (const room of rooms) {
            if (room.unreadCount > 0) unreadRooms.set(room.roomId, { ...room })
        }
        sendToMainWindow('setAllRooms', rooms)
        void updateTrayIcon()
    },
    async loadAllRooms(load: () => Promise<Room[]>): Promise<void> {
        const changes = new Map<number, Room | typeof readState>()
        roomChangesDuringLoad = changes
        try {
            const rooms = await load()
            if (roomChangesDuringLoad !== changes) return
            if (!changes.size) return ui.setAllRooms(rooms)
            // A storage snapshot can finish after a room update or a read event has reached the UI.
            const byId = new Map(rooms.map((room) => [room.roomId, room]))
            for (const [roomId, change] of changes) {
                const room = byId.get(roomId)
                if ('roomId' in change) byId.set(roomId, change)
                else if (room) byId.set(roomId, { ...room, ...change })
            }
            ui.setAllRooms([...byId.values()].sort((a, b) => b.utime - a.utime))
        } finally {
            if (roomChangesDuringLoad === changes) roomChangesDuringLoad = undefined
        }
    },
    getUnreadRooms(): Room[] {
        const cfg = getConfig()
        const mode = getEffectiveNotificationMode(cfg.notificationMode, supportsNotifyMode)
        return [...unreadRooms.values()].filter((room) =>
            shouldIncludeUnreadRoom(room, {
                mode,
                globalPriority: cfg.priority,
                countAtAll: !cfg.disableAtAll,
                includeAtInPriority: false,
            }),
        )
    },
    updateNotificationMode(mode: NotificationMode) {
        sendToMainWindow('updateNotificationMode', mode)
        sendToSettingsWindow('updateNotificationMode', mode)
    },
    updateNotificationCapabilities(caps: { supportsNotifyMode: boolean; supportsNotificationSync: boolean }) {
        supportsNotifyMode = caps.supportsNotifyMode
        const effectiveMode = getEffectiveNotificationMode(getConfig().notificationMode, caps.supportsNotifyMode)
        const payload = { ...caps, effectiveMode }
        sendToMainWindow('updateNotificationCapabilities', payload)
        sendToSettingsWindow('updateNotificationCapabilities', payload)
    },
    setAllChatGroups(chatGroups: ChatGroup[]) {
        sendToMainWindow('setAllChatGroups', chatGroups)
    },
    setMessages(messages: Message[]) {
        sendToMainWindow('setMessages', messages)
    },
    replyMessage(message: Message) {
        sendToMainWindow('replyMessage', message)
    },
    startChat(id: number, name: string) {
        sendToMainWindow('startChat', { id, name })
    },
    closePanel() {
        sendToMainWindow('closePanel')
    },
    updatePriority(lev: 1 | 2 | 3 | 4 | 5) {
        sendToMainWindow('updatePriority', lev)
    },
    addHistoryCount(count: number, roomId: number) {
        sendToMainWindow('addHistoryCount', { count, roomId })
    },
    clearHistoryCount() {
        sendToMainWindow('clearHistoryCount')
    },
    stopGettingHistory() {
        sendToMainWindow('stopGettingHistory')
    },
    sendOnlineData(data: OnlineData & { isSteamVrRunning?: boolean }) {
        sendToMainWindow('gotOnlineData', data)
    },
    addMessageText(text: string) {
        sendToMainWindow('addMessageText', text)
    },
    setMessageText(text: string) {
        sendToMainWindow('setMessageText', text)
    },
    getSelectedRoomId: () => selectedRoomId,
    getSelectedRoomName: () => selectedRoomName,
    sendAddRequest(data: any) {
        sendToMainWindow('sendAddRequest', data)
        sendToRequestWindow('sendAddRequest', data)
    },
    setKeyToSendMessage(key: 'Enter' | 'CtrlEnter' | 'ShiftEnter') {
        sendToMainWindow('setKeyToSendMessage', key)
    },
    setClearRoomsBehavior(behavior: 'AllUnpined' | '1WeekAgo' | '1DayAgo' | '1HourAgo' | 'disabled') {
        sendToMainWindow('setClearRoomsBehavior', behavior)
    },
    pasteGif(url: string) {
        sendToMainWindow('pasteGif', url)
    },
    setOptimizeMethodSetting(method: string) {
        sendToMainWindow('setOptimizeMethodSetting', method)
    },
    setHideChatImageByDefault(enabled: boolean) {
        sendToMainWindow('setHideChatImageByDefault', enabled)
    },
    setUseChatImageThumbnail(enabled: boolean) {
        for (const win of BrowserWindow.getAllWindows()) {
            sendToWindow(win, 'setUseChatImageThumbnail', enabled)
        }
    },
    setHideChatVideoByDefault(enabled: boolean) {
        for (const win of BrowserWindow.getAllWindows()) {
            sendToWindow(win, 'setHideChatVideoByDefault', enabled)
        }
    },
    setDisableChatGroupsSeeting(a: boolean) {
        sendToMainWindow('setDisableChatGroupsSeeting', a)
    },
    setDisableChatGroupsRedPointSeeting(a: boolean) {
        sendToMainWindow('setDisableChatGroupsRedPointSeeting', a)
    },
    setCountAtAllInChatGroups(enabled: boolean) {
        sendToMainWindow('setCountAtAllInChatGroups', enabled)
    },
    uploadProgress(progress: string) {
        sendToMainWindow('uploadProgress', progress)
    },
    setLocalImageViewerByDefault(enable: boolean) {
        sendToMainWindow('setLocalImageViewerByDefault', enable)
    },
    setDisableQLottie(enable: boolean) {
        sendToMainWindow('setDisableQLottie', enable)
    },
    useSinglePanel(enable: boolean) {
        sendToMainWindow('useSinglePanel', enable)
    },
    setRemoveGroupNameEmotes(enable: boolean) {
        sendToMainWindow('setRemoveGroupNameEmotes', enable)
    },
    setUsePanguJsRecv(enable: boolean) {
        sendToMainWindow('setUsePanguJsRecv', enable)
    },
    setSortRoomsByPriority(enable: boolean) {
        sendToMainWindow('setSortRoomsByPriority', enable)
    },
    setStickerPanelBottom(enable: boolean) {
        sendToMainWindow('setStickerPanelBottom', enable)
    },
    forwardSingleMessage(_id: string) {
        sendToMainWindow('forwardSingleMessage', _id)
    },
    gotoMessage(roomId: number, messageId: string) {
        sendToMainWindow('gotoMessage', { roomId, messageId })
    },
}

export default ui
