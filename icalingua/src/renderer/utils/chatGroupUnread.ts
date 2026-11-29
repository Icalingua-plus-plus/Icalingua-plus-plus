import type Room from '@icalingua/types/Room'
import { type NotificationMode, shouldIncludeUnreadRoom } from '../../utils/notificationMode'

type ChatGroupUnreadRoom = Pick<Room, 'roomId' | 'unreadCount' | 'priority' | 'notifyMode' | 'at'>

export const shouldCountChatGroupUnread = (
    room: ChatGroupUnreadRoom,
    priority: Room['priority'],
    countAtAll: boolean,
    notificationMode: NotificationMode = 'priority',
) =>
    shouldIncludeUnreadRoom(room, {
        mode: notificationMode,
        globalPriority: priority,
        countAtAll,
        includeAtInPriority: true,
    })
