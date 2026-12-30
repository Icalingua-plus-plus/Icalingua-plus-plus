import { whileGlassActive } from './chatSurface'
import type { DirectiveOptions } from 'vue'
import { createRendererLifecycleScope } from './rendererLifecycleScope'

// R/G encode the sampling offset of the wallpaper, never the text or controls.
export function lensMap(width: number, height: number, radius: number) {
    const scale = Math.min(0.75, 1200 / width, 320 / height)
    const w = Math.max(1, Math.round(width * scale))
    const h = Math.max(1, Math.round(height * scale))
    const pixels = new Uint8ClampedArray(w * h * 4)
    const r = Math.min(radius, height / 2, width / 2)
    const bevel = Math.min(10, r)
    for (let y = 0; y < h; y++) {
        const py = ((y + 0.5) / h - 0.5) * height
        const dy = Math.max(0, Math.abs(py) - height / 2 + r)
        for (let x = 0; x < w; x++) {
            const px = ((x + 0.5) / w - 0.5) * width
            const dx = Math.max(0, Math.abs(px) - width / 2 + r)
            const distance = Math.sqrt(dx * dx + dy * dy)
            // Follow the normal of the rounded rectangle. Only the curved rim bends light.
            const slope = Math.min(1, Math.max(0, 1 - (r - distance) / bevel))
            const amount = distance ? (126 * slope * slope) / distance : 0
            const i = (y * w + x) * 4
            pixels[i] = 128 - Math.sign(px) * dx * amount
            pixels[i + 1] = 128 - Math.sign(py) * dy * amount
            pixels[i + 3] = 255
        }
    }
    return { pixels, w, h }
}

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

let nextId = 0
const cleanups = new WeakMap<HTMLElement, () => void>()

function attachLens(el: HTMLElement, radius: number) {
    const scope = createRendererLifecycleScope()
    const ns = 'http://www.w3.org/2000/svg'
    const svg = document.createElementNS(ns, 'svg')
    svg.setAttribute('aria-hidden', 'true')
    svg.style.cssText = 'position:absolute;width:0;height:0;pointer-events:none'
    const filter = document.createElementNS(ns, 'filter')
    filter.id = 'chat-lens-' + ++nextId
    filter.setAttribute('color-interpolation-filters', 'sRGB')
    const image = document.createElementNS(ns, 'feImage')
    image.setAttribute('preserveAspectRatio', 'none')
    image.setAttribute('result', 'offsets')
    image.setAttribute('x', '0')
    image.setAttribute('y', '0')
    const displacement = document.createElementNS(ns, 'feDisplacementMap')
    displacement.setAttribute('in', 'SourceGraphic')
    displacement.setAttribute('in2', 'offsets')
    displacement.setAttribute('scale', '28')
    displacement.setAttribute('xChannelSelector', 'R')
    displacement.setAttribute('yChannelSelector', 'G')
    filter.append(image, displacement)
    svg.append(filter)
    document.body.append(svg)

    lenses.add(el)
    if (lenses.size === 1) stopTracking = trackPointer()
    scope.addCleanup(() => {
        clearLight(el)
        lenses.delete(el)
        if (!lenses.size) stopTracking()
    })

    function update() {
        const { offsetWidth: width, offsetHeight: height } = el
        if (!width || !height) return
        const canvas = document.createElement('canvas')
        const ctx = canvas.getContext('2d')
        if (!ctx) return
        const { pixels, w, h } = lensMap(width, height, radius)
        canvas.width = w
        canvas.height = h
        ctx.putImageData(new ImageData(pixels, w, h), 0, 0)
        image.setAttribute('width', String(width))
        image.setAttribute('height', String(height))
        image.setAttribute('href', canvas.toDataURL())
        el.style.setProperty('--glass-optics', 'url("#' + filter.id + '")')
    }

    // A drag may produce dozens of intermediate widths. Rebuild only after it settles.
    let timer: ReturnType<typeof setTimeout> | null = null
    const observer = new ResizeObserver(() => {
        if (timer !== null) scope.cancelTimeout(timer)
        timer = scope.timeout(() => {
            timer = null
            update()
        }, 90)
    })
    observer.observe(el)
    scope.addCleanup(() => observer.disconnect())
    scope.addCleanup(() => {
        el.style.removeProperty('--glass-optics')
        svg.remove()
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
