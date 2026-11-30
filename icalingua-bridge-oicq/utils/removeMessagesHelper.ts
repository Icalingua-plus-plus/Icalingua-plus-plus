import { messageIdsEquivalent } from '@icalingua/storage-providers/MessageId'
import LastMessage from '@icalingua/types/LastMessage'
import Message from '@icalingua/types/Message'
import Room from '@icalingua/types/Room'
import StorageProvider from '@icalingua/types/StorageProvider'
import clients from './clients'
import formatDate from './formatDate'

export interface RemoveMessagesResult {
    ok: boolean
    removedIds?: string[]
    error?: string
}

const formatLastMessageSummary = (message: Message | undefined): LastMessage => {
    if (!message) {
        return {
            content: '',
            timestamp: '',
            username: '',
        }
    }
    if (message.deleted) {
        return {
            content: '[已撤回的消息]',
            timestamp: message.timestamp || (message.time ? formatDate('hh:mm', new Date(message.time)) : ''),
            username: message.username || '',
            userId: Number(message.senderId) || 0,
        }
    }
    let content = typeof message.content === 'string' ? message.content : ''
    if (!content && message.files?.length) {
        const firstType = String(message.files[0]?.type || '')
        content = firstType.startsWith('image')
            ? '[图片]'
            : firstType.startsWith('video')
              ? '[视频]'
              : firstType.startsWith('audio')
                ? '[语音]'
                : '[文件]'
    }
    return {
        content,
        timestamp: message.timestamp || (message.time ? formatDate('hh:mm', new Date(message.time)) : ''),
        username: message.username || '',
        userId: Number(message.senderId) || 0,
    }
}

const matchesAnyId = (candidateId: unknown, ids: string[]): boolean => {
    if (candidateId === undefined || candidateId === null || String(candidateId) === '') return false
    return ids.some((id) => messageIdsEquivalent(candidateId, id))
}

export const removeMessagesFromStorage = async (
    storage: StorageProvider,
    roomId: number,
    messageIds: (string | number)[],
): Promise<RemoveMessagesResult> => {
    const normalizedIds = Array.from(
        new Set(
            (Array.isArray(messageIds) ? messageIds : [])
                .filter((id) => id !== undefined && id !== null && String(id) !== '')
                .map((id) => String(id)),
        ),
    )
    if (!normalizedIds.length) {
        return { ok: false, error: '未指定要删除的消息' }
    }
    if (!storage) {
        return { ok: false, error: '存储服务未就绪' }
    }

    const [prevLatest] = await storage.fetchMessages(roomId, {}, 1)
    const removedIds = await storage.removeMessages(roomId, normalizedIds)
    const broadcastIds = Array.from(new Set([...normalizedIds, ...removedIds]))
    clients.removeMessages(roomId, broadcastIds)

    const room = await storage.getRoom(roomId)
    if (room) {
        const roomPatch: Partial<Room> = {}
        if (prevLatest && matchesAnyId(prevLatest._id, broadcastIds)) {
            const [nextLatest] = await storage.fetchMessages(roomId, {}, 1)
            roomPatch.lastMessage = formatLastMessageSummary(nextLatest)
        }
        if (room.atMessageId && matchesAnyId(room.atMessageId, broadcastIds)) {
            roomPatch.at = false
            roomPatch.atMessageId = null
        }
        if (Object.keys(roomPatch).length > 0) {
            await storage.updateRoom(roomId, roomPatch)
            clients.updateRoom({ ...room, ...roomPatch })
        }
    }

    return { ok: true, removedIds }
}
