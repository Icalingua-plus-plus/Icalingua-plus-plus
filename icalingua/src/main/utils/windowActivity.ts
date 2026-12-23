export const DEFAULT_FOCUS_IDLE_TIMEOUT_MS = 30 * 1000

/**
 * 真实用户交互事件集合。
 * 显式排除 mouseEnter/mouseLeave/keyUp/undefined 等，避免通知弹窗消失或布局抖动误唤醒。
 */
export const USER_ACTIVITY_INPUT_TYPES = new Set([
    'mouseDown',
    'mouseUp',
    'mouseMove',
    'mouseWheel',
    'contextMenu',
    'rawKeyDown',
    'keyDown',
    'char',
    'touchStart',
    'touchMove',
    'pointerDown',
    'pointerMove',
    'gestureScrollBegin',
    'gestureScrollUpdate',
    'gestureTap',
])

const MOVE_INPUT_TYPES = new Set(['mouseMove', 'pointerMove'])

export interface TrackableWindow {
    isDestroyed(): boolean
    isFocused(): boolean
    isVisible(): boolean
}

export interface ActivityCursorPoint {
    x: number
    y: number
}

export interface ActivityInputEvent {
    type?: string
    x?: number
    y?: number
}

export interface WindowActivityTrackerOptions {
    now?: () => number
    timeoutMs?: number
    isAppLocked?: () => boolean
    getCursorPoint?: () => ActivityCursorPoint | null | undefined
}

interface StoredCursorPoint {
    source: 'event' | 'screen'
    x: number
    y: number
}

interface WindowActivityState {
    lastActivityAt: number
    lastCursorPoint: StoredCursorPoint | null
    onResumeFromIdle?: () => void
}

const isFinitePoint = (x: unknown, y: unknown): x is number =>
    typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)

export function createWindowActivityTracker(options: WindowActivityTrackerOptions = {}) {
    const now = options.now ?? (() => Date.now())
    const timeoutMs = options.timeoutMs ?? DEFAULT_FOCUS_IDLE_TIMEOUT_MS
    const isAppLocked = options.isAppLocked ?? (() => false)
    const getCursorPoint = options.getCursorPoint

    const states = new Map<TrackableWindow, WindowActivityState>()

    const isWindowFocusedAndVisible = (win: TrackableWindow | null | undefined): win is TrackableWindow => {
        if (!win || win.isDestroyed() || isAppLocked()) return false
        return win.isFocused() && win.isVisible()
    }

    const readScreenCursorPoint = (): StoredCursorPoint | null => {
        if (!getCursorPoint) return null
        const point = getCursorPoint()
        if (!point || !isFinitePoint(point.x, point.y)) return null
        // Wayland 下 screen.getCursorScreenPoint() 常恒返回 (0, 0)，忽略全零坐标避免误屏蔽真实移动。
        if (point.x === 0 && point.y === 0) return null
        return { source: 'screen', x: point.x, y: point.y }
    }

    const resolveCursorPoint = (inputEvent?: ActivityInputEvent): StoredCursorPoint | null => {
        if (inputEvent && isFinitePoint(inputEvent.x, inputEvent.y)) {
            return { source: 'event', x: inputEvent.x, y: inputEvent.y }
        }
        return readScreenCursorPoint()
    }

    const isSameCursorPoint = (a: StoredCursorPoint | null, b: StoredCursorPoint | null): boolean =>
        a !== null && b !== null && a.source === b.source && a.x === b.x && a.y === b.y

    const ensureState = (win: TrackableWindow): WindowActivityState => {
        let state = states.get(win)
        if (!state) {
            state = {
                lastActivityAt: isWindowFocusedAndVisible(win) ? now() : -Infinity,
                lastCursorPoint: null,
            }
            states.set(win, state)
        }
        return state
    }

    const registerWindow = (win: TrackableWindow, hooks: { onResumeFromIdle?: () => void } = {}) => {
        const state: WindowActivityState = {
            lastActivityAt: isWindowFocusedAndVisible(win) ? now() : -Infinity,
            lastCursorPoint: isWindowFocusedAndVisible(win) ? readScreenCursorPoint() : null,
            onResumeFromIdle: hooks.onResumeFromIdle,
        }
        states.set(win, state)
    }

    const unregisterWindow = (win: TrackableWindow) => {
        states.delete(win)
    }

    const isWindowActivelyFocused = (win: TrackableWindow | null | undefined): boolean => {
        if (!isWindowFocusedAndVisible(win)) return false
        const state = states.get(win)
        if (!state) return false
        return now() - state.lastActivityAt < timeoutMs
    }

    const onWindowFocus = (win: TrackableWindow) => {
        if (!isWindowFocusedAndVisible(win)) return
        const state = ensureState(win)
        state.lastActivityAt = now()
        const point = readScreenCursorPoint()
        if (point) state.lastCursorPoint = point
    }

    const onWindowInactive = (win: TrackableWindow) => {
        const state = states.get(win)
        if (!state) return
        state.lastActivityAt = -Infinity
        state.lastCursorPoint = null
    }

    const markAllIdle = () => {
        // 保留 lastCursorPoint，防止锁屏或弹窗消失后的原地合成 mouseMove 误唤醒。
        for (const state of states.values()) {
            state.lastActivityAt = -Infinity
        }
    }

    const recordActivity = (win: TrackableWindow | null | undefined, opts: { triggerResume?: boolean } = {}) => {
        if (!isWindowFocusedAndVisible(win)) return
        const triggerResume = opts.triggerResume ?? true
        const state = ensureState(win)
        const currentTime = now()
        const wasIdle = currentTime - state.lastActivityAt >= timeoutMs
        state.lastActivityAt = currentTime
        if (wasIdle && triggerResume) {
            state.onResumeFromIdle?.()
        }
    }

    const recordInputEvent = (
        win: TrackableWindow | null | undefined,
        inputEvent: ActivityInputEvent | null | undefined,
    ) => {
        if (!inputEvent?.type || !USER_ACTIVITY_INPUT_TYPES.has(inputEvent.type)) return
        if (!isWindowFocusedAndVisible(win)) return

        const state = ensureState(win)
        const point = resolveCursorPoint(inputEvent)
        if (MOVE_INPUT_TYPES.has(inputEvent.type)) {
            if (point && isSameCursorPoint(state.lastCursorPoint, point)) return
            if (point) state.lastCursorPoint = point
            recordActivity(win, { triggerResume: true })
            return
        }

        if (point) state.lastCursorPoint = point
        recordActivity(win, { triggerResume: true })
    }

    return {
        registerWindow,
        unregisterWindow,
        isWindowActivelyFocused,
        onWindowFocus,
        onWindowInactive,
        markAllIdle,
        recordActivity,
        recordInputEvent,
    }
}
