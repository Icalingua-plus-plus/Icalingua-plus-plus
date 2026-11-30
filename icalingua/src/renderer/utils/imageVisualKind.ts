import Message from '@icalingua/types/Message'
import { shouldUseQqImageThumbnail, toQqImageOriginalUrl, toQqImageThumbnailUrl } from './qqImageUrl'

export type ImageGalleryMode = 'all' | 'photos' | 'stickers'
export type ImageVisualKind = 'photo' | 'sticker'

export interface ImageLikeFile {
    type?: string
    url?: string
    name?: string
    isFace?: boolean | number | string
    asface?: boolean | number | string
    sub_type?: number | string
    subType?: number | string
    width?: number
    height?: number
}

export interface GalleryViewerItem {
    url: string
    isSticker: boolean
    message: { _id: string | number }
    imgIndex: number
}

const STICKER_URL_MARKERS = [
    'gxh.vip.qq.com/club/item/',
    'imgcache.qq.com/club/item/',
    'vip.qq.com/club/item/',
    '/club/item/parcel/',
    'p.qpic.cn/qqshow/',
]

const isTruthyFlag = (value: unknown): boolean => {
    if (value === true || value === 1) return true
    if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase()
        return normalized === 'true' || normalized === '1'
    }
    return false
}

const isStickerSubType = (value: unknown): boolean => {
    if (value === 1) return true
    if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase()
        return normalized === '1' || normalized === 'sticker'
    }
    return false
}

const getPositiveDimension = (value: unknown): number | null =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null

export const isMessageImageFile = (file: ImageLikeFile | null | undefined): boolean =>
    Boolean(
        file &&
        typeof file.type === 'string' &&
        (file.type === 'image' || file.type.startsWith('image/')) &&
        typeof file.url === 'string' &&
        file.url.trim().length > 0,
    )

/**
 * 判断消息中的图片附件是否属于表情包（对齐 Hikaria 的分类规则）
 */
export const isMessageImageSticker = (file: ImageLikeFile | null | undefined): boolean => {
    if (!isMessageImageFile(file)) return false
    if (
        isTruthyFlag(file.isFace) ||
        isTruthyFlag(file.asface) ||
        isStickerSubType(file.sub_type) ||
        isStickerSubType(file.subType)
    ) {
        return true
    }

    const lowerUrl = file.url.toLowerCase()
    if (STICKER_URL_MARKERS.some((marker) => lowerUrl.includes(marker))) {
        return true
    }

    const width = getPositiveDimension(file.width)
    const height = getPositiveDimension(file.height)
    const lowerType = file.type.toLowerCase()
    const isGif =
        lowerType === 'image/gif' || (typeof file.name === 'string' && file.name.toLowerCase().endsWith('.gif'))
    if (isGif) {
        // 录屏等大尺寸 GIF 作为普通图片查看，小尺寸或未声明尺寸的 GIF 多为聊天表情
        return width === null || height === null || Math.max(width, height) <= 640
    }

    const isWebp = lowerType === 'image/webp'
    if (isWebp && width !== null && height !== null && Math.max(width, height) <= 512) {
        return true
    }

    return false
}

export const classifyMessageImage = (file: ImageLikeFile | null | undefined): ImageVisualKind =>
    isMessageImageSticker(file) ? 'sticker' : 'photo'

export const shouldUseMessageImageThumbnail = (file: ImageLikeFile | null | undefined, enabled = true): boolean => {
    if (!isMessageImageFile(file)) return false
    return shouldUseQqImageThumbnail(
        {
            url: file.url,
            type: file.type,
            name: file.name,
            isSticker: isMessageImageSticker(file),
        },
        enabled,
    )
}

export const resolveMessagePreviewImageUrl = (file: ImageLikeFile | null | undefined, useThumbnail = true): string => {
    if (!isMessageImageFile(file)) return file?.url || ''
    if (shouldUseMessageImageThumbnail(file, useThumbnail)) {
        return toQqImageThumbnailUrl(file.url)
    }
    return toQqImageOriginalUrl(file.url)
}

export const matchesGalleryMode = (isSticker: boolean, mode: ImageGalleryMode): boolean => {
    if (mode === 'photos') return !isSticker
    if (mode === 'stickers') return isSticker
    return true
}

/**
 * 在 URL 后附带消息 ID 与附件索引，避免同一张表情重复出现时 imgView.html 无法通过 indexOf 定位当前页
 */
export const formatViewerImageUrl = (url: string, messageId: string | number, imageIndex: number): string =>
    `${url}&message_id=${messageId}&img_index=${imageIndex}`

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
 * 为聊天室大图查看器构造翻页列表：点击图片只翻图片，点击表情只翻表情
 */
export const buildRoomViewerImageList = (
    messages: Message[],
    target: { url: string; messageId: string | number; imageIndex: number },
): { targetUrl: string; urlList: string[] } => {
    const normalizedTargetUrl = toQqImageOriginalUrl(target.url)
    const targetUrl = formatViewerImageUrl(normalizedTargetUrl, target.messageId, target.imageIndex)
    const targetMsgId = String(target.messageId)

    let targetFile: ImageLikeFile | null = null
    let fallbackFile: ImageLikeFile | null = null

    for (const message of messages) {
        const msgId = String(message._id)
        for (const { file, index } of getMessageImageFiles(message)) {
            if (!isMessageImageFile(file)) continue
            if (msgId === targetMsgId && index === target.imageIndex) {
                targetFile = file
                break
            }
            if (!fallbackFile && toQqImageOriginalUrl(file.url) === normalizedTargetUrl) {
                fallbackFile = file
            }
        }
        if (targetFile) break
    }

    const resolvedTargetFile = targetFile || fallbackFile
    const targetIsSticker = resolvedTargetFile ? isMessageImageSticker(resolvedTargetFile) : false

    const urlList: string[] = []
    for (const message of messages) {
        const msgId = String(message._id)
        if (message.deleted && msgId !== targetMsgId) continue
        for (const { file, index } of getMessageImageFiles(message)) {
            if (!isMessageImageFile(file)) continue
            const isTarget = msgId === targetMsgId && index === target.imageIndex
            if (isTarget || isMessageImageSticker(file) === targetIsSticker) {
                urlList.push(formatViewerImageUrl(toQqImageOriginalUrl(file.url), message._id, index))
            }
        }
    }

    if (!urlList.includes(targetUrl)) {
        return { targetUrl, urlList: [targetUrl] }
    }
    return { targetUrl, urlList }
}

/**
 * 为图片墙大图查看器构造翻页列表，即使在「全部」视图下也隔离图片与表情的翻页队列
 */
export const buildGalleryViewerImageList = (
    items: GalleryViewerItem[],
    target: GalleryViewerItem,
): { targetUrl: string; urlList: string[] } => {
    const targetUrl = formatViewerImageUrl(toQqImageOriginalUrl(target.url), target.message._id, target.imgIndex)
    const targetMsgId = String(target.message._id)

    const urlList = items
        .filter((item) => {
            const isTarget = String(item.message._id) === targetMsgId && item.imgIndex === target.imgIndex
            return isTarget || item.isSticker === target.isSticker
        })
        .map((item) => formatViewerImageUrl(toQqImageOriginalUrl(item.url), item.message._id, item.imgIndex))

    if (!urlList.includes(targetUrl)) {
        return { targetUrl, urlList: [targetUrl] }
    }
    return { targetUrl, urlList }
}
