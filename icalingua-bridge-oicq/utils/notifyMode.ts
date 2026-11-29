import { RoomNotifyMode } from '@icalingua/types/Room'

export const NOTIFY_MODE_NOTIFY: RoomNotifyMode = 1
export const NOTIFY_MODE_GROUP_ASSISTANT: RoomNotifyMode = 2
export const NOTIFY_MODE_BLOCK: RoomNotifyMode = 3
export const NOTIFY_MODE_RECEIVE_NO_NOTIFY: RoomNotifyMode = 4

export function normalizeNotifyMode(mode: unknown, isGroup: boolean): RoomNotifyMode | undefined {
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

export function inferNotifyMode(room: { roomId: number; notifyMode?: number; priority?: number }): RoomNotifyMode {
    const isGroup = room.roomId < 0
    const normalized = normalizeNotifyMode(room.notifyMode, isGroup)
    if (normalized !== undefined) return normalized
    if ((room.priority ?? (isGroup ? 2 : 4)) <= 1) {
        return NOTIFY_MODE_RECEIVE_NO_NOTIFY
    }
    return NOTIFY_MODE_NOTIFY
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
