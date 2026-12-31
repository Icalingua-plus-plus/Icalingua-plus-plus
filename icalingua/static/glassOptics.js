// Shared by the Vue renderer and the standalone file:// image viewer.
;(function () {
    let nextId = 0
    // R/G encode the sampling offset of the wallpaper, never the text or controls.
    function lensMap(width, height, radius) {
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

    function attachGlassOptics(el, radius) {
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

        let timer
        const observer = new ResizeObserver(() => {
            clearTimeout(timer)
            timer = setTimeout(update, 90)
        })
        observer.observe(el)
        return () => {
            clearTimeout(timer)
            observer.disconnect()
            el.style.removeProperty('--glass-optics')
            svg.remove()
        }
    }
    if (typeof module !== 'undefined' && module.exports) module.exports = { attachGlassOptics, lensMap }
    else window.attachGlassOptics = attachGlassOptics
})()
