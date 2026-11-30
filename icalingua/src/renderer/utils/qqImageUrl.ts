export const QQ_IMAGE_THUMBNAIL_SPEC = '720'
export const QQ_IMAGE_ORIGINAL_SPEC = '0'

const LEGACY_QPIC_SPEC_REGEX = /\/(0|720|198)$/

export interface NtPicUrlParams {
    fileId: string
    appid: string
}

const isNtDownloadUrl = (url: string): boolean => {
    const lower = url.toLowerCase()
    return (
        lower.startsWith('https://multimedia.nt.qq.com.cn/download') ||
        lower.startsWith('http://multimedia.nt.qq.com.cn/download') ||
        lower.startsWith('https://gchat.qpic.cn/download') ||
        lower.startsWith('http://gchat.qpic.cn/download')
    )
}

/**
 * 解析 QQ NT 图片下载链接中的 fileid 和 appid，用于刷新过期链接与识别 spec 参数
 */
export const extractNtPicParams = (url: string, defaultAppId = '1407'): NtPicUrlParams | null => {
    if (typeof url !== 'string') return null
    const clean = url.trim()
    if (!clean || !isNtDownloadUrl(clean)) return null

    let queryPart = ''
    try {
        queryPart = new URL(clean).search.replace(/^\?/, '')
    } catch {
        const qIdx = clean.indexOf('?')
        if (qIdx >= 0) {
            const hashIdx = clean.indexOf('#', qIdx)
            queryPart = hashIdx >= 0 ? clean.slice(qIdx + 1, hashIdx) : clean.slice(qIdx + 1)
        }
    }
    if (!queryPart) return null

    let fileId: string | null = null
    let appid: string | null = null
    for (const pair of queryPart.split('&')) {
        if (!pair) continue
        const eqIdx = pair.indexOf('=')
        if (eqIdx <= 0) continue
        const key = pair.slice(0, eqIdx)
        const rawValue = pair.slice(eqIdx + 1)
        let decoded = rawValue
        try {
            decoded = decodeURIComponent(rawValue)
        } catch {
            decoded = rawValue
        }
        decoded = decoded.trim()
        if (!decoded) continue
        const lowerKey = key.toLowerCase()
        if (lowerKey === 'fileid' && fileId === null) {
            fileId = decoded
        } else if (lowerKey === 'appid' && appid === null) {
            appid = decoded
        }
    }

    if (!fileId) return null
    const fallbackAppId = defaultAppId && defaultAppId.trim() ? defaultAppId.trim() : '1407'
    return {
        fileId,
        appid: appid || fallbackAppId,
    }
}

const isLegacyQpicChatImageUrl = (url: string): boolean => {
    let parsed: URL
    try {
        parsed = new URL(url)
    } catch {
        return false
    }
    const protocol = parsed.protocol.toLowerCase()
    if (protocol !== 'http:' && protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()
    const pathname = parsed.pathname
    const isSupportedPath =
        (host === 'gchat.qpic.cn' && pathname.startsWith('/gchatpic_new/')) ||
        (host === 'c2cpicdw.qpic.cn' && pathname.startsWith('/offpic_new/'))
    if (!isSupportedPath) return false
    return LEGACY_QPIC_SPEC_REGEX.test(pathname)
}

export const supportsQqImageThumbnail = (url: string): boolean => {
    if (typeof url !== 'string') return false
    const clean = url.trim()
    if (!clean) return false
    const lower = clean.toLowerCase()
    if (
        lower.startsWith('file://') ||
        lower.startsWith('content://') ||
        lower.startsWith('data:') ||
        lower.startsWith('blob:')
    ) {
        return false
    }
    if (extractNtPicParams(clean) !== null) return true
    return isLegacyQpicChatImageUrl(clean)
}

const rewriteNtQuerySpec = (url: string, targetSpec: string): string => {
    const hashIdx = url.indexOf('#')
    const withoutFragment = hashIdx >= 0 ? url.slice(0, hashIdx) : url
    const fragment = hashIdx >= 0 ? url.slice(hashIdx) : ''
    const qIdx = withoutFragment.indexOf('?')
    if (qIdx < 0) return url
    const base = withoutFragment.slice(0, qIdx)
    const rawQuery = withoutFragment.slice(qIdx + 1)
    const parts = rawQuery ? rawQuery.split('&') : []

    let replaced = false
    const nextParts: string[] = []
    for (const part of parts) {
        if (!part) continue
        const eqIdx = part.indexOf('=')
        const key = eqIdx >= 0 ? part.slice(0, eqIdx) : part
        if (key.toLowerCase() === 'spec') {
            if (!replaced) {
                replaced = true
                nextParts.push(`spec=${targetSpec}`)
            }
        } else {
            // 保留 rkey、fileid 等参数的原始编码，避免重编码导致签名失效
            nextParts.push(part)
        }
    }
    if (!replaced) {
        nextParts.push(`spec=${targetSpec}`)
    }
    return `${base}?${nextParts.join('&')}${fragment}`
}

const rewriteLegacyQpicPathSpec = (url: string, targetSpec: string): string => {
    const hashIdx = url.indexOf('#')
    const withoutFragment = hashIdx >= 0 ? url.slice(0, hashIdx) : url
    const fragment = hashIdx >= 0 ? url.slice(hashIdx) : ''
    const qIdx = withoutFragment.indexOf('?')
    const pathPart = qIdx >= 0 ? withoutFragment.slice(0, qIdx) : withoutFragment
    const query = qIdx >= 0 ? withoutFragment.slice(qIdx) : ''
    const nextPath = pathPart.replace(LEGACY_QPIC_SPEC_REGEX, `/${targetSpec}`)
    return `${nextPath}${query}${fragment}`
}

const rewriteQqImageSpec = (url: string, targetSpec: string): string => {
    if (typeof url !== 'string') return url
    const clean = url.trim()
    if (!clean) return url
    if (extractNtPicParams(clean) !== null) {
        return rewriteNtQuerySpec(clean, targetSpec)
    }
    if (isLegacyQpicChatImageUrl(clean)) {
        return rewriteLegacyQpicPathSpec(clean, targetSpec)
    }
    return url
}

export const toQqImageThumbnailUrl = (url: string): string => rewriteQqImageSpec(url, QQ_IMAGE_THUMBNAIL_SPEC)

export const toQqImageOriginalUrl = (url: string): string => rewriteQqImageSpec(url, QQ_IMAGE_ORIGINAL_SPEC)

export const shouldUseQqImageThumbnail = (
    options: { url?: string; type?: string; name?: string; isSticker?: boolean },
    enabled = true,
): boolean => {
    if (!enabled) return false
    if (!options?.url) return false
    if (options.isSticker === true) return false
    if (typeof options.type === 'string' && options.type.trim().toLowerCase() === 'image/gif') return false
    if (typeof options.name === 'string' && options.name.trim().toLowerCase().endsWith('.gif')) return false
    return supportsQqImageThumbnail(options.url)
}
