import Message from '@icalingua/types/Message'
import { MessagePagination } from '@icalingua/types/MessagePage'
import {
    classifyMessageImage,
    formatViewerImageUrl,
    ImageLikeFile,
    ImageVisualKind,
    isMessageImageFile,
    isMessageImageSticker,
} from '../renderer/utils/imageVisualKind'
import { compareMessageOrder, getNextMessagePage } from '../renderer/utils/messageOrder'
import { toQqImageOriginalUrl } from '../renderer/utils/qqImageUrl'

export type ViewerImageVisualKind = ImageVisualKind
export type ViewerHistoryDirection = 'prev' | 'next'

export interface ImageViewerHistoryContext {
    roomId: number
    olderDirection: ViewerHistoryDirection
    visualKind: ViewerImageVisualKind
    pagination: MessagePagination
    endTime?: number
    excludeDeleted?: boolean
}

export interface ViewerHistorySession {
    roomId: number
    olderDirection: ViewerHistoryDirection
    visualKind: ViewerImageVisualKind
    pagination: MessagePagination
    endTime?: number
    excludeDeleted: boolean
    seenKeys: Set<string>
    hasMore: boolean
}

export interface LoadOlderViewerImagesResult {
    urls: string[]
    hasMore: boolean
    reachedScanLimit: boolean
}

export type FetchImageMessagesFn = (
    roomId: number,
    pagination: MessagePagination,
    endTime?: number,
) => Promise<Message[]>

const DEFAULT_MAX_SCAN_PAGES = 10

const getMessageImageFiles = (message: Message): Array<{ file: ImageLikeFile; index: number }> => {
    if (Array.isArray(message.files) && message.files.length > 0) {
        return message.files.map((file, index) => ({ file, index }))
    }
    if (message.file) {
        return [{ file: message.file, index: 0 }]
    }
    return []
}

/**
 * 基于 message_id 与附件索引生成稳定去重键，避免 QQ NT 图片 rkey 刷新后同一张图重复入队
 */
export const getViewerImageDedupeKey = (viewerUrl: string): string => {
    const raw = String(viewerUrl || '')
    const match = raw.match(/&message_id=([^&]+)(?:&img_index=(\d+))?/)
    if (match) {
        return `msg:${match[1]}:${match[2] ?? '0'}`
    }
    return raw
}

const isSamePagination = (left: MessagePagination, right: MessagePagination): boolean => {
    if (typeof left === 'number' && typeof right === 'number') {
        return left === right
    }
    if (typeof left === 'object' && typeof right === 'object' && left !== null && right !== null) {
        return left.time === right.time && String(left.id) === String(right.id) && left.roomId === right.roomId
    }
    return false
}

export const createRoomViewerHistoryContext = (
    roomId: number,
    messages: Message[],
    target: { url: string; messageId: string | number; imageIndex: number },
): ImageViewerHistoryContext | null => {
    if (!Number.isSafeInteger(roomId) || roomId === 0 || !Array.isArray(messages) || messages.length === 0) {
        return null
    }

    const normalizedTargetUrl = toQqImageOriginalUrl(target.url)
    const targetMsgId = String(target.messageId)
    let targetFile: ImageLikeFile | null = null
    let fallbackFile: ImageLikeFile | null = null
    let oldestMessage = messages[0]

    for (const message of messages) {
        if (compareMessageOrder(message, oldestMessage) < 0) {
            oldestMessage = message
        }
        const msgId = String(message._id)
        for (const { file, index } of getMessageImageFiles(message)) {
            if (!isMessageImageFile(file)) continue
            if (msgId === targetMsgId && index === target.imageIndex) {
                targetFile = file
            } else if (!fallbackFile && toQqImageOriginalUrl(file.url) === normalizedTargetUrl) {
                fallbackFile = file
            }
        }
    }

    const resolvedTargetFile = targetFile || fallbackFile
    const visualKind: ViewerImageVisualKind =
        resolvedTargetFile && isMessageImageSticker(resolvedTargetFile) ? 'sticker' : 'photo'

    const pagination = getNextMessagePage(0, 0, oldestMessage, roomId)
    if (typeof pagination === 'number' || !pagination.time || !Number.isFinite(pagination.time)) {
        return null
    }

    return {
        roomId,
        olderDirection: 'prev',
        visualKind,
        pagination,
        endTime: pagination.time,
        excludeDeleted: true,
    }
}

export const createGalleryViewerHistoryContext = (
    roomId: number,
    options: {
        isSticker: boolean
        nextPage: MessagePagination
        endTime?: number | null
        noMore?: boolean
    },
): ImageViewerHistoryContext | null => {
    if (options.noMore || !Number.isSafeInteger(roomId) || roomId === 0) {
        return null
    }

    return {
        roomId,
        olderDirection: 'next',
        visualKind: options.isSticker ? 'sticker' : 'photo',
        pagination: options.nextPage,
        endTime: options.endTime || undefined,
        excludeDeleted: false,
    }
}

export const createViewerHistorySession = (
    context: ImageViewerHistoryContext,
    initialUrls: string[],
): ViewerHistorySession => ({
    roomId: context.roomId,
    olderDirection: context.olderDirection,
    visualKind: context.visualKind,
    pagination: context.pagination,
    endTime: context.endTime,
    excludeDeleted: Boolean(context.excludeDeleted),
    seenKeys: new Set((initialUrls || []).map(getViewerImageDedupeKey)),
    hasMore: true,
})

export const loadOlderViewerImagesPage = async (
    session: ViewerHistorySession,
    fetchImageMessagesFn: FetchImageMessagesFn,
    maxScanPages = DEFAULT_MAX_SCAN_PAGES,
): Promise<LoadOlderViewerImagesResult> => {
    if (!session.hasMore) {
        return { urls: [], hasMore: false, reachedScanLimit: false }
    }

    const collected: string[] = []
    let pagesScanned = 0

    while (pagesScanned < maxScanPages && session.hasMore) {
        pagesScanned++
        const messages = await fetchImageMessagesFn(session.roomId, session.pagination, session.endTime)
        if (!Array.isArray(messages) || messages.length === 0) {
            session.hasMore = false
            break
        }

        const nextPagination = getNextMessagePage(
            session.pagination,
            messages.length,
            messages[messages.length - 1],
            session.roomId,
        )
        if (isSamePagination(session.pagination, nextPagination)) {
            session.hasMore = false
            break
        }
        session.pagination = nextPagination

        // fetchImageMessages 返回新->旧；聊天室往前翻需要旧->新插入头部，图片墙往后翻保持新->旧追加尾部
        const orderedMessages = session.olderDirection === 'prev' ? [...messages].reverse() : messages
        for (const message of orderedMessages) {
            if (session.excludeDeleted && message.deleted) continue
            for (const { file, index } of getMessageImageFiles(message)) {
                if (!isMessageImageFile(file)) continue
                if (classifyMessageImage(file) !== session.visualKind) continue

                const viewerUrl = formatViewerImageUrl(toQqImageOriginalUrl(file.url), message._id, index)
                const dedupeKey = getViewerImageDedupeKey(viewerUrl)
                if (session.seenKeys.has(dedupeKey)) continue

                session.seenKeys.add(dedupeKey)
                collected.push(viewerUrl)
            }
        }

        if (collected.length > 0) {
            return {
                urls: collected,
                hasMore: session.hasMore,
                reachedScanLimit: false,
            }
        }
    }

    return {
        urls: collected,
        hasMore: session.hasMore,
        reachedScanLimit: session.hasMore && pagesScanned >= maxScanPages,
    }
}
