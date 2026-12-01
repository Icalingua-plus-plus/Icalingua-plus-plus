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
 * 为查找构建所有等效的精确 _id 变体（不包含自身），用于 O(1) 主键/唯一索引查询。
 * 主要解决 Milky 私聊 self 标志差异及携带时间戳提示（time > 0, random === 0）时
 * 与本地 time === 0 存储格式之间的精确匹配。
 */
export const getExactEquivalentMessageIdCandidates = (messageId: string): string[] => {
    const decoded = decodeMessageId(messageId)
    if (!decoded) return []

    const candidates = new Set<string>()

    if (decoded.type === 'private') {
        const flipped = flipPrivateMessageSelfFlag(messageId)
        if (flipped) candidates.add(flipped)

        if (decoded.time > 0 && decoded.random === 0) {
            const bufSelf = Buffer.alloc(17)
            bufSelf.writeUInt32BE(decoded.peerId >>> 0, 0)
            bufSelf.writeUInt32BE(decoded.messageSeq >>> 0, 4)
            bufSelf.writeUInt32BE(0, 8)
            bufSelf.writeUInt32BE(0, 12)
            bufSelf.writeUInt8(decoded.self & 0xff, 16)
            candidates.add(bufSelf.toString('base64'))

            const bufFlipped = Buffer.from(bufSelf)
            bufFlipped.writeUInt8(decoded.self === 1 ? 0 : 1, 16)
            candidates.add(bufFlipped.toString('base64'))
        }
    } else if (decoded.type === 'group') {
        if (decoded.time > 0 && decoded.random === 0) {
            const buf = Buffer.alloc(21)
            buf.writeUInt32BE(decoded.groupId >>> 0, 0)
            buf.writeUInt32BE(decoded.senderId >>> 0, 4)
            buf.writeUInt32BE(decoded.messageSeq >>> 0, 8)
            buf.writeUInt32BE(0, 12)
            buf.writeUInt32BE(0, 16)
            buf.writeUInt8(decoded.packetCount & 0xff, 20)
            candidates.add(buf.toString('base64'))
        }
    }

    candidates.delete(messageId)
    return Array.from(candidates)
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
        // Milky 永远不生成 random，携带 replyTime > 0 的 Milky 私聊 ID 同样需要跳过 self 严格比较
        const isMilkyCandidate = candidate.random === 0
        const isMilkyTarget = target.random === 0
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
