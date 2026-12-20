import assert from 'node:assert/strict'
import test from 'node:test'
import { shouldCountChatGroupUnread } from './chatGroupUnread'

test('关闭 @全体统计时不提升低优先级会话', () => {
    assert.equal(shouldCountChatGroupUnread({ roomId: -1, unreadCount: 1, priority: 2, at: 'all' }, 3, false), false)
})

test('关闭 @全体统计时仍提升 @自己的低优先级会话', () => {
    assert.equal(shouldCountChatGroupUnread({ roomId: -1, unreadCount: 1, priority: 2, at: true }, 3, false), true)
})

test('关闭 @全体统计时仍统计达到通知优先级的会话', () => {
    assert.equal(shouldCountChatGroupUnread({ roomId: -1, unreadCount: 1, priority: 3, at: 'all' }, 3, false), true)
})

test('开启 @全体统计时提升低优先级会话', () => {
    assert.equal(shouldCountChatGroupUnread({ roomId: -1, unreadCount: 1, priority: 2, at: 'all' }, 3, true), true)
})

test('QQ 原生模式下忽略屏蔽群且正常提醒群计入未读', () => {
    assert.equal(
        shouldCountChatGroupUnread({ roomId: -1, unreadCount: 2, priority: 1, notifyMode: 3, at: true }, 3, true, 'qq'),
        false,
    )
    assert.equal(
        shouldCountChatGroupUnread(
            { roomId: -2, unreadCount: 2, priority: 3, notifyMode: 1, at: false },
            3,
            false,
            'qq',
        ),
        true,
    )
    assert.equal(
        shouldCountChatGroupUnread(
            { roomId: -3, unreadCount: 2, priority: 1, notifyMode: 2, at: false },
            3,
            false,
            'qq',
        ),
        false,
    )
    assert.equal(
        shouldCountChatGroupUnread(
            { roomId: -3, unreadCount: 2, priority: 1, notifyMode: 2, at: 'all' },
            3,
            false,
            'qq',
        ),
        false,
    )
    assert.equal(
        shouldCountChatGroupUnread(
            { roomId: -3, unreadCount: 2, priority: 1, notifyMode: 2, at: 'all' },
            3,
            true,
            'qq',
        ),
        true,
    )
})
