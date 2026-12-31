import * as windowMgr from './windowManager'
import * as menuMgr from '../ipc/menuManager'
import { BrowserWindow, ipcMain, nativeTheme } from 'electron'
import getWinUrl from '../../utils/getWinUrl'
import * as configMgr from './configManager'

var themeList = ['light', 'dark']
var themeData: any = {}

// Static image viewers do not load the Vue theme service. Only send their appearance.
const imageViewers = new Set<BrowserWindow>()

function syncViewerTheme(win: BrowserWindow) {
    if (win.isDestroyed()) return
    win.webContents.send(
        'imageViewer:theme',
        themeData['--chat-surface'] === 'glass',
        themeData['--chat-color-scheme'] === 'dark',
    )
}

export function registerImageViewerTheme(win: BrowserWindow) {
    imageViewers.add(win)
    win.webContents.on('did-finish-load', () => syncViewerTheme(win))
    win.once('closed', () => imageViewers.delete(win))
}

function syncNativeThemeSource() {
    const theme = configMgr.getConfig().theme
    nativeTheme.themeSource = theme === 'auto' ? 'system' : theme === 'dark' ? 'dark' : 'light'
}

// BrowserWindow may paint once using Electron's native color scheme before its backgroundColor takes effect.
// Set it during main-process startup so the native first frame matches the configured application theme.
syncNativeThemeSource()

export function getThemeData() {
    return themeData
}

export function getThemeList() {
    return themeList
}

export function getThemeBackgroundColor() {
    const theme = configMgr.getConfig().theme
    const isDark = theme === 'auto' ? nativeTheme.shouldUseDarkColors : theme === 'dark'
    return isDark ? '#131415' : '#FFFFFF'
}

/** 向支持主题的应用页面广播，排除固定浅色的登录页和外部网页。 */
export function sendThemeToWindows(channel: string, ...args: unknown[]) {
    const appUrl = new URL(getWinUrl()).href.split('#')[0]
    for (const win of BrowserWindow.getAllWindows()) {
        if (win.isDestroyed()) continue
        const [url, route] = win.webContents.getURL().split('#')
        if (url === appUrl && route?.split('?')[0] !== '/login') win.webContents.send(channel, ...args)
    }
}

export function refreshTheme() {
    sendThemeToWindows('theme:refresh')
}

export function useTheme(theme: string) {
    syncNativeThemeSource()
    sendThemeToWindows('theme:use', theme, configMgr.getConfig().uiStyle)
}

ipcMain.on('theme:list-complete', (_, list) => {
    themeList = list
    menuMgr.updateAppMenu()
    let theme = configMgr.getConfig().theme
    if (theme != undefined) theme === 'auto' ? autoSetTheme() : useTheme(theme)
})

ipcMain.on('theme:theme-data', (_, data) => {
    const changed =
        data['--chat-surface'] !== themeData['--chat-surface'] ||
        data['--chat-color-scheme'] !== themeData['--chat-color-scheme']
    themeData = data
    if (changed) imageViewers.forEach(syncViewerTheme)
})

ipcMain.on('theme:set-complete', (_) => {
    windowMgr.refreshMainWindowColor()
})

export const autoSetTheme = () => {
    useTheme(nativeTheme.shouldUseDarkColors ? 'dark' : 'light')
}

nativeTheme.on('updated', () => {
    if (configMgr.getConfig().theme === 'auto') autoSetTheme()
})
