import type { Wallpaper, WallpaperAction } from '@icalingua/types/AllConfig'
import { app, BrowserWindow, dialog, ipcMain, nativeImage } from 'electron'
import axios from 'axios'
import { randomUUID } from 'crypto'
import fs from 'fs/promises'
import path from 'path'
import { getConfig, saveConfigFile } from '../utils/configManager'
import { sendThemeToWindows } from '../utils/themes'

const archive = 'https://www.bing.com/HPImageArchive.aspx?format=js&idx=0&n=8&mkt=zh-CN'
const limit = 24 * 1024 * 1024
const folder = () => path.join(app.getPath('userData'), 'wallpapers')
const current = () => getConfig().wallpaper
let pending: AbortController | undefined
let nextCheck = 0

function localDay() {
    const now = new Date()
    return [now.getFullYear(), now.getMonth() + 1, now.getDate()].join('-')
}

function canUpdate() {
    const { uiStyle, theme, wallpaper } = getConfig()
    return (
        uiStyle === 'glass' &&
        ['auto', 'light', 'dark'].includes(theme) &&
        wallpaper.source === 'bing' &&
        !wallpaper.paused &&
        wallpaper.checkedDay !== localDay()
    )
}

async function discard(file?: string) {
    if (file && /^[a-f0-9-]{36}\.jpg$/.test(file)) {
        await fs.unlink(path.join(folder(), file)).catch(() => {})
    }
}

function save(value: Wallpaper) {
    const config = getConfig()
    const previous = config.wallpaper
    config.wallpaper = value
    try {
        saveConfigFile()
    } catch (error) {
        config.wallpaper = previous
        throw error
    }
    sendThemeToWindows('wallpaper:changed', value)
    if (previous.file !== value.file) void discard(previous.file)
}

async function install(bytes: Buffer, value: Wallpaper, signal: AbortSignal) {
    signal.throwIfAborted()
    let image = nativeImage.createFromBuffer(bytes)
    if (image.isEmpty()) throw new Error('图片无法读取，请选择有效的 JPG 或 PNG 图片')
    const { width, height } = image.getSize()
    if (Math.max(width, height) > 3840) {
        image = image.resize(width > height ? { width: 3840 } : { height: 3840 })
    }
    const file = randomUUID() + '.jpg'
    await fs.mkdir(folder(), { recursive: true })
    try {
        await fs.writeFile(path.join(folder(), file), image.toJPEG(94))
        signal.throwIfAborted()
        save({ ...value, file })
    } catch (error) {
        await discard(file)
        throw error
    }
}

async function bing(next: boolean, automatic: boolean, signal: AbortSignal) {
    const options = { signal, timeout: 15000, maxRedirects: 3 }
    const { data } = await axios.get(archive, { ...options, maxContentLength: 256 * 1024 })
    const photos = new Map<string, { title: string; credit: string }>()
    for (const item of Array.isArray(data?.images) ? data.images : []) {
        const id = /^\/th\?id=(OHR\.[\w.-]+)$/.exec(item?.urlbase)?.[1]
        if (id) photos.set(id, { title: String(item.title || 'Bing 每日壁纸'), credit: String(item.copyright || '') })
    }
    const ids = [...photos.keys()]
    if (!ids.length) throw new Error('Bing 暂未返回可用的壁纸')
    const old = current()
    const latestId = ids[0]
    // If Bing has not published the next image yet, keep any manual choice and retry later.
    if (automatic && old.latestId === latestId && old.file) return
    const bingId = next ? ids[(ids.indexOf(old.bingId) + 1) % ids.length] : latestId
    if (next && bingId === old.bingId) throw new Error('暂无其他可用壁纸')
    const { data: bytes } = await axios.get<Buffer>('https://www.bing.com/th?id=' + bingId + '_1920x1080.jpg', {
        ...options,
        responseType: 'arraybuffer',
        maxContentLength: limit,
    })
    if (automatic && !canUpdate()) return
    await install(
        bytes,
        {
            source: 'bing',
            ...photos.get(bingId),
            bingId,
            latestId,
            checkedDay: localDay(),
            paused: next && !!old.paused,
        },
        signal,
    )
}

async function update(action: Exclude<WallpaperAction, 'get'>, parent?: BrowserWindow, automatic = false) {
    pending?.abort()
    const controller = new AbortController()
    pending = controller
    try {
        switch (action) {
            case 'reset':
            case 'coast':
            case 'summit':
            case 'forest':
            case 'lake':
                save({ source: 'builtin', builtin: action === 'reset' ? 'coast' : action })
                break
            case 'custom': {
                if (!parent) throw new Error('无法打开文件选择窗口')
                const result = await dialog.showOpenDialog(parent, {
                    title: '选择壁纸',
                    properties: ['openFile'],
                    filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png'] }],
                })
                if (result.canceled || !result.filePaths.length) return
                controller.signal.throwIfAborted()
                const file = result.filePaths[0]
                if ((await fs.stat(file)).size > limit) throw new Error('请选择不超过 24 MB 的图片')
                await install(
                    await fs.readFile(file),
                    { source: 'custom', title: path.basename(file) },
                    controller.signal,
                )
                break
            }
            case 'pause':
            case 'resume':
                if (current().source !== 'bing') return
                save({ ...current(), paused: action === 'pause' })
                if (action === 'resume' && canUpdate()) await bing(false, true, controller.signal)
                break
            case 'next':
            case 'bing':
                await bing(action === 'next', automatic, controller.signal)
                break
            default:
                throw new Error('未知的壁纸操作')
        }
    } finally {
        if (pending === controller) pending = undefined
    }
}

function checkDaily() {
    if (pending || !canUpdate() || Date.now() < nextCheck) return
    nextCheck = Date.now() + 30 * 60000
    update('bing', undefined, true).catch((error) => {
        if (!axios.isCancel(error)) console.warn('Bing wallpaper update:', error.message)
    })
}

export function registerWallpaper() {
    ipcMain.handle('wallpaper:action', async (event, action: WallpaperAction) => {
        if (action === 'get') checkDaily()
        else await update(action, BrowserWindow.fromWebContents(event.sender))
        return current()
    })
    const timer = setInterval(checkDaily, 15 * 60000)
    timer.unref()
    app.once('will-quit', () => {
        clearInterval(timer)
        pending?.abort()
    })
}
