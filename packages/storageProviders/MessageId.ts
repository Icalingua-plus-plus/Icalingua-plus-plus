interface GroupMessageIdParts {
    type: 'group'
    groupId: number
    senderId: number
    messageSeq: number
    random: number
    time: number
    packetCount: number
}

interface PrivateMessageIdParts {
    type: 'private'
    peerId: number
    messageSeq: number
    random: number
    time: number
    self: number
}

type MessageIdParts = GroupMessageIdParts | PrivateMessageIdParts

export const decodeMessageId = (messageId: unknown): MessageIdParts | null => {
    if (typeof messageId !== 'string') return null
    try {
        const buffer = Buffer.from(messageId, 'base64')
        if (buffer.length === 21) {
            return {
                type: 'group',
                groupId: buffer.readUInt32BE(0),
                senderId: buffer.readUInt32BE(4),
                messageSeq: buffer.readUInt32BE(8),
                random: buffer.readUInt32BE(12),
                time: buffer.readUInt32BE(16),
                packetCount: buffer.readUInt8(20),
            }
        }
        if (buffer.length === 17) {
            return {
                type: 'private',
                peerId: buffer.readUInt32BE(0),
                messageSeq: buffer.readUInt32BE(4),
                random: buffer.readUInt32BE(8),
                time: buffer.readUInt32BE(12),
                self: buffer.readUInt8(16),
            }
        }
    } catch {}
    return null
}

export const flipPrivateMessageSelfFlag = (messageId: unknown): string | null => {
    if (typeof messageId !== 'string') return null
    try {
        const buffer = Buffer.from(messageId, 'base64')
        if (buffer.length !== 17) return null
        buffer[16] = buffer[16] === 1 ? 0 : 1
        return buffer.toString('base64')
    } catch {
        return null
    }
}

/**
 * QQ/OICQ and Milky can encode the same message with different random fields
 * (and Milky may leave sender/time as zero). Keep the comparison identical to
 * the renderer's reply target matching, so storage fallback and UI selection
 * resolve the same message.
 */
export const messageIdsEquivalent = (left: unknown, right: unknown): boolean => {
    if (left === right) return true
    if (left === undefined || left === null || right === undefined || right === null) return false
    if (String(left) === String(right)) return true

    const candidate = decodeMessageId(left)
    const target = decodeMessageId(right)
    if (!candidate || !target || candidate.type !== target.type) return false

    if (candidate.type === 'group' && target.type === 'group') {
        return (
            candidate.groupId === target.groupId &&
            (candidate.senderId === 0 || target.senderId === 0 || candidate.senderId === target.senderId) &&
            candidate.messageSeq === target.messageSeq &&
            // (target.time === 0 || candidate.time === target.time) && // 不需要匹配时间了（实际上群聊消息只需要匹配seq就行）
            candidate.packetCount === target.packetCount
        )
    }

    if (candidate.type === 'private' && target.type === 'private') {
        const isMilkyCandidate = candidate.time === 0 && candidate.random === 0
        const isMilkyTarget = target.time === 0 && target.random === 0
        return (
            candidate.peerId === target.peerId &&
            candidate.messageSeq === target.messageSeq &&
            // Milky 历史私聊回复可能固定写入 self=0，因此任一方为 Milky ID 时跳过 self 严格比较
            (isMilkyCandidate || isMilkyTarget || candidate.self === target.self)
        )
    }
    return false
}

export const messageIdTime = (messageId: unknown): number | null => {
    const parsed = decodeMessageId(messageId)
    if (!parsed || parsed.time === 0) return null
    return parsed.time
}

export const PRIVATE_MESSAGE_DEDUP_MAX_TIME_DRIFT_SEC = 5

export interface PrivateMessageDedupInfo {
    key: string
    time: number
}

export const getPrivateMessageDedupInfo = (messageId: unknown): PrivateMessageDedupInfo | null => {
    const parsed = decodeMessageId(messageId)
    if (!parsed || parsed.type !== 'private' || parsed.time <= 0) return null
    return {
        key: `${parsed.peerId}:${parsed.messageSeq}:${parsed.random}:${parsed.self}`,
        time: parsed.time,
    }
}

export const createRecentPrivateMessageDeduplicator = (ttlMs = 60_000, maxEntries = 2000) => {
    const recent = new Map<string, { time: number; seenAt: number }>()

    const prune = (now: number) => {
        for (const [key, entry] of recent) {
            if (now - entry.seenAt >= ttlMs) {
                recent.delete(key)
            }
        }
        while (recent.size >= maxEntries) {
            const oldestKey = recent.keys().next().value
            if (oldestKey === undefined) break
            recent.delete(oldestKey)
        }
    }

    return {
        claim(messageId: unknown, now = Date.now()): boolean {
            const info = getPrivateMessageDedupInfo(messageId)
            if (!info) return true
            const existing = recent.get(info.key)
            if (
                existing &&
                now - existing.seenAt < ttlMs &&
                Math.abs(existing.time - info.time) <= PRIVATE_MESSAGE_DEDUP_MAX_TIME_DRIFT_SEC
            ) {
                return false
            }
            prune(now)
            recent.delete(info.key)
            recent.set(info.key, { time: info.time, seenAt: now })
            return true
        },
    }
}
