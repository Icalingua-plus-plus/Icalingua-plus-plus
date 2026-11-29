export const cleanProfileText = (val: unknown): string => {
    if (typeof val !== 'string') return ''
    const trimmed = val.trim()
    const lower = trimmed.toLowerCase()
    if (!trimmed || lower === 'unknown' || lower === 'null') return ''
    return trimmed
}
