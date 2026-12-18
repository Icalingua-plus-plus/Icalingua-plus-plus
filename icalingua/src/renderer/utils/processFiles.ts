/**
 * 将文件列表（来自 Room.vue 的 files[]）转换为 ipc.sendMessage 所需的参数。
 *
 * 处理逻辑：
 *   - 图片 → media[]（含 b64 + url）
 *   - 音频 → audios[]（每条音频独立的 media + file，用于逐条发送或 silk 编码）
 *   - 其他文件（含视频、普通文件）→ uploadFiles[]（走文件上传通道逐个发送）
 */

import type SendMessageParams from '@icalingua/types/SendMessageParams'
import type { ImageAttachment } from '@icalingua/types/SendMessageParams'
import { isAudioFile, isImageFile, isVideoFile } from '../components/vac-mod/utils/mediaFile'

export interface FileObj {
    blob?: Blob
    name: string
    size: number
    type: string
    extension?: string
    localUrl?: string
    url?: string
    path?: string
}

export interface ProcessedAudio {
    media: ImageAttachment
    file: NonNullable<SendMessageParams['file']>
}

export interface ProcessedUploadFile {
    content: string
    file: NonNullable<SendMessageParams['file']>
}

export interface ProcessedFiles {
    /** 图片附件列表 */
    media: ImageAttachment[]
    /** 音频附件列表，每条音频独立发送 */
    audios: ProcessedAudio[]
    /** 非媒体/视频文件列表，逐个走文件上传通道 */
    uploadFiles: ProcessedUploadFile[]
}

export interface BuildSendMessagePayloadsOptions {
    content?: string
    roomId?: number
    room?: SendMessageParams['room']
    files?: FileObj[]
    extraMedia?: ImageAttachment[]
    replyMessage?: SendMessageParams['replyMessage']
    sticker?: boolean
    messageType?: string
    warnLargeFile?: (msg: string) => void
    compressImages?: boolean
}

export type SendMessagePayload = Omit<SendMessageParams, 'at'>

const LARGE_FILE_SIZE = 10_485_760
const JPEG_QUALITY = 0.75

/**
 * 拆分文件名与扩展名。无扩展名或以点开头的隐藏文件不拆分扩展名。
 */
export function splitFileName(fileName: string): { name: string; extension: string } {
    const raw = fileName || ''
    const dotIndex = raw.lastIndexOf('.')
    if (dotIndex <= 0) {
        return { name: raw, extension: '' }
    }
    return {
        name: raw.substring(0, dotIndex),
        extension: raw.substring(dotIndex + 1),
    }
}

/**
 * 获取文件完整显示名称。
 */
export function getFileDisplayName(file: Pick<FileObj, 'name' | 'extension'>): string {
    const name = file?.name || ''
    const extension = file?.extension || ''
    return extension ? `${name}.${extension}` : name
}

/**
 * 根据文件名和强制选项规范化 MIME 类型。
 */
export function normalizeDroppedFileType(fileName: string, mimeType = '', force = false): string {
    if (force) return ''
    const extension = splitFileName(fileName).extension.toLowerCase()
    if (extension === 'slk' || extension === 'silk') return 'audio/silk'
    if (extension === 'amr') return 'audio/amr'
    if (extension === 'psd' || extension === 'svg') return ''
    return mimeType || ''
}

/**
 * 判断待处理文件列表中是否包含至少一个可识别媒体（图片/视频/音频）。
 */
export function hasMediaCandidate(files: ArrayLike<{ name: string; type?: string }>): boolean {
    if (!files || !files.length) return false
    for (let i = 0; i < files.length; i++) {
        const file = files[i]
        const normalizedType = normalizeDroppedFileType(file?.name || '', file?.type || '', false)
        const target = { type: normalizedType }
        if (isImageFile(target) || isVideoFile(target) || isAudioFile(target)) {
            return true
        }
    }
    return false
}

/**
 * 生成“选择文件发送方式”弹窗标题。
 */
export function buildChooseFileTypeTitle(files: ArrayLike<{ name: string }>): string {
    if (!files || !files.length) return '选择文件的发送方式'
    if (files.length === 1) return `选择文件 ${files[0].name} 的发送方式`
    return `选择 ${files.length} 个文件的发送方式`
}

async function compressImageToJpeg(blob: Blob): Promise<Blob> {
    const objectUrl = URL.createObjectURL(blob)

    try {
        const image = await new Promise<HTMLImageElement>((resolve, reject) => {
            const element = new Image()
            element.onload = () => resolve(element)
            element.onerror = () => reject(new Error('无法加载待压缩图片'))
            element.src = objectUrl
        })
        const canvas = document.createElement('canvas')
        canvas.width = image.naturalWidth
        canvas.height = image.naturalHeight

        const context = canvas.getContext('2d')
        if (!context) throw new Error('无法创建 Canvas 2D 上下文')

        context.fillStyle = '#fff'
        context.fillRect(0, 0, canvas.width, canvas.height)
        context.drawImage(image, 0, 0)

        return await new Promise<Blob>((resolve, reject) => {
            canvas.toBlob(
                (compressedBlob) => {
                    if (compressedBlob) resolve(compressedBlob)
                    else reject(new Error('Canvas 图片压缩失败'))
                },
                'image/jpeg',
                JPEG_QUALITY,
            )
        })
    } finally {
        URL.revokeObjectURL(objectUrl)
    }
}

/**
 * 处理文件列表，返回拆分类别后的发送素材。
 *
 * @param files - 来自 Room.vue 的文件对象数组
 * @param warnLargeFile - 大文件警告回调（可选）
 * @param compressImages - 是否使用 Canvas 将图片压缩为 75% 质量的 JPEG
 */
export async function processFiles(
    files: FileObj[],
    warnLargeFile?: (msg: string) => void,
    compressImages = false,
): Promise<ProcessedFiles> {
    const result: ProcessedFiles = { media: [], audios: [], uploadFiles: [] }
    if (!files || !files.length) return result

    const crypto = require('crypto')

    for (const f of files) {
        const fileType = f.type || ''
        const isImage = fileType.toLowerCase().startsWith('image/')
        const isAudio = fileType.toLowerCase().startsWith('audio/')

        if (isImage) {
            if (!f.blob) {
                const url = f.localUrl || f.url
                if (url) result.media.push({ url })
                continue
            }

            let imageBlob = f.blob
            if (compressImages) {
                try {
                    imageBlob = await compressImageToJpeg(f.blob)
                } catch (error) {
                    console.warn('图片压缩失败，将发送原图', error)
                }
            }
            if (imageBlob.size >= LARGE_FILE_SIZE && warnLargeFile) {
                warnLargeFile('图片较大，发送可能失败，软件可能卡死')
            }
            const buffer = Buffer.from(await imageBlob.arrayBuffer())
            const imgHashStr = crypto.createHash('md5').update(buffer).digest('hex').toUpperCase()
            const b64 = buffer.toString('base64')
            result.media.push({
                b64: `data:${imageBlob.type || fileType};base64,${b64}`,
                url: `https://gchat.qpic.cn/gchatpic_new/0/0-0-${imgHashStr}/0`,
            })
        } else if (isAudio && f.blob) {
            if (f.size >= LARGE_FILE_SIZE && warnLargeFile) {
                warnLargeFile('语音较大，发送可能失败，软件可能卡死')
            }
            const buffer = Buffer.from(await f.blob.arrayBuffer())
            result.audios.push({
                media: { b64: `data:audio;base64,${buffer.toString('base64')}` },
                file: { type: fileType, size: f.size, path: f.path },
            })
        } else {
            // 普通文件（视频、文档、无 blob 音频等）→ 走文件上传通道
            result.uploadFiles.push({
                content: getFileDisplayName(f),
                file: { type: fileType, size: f.size, path: f.path },
            })
        }
    }

    return result
}

/**
 * 构建一次发送操作对应的有序 IPC sendMessage 载荷列表：
 * 1. 若有文本或图片，先发送图文消息（携带 replyMessage 与 sticker/messageType）；
 * 2. 依次发送音频消息；
 * 3. 依次发送普通文件（每条携带各自完整文件名，避免私聊回显互相覆盖）。
 */
export async function buildSendMessagePayloads({
    content,
    roomId,
    room,
    files,
    extraMedia,
    replyMessage,
    sticker,
    messageType,
    warnLargeFile,
    compressImages = false,
}: BuildSendMessagePayloadsOptions): Promise<SendMessagePayload[]> {
    const processed = await processFiles(files || [], warnLargeFile, compressImages)
    const media = [...(extraMedia || []), ...processed.media]
    const textContent = content || ''
    const payloads: SendMessagePayload[] = []
    let replyConsumed = false

    if (Boolean(textContent) || media.length > 0) {
        payloads.push({
            content: textContent,
            roomId,
            file: null,
            replyMessage,
            room,
            media,
            sticker,
            messageType,
        })
        replyConsumed = true
    }

    for (const item of processed.audios) {
        payloads.push({
            content: '',
            roomId,
            file: item.file,
            replyMessage: replyConsumed ? null : replyMessage,
            room,
            media: [item.media],
            sticker: false,
            messageType: 'text',
        })
        replyConsumed = true
    }

    for (const item of processed.uploadFiles) {
        payloads.push({
            content: item.content,
            roomId,
            file: item.file,
            replyMessage: null,
            room,
            media: [],
            sticker: false,
            messageType: 'text',
        })
    }

    return payloads
}
