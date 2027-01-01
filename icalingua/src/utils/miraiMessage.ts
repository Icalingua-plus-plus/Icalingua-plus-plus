import type MessageMirai from '@icalingua/types/MessageMirai'

export const HIKARIA_MIRAI_MAX_MARKDOWN_CHARS = 8_000
export const HIKARIA_NAMESPACE_KEYS = ['hikaria', 'hikari', 'Hikaria', 'Hikari'] as const

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    Boolean(value && typeof value === 'object' && !Array.isArray(value))

/**
 * 安全获取 mirai.eqq 对象，避免非 eqq 命名空间（如 hikaria）触发空指针崩溃
 */
export const getMiraiEqq = (mirai: MessageMirai | Record<string, unknown> | null | undefined) => {
    if (!isPlainObject(mirai)) return null
    return isPlainObject(mirai.eqq) ? (mirai.eqq as NonNullable<MessageMirai['eqq']>) : null
}

/**
 * 从 message.mirai 提取 Hikaria 私有协议携带的 Markdown 正文，兼容大小写与 hikari 别名
 */
export const getHikariaMarkdown = (mirai: MessageMirai | Record<string, unknown> | null | undefined): string | null => {
    if (!isPlainObject(mirai)) return null
    for (const key of HIKARIA_NAMESPACE_KEYS) {
        const ns = mirai[key]
        if (!isPlainObject(ns)) continue
        const markdown = ns.markdown
        if (typeof markdown === 'string' && markdown.trim().length > 0) {
            return markdown.slice(0, HIKARIA_MIRAI_MAX_MARKDOWN_CHARS)
        }
    }
    return null
}
