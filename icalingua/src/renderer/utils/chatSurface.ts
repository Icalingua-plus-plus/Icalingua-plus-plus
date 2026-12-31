import { ref, watch } from 'vue'

export const glassEnabled = ref(false)

// Release observers, filters and listeners as soon as the user switches back to CLASSIC.
export function whileGlassActive(attach: () => () => void) {
    let dispose: (() => void) | undefined
    const stop = watch(
        glassEnabled,
        (enabled) => {
            dispose?.()
            dispose = enabled ? attach() : undefined
        },
        { immediate: true, flush: 'post' },
    )
    return () => {
        stop()
        dispose?.()
        dispose = undefined
    }
}
