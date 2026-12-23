import assert from 'node:assert/strict'
import test from 'node:test'
import { createWindowActivityTracker, DEFAULT_FOCUS_IDLE_TIMEOUT_MS, type TrackableWindow } from './windowActivity'

interface MockWindow extends TrackableWindow {
    destroyed: boolean
    focused: boolean
    visible: boolean
}

const createMockWindow = (
    overrides: Partial<Pick<MockWindow, 'destroyed' | 'focused' | 'visible'>> = {},
): MockWindow => {
    const win: MockWindow = {
        destroyed: overrides.destroyed ?? false,
        focused: overrides.focused ?? true,
        visible: overrides.visible ?? true,
        isDestroyed() {
            return this.destroyed
        },
        isFocused() {
            return this.focused
        },
        isVisible() {
            return this.visible
        },
    }
    return win
}

test('注册即活跃，未满 30 秒保持活跃，满 30 秒进入空闲', () => {
    let time = 1000
    const tracker = createWindowActivityTracker({ now: () => time })
    const win = createMockWindow()

    tracker.registerWindow(win)
    assert.equal(tracker.isWindowActivelyFocused(win), true)

    time += DEFAULT_FOCUS_IDLE_TIMEOUT_MS - 1
    assert.equal(tracker.isWindowActivelyFocused(win), true)

    time += 1
    assert.equal(tracker.isWindowActivelyFocused(win), false)
})

test('未聚焦、隐藏、已销毁或应用锁定状态恒返回 false', () => {
    let locked = false
    const tracker = createWindowActivityTracker({ now: () => 1000, isAppLocked: () => locked })
    const win = createMockWindow()

    tracker.registerWindow(win)
    assert.equal(tracker.isWindowActivelyFocused(win), true)

    win.focused = false
    assert.equal(tracker.isWindowActivelyFocused(win), false)

    win.focused = true
    win.visible = false
    assert.equal(tracker.isWindowActivelyFocused(win), false)

    win.visible = true
    locked = true
    assert.equal(tracker.isWindowActivelyFocused(win), false)

    locked = false
    win.destroyed = true
    assert.equal(tracker.isWindowActivelyFocused(win), false)
})

test('有效输入事件重置计时，无效事件不重置计时也不唤醒', () => {
    let time = 1000
    let resumeCount = 0
    const tracker = createWindowActivityTracker({ now: () => time })
    const win = createMockWindow()

    tracker.registerWindow(win, { onResumeFromIdle: () => resumeCount++ })

    time += 20_000
    tracker.recordInputEvent(win, { type: 'keyDown' })
    assert.equal(resumeCount, 0)

    time += 20_000
    assert.equal(tracker.isWindowActivelyFocused(win), true)

    // 无效事件不应延续活跃时间
    tracker.recordInputEvent(win, { type: 'mouseEnter' })
    tracker.recordInputEvent(win, { type: 'mouseLeave' })
    tracker.recordInputEvent(win, { type: 'keyUp' })
    tracker.recordInputEvent(win, { type: undefined })

    time += 10_000
    assert.equal(tracker.isWindowActivelyFocused(win), false)

    // 空闲后收到无效事件也不应唤醒
    tracker.recordInputEvent(win, { type: 'mouseEnter' })
    tracker.recordInputEvent(win, { type: 'mouseLeave' })
    tracker.recordInputEvent(win, { type: 'keyUp' })
    assert.equal(tracker.isWindowActivelyFocused(win), false)
    assert.equal(resumeCount, 0)
})

test('同坐标 mouseMove（event 与 screen 两种路径）被忽略，坐标变化后生效', () => {
    let time = 1000
    let cursor = { x: 100, y: 200 }
    let resumeCount = 0
    const tracker = createWindowActivityTracker({
        now: () => time,
        getCursorPoint: () => cursor,
    })
    const win = createMockWindow()
    tracker.registerWindow(win, { onResumeFromIdle: () => resumeCount++ })

    // 1. screen 路径同坐标被忽略
    time += DEFAULT_FOCUS_IDLE_TIMEOUT_MS
    tracker.recordInputEvent(win, { type: 'mouseMove' })
    assert.equal(tracker.isWindowActivelyFocused(win), false)
    assert.equal(resumeCount, 0)

    // 2. screen 路径坐标变化后生效并唤醒
    cursor = { x: 120, y: 200 }
    tracker.recordInputEvent(win, { type: 'mouseMove' })
    assert.equal(tracker.isWindowActivelyFocused(win), true)
    assert.equal(resumeCount, 1)

    // 3. event 路径记录初始坐标，后续同坐标被忽略，坐标变化后唤醒
    tracker.recordInputEvent(win, { type: 'pointerMove', x: 50, y: 60 })
    time += DEFAULT_FOCUS_IDLE_TIMEOUT_MS
    assert.equal(tracker.isWindowActivelyFocused(win), false)

    tracker.recordInputEvent(win, { type: 'pointerMove', x: 50, y: 60 })
    assert.equal(tracker.isWindowActivelyFocused(win), false)
    assert.equal(resumeCount, 1)

    tracker.recordInputEvent(win, { type: 'pointerMove', x: 51, y: 60 })
    assert.equal(tracker.isWindowActivelyFocused(win), true)
    assert.equal(resumeCount, 2)
})

test('Wayland 下 getCursorPoint 恒返回 (0, 0) 时不阻断 mouseMove', () => {
    let time = 1000
    let resumeCount = 0
    const tracker = createWindowActivityTracker({
        now: () => time,
        getCursorPoint: () => ({ x: 0, y: 0 }),
    })
    const win = createMockWindow()
    tracker.registerWindow(win, { onResumeFromIdle: () => resumeCount++ })

    time += DEFAULT_FOCUS_IDLE_TIMEOUT_MS
    assert.equal(tracker.isWindowActivelyFocused(win), false)

    tracker.recordInputEvent(win, { type: 'mouseMove' })
    assert.equal(tracker.isWindowActivelyFocused(win), true)
    assert.equal(resumeCount, 1)

    time += DEFAULT_FOCUS_IDLE_TIMEOUT_MS
    tracker.recordInputEvent(win, { type: 'mouseMove' })
    assert.equal(tracker.isWindowActivelyFocused(win), true)
    assert.equal(resumeCount, 2)
})

test('活跃状态下连续输入不重复触发 onResumeFromIdle，空闲恢复触发一次', () => {
    let time = 1000
    let resumeCount = 0
    const tracker = createWindowActivityTracker({ now: () => time })
    const win = createMockWindow()
    tracker.registerWindow(win, { onResumeFromIdle: () => resumeCount++ })

    tracker.recordInputEvent(win, { type: 'mouseDown' })
    tracker.recordInputEvent(win, { type: 'mouseUp' })
    tracker.recordInputEvent(win, { type: 'mouseWheel' })
    assert.equal(resumeCount, 0)

    time += DEFAULT_FOCUS_IDLE_TIMEOUT_MS
    tracker.recordInputEvent(win, { type: 'mouseDown' })
    assert.equal(resumeCount, 1)

    tracker.recordInputEvent(win, { type: 'char' })
    assert.equal(resumeCount, 1)
})

test('markAllIdle 立即失效且保留坐标去重，恢复真实输入后触发 onResumeFromIdle', () => {
    let time = 1000
    let cursor = { x: 300, y: 400 }
    let resumeCount = 0
    const tracker = createWindowActivityTracker({
        now: () => time,
        getCursorPoint: () => cursor,
    })
    const win = createMockWindow()
    tracker.registerWindow(win, { onResumeFromIdle: () => resumeCount++ })

    tracker.markAllIdle()
    assert.equal(tracker.isWindowActivelyFocused(win), false)

    // 同坐标合成 mouseMove 不会误唤醒
    tracker.recordInputEvent(win, { type: 'mouseMove' })
    assert.equal(tracker.isWindowActivelyFocused(win), false)
    assert.equal(resumeCount, 0)

    // 真实坐标变化唤醒
    cursor = { x: 305, y: 400 }
    tracker.recordInputEvent(win, { type: 'mouseMove' })
    assert.equal(tracker.isWindowActivelyFocused(win), true)
    assert.equal(resumeCount, 1)
})

test('onWindowInactive 后 onWindowFocus 恢复活跃且不额外触发 onResumeFromIdle', () => {
    let time = 1000
    let resumeCount = 0
    const tracker = createWindowActivityTracker({ now: () => time })
    const win = createMockWindow()
    tracker.registerWindow(win, { onResumeFromIdle: () => resumeCount++ })

    win.focused = false
    tracker.onWindowInactive(win)
    assert.equal(tracker.isWindowActivelyFocused(win), false)

    time += 60_000
    win.focused = true
    tracker.onWindowFocus(win)
    assert.equal(tracker.isWindowActivelyFocused(win), true)
    assert.equal(resumeCount, 0)
})
