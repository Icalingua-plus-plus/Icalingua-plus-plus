import { whileGlassActive } from './chatSurface'
import type { DirectiveOptions } from 'vue'
import { createRendererLifecycleScope } from './rendererLifecycleScope'
import { attachGlassOptics } from '../../../static/glassOptics'
export { lensMap } from '../../../static/glassOptics'

export function glassLightPosition(rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>, x: number, y: number) {
    if (!rect.width || !rect.height) return null
    return {
        x: ((x - rect.left) / rect.width) * 100,
        y: ((y - rect.top) / rect.height) * 100,
    }
}

// Match the radial gradient in liquid-bar. Keep the center outside the card so
// the visible part of the gradient fades continuously across its edge.
export function glassLightOverlaps(point: { x: number; y: number }, width: number, height: number) {
    const dx = (Math.max(0, -point.x, point.x - 100) * width) / 100
    const dy = (Math.max(0, -point.y, point.y - 100) * height) / 100
    return (dx / 78) ** 2 + (dy / 46) ** 2 < 1
}

const lenses = new Set<HTMLElement>()
let stopTracking: () => void

function clearLight(el: HTMLElement) {
    if (!el.style.getPropertyValue('--glass-light-x')) return
    el.style.removeProperty('--glass-light-x')
    el.style.removeProperty('--glass-light-y')
}

function trackPointer() {
    const scope = createRendererLifecycleScope()
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    let frame: number | null = null
    let x = 0
    let y = 0
    const clear = () => {
        if (frame !== null) scope.cancelAnimationFrame(frame)
        frame = null
        lenses.forEach(clearLight)
    }
    const paint = () => {
        frame = null
        // Read all bounds before changing styles. offsetWidth/Height use the gradient's local CSS pixels.
        const lights = Array.from(lenses, (el) => {
            const point = glassLightPosition(el.getBoundingClientRect(), x, y)
            return { el, point: point && glassLightOverlaps(point, el.offsetWidth, el.offsetHeight) ? point : null }
        })
        for (const { el, point } of lights) {
            if (!point) {
                clearLight(el)
                continue
            }
            el.style.setProperty('--glass-light-x', point.x + '%')
            el.style.setProperty('--glass-light-y', point.y + '%')
        }
    }
    scope.onEvent(
        window,
        'pointermove',
        (event: PointerEvent) => {
            if (motion.matches || event.pointerType !== 'mouse') return
            x = event.clientX
            y = event.clientY
            if (frame === null) frame = scope.animationFrame(paint)
        },
        { capture: true, passive: true },
    )
    scope.onEvent(document.documentElement, 'pointerleave', clear)
    scope.onEvent(window, 'blur', clear)
    scope.onEvent(motion, 'change', clear)
    return scope.dispose
}

const cleanups = new WeakMap<HTMLElement, () => void>()

function attachLens(el: HTMLElement, radius: number) {
    const scope = createRendererLifecycleScope()
    scope.addCleanup(attachGlassOptics(el, radius))
    lenses.add(el)
    if (lenses.size === 1) stopTracking = trackPointer()
    scope.addCleanup(() => {
        clearLight(el)
        lenses.delete(el)
        if (!lenses.size) stopTracking()
    })

    return scope.dispose
}

export const glassLens: DirectiveOptions = {
    inserted(el, binding) {
        cleanups.set(
            el,
            whileGlassActive(() => attachLens(el, binding.value)),
        )
    },
    unbind(el) {
        cleanups.get(el)?.()
        cleanups.delete(el)
    },
}
