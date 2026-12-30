// The scroll view extends under the floating composer. Reserve its full height only
// at the end of the content, including reply previews, attachments and extra lines.
export function observeGlassFooter(room: HTMLElement, scroll: HTMLElement, footer: HTMLElement) {
    let height = 0
    const measure = () => {
        const next = footer.offsetHeight
        if (next === height || !room.clientHeight) return
        // The flex layout already took the height delta out of the scroll viewport.
        // Compare against the old visible area before adjusting the overlap.
        const previousViewport = scroll.clientHeight + next - height
        const atBottom = scroll.clientHeight > 0 && scroll.scrollHeight - previousViewport - scroll.scrollTop <= 2
        height = next
        room.style.setProperty('--glass-footer-height', next + 'px')
        if (atBottom) scroll.scrollTop = scroll.scrollHeight
    }

    const observer = new ResizeObserver(measure)
    observer.observe(footer, { box: 'border-box' })
    measure()
    return () => {
        observer.disconnect()
        room.style.removeProperty('--glass-footer-height')
    }
}
