import type Room from '@icalingua/types/Room'
import type { RoomNotifyMode } from '@icalingua/types/Room'

export type NotificationMode = 'priority' | 'qq'

export const NOTIFY_MODE_NOTIFY: RoomNotifyMode = 1
export const NOTIFY_MODE_GROUP_ASSISTANT: RoomNotifyMode = 2
export const NOTIFY_MODE_BLOCK: RoomNotifyMode = 3
export const NOTIFY_MODE_RECEIVE_NO_NOTIFY: RoomNotifyMode = 4

export function normalizeRoomNotifyMode(mode: unknown, isGroup: boolean): RoomNotifyMode | undefined {
    const parsed = typeof mode === 'number' ? mode : Number(mode)
    if (!Number.isInteger(parsed)) return undefined
    if (isGroup) {
        if (parsed === 1 || parsed === 2 || parsed === 3 || parsed === 4) {
            return parsed as RoomNotifyMode
        }
        return undefined
    }
    if (parsed === 1) return NOTIFY_MODE_NOTIFY
    if (parsed === 2 || parsed === 3 || parsed === 4) return NOTIFY_MODE_RECEIVE_NO_NOTIFY
    return undefined
}

export function notifyModeToPriority(mode: RoomNotifyMode, isGroup: boolean): 1 | 2 | 3 | 4 | 5 {
    if (mode === NOTIFY_MODE_NOTIFY) {
        return isGroup ? 3 : 4
    }
    return 1
}

export function priorityToNotifyMode(priority: number, currentNotifyMode?: number): RoomNotifyMode {
    if (priority <= 1) {
        if (
            currentNotifyMode === NOTIFY_MODE_GROUP_ASSISTANT ||
            currentNotifyMode === NOTIFY_MODE_BLOCK ||
            currentNotifyMode === NOTIFY_MODE_RECEIVE_NO_NOTIFY
        ) {
            return currentNotifyMode
        }
        return NOTIFY_MODE_RECEIVE_NO_NOTIFY
    }
    return NOTIFY_MODE_NOTIFY
}

export function inferRoomNotifyMode(room: { roomId: number; notifyMode?: number; priority?: number }): RoomNotifyMode {
    const isGroup = room.roomId < 0
    const normalized = normalizeRoomNotifyMode(room.notifyMode, isGroup)
    if (normalized !== undefined) return normalized
    if ((room.priority ?? (isGroup ? 2 : 4)) <= 1) {
        return NOTIFY_MODE_RECEIVE_NO_NOTIFY
    }
    return NOTIFY_MODE_NOTIFY
}

export function getEffectiveNotificationMode(configuredMode: unknown, supportsNotifyMode: boolean): NotificationMode {
    if (!supportsNotifyMode) return 'priority'
    return configuredMode === 'qq' ? 'qq' : 'priority'
}

export function isRoomMuted(
    room: Pick<Room, 'roomId' | 'priority' | 'notifyMode'>,
    mode: NotificationMode,
    globalPriority: number,
): boolean {
    if (mode === 'qq') {
        return inferRoomNotifyMode(room) !== NOTIFY_MODE_NOTIFY
    }
    return room.priority < globalPriority
}

export function isRoomBlocked(room: Pick<Room, 'roomId' | 'priority' | 'notifyMode'>, mode: NotificationMode): boolean {
    return mode === 'qq' && room.roomId < 0 && inferRoomNotifyMode(room) === NOTIFY_MODE_BLOCK
}

export function isRoomInGroupAssistant(
    room: Pick<Room, 'roomId' | 'priority' | 'notifyMode'>,
    mode: NotificationMode,
): boolean {
    return mode === 'qq' && room.roomId < 0 && inferRoomNotifyMode(room) === NOTIFY_MODE_GROUP_ASSISTANT
}

export function shouldNotifyIncoming(
    input: { roomId: number; priority: number; notifyMode?: RoomNotifyMode; at?: string | boolean },
    options: { mode: NotificationMode; globalPriority: number; disableAtAll: boolean },
): boolean {
    if (options.mode === 'priority') {
        return (
            input.priority >= options.globalPriority ||
            input.at === true ||
            (Boolean(input.at) && !options.disableAtAll)
        )
    }
    const modeVal = normalizeRoomNotifyMode(input.notifyMode, input.roomId < 0) ?? inferRoomNotifyMode(input)
    if (modeVal === NOTIFY_MODE_BLOCK) return false
    if (modeVal === NOTIFY_MODE_NOTIFY) return true
    return input.at === true || (Boolean(input.at) && !options.disableAtAll)
}

export function shouldIncludeUnreadRoom(
    room: Pick<Room, 'roomId' | 'unreadCount' | 'priority' | 'notifyMode' | 'at'>,
    options: {
        mode: NotificationMode
        globalPriority: number
        countAtAll: boolean
        includeAtInPriority?: boolean
    },
): boolean {
    if (room.unreadCount <= 0) return false
    if (options.mode === 'priority') {
        if (options.includeAtInPriority) {
            return (
                room.priority >= options.globalPriority || room.at === true || (room.at === 'all' && options.countAtAll)
            )
        }
        return room.priority >= options.globalPriority
    }
    const modeVal = inferRoomNotifyMode(room)
    if (modeVal === NOTIFY_MODE_BLOCK) return false
    if (modeVal === NOTIFY_MODE_NOTIFY) return true
    return room.at === true || (room.at === 'all' && options.countAtAll)
}
