import assert from 'node:assert/strict'
import test from 'node:test'
import {
    getEffectiveNotificationMode,
    inferRoomNotifyMode,
    isRoomBlocked,
    isRoomInGroupAssistant,
    isRoomMuted,
    NOTIFY_MODE_BLOCK,
    NOTIFY_MODE_GROUP_ASSISTANT,
    NOTIFY_MODE_NOTIFY,
    NOTIFY_MODE_RECEIVE_NO_NOTIFY,
    notifyModeToPriority,
    priorityToNotifyMode,
    shouldIncludeUnreadRoom,
    shouldNotifyIncoming,
} from './notificationMode'

test('Bridge 不支持 notifyMode 时强制退回优先级模式', () => {
    assert.equal(getEffectiveNotificationMode('qq', false), 'priority')
    assert.equal(getEffectiveNotificationMode('qq', true), 'qq')
    assert.equal(getEffectiveNotificationMode('priority', true), 'priority')
    assert.equal(getEffectiveNotificationMode(undefined, true), 'priority')
})

test('inferRoomNotifyMode 与 priority 双向推导一致', () => {
    assert.equal(inferRoomNotifyMode({ roomId: -100, priority: 2 }), NOTIFY_MODE_NOTIFY)
    assert.equal(inferRoomNotifyMode({ roomId: -100, priority: 1 }), NOTIFY_MODE_RECEIVE_NO_NOTIFY)
    assert.equal(
        inferRoomNotifyMode({ roomId: 100, notifyMode: NOTIFY_MODE_GROUP_ASSISTANT }),
        NOTIFY_MODE_RECEIVE_NO_NOTIFY,
    )
    assert.equal(notifyModeToPriority(NOTIFY_MODE_NOTIFY, true), 3)
    assert.equal(notifyModeToPriority(NOTIFY_MODE_NOTIFY, false), 4)
    assert.equal(notifyModeToPriority(NOTIFY_MODE_GROUP_ASSISTANT, true), 1)
    assert.equal(priorityToNotifyMode(1, NOTIFY_MODE_BLOCK), NOTIFY_MODE_BLOCK)
    assert.equal(priorityToNotifyMode(3, NOTIFY_MODE_BLOCK), NOTIFY_MODE_NOTIFY)
})

test('QQ 原生模式下静音、群助手和屏蔽判定正确', () => {
    const normal = { roomId: -1, priority: 3 as const, notifyMode: NOTIFY_MODE_NOTIFY }
    const assistant = { roomId: -2, priority: 1 as const, notifyMode: NOTIFY_MODE_GROUP_ASSISTANT }
    const blocked = { roomId: -3, priority: 1 as const, notifyMode: NOTIFY_MODE_BLOCK }
    const dnd = { roomId: -4, priority: 1 as const, notifyMode: NOTIFY_MODE_RECEIVE_NO_NOTIFY }

    assert.equal(isRoomMuted(normal, 'qq', 3), false)
    assert.equal(isRoomMuted(assistant, 'qq', 3), true)
    assert.equal(isRoomMuted(blocked, 'qq', 3), true)
    assert.equal(isRoomMuted(dnd, 'qq', 3), true)

    assert.equal(isRoomInGroupAssistant(assistant, 'qq'), true)
    assert.equal(isRoomInGroupAssistant(assistant, 'priority'), false)
    assert.equal(isRoomBlocked(blocked, 'qq'), true)
    assert.equal(isRoomBlocked(blocked, 'priority'), false)
})

test('shouldNotifyIncoming 在两种模式下遵守各自过滤规则', () => {
    // priority 模式：group 默认 2 在阈值 3 下不通知
    assert.equal(
        shouldNotifyIncoming(
            { roomId: -1, priority: 2, notifyMode: NOTIFY_MODE_NOTIFY, at: false },
            { mode: 'priority', globalPriority: 3, disableAtAll: false },
        ),
        false,
    )
    // qq 模式：NOTIFY 忽略优先级阈值直接通知；BLOCK 即使 @我也不通知
    assert.equal(
        shouldNotifyIncoming(
            { roomId: -1, priority: 2, notifyMode: NOTIFY_MODE_NOTIFY, at: false },
            { mode: 'qq', globalPriority: 3, disableAtAll: false },
        ),
        true,
    )
    assert.equal(
        shouldNotifyIncoming(
            { roomId: -2, priority: 5, notifyMode: NOTIFY_MODE_BLOCK, at: true },
            { mode: 'qq', globalPriority: 1, disableAtAll: false },
        ),
        false,
    )
    // qq 模式下群助手仅在 @我或未禁用 @全体 时通知
    assert.equal(
        shouldNotifyIncoming(
            { roomId: -3, priority: 1, notifyMode: NOTIFY_MODE_GROUP_ASSISTANT, at: 'all' },
            { mode: 'qq', globalPriority: 3, disableAtAll: true },
        ),
        false,
    )
    assert.equal(
        shouldNotifyIncoming(
            { roomId: -3, priority: 1, notifyMode: NOTIFY_MODE_GROUP_ASSISTANT, at: 'all' },
            { mode: 'qq', globalPriority: 3, disableAtAll: false },
        ),
        true,
    )
})

test('shouldIncludeUnreadRoom 在托盘/未读统计中按模式过滤', () => {
    assert.equal(
        shouldIncludeUnreadRoom(
            { roomId: -1, unreadCount: 3, priority: 1, notifyMode: NOTIFY_MODE_BLOCK, at: true },
            { mode: 'qq', globalPriority: 3, countAtAll: true },
        ),
        false,
    )
    assert.equal(
        shouldIncludeUnreadRoom(
            { roomId: -2, unreadCount: 3, priority: 1, notifyMode: NOTIFY_MODE_GROUP_ASSISTANT, at: false },
            { mode: 'qq', globalPriority: 3, countAtAll: true },
        ),
        false,
    )
    assert.equal(
        shouldIncludeUnreadRoom(
            { roomId: -3, unreadCount: 3, priority: 2, notifyMode: NOTIFY_MODE_NOTIFY, at: false },
            { mode: 'qq', globalPriority: 3, countAtAll: false },
        ),
        true,
    )
})
