;(function () {
    const bar = document.getElementById('BAR')
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)')
    const transparency = window.matchMedia('(prefers-reduced-transparency: reduce)')
    let detach = null
    let frame = null

    // Use the existing inline SVGs as masks so both palettes share the same icons.
    for (const icon of document.querySelectorAll('#BAR .btn, #RATIO .icon')) {
        icon.style.setProperty('--viewer-icon', icon.style.backgroundImage)
    }

    function clear() {
        if (frame !== null) cancelAnimationFrame(frame)
        frame = null
        bar.style.removeProperty('--glass-light-x')
        bar.style.removeProperty('--glass-light-y')
    }

    function move(event) {
        if (motion.matches || event.pointerType !== 'mouse') return
        if (frame !== null) cancelAnimationFrame(frame)
        frame = requestAnimationFrame(() => {
            frame = null
            const rect = bar.getBoundingClientRect()
            const x = event.clientX - rect.left
            const y = event.clientY - rect.top
            if (x < -78 || y < -46 || x > rect.width + 78 || y > rect.height + 46) {
                if (bar.style.getPropertyValue('--glass-light-x')) clear()
                return
            }
            bar.style.setProperty('--glass-light-x', x + 'px')
            bar.style.setProperty('--glass-light-y', y + 'px')
        })
    }

    function sync() {
        const enabled = document.documentElement.hasAttribute('data-chat-glass') && !transparency.matches
        if (enabled && !detach) {
            const cleanups = [
                window.attachGlassOptics(bar, 28),
                window.attachGlassOptics(document.getElementById('RATIO'), 22),
                window.attachGlassOptics(document.getElementById('TIP'), 22),
            ]
            detach = () => cleanups.forEach((cleanup) => cleanup())
            window.addEventListener('pointermove', move, { passive: true })
            window.addEventListener('blur', clear)
            document.documentElement.addEventListener('pointerleave', clear)
        } else if (!enabled && detach) {
            window.removeEventListener('pointermove', move)
            window.removeEventListener('blur', clear)
            document.documentElement.removeEventListener('pointerleave', clear)
            clear()
            detach()
            detach = null
        }
    }

    window.addEventListener('viewer-theme-change', sync)
    transparency.addEventListener('change', sync)
    motion.addEventListener('change', clear)
    sync()
})()
