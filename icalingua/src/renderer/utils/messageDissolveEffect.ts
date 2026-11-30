export interface DissolveAnimationOptions {
    containerEl: HTMLElement | null | undefined
    messageIds: Array<string | number>
    onStarted?: () => void
    onFinished?: () => void
}

const LONGEVITY = 1.5
const TIME_SCALE = 1.15
const UV_OFFSET = 0.6
const INITIAL_SPEED_BASE = 260
const HORIZONTAL_DRIFT_ACCEL = 19
const VERTICAL_UP_ACCEL = -65
const EFFECT_FRACTION_DURATION = 0.35
const PARTICLE_ACTIVATION_LEAD = 0.1
const PARTICLE_ACTIVATION_WINDOW = 0.2
const LIFE_MIN = 0.7
const LIFE_MAX = 1.5
const LIFE_SCALE = 1.15
const LIFE_DECAY_RATE = 1.2
const ALPHA_FADE_THRESHOLD = 0.55
const DEAD_EXTRA_TIME = 0.9

interface ParticleBatch {
    count: number
    sizePx: number
    uvX: Float32Array
    posX: Float32Array
    posY: Float32Array
    velX: Float32Array
    velY: Float32Array
    life: Float32Array
    rgb: Uint8ClampedArray
    simTime: number
}

const hashRand = (x: number, y: number, seed: number): number => {
    const dot = x * 12.9898 + y * (4.1414 - seed * 0.42)
    const raw = Math.sin(dot) * 43758.5453
    return raw - Math.floor(raw)
}

const drawRoundedRectPath = (
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    radii: number[],
) => {
    const [tl, tr, br, bl] = radii
    ctx.beginPath()
    ctx.moveTo(x + tl, y)
    ctx.lineTo(x + w - tr, y)
    if (tr > 0) ctx.quadraticCurveTo(x + w, y, x + w, y + tr)
    else ctx.lineTo(x + w, y)
    ctx.lineTo(x + w, y + h - br)
    if (br > 0) ctx.quadraticCurveTo(x + w, y + h, x + w - br, y + h)
    else ctx.lineTo(x + w, y + h)
    ctx.lineTo(x + bl, y + h)
    if (bl > 0) ctx.quadraticCurveTo(x, y + h, x, y + h - bl)
    else ctx.lineTo(x, y + h)
    ctx.lineTo(x, y + tl)
    if (tl > 0) ctx.quadraticCurveTo(x, y, x + tl, y)
    else ctx.lineTo(x, y)
    ctx.closePath()
}

const parseRadii = (style: CSSStyleDeclaration, w: number, h: number): number[] => {
    const maxR = Math.min(w, h) / 2
    return [
        style.borderTopLeftRadius,
        style.borderTopRightRadius,
        style.borderBottomRightRadius,
        style.borderBottomLeftRadius,
    ].map((value) => {
        const parsed = parseFloat(value)
        return Number.isFinite(parsed) ? Math.min(Math.max(parsed, 0), maxR) : 0
    })
}

const paintElementToCanvas = (ctx: CanvasRenderingContext2D, el: HTMLElement, rootLeft: number, rootTop: number) => {
    const style = window.getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) return

    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return

    const x = rect.left - rootLeft
    const y = rect.top - rootTop
    const w = rect.width
    const h = rect.height
    const radii = parseRadii(style, w, h)

    const bg = style.backgroundColor
    const hasBg = bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)'
    const borderW = parseFloat(style.borderTopWidth) || 0
    const borderColor = style.borderTopColor

    if (hasBg || borderW > 0) {
        ctx.save()
        drawRoundedRectPath(ctx, x, y, w, h, radii)
        if (hasBg) {
            ctx.fillStyle = bg
            ctx.fill()
        }
        if (borderW > 0 && borderColor && borderColor !== 'transparent' && borderColor !== 'rgba(0, 0, 0, 0)') {
            ctx.lineWidth = borderW
            ctx.strokeStyle = borderColor
            ctx.stroke()
        }
        ctx.restore()
    }

    if (el instanceof HTMLImageElement && el.complete && el.naturalWidth > 0) {
        ctx.save()
        drawRoundedRectPath(ctx, x, y, w, h, radii)
        ctx.clip()
        try {
            ctx.drawImage(el, x, y, w, h)
        } catch {
            ctx.fillStyle = 'rgba(128, 128, 128, 0.35)'
            ctx.fillRect(x, y, w, h)
        }
        ctx.restore()
        return
    }

    if (el instanceof HTMLCanvasElement && el.width > 0 && el.height > 0) {
        ctx.save()
        drawRoundedRectPath(ctx, x, y, w, h, radii)
        ctx.clip()
        try {
            ctx.drawImage(el, x, y, w, h)
        } catch {}
        ctx.restore()
        return
    }

    if (el instanceof SVGElement) {
        ctx.save()
        ctx.fillStyle = style.fill && style.fill !== 'none' ? style.fill : style.color || '#888'
        ctx.beginPath()
        ctx.arc(x + w / 2, y + h / 2, Math.max(2, Math.min(w, h) * 0.4), 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
        return
    }

    const overflowClip = style.overflow === 'hidden' || style.overflowX === 'hidden' || style.overflowY === 'hidden'
    if (overflowClip) {
        ctx.save()
        drawRoundedRectPath(ctx, x, y, w, h, radii)
        ctx.clip()
    }

    for (const child of Array.from(el.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE) {
            const raw = child.textContent || ''
            if (!raw.trim()) continue
            const range = document.createRange()
            range.selectNodeContents(child)
            const textRects = range.getClientRects()
            if (!textRects.length) continue
            const fontSize = parseFloat(style.fontSize) || 14
            ctx.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
            ctx.fillStyle = style.color || '#222222'
            ctx.textBaseline = 'middle'
            const approxCharWidth = Math.max(fontSize * 0.55, 4)
            for (let i = 0; i < textRects.length; i++) {
                const tr = textRects[i]
                if (tr.width <= 0 || tr.height <= 0) continue
                const lx = tr.left - rootLeft
                const ly = tr.top - rootTop + tr.height / 2
                if (i === 0 && textRects.length === 1) {
                    ctx.fillText(raw.trim(), lx, ly, tr.width + 2)
                } else {
                    const charsPerLine = Math.max(1, Math.round(tr.width / approxCharWidth))
                    const sliceStart = Math.min(raw.length, i * charsPerLine)
                    const sliceEnd =
                        i === textRects.length - 1 ? raw.length : Math.min(raw.length, sliceStart + charsPerLine)
                    const segment = raw.slice(sliceStart, sliceEnd).trim()
                    if (segment) ctx.fillText(segment, lx, ly, tr.width + 4)
                }
            }
        } else if (child.nodeType === Node.ELEMENT_NODE) {
            paintElementToCanvas(ctx, child as HTMLElement, rootLeft, rootTop)
        }
    }

    if (overflowClip) {
        ctx.restore()
    }
}

const createBatchFromElement = (
    el: HTMLElement,
    viewportRect: DOMRect,
    maxParticles: number,
    seed: number,
): ParticleBatch | null => {
    const rect = el.getBoundingClientRect()
    if (rect.width <= 1 || rect.height <= 1) return null
    if (rect.bottom < viewportRect.top || rect.top > viewportRect.bottom) return null

    const w = Math.max(1, Math.ceil(rect.width))
    const h = Math.max(1, Math.ceil(rect.height))
    const offscreen = document.createElement('canvas')
    offscreen.width = w
    offscreen.height = h
    const ctx = offscreen.getContext('2d', { willReadFrequently: true })
    if (!ctx) return null

    paintElementToCanvas(ctx, el, rect.left, rect.top)
    const imageData = ctx.getImageData(0, 0, w, h).data

    let contentMinX = w
    let contentMaxX = -1
    let opaqueCount = 0
    for (let y = 0; y < h; y++) {
        const rowOffset = y * w * 4
        for (let x = 0; x < w; x++) {
            if (imageData[rowOffset + x * 4 + 3] >= 12) {
                if (x < contentMinX) contentMinX = x
                if (x > contentMaxX) contentMaxX = x
                opaqueCount++
            }
        }
    }
    if (opaqueCount === 0 || contentMaxX < contentMinX) return null

    const step = Math.max(1, Math.ceil(Math.sqrt(opaqueCount / maxParticles)))
    const estimated = Math.ceil(opaqueCount / (step * step)) + 4
    const uvX = new Float32Array(estimated)
    const posX = new Float32Array(estimated)
    const posY = new Float32Array(estimated)
    const velX = new Float32Array(estimated)
    const velY = new Float32Array(estimated)
    const life = new Float32Array(estimated)
    const rgb = new Uint8ClampedArray(estimated * 3)

    const originX = rect.left - viewportRect.left
    const originY = rect.top - viewportRect.top
    const spanX = Math.max(1, contentMaxX - contentMinX)
    const spanY = Math.max(1, h - 1)

    let count = 0
    for (let y = 0; y < h && count < estimated; y += step) {
        const rowOffset = y * w * 4
        for (let x = 0; x < w && count < estimated; x += step) {
            const idx = rowOffset + x * 4
            if (imageData[idx + 3] < 12) continue

            const u = (x - contentMinX) / spanX
            const v = y / spanY
            const direction = hashRand(3 * u, 3 * v, seed) * (Math.PI * 2)
            const speed = (0.1 + hashRand(5 * u, 5 * v, seed) * 0.1) * INITIAL_SPEED_BASE
            const particleLife = (LIFE_MIN + hashRand(u, v, seed) * (LIFE_MAX - LIFE_MIN)) / LIFE_SCALE

            uvX[count] = u
            posX[count] = originX + x
            posY[count] = originY + y
            velX[count] = Math.cos(direction) * speed
            velY[count] = Math.sin(direction) * speed
            life[count] = particleLife
            rgb[count * 3] = imageData[idx]
            rgb[count * 3 + 1] = imageData[idx + 1]
            rgb[count * 3 + 2] = imageData[idx + 2]
            count++
        }
    }

    if (count === 0) return null
    return {
        count,
        sizePx: Math.max(1.8, step + 0.8),
        uvX,
        posX,
        posY,
        velX,
        velY,
        life,
        rgb,
        simTime: 0,
    }
}

export function playMessageDissolve({ containerEl, messageIds, onStarted, onFinished }: DissolveAnimationOptions) {
    if (!containerEl || !messageIds.length) {
        onStarted?.()
        onFinished?.()
        return
    }

    const viewportRect = containerEl.getBoundingClientRect()
    if (viewportRect.width <= 0 || viewportRect.height <= 0) {
        onStarted?.()
        onFinished?.()
        return
    }

    const perMessageLimit = Math.max(1200, Math.floor(9000 / Math.max(1, messageIds.length)))
    const batches: ParticleBatch[] = []
    for (const rawId of messageIds) {
        const idStr = String(rawId)
        const target = document.getElementById(idStr)
        if (!target) continue
        const captureRoot =
            (target.querySelector('.vac-message-card') as HTMLElement | null) ||
            (target.classList.contains('vac-card-system') ? target : target)
        const batch = createBatchFromElement(captureRoot, viewportRect, perMessageLimit, Math.random() * 2)
        if (batch) batches.push(batch)
    }

    if (!batches.length) {
        onStarted?.()
        onFinished?.()
        return
    }

    const hostParent = containerEl.parentElement || containerEl
    const hostStyle = window.getComputedStyle(hostParent)
    if (hostStyle.position === 'static') {
        hostParent.style.position = 'relative'
    }
    const parentRect = hostParent.getBoundingClientRect()

    const canvas = document.createElement('canvas')
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    canvas.width = Math.max(1, Math.round(viewportRect.width * dpr))
    canvas.height = Math.max(1, Math.round(viewportRect.height * dpr))
    canvas.style.position = 'absolute'
    canvas.style.left = `${viewportRect.left - parentRect.left}px`
    canvas.style.top = `${viewportRect.top - parentRect.top}px`
    canvas.style.width = `${viewportRect.width}px`
    canvas.style.height = `${viewportRect.height}px`
    canvas.style.pointerEvents = 'none'
    canvas.style.zIndex = '60'
    hostParent.appendChild(canvas)

    const ctx = canvas.getContext('2d')
    if (!ctx) {
        canvas.remove()
        onStarted?.()
        onFinished?.()
        return
    }

    let startedNotified = false
    let lastTs = performance.now()

    const drawBatch = (batch: ParticleBatch, dtSec: number) => {
        const scaledDt = dtSec * TIME_SCALE
        batch.simTime += scaledDt
        const effectFraction = Math.max(0, Math.min(EFFECT_FRACTION_DURATION, batch.simTime)) / EFFECT_FRACTION_DURATION
        const half = batch.sizePx * 0.5

        for (let i = 0; i < batch.count; i++) {
            const curLife = batch.life[i]
            if (curLife <= 0) continue

            const activation =
                Math.max(
                    0,
                    Math.min(
                        PARTICLE_ACTIVATION_WINDOW,
                        PARTICLE_ACTIVATION_LEAD + batch.simTime - batch.uvX[i] * UV_OFFSET,
                    ),
                ) / PARTICLE_ACTIVATION_WINDOW

            if (scaledDt > 0 && activation > 0) {
                batch.posX[i] += batch.velX[i] * scaledDt * activation
                batch.posY[i] += batch.velY[i] * scaledDt * activation
                const vx = batch.velX[i]
                batch.velX[i] +=
                    HORIZONTAL_DRIFT_ACCEL * (vx > 0 ? 1 : -1) * (1 - effectFraction) * scaledDt * activation
                batch.velY[i] += VERTICAL_UP_ACCEL * scaledDt * activation
                batch.life[i] = Math.max(0, curLife - LIFE_DECAY_RATE * scaledDt * activation)
            }

            const nextLife = batch.life[i]
            if (nextLife <= 0) continue
            const alpha = Math.max(0, Math.min(1, nextLife / ALPHA_FADE_THRESHOLD))
            const baseIdx = i * 3
            ctx.fillStyle = `rgba(${batch.rgb[baseIdx]},${batch.rgb[baseIdx + 1]},${batch.rgb[baseIdx + 2]},${alpha.toFixed(3)})`
            ctx.fillRect(batch.posX[i] - half, batch.posY[i] - half, batch.sizePx, batch.sizePx)
        }
    }

    const tick = (now: number) => {
        const dtSec = startedNotified ? Math.min(0.05, Math.max(0, (now - lastTs) / 1000)) : 0
        lastTs = now

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
        ctx.clearRect(0, 0, viewportRect.width, viewportRect.height)

        let anyAlive = false
        for (const batch of batches) {
            if (batch.simTime <= LONGEVITY + DEAD_EXTRA_TIME) {
                drawBatch(batch, dtSec)
                if (batch.simTime <= LONGEVITY + DEAD_EXTRA_TIME) {
                    anyAlive = true
                }
            }
        }

        if (!startedNotified) {
            startedNotified = true
            onStarted?.()
        }

        if (anyAlive) {
            requestAnimationFrame(tick)
        } else {
            canvas.remove()
            onFinished?.()
        }
    }

    requestAnimationFrame(tick)
}
