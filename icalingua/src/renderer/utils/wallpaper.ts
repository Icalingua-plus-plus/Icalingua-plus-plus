import type { BuiltinWallpaper, Wallpaper } from '@icalingua/types/AllConfig'
import { shallowRef } from 'vue'
import fs from 'fs'
import path from 'path'
import { whileGlassActive } from './chatSurface'
import ipc from './ipc'
import { createRendererLifecycleScope } from './rendererLifecycleScope'

export const builtinWallpapers: Record<BuiltinWallpaper, string> = {
    coast: '碧海岬湾',
    summit: '日照雪峰',
    forest: '雾隐松林',
    lake: '月下静湖',
}

export const wallpaper = shallowRef<Wallpaper>({ source: 'builtin' })

// Use a local blob URL so renderer windows never fetch Bing or interpolate a user path into CSS.
export function watchWallpaper(storePath: string) {
    return whileGlassActive(() => {
        const scope = createRendererLifecycleScope()
        const root = document.documentElement
        let active = ''
        let blob = ''
        let generation = 0
        let fade: Animation | undefined

        async function apply(value: Wallpaper, initial = false) {
            const request = ++generation
            const builtin = Object.hasOwn(builtinWallpapers, value.builtin) ? value.builtin : 'coast'
            const local = value.source !== 'builtin'
            const key = local ? value.file : builtin
            wallpaper.value = local ? value : { source: 'builtin', builtin, title: builtinWallpapers[builtin] }
            if (!key || active === key) return

            let nextBlob = ''
            try {
                let image: string
                if (local) {
                    if (!/^[a-f0-9-]{36}\.jpg$/.test(key)) return
                    const bytes = await fs.promises.readFile(path.join(storePath, 'wallpapers', key))
                    if (generation !== request) return
                    nextBlob = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }))
                    image = 'url("' + nextBlob + '")'
                } else {
                    image = getComputedStyle(root)
                        .getPropertyValue('--wallpaper-' + builtin)
                        .trim()
                }

                const loader = new Image()
                loader.src = nextBlob || image.replace(/^url\(["']?|["']?\)$/g, '')
                await loader.decode()
                // Let the current blend finish, then show only the newest pending choice.
                if (fade) await fade.finished
                if (request !== generation) return

                const host = document.querySelector<HTMLElement>('.glass-chat, #app.window-surface')
                const animate =
                    !initial &&
                    host &&
                    !document.hidden &&
                    !window.matchMedia('(prefers-reduced-motion: reduce), (prefers-reduced-transparency: reduce)')
                        .matches
                const previous = blob
                if (animate) {
                    host.style.setProperty('--previous-wallpaper', getComputedStyle(host).backgroundImage)
                    host.setAttribute('data-wallpaper-fading', '')
                }
                root.style.setProperty('--glass-wallpaper-image', image)
                active = key
                blob = nextBlob
                nextBlob = ''
                try {
                    if (animate) {
                        fade = host.animate([{ opacity: 1 }, { opacity: 0 }], {
                            pseudoElement: '::after',
                            duration: 420,
                            easing: 'ease-in-out',
                            fill: 'forwards',
                        })
                        await fade.finished
                    }
                } finally {
                    fade?.cancel()
                    fade = undefined
                    host?.removeAttribute('data-wallpaper-fading')
                    host?.style.removeProperty('--previous-wallpaper')
                    if (previous) URL.revokeObjectURL(previous)
                }
            } catch (error) {
                if (request === generation) console.warn('Wallpaper:', error.message)
            } finally {
                if (nextBlob) URL.revokeObjectURL(nextBlob)
            }
        }

        scope.onIpc('wallpaper:changed', (_, value: Wallpaper) => apply(value))
        ipc.wallpaper('get')
            .then((value) => {
                if (!generation) void apply(value, true)
            })
            .catch((error) => console.warn('Wallpaper:', error.message))
        return () => {
            generation++
            scope.dispose()
            fade?.cancel()
            root.style.removeProperty('--glass-wallpaper-image')
            if (blob) URL.revokeObjectURL(blob)
        }
    })
}
