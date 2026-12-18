;(function (root, factory) {
    const api = factory()
    if (typeof module === 'object' && module.exports) {
        module.exports = api
    }
    if (root) {
        root.createImageViewerDragScroll = api.createImageViewerDragScroll
        root.DRAG_SCROLL_CONSTANTS = api.DRAG_SCROLL_CONSTANTS
    }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    const DRAG_THRESHOLD = 4
    const CLICK_SUPPRESS_MS = 250
    const INERTIA_DAMPING = 0.94
    const INERTIA_STOP_SPEED = 0.18
    const MAX_RELEASE_VELOCITY = 48
    const RECENT_TOUCH_MS = 700
    // 按住鼠标停顿超过该时间再松手时，不再触发惯性滑动，避免“定住后松手突然滑走”
    const RELEASE_VELOCITY_STALE_MS = 80
    const POINTER_LOCK_PENDING_TIMEOUT_MS = 1000

    const INTERACTIVE_SELECTOR = [
        'a',
        'button',
        'input',
        'label',
        'select',
        'summary',
        'textarea',
        '[contenteditable="true"]',
        '[data-dragscroll-ignore]',
        '[role="button"]',
        '[role="link"]',
    ].join(',')

    function defaultIsInteractiveTarget(target) {
        return typeof Element !== 'undefined' && target instanceof Element && target.closest(INTERACTIVE_SELECTOR) !== null
    }

    function isMouseInput(event) {
        return !('pointerType' in event) || event.pointerType === 'mouse'
    }

    function limitVelocity(value) {
        return Math.max(-MAX_RELEASE_VELOCITY, Math.min(MAX_RELEASE_VELOCITY, value))
    }

    function prefersReducedMotion() {
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
        return window.matchMedia('(prefers-reduced-motion: reduce)').matches
    }

    function createSafePointerLock() {
        let pendingElement = null
        let errorListenerBound = false

        function isSupported() {
            return (
                typeof document !== 'undefined' &&
                typeof Element !== 'undefined' &&
                'pointerLockElement' in document &&
                typeof Element.prototype.requestPointerLock === 'function'
            )
        }

        function currentElement() {
            return typeof document !== 'undefined' ? document.pointerLockElement || null : null
        }

        function ensureErrorListener() {
            if (errorListenerBound || typeof document === 'undefined') return
            errorListenerBound = true
            // 在捕获阶段静默消化预期的 pointerlockerror（如 Electron/Wayland 拒绝锁定）
            document.addEventListener(
                'pointerlockerror',
                (event) => {
                    if (pendingElement === null) return
                    pendingElement = null
                    if (typeof event.stopImmediatePropagation === 'function') {
                        event.stopImmediatePropagation()
                    }
                },
                { capture: true },
            )
        }

        function clearPendingElement(el) {
            if (pendingElement === el) {
                pendingElement = null
            }
        }

        function lock(el, onResolved) {
            if (!isSupported()) return
            ensureErrorListener()

            pendingElement = el
            const pendingResetId = setTimeout(() => {
                clearPendingElement(el)
            }, POINTER_LOCK_PENDING_TIMEOUT_MS)

            let lockResult
            try {
                lockResult = el.requestPointerLock()
            } catch {
                clearTimeout(pendingResetId)
                clearPendingElement(el)
                return
            }

            Promise.resolve(lockResult)
                .then(() => {
                    if (typeof onResolved === 'function') onResolved()
                })
                .catch(() => {})
                .finally(() => {
                    clearTimeout(pendingResetId)
                    clearPendingElement(el)
                })
        }

        function unlock() {
            if (typeof document === 'undefined' || typeof document.exitPointerLock !== 'function') return
            try {
                const res = document.exitPointerLock()
                if (res && typeof res.catch === 'function') {
                    res.catch(() => {})
                }
            } catch {}
        }

        return {
            isSupported,
            currentElement,
            lock,
            unlock,
        }
    }

    function createImageViewerDragScroll(options) {
        const el = options.el
        const canPan = options.canPan
        const onPan = options.onPan
        const onDragStateChange = options.onDragStateChange
        const isInteractiveTarget = options.isInteractiveTarget || defaultIsInteractiveTarget

        const pointerLock = createSafePointerLock()

        const state = {
            el,
            dragging: false,
            preventClick: false,
            usesPointerEvents: true,
            hadPointerLock: false,
            totalMovement: 0,
            pendingMovementX: 0,
            pendingMovementY: 0,
            lastClientX: 0,
            lastClientY: 0,
            lastTouchTime: Number.NEGATIVE_INFINITY,
            lastMoveTime: Number.NEGATIVE_INFINITY,
            velocityX: 0,
            velocityY: 0,
            rafId: null,
            clickResetId: null,
            previousCursor: '',
            previousUserSelect: '',
        }

        let active = false
        let destroyed = false

        function stopInertia() {
            if (state.rafId === null) return
            cancelAnimationFrame(state.rafId)
            state.rafId = null
        }

        function clearClickReset() {
            if (state.clickResetId === null) return
            clearTimeout(state.clickResetId)
            state.clickResetId = null
        }

        function applyDraggingStyle() {
            state.previousCursor = state.el.style.cursor
            state.previousUserSelect = document.documentElement.style.userSelect
            state.el.style.cursor = 'grabbing'
            document.documentElement.style.userSelect = 'none'
        }

        function restoreDraggingStyle() {
            state.el.style.cursor = state.previousCursor
            document.documentElement.style.userSelect = state.previousUserSelect
        }

        function notifyDragStateChange(dragging) {
            if (typeof onDragStateChange === 'function') {
                onDragStateChange(dragging)
            }
        }

        function lockPointer() {
            if (!pointerLock.isSupported()) return
            pointerLock.lock(state.el, () => {
                if (!active) {
                    if (pointerLock.currentElement() === state.el) {
                        pointerLock.unlock()
                    }
                    return
                }
                if (pointerLock.currentElement() === state.el) {
                    state.hadPointerLock = true
                }
            })
        }

        function addDocumentListeners() {
            document.addEventListener('pointermove', onDocumentPointerMove, { passive: false })
            document.addEventListener('pointerup', onDocumentPointerUp)
            document.addEventListener('pointercancel', onDocumentPointerCancel)
            document.addEventListener('mousemove', onDocumentMouseMove, { passive: false })
            document.addEventListener('mouseup', onDocumentMouseUp)
            document.addEventListener('pointerlockchange', onPointerLockChange)
            window.addEventListener('blur', onWindowBlur)
        }

        function removeDocumentListeners() {
            document.removeEventListener('pointermove', onDocumentPointerMove)
            document.removeEventListener('pointerup', onDocumentPointerUp)
            document.removeEventListener('pointercancel', onDocumentPointerCancel)
            document.removeEventListener('mousemove', onDocumentMouseMove)
            document.removeEventListener('mouseup', onDocumentMouseUp)
            document.removeEventListener('pointerlockchange', onPointerLockChange)
            window.removeEventListener('blur', onWindowBlur)
        }

        function hasDraggedEnough() {
            return state.totalMovement > DRAG_THRESHOLD
        }

        function moveByPointer(movement) {
            const moved = onPan(movement.x, movement.y) || { x: 0, y: 0 }
            state.totalMovement += Math.abs(movement.x) + Math.abs(movement.y)
            state.velocityX = limitVelocity(state.velocityX * 0.3 + moved.x * 0.7)
            state.velocityY = limitVelocity(state.velocityY * 0.3 + moved.y * 0.7)
            state.lastMoveTime = performance.now()
        }

        function startInertia() {
            if (prefersReducedMotion()) return
            if (performance.now() - state.lastMoveTime > RELEASE_VELOCITY_STALE_MS) return

            const step = () => {
                const moved = onPan(state.velocityX, state.velocityY) || { x: 0, y: 0 }

                // 任一方向撞到边界时立即清空该轴速度，避免沿边界继续空转或反冲
                state.velocityX = moved.x === 0 ? 0 : state.velocityX * INERTIA_DAMPING
                state.velocityY = moved.y === 0 ? 0 : state.velocityY * INERTIA_DAMPING

                if (
                    Math.abs(state.velocityX) < INERTIA_STOP_SPEED &&
                    Math.abs(state.velocityY) < INERTIA_STOP_SPEED
                ) {
                    state.rafId = null
                    return
                }

                state.rafId = requestAnimationFrame(step)
            }

            state.rafId = requestAnimationFrame(step)
        }

        function beginDragging() {
            if (state.dragging) return
            state.dragging = true
            applyDraggingStyle()
            notifyDragStateChange(true)
            lockPointer()
        }

        function moveActiveState(movement, event) {
            if (!state.dragging) {
                state.pendingMovementX += movement.x
                state.pendingMovementY += movement.y
                state.totalMovement += Math.abs(movement.x) + Math.abs(movement.y)
                if (!hasDraggedEnough()) return

                beginDragging()
                event.preventDefault()
                const pendingX = state.pendingMovementX
                const pendingY = state.pendingMovementY
                state.pendingMovementX = 0
                state.pendingMovementY = 0
                moveByPointer({ x: pendingX, y: pendingY })
                return
            }

            event.preventDefault()
            moveByPointer(movement)
        }

        function finishDrag(shouldStartInertia) {
            if (!active) return

            const wasDragging = state.dragging
            active = false
            removeDocumentListeners()
            state.dragging = false
            state.pendingMovementX = 0
            state.pendingMovementY = 0

            if (wasDragging) {
                restoreDraggingStyle()
                notifyDragStateChange(false)
            }

            if (pointerLock.currentElement() === state.el) {
                pointerLock.unlock()
            }
            state.hadPointerLock = false

            if (wasDragging && hasDraggedEnough()) {
                state.preventClick = true
                clearClickReset()
                state.clickResetId = setTimeout(() => {
                    state.preventClick = false
                    state.clickResetId = null
                }, CLICK_SUPPRESS_MS)
            }

            if (wasDragging && shouldStartInertia && hasDraggedEnough()) {
                startInertia()
            }
        }

        function readMouseMovement(event, isPointerLocked) {
            const movement = isPointerLocked
                ? { x: event.movementX || 0, y: event.movementY || 0 }
                : {
                      x: event.clientX - state.lastClientX,
                      y: event.clientY - state.lastClientY,
                  }

            state.lastClientX = event.clientX
            state.lastClientY = event.clientY
            return movement
        }

        function readPointerMovement(event) {
            const movement = {
                x: event.clientX - state.lastClientX,
                y: event.clientY - state.lastClientY,
            }

            state.lastClientX = event.clientX
            state.lastClientY = event.clientY
            return movement
        }

        function onDocumentPointerMove(event) {
            if (!active) return
            if (pointerLock.currentElement() === state.el) return

            if (event.pointerType !== 'mouse' || event.buttons === 0) {
                finishDrag(true)
                return
            }

            moveActiveState(readPointerMovement(event), event)
        }

        function onDocumentMouseMove(event) {
            if (!active) return
            const isPointerLocked = pointerLock.currentElement() === state.el

            // 未进入 pointer lock 时由 pointermove 接管（支持 pointer 事件的平台），避免双倍位移
            if (state.usesPointerEvents && !isPointerLocked) return

            if (!state.usesPointerEvents && event.buttons === 0) {
                finishDrag(true)
                return
            }

            moveActiveState(readMouseMovement(event, isPointerLocked), event)
        }

        function onDocumentMouseUp() {
            finishDrag(true)
        }

        function onDocumentPointerUp(event) {
            if (event.pointerType !== 'mouse') return
            finishDrag(true)
        }

        function onDocumentPointerCancel(event) {
            if (event.pointerType !== 'mouse') return
            finishDrag(false)
        }

        function onPointerLockChange() {
            if (!active) return
            const current = pointerLock.currentElement()
            if (current === state.el) {
                state.hadPointerLock = true
                return
            }
            if (state.hadPointerLock) {
                finishDrag(true)
            }
        }

        function onWindowBlur() {
            finishDrag(false)
        }

        function isRecentTouch() {
            return performance.now() - state.lastTouchTime < RECENT_TOUCH_MS
        }

        function startPress(event, usesPointerEvents) {
            if (
                destroyed ||
                !isMouseInput(event) ||
                (!usesPointerEvents && isRecentTouch()) ||
                event.button !== 0 ||
                isInteractiveTarget(event.target) ||
                !canPan()
            ) {
                return
            }

            stopInertia()
            clearClickReset()

            if (active) {
                finishDrag(false)
            }

            state.preventClick = false
            state.dragging = false
            state.usesPointerEvents = usesPointerEvents
            state.hadPointerLock = pointerLock.currentElement() === state.el
            state.totalMovement = 0
            state.pendingMovementX = 0
            state.pendingMovementY = 0
            state.lastClientX = event.clientX
            state.lastClientY = event.clientY
            state.lastMoveTime = Number.NEGATIVE_INFINITY
            state.velocityX = 0
            state.velocityY = 0

            active = true
            addDocumentListeners()
        }

        function onPointerDown(event) {
            startPress(event, true)
        }

        function onMouseDown(event) {
            if (active) return
            startPress(event, false)
        }

        function onTouchStart() {
            state.lastTouchTime = performance.now()
        }

        function onClickCapture(event) {
            if (!state.preventClick) return
            state.preventClick = false
            clearClickReset()
            event.preventDefault()
            event.stopImmediatePropagation()
        }

        el.addEventListener('pointerdown', onPointerDown)
        el.addEventListener('mousedown', onMouseDown)
        el.addEventListener('touchstart', onTouchStart, { passive: true })
        el.addEventListener('click', onClickCapture, true)

        return {
            stopInertia,
            cancelDrag() {
                finishDrag(false)
            },
            isDragging() {
                return state.dragging
            },
            hasPointerLock() {
                return pointerLock.currentElement() === state.el
            },
            shouldSuppressClick() {
                return state.preventClick
            },
            destroy() {
                if (destroyed) return
                destroyed = true
                finishDrag(false)
                stopInertia()
                clearClickReset()
                el.removeEventListener('pointerdown', onPointerDown)
                el.removeEventListener('mousedown', onMouseDown)
                el.removeEventListener('touchstart', onTouchStart)
                el.removeEventListener('click', onClickCapture, true)
            },
        }
    }

    return {
        createImageViewerDragScroll,
        DRAG_SCROLL_CONSTANTS: {
            DRAG_THRESHOLD,
            CLICK_SUPPRESS_MS,
            INERTIA_DAMPING,
            INERTIA_STOP_SPEED,
            MAX_RELEASE_VELOCITY,
            RECENT_TOUCH_MS,
            RELEASE_VELOCITY_STALE_MS,
        },
    }
})
