import assert from 'node:assert/strict'
import test from 'node:test'

type Listener = (event: any) => void

class FakeElement {
    listeners = new Map<string, Set<Listener>>()
    style: Record<string, string> = {}
    requestPointerLockImpl: () => any = () => undefined

    addEventListener(type: string, listener: Listener) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set())
        this.listeners.get(type)!.add(listener)
    }

    removeEventListener(type: string, listener: Listener) {
        this.listeners.get(type)?.delete(listener)
    }

    dispatch(type: string, event: any = {}) {
        const ev = {
            preventDefault() {},
            stopImmediatePropagation() {},
            target: this,
            ...event,
        }
        for (const listener of Array.from(this.listeners.get(type) || [])) {
            listener(ev)
        }
        return ev
    }

    requestPointerLock() {
        return this.requestPointerLockImpl()
    }
}

class FakeTargetMap {
    listeners = new Map<string, Set<Listener>>()

    addEventListener(type: string, listener: Listener) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set())
        this.listeners.get(type)!.add(listener)
    }

    removeEventListener(type: string, listener: Listener) {
        this.listeners.get(type)?.delete(listener)
    }

    dispatch(type: string, event: any = {}) {
        const ev = {
            preventDefault() {},
            stopImmediatePropagation() {},
            ...event,
        }
        for (const listener of Array.from(this.listeners.get(type) || [])) {
            listener(ev)
        }
        return ev
    }
}

interface EnvHandle {
    el: FakeElement
    doc: FakeTargetMap & {
        pointerLockElement: any
        documentElement: { style: Record<string, string> }
        exitPointerLock: () => void
    }
    win: FakeTargetMap & { matchMedia: (q: string) => { matches: boolean } }
    setNow: (ms: number) => void
    flushRaf: (maxFrames?: number) => number
    cleanup: () => void
}

function setupMockEnv(options: { pointerLockSupported?: boolean; exitOnUnlock?: boolean } = {}): EnvHandle {
    const pointerLockSupported = options.pointerLockSupported !== false
    const exitOnUnlock = options.exitOnUnlock !== false
    let now = 1000
    let nextRafId = 1
    const rafQueue = new Map<number, () => void>()

    const el = new FakeElement()
    const docTarget = new FakeTargetMap()
    const winTarget = new FakeTargetMap()

    const doc: any = {
        documentElement: { style: {} as Record<string, string> },
        addEventListener: docTarget.addEventListener.bind(docTarget),
        removeEventListener: docTarget.removeEventListener.bind(docTarget),
        dispatch: docTarget.dispatch.bind(docTarget),
        exitPointerLock() {
            if (exitOnUnlock) {
                doc.pointerLockElement = null
                doc.dispatch('pointerlockchange')
            }
        },
    }
    if (pointerLockSupported) {
        doc.pointerLockElement = null
    }

    const win: any = {
        addEventListener: winTarget.addEventListener.bind(winTarget),
        removeEventListener: winTarget.removeEventListener.bind(winTarget),
        dispatch: winTarget.dispatch.bind(winTarget),
        matchMedia: () => ({ matches: false }),
    }

    class MockElement {
        closest() {
            return null
        }
    }
    if (pointerLockSupported) {
        ;(MockElement.prototype as any).requestPointerLock = function () {
            return undefined
        }
    }

    const prev = {
        document: (globalThis as any).document,
        window: (globalThis as any).window,
        Element: (globalThis as any).Element,
        performance: (globalThis as any).performance,
        requestAnimationFrame: (globalThis as any).requestAnimationFrame,
        cancelAnimationFrame: (globalThis as any).cancelAnimationFrame,
    }

    ;(globalThis as any).document = doc
    ;(globalThis as any).window = win
    ;(globalThis as any).Element = MockElement
    ;(globalThis as any).performance = { now: () => now }
    ;(globalThis as any).requestAnimationFrame = (cb: () => void) => {
        const id = nextRafId++
        rafQueue.set(id, cb)
        return id
    }
    ;(globalThis as any).cancelAnimationFrame = (id: number) => {
        rafQueue.delete(id)
    }

    return {
        el,
        doc,
        win,
        setNow(ms: number) {
            now = ms
        },
        flushRaf(maxFrames = 100) {
            let frames = 0
            while (rafQueue.size > 0 && frames < maxFrames) {
                const entries = Array.from(rafQueue.entries())
                rafQueue.clear()
                for (const [, cb] of entries) {
                    now += 16
                    cb()
                }
                frames++
            }
            return frames
        },
        cleanup() {
            ;(globalThis as any).document = prev.document
            ;(globalThis as any).window = prev.window
            ;(globalThis as any).Element = prev.Element
            ;(globalThis as any).performance = prev.performance
            ;(globalThis as any).requestAnimationFrame = prev.requestAnimationFrame
            ;(globalThis as any).cancelAnimationFrame = prev.cancelAnimationFrame
        },
    }
}

const { createImageViewerDragScroll } = require('../../static/imgViewDragScroll.js')

test('dragscroll ignores movement under DRAG_THRESHOLD and flushes pending movement once exceeded', () => {
    const env = setupMockEnv({ pointerLockSupported: false })
    try {
        const pans: Array<{ x: number; y: number }> = []
        const states: boolean[] = []
        const drag = createImageViewerDragScroll({
            el: env.el,
            canPan: () => true,
            onPan: (x: number, y: number) => {
                pans.push({ x, y })
                return { x, y }
            },
            onDragStateChange: (dragging: boolean) => states.push(dragging),
            isInteractiveTarget: () => false,
        })

        env.el.dispatch('pointerdown', { pointerType: 'mouse', button: 0, clientX: 100, clientY: 100 })
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 102, clientY: 101 })
        assert.equal(pans.length, 0)
        assert.equal(drag.isDragging(), false)

        // 累计移动达到 2+1 + 3+0 = 6 > DRAG_THRESHOLD(4)，合并之前积攒的位移一次性执行
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 105, clientY: 101 })
        assert.equal(drag.isDragging(), true)
        assert.equal(env.el.style.cursor, 'grabbing')
        assert.deepEqual(states, [true])
        assert.deepEqual(pans, [{ x: 5, y: 1 }])

        env.doc.dispatch('pointerup', { pointerType: 'mouse' })
        assert.equal(drag.isDragging(), false)
        assert.deepEqual(states, [true, false])
        assert.equal(drag.shouldSuppressClick(), true)

        drag.destroy()
    } finally {
        env.cleanup()
    }
})

test('dragscroll uses Pointer Lock mousemove deltas and unlocks on release', () => {
    const env = setupMockEnv({ pointerLockSupported: true })
    try {
        let unlockedCount = 0
        const origExit = env.doc.exitPointerLock
        env.doc.exitPointerLock = () => {
            unlockedCount++
            origExit()
        }
        env.el.requestPointerLockImpl = () => {
            env.doc.pointerLockElement = env.el
            env.doc.dispatch('pointerlockchange')
            return Promise.resolve()
        }

        const pans: Array<{ x: number; y: number }> = []
        const drag = createImageViewerDragScroll({
            el: env.el,
            canPan: () => true,
            onPan: (x: number, y: number) => {
                pans.push({ x, y })
                return { x, y }
            },
            isInteractiveTarget: () => false,
        })

        env.el.dispatch('pointerdown', { pointerType: 'mouse', button: 0, clientX: 50, clientY: 50 })
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 60, clientY: 50 })
        assert.equal(drag.hasPointerLock(), true)

        // Pointer Lock 激活后，应忽略 pointermove，仅读取 mousemove 的 movementX/Y
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 99, clientY: 99 })
        env.doc.dispatch('mousemove', { movementX: 15, movementY: -8 })
        assert.deepEqual(pans, [
            { x: 10, y: 0 },
            { x: 15, y: -8 },
        ])

        env.doc.dispatch('pointerup', { pointerType: 'mouse' })
        assert.equal(unlockedCount, 1)
        assert.equal(drag.hasPointerLock(), false)

        drag.destroy()
    } finally {
        env.cleanup()
    }
})

test('dragscroll falls back cleanly when Pointer Lock rejects', async () => {
    const env = setupMockEnv({ pointerLockSupported: true })
    try {
        env.el.requestPointerLockImpl = () => Promise.reject(new Error('denied'))

        const pans: Array<{ x: number; y: number }> = []
        const drag = createImageViewerDragScroll({
            el: env.el,
            canPan: () => true,
            onPan: (x: number, y: number) => {
                pans.push({ x, y })
                return { x, y }
            },
            isInteractiveTarget: () => false,
        })

        env.el.dispatch('pointerdown', { pointerType: 'mouse', button: 0, clientX: 10, clientY: 10 })
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 20, clientY: 10 })
        await Promise.resolve()
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 30, clientY: 15 })

        assert.deepEqual(pans, [
            { x: 10, y: 0 },
            { x: 10, y: 5 },
        ])
        drag.destroy()
    } finally {
        env.cleanup()
    }
})

test('dragscroll runs inertia damping, zeros axis at boundary, and skips stale holds', () => {
    const env = setupMockEnv({ pointerLockSupported: false })
    try {
        let posX = 0
        let posY = 0
        const maxY = 12
        const drag = createImageViewerDragScroll({
            el: env.el,
            canPan: () => true,
            onPan: (dx: number, dy: number) => {
                const nextX = posX + dx
                const nextY = Math.min(maxY, posY + dy)
                const moved = { x: nextX - posX, y: nextY - posY }
                posX = nextX
                posY = nextY
                return moved
            },
            isInteractiveTarget: () => false,
        })

        // 快速甩动并松手：触发惯性，且 Y 轴撞边后立即停止，X 轴继续衰减
        env.el.dispatch('pointerdown', { pointerType: 'mouse', button: 0, clientX: 0, clientY: 0 })
        env.setNow(1010)
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 12, clientY: 8 })
        env.setNow(1020)
        env.doc.dispatch('pointerup', { pointerType: 'mouse' })

        const frames = env.flushRaf(200)
        assert.ok(frames > 1)
        assert.ok(posX > 12)
        assert.equal(posY, maxY)

        // 按住停顿超过 80ms 后再松手：不触发惯性
        const beforeHoldX = posX
        env.el.dispatch('pointerdown', { pointerType: 'mouse', button: 0, clientX: 0, clientY: 0 })
        env.setNow(2000)
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 10, clientY: 0 })
        const afterMoveX = posX
        assert.equal(afterMoveX - beforeHoldX, 10)
        env.setNow(2120)
        env.doc.dispatch('pointerup', { pointerType: 'mouse' })
        const staleFrames = env.flushRaf(50)
        assert.equal(staleFrames, 0)
        assert.equal(posX, afterMoveX)

        drag.destroy()
    } finally {
        env.cleanup()
    }
})

test('dragscroll ignores non-left clicks and when canPan is false', () => {
    const env = setupMockEnv({ pointerLockSupported: false })
    try {
        let allowPan = false
        let panCalls = 0
        const drag = createImageViewerDragScroll({
            el: env.el,
            canPan: () => allowPan,
            onPan: (x: number, y: number) => {
                panCalls++
                return { x, y }
            },
            isInteractiveTarget: () => false,
        })

        // 右键不触发
        allowPan = true
        env.el.dispatch('pointerdown', { pointerType: 'mouse', button: 2, clientX: 0, clientY: 0 })
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 2, clientX: 40, clientY: 0 })
        assert.equal(drag.isDragging(), false)
        assert.equal(panCalls, 0)

        // 不可平移时不触发
        allowPan = false
        env.el.dispatch('pointerdown', { pointerType: 'mouse', button: 0, clientX: 0, clientY: 0 })
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 40, clientY: 0 })
        assert.equal(drag.isDragging(), false)
        assert.equal(panCalls, 0)

        drag.destroy()
    } finally {
        env.cleanup()
    }
})

test('dragscroll rebases stale virtual client coordinates after pointer lock release without mouse move', () => {
    const env = setupMockEnv({ pointerLockSupported: true })
    try {
        env.el.requestPointerLockImpl = () => {
            env.doc.pointerLockElement = env.el
            env.doc.dispatch('pointerlockchange')
            return Promise.resolve()
        }

        const pans: Array<{ x: number; y: number }> = []
        const drag = createImageViewerDragScroll({
            el: env.el,
            canPan: () => true,
            onPan: (x: number, y: number) => {
                pans.push({ x, y })
                return { x, y }
            },
            isInteractiveTarget: () => false,
        })

        // 首次拖动：锁定期间向右累计 +200px
        env.el.dispatch('pointerdown', { pointerType: 'mouse', button: 0, clientX: 400, clientY: 300 })
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 410, clientY: 300 })
        env.doc.dispatch('mousemove', { movementX: 190, movementY: 0, clientX: 600, clientY: 300 })
        env.doc.dispatch('pointerup', { pointerType: 'mouse' })
        pans.length = 0

        // 松开后不移动鼠标直接再次按下：pointerdown 携带幽灵坐标 (600, 300)，首条 pointermove 回到真实坐标 (401, 300)
        env.el.dispatch('pointerdown', { pointerType: 'mouse', button: 0, clientX: 600, clientY: 300 })
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 401, clientY: 300 })
        assert.equal(pans.length, 0)
        assert.equal(drag.isDragging(), false)

        // 继续拖到 (410, 300)，只应产生 +9px 位移，而不是跳回 -199px
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 410, clientY: 300 })
        assert.deepEqual(pans, [{ x: 9, y: 0 }])

        drag.destroy()
    } finally {
        env.cleanup()
    }
})

test('dragscroll keeps rebase armed across an in-place click after pointer lock release', () => {
    const env = setupMockEnv({ pointerLockSupported: true })
    try {
        env.el.requestPointerLockImpl = () => {
            env.doc.pointerLockElement = env.el
            env.doc.dispatch('pointerlockchange')
            return Promise.resolve()
        }

        const pans: Array<{ x: number; y: number }> = []
        const drag = createImageViewerDragScroll({
            el: env.el,
            canPan: () => true,
            onPan: (x: number, y: number) => {
                pans.push({ x, y })
                return { x, y }
            },
            isInteractiveTarget: () => false,
        })

        // 首次锁定拖动 +200px
        env.el.dispatch('pointerdown', { pointerType: 'mouse', button: 0, clientX: 400, clientY: 300 })
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 410, clientY: 300 })
        env.doc.dispatch('mousemove', { movementX: 190, movementY: 0, clientX: 600, clientY: 300 })
        env.doc.dispatch('pointerup', { pointerType: 'mouse' })

        // 不移动鼠标原地单击一次（期间没有任何 pointermove）
        env.el.dispatch('pointerdown', { pointerType: 'mouse', button: 0, clientX: 600, clientY: 300 })
        env.doc.dispatch('pointerup', { pointerType: 'mouse' })
        pans.length = 0

        // 再次按下拖动，仍应重校准基线而不跳回
        env.el.dispatch('pointerdown', { pointerType: 'mouse', button: 0, clientX: 600, clientY: 300 })
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 401, clientY: 300 })
        assert.equal(pans.length, 0)
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 411, clientY: 300 })
        assert.deepEqual(pans, [{ x: 10, y: 0 }])

        drag.destroy()
    } finally {
        env.cleanup()
    }
})

test('dragscroll drops ghost rebound delta on the first mousemove after re-entering pointer lock', () => {
    const env = setupMockEnv({ pointerLockSupported: true })
    try {
        env.el.requestPointerLockImpl = () => {
            env.doc.pointerLockElement = env.el
            env.doc.dispatch('pointerlockchange')
            return Promise.resolve()
        }

        const pans: Array<{ x: number; y: number }> = []
        const drag = createImageViewerDragScroll({
            el: env.el,
            canPan: () => true,
            onPan: (x: number, y: number) => {
                pans.push({ x, y })
                return { x, y }
            },
            isInteractiveTarget: () => false,
        })

        // 首次锁定拖动：锁定后累计 +200px
        env.el.dispatch('pointerdown', { pointerType: 'mouse', button: 0, clientX: 400, clientY: 300 })
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 410, clientY: 300 })
        env.doc.dispatch('mousemove', { movementX: 200, movementY: 0, clientX: 610, clientY: 300 })
        env.doc.dispatch('pointerup', { pointerType: 'mouse' })
        pans.length = 0

        // 再次拖动并重锁：先同步一次未锁定坐标，再触发进入锁定
        env.el.dispatch('pointerdown', { pointerType: 'mouse', button: 0, clientX: 610, clientY: 300 })
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 400, clientY: 300 })
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 406, clientY: 300 })
        assert.equal(drag.hasPointerLock(), true)

        // 重锁首帧携带 -200px 幽灵反跳，应被滤除
        env.doc.dispatch('mousemove', { movementX: -200, movementY: 0 })
        // 后续正常移动应正常累加
        env.doc.dispatch('mousemove', { movementX: 12, movementY: 0 })
        assert.deepEqual(pans, [
            { x: 6, y: 0 },
            { x: 12, y: 0 },
        ])

        drag.destroy()
    } finally {
        env.cleanup()
    }
})

test('dragscroll does not drop first drag frame when mouse moved while unlocked', () => {
    const env = setupMockEnv({ pointerLockSupported: true })
    try {
        env.el.requestPointerLockImpl = () => {
            env.doc.pointerLockElement = env.el
            env.doc.dispatch('pointerlockchange')
            return Promise.resolve()
        }

        const pans: Array<{ x: number; y: number }> = []
        const drag = createImageViewerDragScroll({
            el: env.el,
            canPan: () => true,
            onPan: (x: number, y: number) => {
                pans.push({ x, y })
                return { x, y }
            },
            isInteractiveTarget: () => false,
        })

        // 首次锁定拖动 +200px 并松开
        env.el.dispatch('pointerdown', { pointerType: 'mouse', button: 0, clientX: 400, clientY: 300 })
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 410, clientY: 300 })
        env.doc.dispatch('mousemove', { movementX: 190, movementY: 0, clientX: 600, clientY: 300 })
        env.doc.dispatch('pointerup', { pointerType: 'mouse' })
        pans.length = 0

        // 未锁定状态下移动过鼠标（坐标已由 Wayland 刷新同步）
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 0, clientX: 420, clientY: 300 })

        // 再次按下拖动：首帧应直接生效不丢帧
        env.el.dispatch('pointerdown', { pointerType: 'mouse', button: 0, clientX: 420, clientY: 300 })
        env.doc.dispatch('pointermove', { pointerType: 'mouse', buttons: 1, clientX: 430, clientY: 300 })
        assert.deepEqual(pans, [{ x: 10, y: 0 }])

        drag.destroy()
    } finally {
        env.cleanup()
    }
})
