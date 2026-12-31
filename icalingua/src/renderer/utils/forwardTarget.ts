import PinyinMatch from 'pinyin-match'

export interface ForwardTarget {
    id: number
    name: string
}

export interface RoomActivity {
    pinned: boolean
    utime: number
}

export interface ActivityRoomInput {
    roomId: number
    index?: number | boolean
    utime?: number
}

export interface SortableContactInput {
    id: number
    label: string
}

// 复用单一 Collator，避免万级联系人/群聊排序时反复构造本地化比较器
const zhCollator = new Intl.Collator('zh-Hans-CN', {
    numeric: true,
    sensitivity: 'base',
})

export function buildRoomActivityMap(rooms: ActivityRoomInput[] | null | undefined): Map<number, RoomActivity> {
    const map = new Map<number, RoomActivity>()
    if (!Array.isArray(rooms)) return map
    for (const room of rooms) {
        if (!room || typeof room.roomId !== 'number') continue
        map.set(room.roomId, {
            pinned: Boolean(room.index),
            utime: Number(room.utime) || 0,
        })
    }
    return map
}

export function compareContactsByActivity(
    a: SortableContactInput,
    b: SortableContactInput,
    activityMap: Map<number, RoomActivity>,
): number {
    const aActivity = activityMap.get(a.id)
    const bActivity = activityMap.get(b.id)

    if (aActivity && !bActivity) return -1
    if (!aActivity && bActivity) return 1

    if (aActivity && bActivity) {
        if (aActivity.pinned !== bActivity.pinned) return aActivity.pinned ? -1 : 1
        if (aActivity.utime !== bActivity.utime) return bActivity.utime - aActivity.utime
    }

    const labelDiff = zhCollator.compare(a.label || '', b.label || '')
    if (labelDiff !== 0) return labelDiff
    return a.id - b.id
}

export function matchesContactQuery(
    query: string | null | undefined,
    fields: Array<string | number | null | undefined>,
): boolean {
    const trimmed = String(query || '').trim()
    if (!trimmed) return true
    const upperQuery = trimmed.toUpperCase()
    for (const raw of fields) {
        if (raw === null || raw === undefined) continue
        const value = String(raw)
        if (!value) continue
        if (value.toUpperCase().includes(upperQuery)) return true
        if (PinyinMatch.match(value, trimmed)) return true
    }
    return false
}

export function toggleForwardTarget(targets: ForwardTarget[], candidate: ForwardTarget): ForwardTarget[] {
    if (!candidate || typeof candidate.id !== 'number') return targets
    const exists = targets.some((item) => item.id === candidate.id)
    if (exists) {
        return targets.filter((item) => item.id !== candidate.id)
    }
    return [...targets, { id: candidate.id, name: candidate.name || String(Math.abs(candidate.id)) }]
}

export function removeForwardTarget(targets: ForwardTarget[], id: number): ForwardTarget[] {
    return targets.filter((item) => item.id !== id)
}
