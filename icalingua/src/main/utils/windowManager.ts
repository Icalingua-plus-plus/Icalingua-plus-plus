import { isFlashTransferLink, flashTransferInput } from '../../utils/flashTransferLink'
import {
    BrowserWindow,
    globalShortcut,
    nativeTheme,
    powerMonitor,
    shell,
    screen,
    ipcMain,
    Menu,
    MenuItem,
} from 'electron'
import { clearCurrentRoomUnread, getCookies, sendButtonCallback, sendOnlineData } from '../ipc/botAndStorage'
import { getConfig, saveConfigFile, MAIN_WINDOW_MIN_SIZE } from './configManager'
import getWinUrl from '../../utils/getWinUrl'
import { updateTrayIcon, updateTrayMenu } from './trayManager'
import path from 'path'
import ui from './ui'
import { closeVideoWindows } from './videoWindows'
import argv from './argv'
import { newIcalinguaWindow } from '../../utils/IcalinguaWindow'
import getStaticPath from '../../utils/getStaticPath'
import { FAVORITE_IMAGE_LINK, readFavoriteImageLink, safeFavoriteUrl } from '../../utils/favoriteImageLink'
import md5 from 'md5'
import crypto from 'crypto'
import atCache from './atCache'
import * as themes from './themes'
import { createWindowActivityTracker } from './windowActivity'
import DatabaseUpgradeProgress from '@icalingua/types/DatabaseUpgradeProgress'

let loginWindow: BrowserWindow
let mainWindow: BrowserWindow
let requestWindow: BrowserWindow
let favoritesWindow: BrowserWindow
let deviceManagerWindow: BrowserWindow
let flashTransferWindow: BrowserWindow
const flashTransferDetailWindows = new Map<string, BrowserWindow>()
let unlockWindow: BrowserWindow
let setLockPasswordWindow: BrowserWindow
let settingsWindow: BrowserWindow
let ignoreManageWindow: BrowserWindow
let aria2SettingsWindow: BrowserWindow
let isLocked: boolean = false
let unlockCallback: Function
let titleBarUpdatePromise: Promise<void> | null = null
let powerMonitorListenersRegistered = false

const windowActivityTracker = createWindowActivityTracker({
    isAppLocked: () => isLocked,
    getCursorPoint: () => {
        try {
            return screen.getCursorScreenPoint()
        } catch {
            return null
        }
    },
})

const ensurePowerMonitorListeners = () => {
    if (powerMonitorListenersRegistered) return
    powerMonitorListenersRegistered = true
    powerMonitor.on('lock-screen', () => windowActivityTracker.markAllIdle())
    powerMonitor.on('suspend', () => windowActivityTracker.markAllIdle())
}

const attachWindowActivityTracking = (win: BrowserWindow, onActive: () => void) => {
    ensurePowerMonitorListeners()
    windowActivityTracker.registerWindow(win, { onResumeFromIdle: onActive })
    win.on('focus', () => {
        windowActivityTracker.onWindowFocus(win)
        if (!isLocked) onActive()
    })
    win.on('blur', () => windowActivityTracker.onWindowInactive(win))
    win.on('hide', () => windowActivityTracker.onWindowInactive(win))
    win.on('minimize', () => windowActivityTracker.onWindowInactive(win))
    win.on('closed', () => windowActivityTracker.unregisterWindow(win))
    win.webContents.on('input-event', (_, inputEvent) => {
        windowActivityTracker.recordInputEvent(win, inputEvent as { type?: string; x?: number; y?: number })
    })
}

export const isMainWindowActivelyFocused = (): boolean => windowActivityTracker.isWindowActivelyFocused(mainWindow)

export const isRoomActivelyFocused = (roomId: number): boolean => {
    if (!roomId) return false
    if (roomId === ui.getSelectedRoomId() && windowActivityTracker.isWindowActivelyFocused(mainWindow)) return true
    const chatWin = getChatWindow(roomId)
    return !!chatWin && windowActivityTracker.isWindowActivelyFocused(chatWin)
}

export const recordWindowActivityByWebContents = (
    webContents: Electron.WebContents,
    options?: { triggerResume?: boolean },
): void => {
    const win = BrowserWindow.fromWebContents(webContents)
    if (win) windowActivityTracker.recordActivity(win, options)
}
type DatabaseUpgradeProgressSource = 'local' | 'bridge'

const emptyDatabaseUpgradeProgress = (): DatabaseUpgradeProgress => ({
    active: false,
    step: 0,
    total: 0,
    message: '',
})
const databaseUpgradeProgressBySource: Record<
    DatabaseUpgradeProgressSource,
    { progress: DatabaseUpgradeProgress; sequence: number }
> = {
    local: { progress: emptyDatabaseUpgradeProgress(), sequence: 0 },
    bridge: { progress: emptyDatabaseUpgradeProgress(), sequence: 0 },
}
let databaseUpgradeProgress = emptyDatabaseUpgradeProgress()
let databaseUpgradeProgressSequence = 0

// 独立聊天窗口映射表 (roomId -> BrowserWindow)
const chatWindows: Map<number, BrowserWindow> = new Map()

const PROTOCOL_UNSUPPORT = '暂不支持此功能'

async function loadDevtools(window: BrowserWindow) {
    try {
        // require.resolve 会给出 vue-devtools/lib/index.js 的路径
        const moduleFile = path.resolve(require.resolve('vue-devtools'))
        const extensionDir = path.join(path.dirname(path.dirname(moduleFile)), 'vender')
        await window.webContents.session.loadExtension(extensionDir)
    } catch (e) {
        console.error('Failed to load vue-devtools extension.', e)
    }
}

export const isAppLocked = () => isLocked
export const loadMainWindow = (show = process.env.NODE_ENV !== 'development' && !argv.hide) => {
    //start main window
    const winSize = getConfig().winSize
    const themeColor = themes.getThemeBackgroundColor()
    mainWindow = newIcalinguaWindow(
        {
            height: winSize.height,
            width: winSize.width,
            minHeight: MAIN_WINDOW_MIN_SIZE.height,
            minWidth: MAIN_WINDOW_MIN_SIZE.width,
            frame: !getConfig().hideTitleBar,
            show,
            backgroundColor: themeColor,
            autoHideMenuBar: !getConfig().showAppMenu,
            webPreferences: {
                nodeIntegration: true,
                webSecurity: false,
                contextIsolation: false,
            },
        },
        { stableTitle: 'Icalingua++ Main' },
    )

    if (loginWindow) loginWindow.destroy()

    mainWindow.on('close', (e) => {
        e.preventDefault()
        ui.chroom(0)
        mainWindow.hide()
        if (process.platform === 'darwin') {
            globalShortcut.unregisterAll()
        }
    })

    if (process.env.NODE_ENV === 'development') {
        loadDevtools(mainWindow)
    }

    attachWindowActivityTracking(mainWindow, () => {
        void clearCurrentRoomUnread()
        void updateTrayIcon()
    })

    registerWindowOpenHandler(mainWindow)

    mainWindow.webContents.on('did-finish-load', () => {
        mainWindow.webContents.setZoomFactor(getConfig().zoomFactor / 100)
        sendOnlineData()
    })

    return mainWindow.loadURL(getWinUrl() + '#/main')
}

/** 重建主窗口以应用只能在 BrowserWindow 创建时设置的标题栏样式。 */
export const setMainWindowTitleBarHidden = (hidden: boolean) => {
    const apply = async () => {
        if (getConfig().hideTitleBar === hidden) return

        const previousWindow = mainWindow
        getConfig().hideTitleBar = hidden

        if (!previousWindow || previousWindow.isDestroyed()) {
            saveConfigFile()
            await recreateChatWindowsTitleBar()
            return
        }

        const normalBounds = previousWindow.getNormalBounds()
        const wasMaximized = previousWindow.isMaximized()
        const wasFullScreen = previousWindow.isFullScreen()
        const wasVisible = previousWindow.isVisible()
        const wasFocused = previousWindow.isFocused()
        const selectedRoomId = ui.getSelectedRoomId()

        getConfig().winSize = {
            width: normalBounds.width,
            height: normalBounds.height,
            max: wasMaximized,
        }
        saveConfigFile()

        try {
            await loadMainWindow(false)
            const nextWindow = mainWindow
            nextWindow.setBounds(normalBounds)
            if (wasMaximized) nextWindow.maximize()
            if (wasFullScreen) nextWindow.setFullScreen(true)

            previousWindow.destroy()

            if (wasVisible && !isAppLocked()) {
                nextWindow.show()
                if (wasFocused) nextWindow.focus()
            }
            if (selectedRoomId) setTimeout(() => ui.chroom(selectedRoomId), 0)

            await recreateChatWindowsTitleBar()
            updateTrayIcon()
            updateTrayMenu()
        } catch (error) {
            if (mainWindow && mainWindow !== previousWindow && !mainWindow.isDestroyed()) mainWindow.destroy()
            mainWindow = previousWindow
            getConfig().hideTitleBar = !hidden
            saveConfigFile()
            throw error
        }
    }

    const next = titleBarUpdatePromise ? titleBarUpdatePromise.catch(() => undefined).then(apply) : apply()
    titleBarUpdatePromise = next
    return next.finally(() => {
        if (titleBarUpdatePromise === next) titleBarUpdatePromise = null
    })
}
export const showMainWindow = () => {
    if (mainWindow && process.env.NODE_ENV !== 'development' && !argv.hide) {
        mainWindow.show()
        mainWindow.focus()
    }
}
export const refreshMainWindowColor = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    const color =
        getConfig().theme === 'auto'
            ? nativeTheme.shouldUseDarkColors
                ? '#131415'
                : '#FFFFFF'
            : getConfig().theme === 'dark'
              ? '#131415'
              : '#FFFFFF'
    if (mainWindow.getBackgroundColor() === color) return
    mainWindow.setBackgroundColor(color)
    updateTrayIcon()
}
export const showLoginWindow = (isConfiguringBridge = false, disableIdLogin = false) => {
    if (loginWindow) {
        loginWindow.show()
        loginWindow.focus()
    } else {
        loginWindow = newIcalinguaWindow(
            {
                height: 720,
                width: 550,
                maximizable: false,
                webPreferences: {
                    webSecurity: false,
                    nodeIntegration: true,
                    contextIsolation: false,
                },
            },
            { stableTitle: 'Icalingua++ Login' },
        )

        loginWindow.on('closed', () => {
            loginWindow = null
        })

        if (process.env.NODE_ENV === 'development') {
            loadDevtools(loginWindow)
            loginWindow.minimize()
        }

        return loginWindow.loadURL(
            getWinUrl() + `#/login?bridge=${isConfiguringBridge}&disableIdLogin=${disableIdLogin}`,
        )
    }
}
export const showRequestWindow = () => {
    if (requestWindow && !requestWindow.isDestroyed()) {
        requestWindow.show()
        requestWindow.focus()
    } else {
        requestWindow = newIcalinguaWindow(
            {
                width: 750,
                height: 600,
                webPreferences: {
                    nodeIntegration: true,
                    webSecurity: false,
                    contextIsolation: false,
                },
                autoHideMenuBar: true,
            },
            { stableTitle: 'Icalingua++ FriendRequest' },
        )

        if (process.env.NODE_ENV === 'development') {
            loadDevtools(requestWindow)
        }

        requestWindow.loadURL(getWinUrl() + '#/friendRequest')
    }
}
export const sendToLoginWindow = (channel: string, payload?: any) => {
    if (loginWindow) loginWindow.webContents.send(channel, payload)
    else showLoginWindow().then(() => loginWindow.webContents.send(channel, payload))
}
export const sendDatabaseUpgradeProgress = (
    progress: DatabaseUpgradeProgress,
    source: DatabaseUpgradeProgressSource = 'local',
) => {
    databaseUpgradeProgressBySource[source] = {
        progress: { ...progress },
        sequence: ++databaseUpgradeProgressSequence,
    }
    const activeProgress = Object.values(databaseUpgradeProgressBySource)
        .filter(({ progress: value }) => value.active)
        .sort((a, b) => b.sequence - a.sequence)[0]
    databaseUpgradeProgress = activeProgress ? { ...activeProgress.progress } : emptyDatabaseUpgradeProgress()
    if (loginWindow && !loginWindow.isDestroyed())
        loginWindow.webContents.send('dbUpgradeProgress', databaseUpgradeProgress)
    if (mainWindow && !mainWindow.isDestroyed())
        mainWindow.webContents.send('dbUpgradeProgress', databaseUpgradeProgress)
    if (settingsWindow && !settingsWindow.isDestroyed())
        settingsWindow.webContents.send('dbUpgradeProgress', databaseUpgradeProgress)
}
export const getDatabaseUpgradeProgress = (): DatabaseUpgradeProgress => ({ ...databaseUpgradeProgress })
export const sendToWindow = (targetWindow: BrowserWindow | undefined, channel: string, ...payload: any[]) => {
    if (targetWindow && !targetWindow.isDestroyed()) targetWindow.webContents.send(channel, ...payload)
}

/** 为主窗口和独立窗口注册统一的链接处理器。 */
function registerWindowOpenHandler(targetWindow: BrowserWindow) {
    targetWindow.webContents.setWindowOpenHandler((details) => {
        if (isFlashTransferLink(details.url)) {
            showFlashTransferDetailWindow(details.url)
            return { action: 'deny' }
        }
        const url1 = new URL(details.url)
        const action = (url1.hostname + url1.pathname).replace(/^\/\//, '')
        if (url1.hostname == 'qun.qq.com') {
            ;(async () => {
                const size = screen.getPrimaryDisplay().size
                const win = newIcalinguaWindow({
                    height: size.height - 200,
                    width: 500,
                    autoHideMenuBar: true,
                    webPreferences: {
                        contextIsolation: false,
                        preload: path.join(getStaticPath(), 'homeworkPreload.js'),
                    },
                })
                const cookies = await getCookies('qun.qq.com')
                for (const i in cookies) {
                    await win.webContents.session.cookies.set({
                        url: 'https://qun.qq.com',
                        name: i,
                        value: cookies[i],
                    })
                }

                await win.loadURL(details.url, { userAgent: 'QQ/8.9.63.11390' })
            })()
        } else if (url1.hostname == 'docs.qq.com') {
            ;(async () => {
                const win1 = newIcalinguaWindow({
                    autoHideMenuBar: true,
                })
                const cookies = await getCookies('docs.qq.com')
                for (const i in cookies) {
                    await win1.webContents.session.cookies.set({
                        url: 'https://docs.qq.com',
                        name: i,
                        value: cookies[i],
                    })
                }
                win1.webContents.setWindowOpenHandler((details) => {
                    return { action: 'deny' }
                })
                win1.webContents.on('will-navigate', (event, url) => {
                    const parsedUrl = new URL(url)
                    parsedUrl.hostname !== 'docs.qq.com' &&
                        !parsedUrl.hostname.endsWith('.myqcloud.com') &&
                        event.preventDefault()
                })
                await win1.loadURL(details.url, { userAgent: 'QQ/8.9.63.11390' })
            })()
        } else if (url1.hostname == 'ti.qq.com') {
            ;(async () => {
                const size = screen.getPrimaryDisplay().size
                const win1 = newIcalinguaWindow({
                    height: size.height - 200,
                    width: 500,
                    autoHideMenuBar: true,
                })
                const cookies = await getCookies('ti.qq.com')
                for (const i in cookies) {
                    await win1.webContents.session.cookies.set({
                        url: 'https://ti.qq.com',
                        name: i,
                        value: cookies[i],
                    })
                }
                win1.webContents.setWindowOpenHandler((details) => {
                    return { action: 'deny' }
                })
                win1.webContents.on('will-navigate', (event, url) => {
                    const parsedUrl = new URL(url)
                    parsedUrl.hostname !== 'ti.qq.com' && event.preventDefault()
                })
                await win1.loadURL(details.url, { userAgent: 'QQ/8.9.63.11390' })
            })()
        } else if (url1.protocol === 'icalingua:') {
            if (action === 'at') {
                const qq = url1.searchParams.get('qq')
                const name = url1.searchParams.get('name') || ''
                if (qq) {
                    atCache.push({
                        text: name,
                        id: qq === '1' ? 'all' : Number(qq),
                    })
                    sendToWindow(targetWindow, 'addMessageText', name + ' ')
                }
            } else if (action === 'button/callback') {
                const groupId = Number(url1.searchParams.get('group_id'))
                const msgSeq = Number(url1.searchParams.get('msg_seq'))
                const appid = Number(url1.searchParams.get('appid'))
                const id = url1.searchParams.get('id')
                const data = url1.searchParams.get('command')

                if (
                    !Number.isSafeInteger(groupId) ||
                    groupId <= 0 ||
                    !Number.isSafeInteger(msgSeq) ||
                    msgSeq < 0 ||
                    !Number.isSafeInteger(appid) ||
                    appid < 0 ||
                    id === null ||
                    data === null
                ) {
                    sendToWindow(targetWindow, 'messageError', '按钮参数无效')
                } else {
                    sendButtonCallback(groupId, msgSeq, appid, id, data)
                }
            } else {
                sendToWindow(targetWindow, 'messageError', PROTOCOL_UNSUPPORT)
            }
        } else if (url1.protocol === 'mqqapi:') {
            if (action === 'aio/inlinecmd') {
                const command = url1.searchParams.get('command')
                if (command) sendToWindow(targetWindow, 'setMessageText', command)
            } else if (action === 'group/invite_join') {
                showRequestWindow()
            } else {
                sendToWindow(targetWindow, 'messageError', PROTOCOL_UNSUPPORT)
            }
        } else if (url1.protocol === 'qqapi:') {
            if (action === 'card/show_pslcard') {
                const qq = url1.searchParams.get('uin')
                if (qq) {
                    if (targetWindow === mainWindow) {
                        ui.chroom(Number(qq))
                    } else {
                        // 在新的独立窗口中打开 QQ 号对应的群聊
                        const roomId = Number(qq)
                        openChatWindow(roomId, String(roomId))
                    }
                }
            } else {
                sendToWindow(targetWindow, 'messageError', PROTOCOL_UNSUPPORT)
            }
        } else {
            shell.openExternal(details.url)
        }
        return {
            action: 'deny',
        }
    })
}

export const sendToMainWindow = (channel: string, payload?: any) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload)
}
export const sendToRequestWindow = (channel: string, payload?: any) => {
    if (requestWindow && !requestWindow.isDestroyed()) requestWindow.webContents.send(channel, payload)
}
export const getMainWindow = () => mainWindow
export const sendToSettingsWindow = (channel: string, payload?: any) => {
    if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.webContents.send(channel, payload)
}
export const showSettingsWindow = () => {
    if (settingsWindow && !settingsWindow.isDestroyed()) {
        settingsWindow.show()
        settingsWindow.focus()
        return settingsWindow
    }

    const workArea = screen.getPrimaryDisplay().workAreaSize
    settingsWindow = newIcalinguaWindow(
        {
            width: Math.min(1040, Math.max(800, workArea.width - 160)),
            height: Math.min(760, Math.max(600, workArea.height - 120)),
            minWidth: 800,
            minHeight: 600,
            backgroundColor: themes.getThemeBackgroundColor(),
            autoHideMenuBar: true,
            webPreferences: {
                nodeIntegration: true,
                webSecurity: false,
                contextIsolation: false,
            },
        },
        { stableTitle: 'Icalingua++ Settings' },
    )

    settingsWindow.on('closed', () => {
        settingsWindow = null
    })
    settingsWindow.webContents.on('did-finish-load', () => {
        settingsWindow?.webContents.setZoomFactor(getConfig().zoomFactor / 100)
        const themeData = themes.getThemeData()
        if (settingsWindow && themeData && Object.keys(themeData).length) {
            settingsWindow.webContents.send('theme:sync-theme-data', themeData)
        }
    })
    settingsWindow.loadURL(getWinUrl() + '#/settings')
    return settingsWindow
}
export const showIgnoreManageWindow = () => {
    if (ignoreManageWindow && !ignoreManageWindow.isDestroyed()) {
        ignoreManageWindow.show()
        ignoreManageWindow.focus()
        return ignoreManageWindow
    }

    const size = screen.getPrimaryDisplay().size
    ignoreManageWindow = newIcalinguaWindow(
        {
            height: size.height - 200,
            width: 500,
            autoHideMenuBar: true,
            webPreferences: {
                nodeIntegration: true,
                contextIsolation: false,
            },
        },
        { stableTitle: 'Icalingua++ IgnoreManage' },
    )
    ignoreManageWindow.on('closed', () => {
        ignoreManageWindow = null
    })
    ignoreManageWindow.loadURL(getWinUrl() + '#/ignoreManage')
    return ignoreManageWindow
}
export const showAria2SettingsWindow = () => {
    if (aria2SettingsWindow && !aria2SettingsWindow.isDestroyed()) {
        aria2SettingsWindow.show()
        aria2SettingsWindow.focus()
        return aria2SettingsWindow
    }

    aria2SettingsWindow = newIcalinguaWindow(
        {
            height: 485,
            width: 500,
            maximizable: false,
            webPreferences: {
                nodeIntegration: true,
                contextIsolation: false,
            },
            autoHideMenuBar: true,
        },
        { stableTitle: 'Icalingua++ Aria2Settings' },
    )
    aria2SettingsWindow.on('closed', () => {
        aria2SettingsWindow = null
    })
    aria2SettingsWindow.loadURL(getWinUrl() + '#/aria2')
    return aria2SettingsWindow
}
export const showSetLockPasswordWindow = () => {
    if (setLockPasswordWindow && !setLockPasswordWindow.isDestroyed()) {
        setLockPasswordWindow.show()
        setLockPasswordWindow.focus()
        return setLockPasswordWindow
    }

    setLockPasswordWindow = newIcalinguaWindow(
        {
            height: 200,
            width: 500,
            autoHideMenuBar: true,
            maximizable: false,
            webPreferences: {
                contextIsolation: false,
                nodeIntegration: true,
            },
        },
        { stableTitle: 'Icalingua++ SetLockPassword' },
    )
    const currentWindow = setLockPasswordWindow
    setLockPasswordWindow.on('closed', () => {
        if (setLockPasswordWindow === currentWindow) setLockPasswordWindow = null
    })
    setLockPasswordWindow.loadURL(getWinUrl() + '#/setLockPassword')
    return setLockPasswordWindow
}
export const lockMainWindow = () => {
    const { lockPassword } = getConfig()
    if (!lockPassword) {
        showSetLockPasswordWindow()
    } else {
        mainWindow.hide()
        if (favoritesWindow && !favoritesWindow.isDestroyed()) favoritesWindow.hide()
        if (flashTransferWindow && !flashTransferWindow.isDestroyed()) flashTransferWindow.hide()
        flashTransferDetailWindows.forEach((win) => {
            if (!win.isDestroyed()) win.hide()
        })
        isLocked = true
        windowActivityTracker.markAllIdle()
        closeVideoWindows()
        updateTrayMenu()
    }
}
export const judgeLocked = (callback: () => void) => {
    if (isLocked) {
        unlockCallback = () => {
            isLocked = false
            updateTrayMenu()
            callback()
        }
        if (!unlockWindow) {
            unlockWindow = newIcalinguaWindow(
                {
                    height: 160,
                    width: 500,
                    autoHideMenuBar: true,
                    maximizable: false,
                    modal: true,
                    parent: mainWindow,
                    webPreferences: {
                        contextIsolation: false,
                        nodeIntegration: true,
                    },
                },
                { stableTitle: 'Icalingua++ Unlock' },
            )
            unlockWindow.on('closed', () => {
                unlockWindow = null
            })
            unlockWindow.loadURL(getWinUrl() + '#/unlock')
        } else {
            unlockWindow.show()
        }
    } else {
        callback()
    }
}
export const tryToShowMainWindow = (callback?: () => void) => {
    judgeLocked(() => {
        mainWindow.show()
        mainWindow.focus()
        callback?.()
    })
}
/** 强制将窗口带到前台（绕过 Windows 焦点保护） */
const bringWindowToFront = (win: BrowserWindow) => {
    if (win.isMinimized()) {
        win.restore()
    }
    win.show()
    // Windows 上需要临时设置 alwaysOnTop 才能真正获取焦点
    // 延迟取消置顶，确保焦点已稳定获取
    win.setAlwaysOnTop(true)
    win.focus()
    setTimeout(() => {
        if (!win.isDestroyed()) {
            win.setAlwaysOnTop(false)
        }
    }, 200)
}

export const tryToShowAllWindows = () => {
    judgeLocked(() => {
        if (mainWindow && !mainWindow.isDestroyed()) {
            bringWindowToFront(mainWindow)
        } else if (loginWindow && !loginWindow.isDestroyed()) {
            bringWindowToFront(loginWindow)
        } else if (requestWindow && !requestWindow.isDestroyed()) {
            bringWindowToFront(requestWindow)
        } else if (favoritesWindow && !favoritesWindow.isDestroyed()) {
            bringWindowToFront(favoritesWindow)
        } else if (deviceManagerWindow && !deviceManagerWindow.isDestroyed()) {
            bringWindowToFront(deviceManagerWindow)
        }
    })
}
export const destroyWindow = () => {
    closeVideoWindows()
    if (flashTransferWindow && !flashTransferWindow.isDestroyed()) flashTransferWindow.destroy()
    flashTransferDetailWindows.forEach((win) => {
        if (!win.isDestroyed()) win.destroy()
    })
    flashTransferDetailWindows.clear()
    if (favoritesWindow && !favoritesWindow.isDestroyed()) favoritesWindow.destroy()
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy()
    if (loginWindow && !loginWindow.isDestroyed()) loginWindow.destroy()
    if (requestWindow && !requestWindow.isDestroyed()) requestWindow.destroy()
    if (deviceManagerWindow && !deviceManagerWindow.isDestroyed()) deviceManagerWindow.destroy()
    if (setLockPasswordWindow && !setLockPasswordWindow.isDestroyed()) setLockPasswordWindow.destroy()
    if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.destroy()
    if (ignoreManageWindow && !ignoreManageWindow.isDestroyed()) ignoreManageWindow.destroy()
    if (aria2SettingsWindow && !aria2SettingsWindow.isDestroyed()) aria2SettingsWindow.destroy()
}
export const getLoginWindow = () => loginWindow
export const getMainWindowScreen = () => {
    if (mainWindow) {
        const bounds = mainWindow.getBounds()
        return screen.getDisplayNearestPoint({
            x: bounds.x,
            y: bounds.y,
        })
    }
    return null
}

ipcMain.on('lock', () => {
    lockMainWindow()
})
ipcMain.on('unlock', (_, password: string) => {
    if (!unlockWindow) return
    let lockPassword = getConfig().lockPassword
    if (!(lockPassword.includes('|') && lockPassword.length === 65)) {
        // 升级锁定密码
        const salt = crypto.randomBytes(16).toString('hex')
        lockPassword = md5(lockPassword + salt) + '|' + salt
        getConfig().lockPassword = lockPassword
        saveConfigFile()
    }
    const [hash, salt] = lockPassword.split('|')
    const hash2 = md5(password + salt)
    if (hash === hash2) {
        unlockWindow.webContents.send('unlock-succeed')

        setTimeout(() => {
            unlockWindow.destroy()
            unlockCallback()
        }, 500)
    } else {
        unlockWindow.webContents.send('unlock-fail')
    }
})

/** 打开独立收藏管理窗口；重复打开时聚焦已有窗口。 */
export const showFavoritesWindow = () => {
    judgeLocked(() => {
        if (favoritesWindow && !favoritesWindow.isDestroyed()) {
            if (favoritesWindow.isMinimized()) favoritesWindow.restore()
            favoritesWindow.show()
            favoritesWindow.focus()
            return
        }
        const workArea = screen.getPrimaryDisplay().workAreaSize
        favoritesWindow = newIcalinguaWindow(
            {
                width: Math.min(1280, workArea.width),
                height: Math.min(820, workArea.height),
                minWidth: 860,
                minHeight: 580,
                backgroundColor: themes.getThemeBackgroundColor(),
                autoHideMenuBar: true,
                webPreferences: { nodeIntegration: true, contextIsolation: false },
            },
            { stableTitle: 'Icalingua++ Favorites' },
        )
        const win = favoritesWindow
        win.on('closed', () => {
            if (favoritesWindow === win) favoritesWindow = null
        })
        win.webContents.on('did-finish-load', () => {
            if (win.isDestroyed()) return
            win.webContents.setZoomFactor(getConfig().zoomFactor / 100)
            const themeData = themes.getThemeData()
            if (Object.keys(themeData || {}).length) win.webContents.send('theme:sync-theme-data', themeData)
        })
        win.webContents.setWindowOpenHandler(({ url }) => {
            if (url.startsWith(FAVORITE_IMAGE_LINK)) {
                const image = readFavoriteImageLink(url)
                if (image) win.webContents.send('OpenFavoriteImage', image)
            } else {
                const link = safeFavoriteUrl(url)
                if (link) shell.openExternal(link)
            }
            return { action: 'deny' }
        })
        win.webContents.on('will-navigate', (event) => event.preventDefault())
        win.loadURL(getWinUrl() + '#/favorites')
        if (process.env.NODE_ENV === 'development') loadDevtools(win)
    })
}

export const sendToFavoritesWindow = (channel: string, payload?: unknown) => {
    if (favoritesWindow && !favoritesWindow.isDestroyed()) favoritesWindow.webContents.send(channel, payload)
}

export const showDeviceManagerWindow = () => {
    if (deviceManagerWindow && !deviceManagerWindow.isDestroyed()) {
        deviceManagerWindow.show()
        deviceManagerWindow.focus()
    } else {
        deviceManagerWindow = newIcalinguaWindow(
            {
                width: 750,
                height: 600,
                webPreferences: {
                    nodeIntegration: true,
                    webSecurity: false,
                    contextIsolation: false,
                },
                autoHideMenuBar: true,
            },
            { stableTitle: 'Icalingua++ DeviceManager' },
        )

        if (process.env.NODE_ENV === 'development') {
            loadDevtools(deviceManagerWindow)
        }

        deviceManagerWindow.loadURL(getWinUrl() + '#/deviceManager')
    }
}

export const sendToDeviceManagerWindow = (channel: string, payload?: any) => {
    if (deviceManagerWindow && !deviceManagerWindow.isDestroyed())
        deviceManagerWindow.webContents.send(channel, payload)
}

// ==================== 独立聊天窗口管理 ====================

/** 检查会话是否已在独立窗口打开 */
export const isRoomInChatWindow = (roomId: number): boolean => {
    const win = chatWindows.get(roomId)
    return win && !win.isDestroyed()
}

/** 获取独立聊天窗口 */
export const getChatWindow = (roomId: number): BrowserWindow | undefined => {
    const win = chatWindows.get(roomId)
    if (win && !win.isDestroyed()) return win
    return undefined
}

/** 获取所有独立聊天窗口的 roomId 列表 */
export const getAllChatWindowRoomIds = (): number[] => {
    const roomIds: number[] = []
    chatWindows.forEach((win, roomId) => {
        if (!win.isDestroyed()) roomIds.push(roomId)
    })
    return roomIds
}

/** 发送消息到独立聊天窗口 */
export const sendToChatWindow = (roomId: number, channel: string, payload?: any) => {
    const win = chatWindows.get(roomId)
    if (win && !win.isDestroyed()) {
        win.webContents.send(channel, payload)
    }
}

/** 发送消息到所有独立聊天窗口 */
export const sendToAllChatWindows = (channel: string, payload?: any) => {
    chatWindows.forEach((win) => {
        if (!win.isDestroyed()) {
            win.webContents.send(channel, payload)
        }
    })
}

/** 将新的缩放比例同步到主窗口和已打开的独立聊天窗口。 */
export const setZoomFactorForAllWindows = (factor: number) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.setZoomFactor(factor)
    chatWindows.forEach((win) => {
        if (!win.isDestroyed()) win.webContents.setZoomFactor(factor)
    })
}

/** 根据 BrowserWindow 查找独立窗口对应的 roomId */
export const getRoomIdByWindow = (win: BrowserWindow): number | undefined => {
    for (const [roomId, w] of chatWindows) {
        if (w === win || w.id === win.id) return roomId
    }
    return undefined
}

/** 聚焦独立聊天窗口 */
export const focusChatWindow = (roomId: number): boolean => {
    const win = chatWindows.get(roomId)
    if (win && !win.isDestroyed()) {
        win.show()
        win.focus()
        return true
    }
    return false
}

/** 打开独立聊天窗口 */
export const openChatWindow = async (roomId: number, roomName: string, gotoMessageId?: string, show = true) => {
    // 如果已经打开，聚焦并返回
    if (isRoomInChatWindow(roomId)) {
        focusChatWindow(roomId)
        if (gotoMessageId) {
            // 发送定位消息的事件
            const win = chatWindows.get(roomId)
            if (win) {
                win.webContents.send('gotoMessage', gotoMessageId)
            }
        }
        return
    }

    const size = screen.getPrimaryDisplay().size
    const win = newIcalinguaWindow({
        height: size.height - 200,
        width: 900,
        title: roomName,
        frame: !getConfig().hideTitleBar,
        show,
        backgroundColor: themes.getThemeBackgroundColor(),
        autoHideMenuBar: true,
        webPreferences: {
            nodeIntegration: true,
            webSecurity: false,
            contextIsolation: false,
        },
    })

    chatWindows.set(roomId, win)

    win.on('closed', () => {
        if (chatWindows.get(roomId) === win) chatWindows.delete(roomId)
    })

    // 窗口聚焦或空闲恢复时清除未读
    attachWindowActivityTracking(win, () => {
        if (!win.isDestroyed()) win.webContents.send('clearUnread')
    })

    if (process.env.NODE_ENV === 'development') {
        loadDevtools(win)
    }

    win.webContents.on('did-finish-load', () => {
        win.webContents.setZoomFactor(getConfig().zoomFactor / 100)
        win.webContents.send('theme:sync-theme-data', themes.getThemeData())
        // 如果需要定位到指定消息，延迟发送以确保 Vue 组件已初始化
        if (gotoMessageId) {
            setTimeout(() => {
                win.webContents.send('gotoMessage', gotoMessageId)
            }, 500)
        }
    })

    // 处理窗口内链接打开
    registerWindowOpenHandler(win)

    await win.loadURL(getWinUrl() + '#/chatWindow/' + roomId)
}

/** Recreate detached chat windows to apply BrowserWindow title bar options. */
async function recreateChatWindowsTitleBar() {
    const states = Array.from(chatWindows.entries())
        .filter(([, win]) => !win.isDestroyed())
        .map(([roomId, win]) => ({
            roomId,
            roomName: win.getTitle() || String(roomId),
            bounds: win.getNormalBounds(),
            wasMaximized: win.isMaximized(),
            wasFullScreen: win.isFullScreen(),
            wasVisible: win.isVisible(),
            wasFocused: win.isFocused(),
            win,
        }))

    await Promise.all(
        states.map(async (state) => {
            try {
                if (chatWindows.get(state.roomId) !== state.win) return

                chatWindows.delete(state.roomId)
                state.win.destroy()
                await openChatWindow(state.roomId, state.roomName, undefined, state.wasVisible)

                const nextWindow = chatWindows.get(state.roomId)
                if (!nextWindow || nextWindow.isDestroyed()) return

                nextWindow.setBounds(state.bounds)
                if (state.wasMaximized) nextWindow.maximize()
                if (state.wasFullScreen) nextWindow.setFullScreen(true)
                if (!state.wasVisible) nextWindow.hide()
                if (state.wasFocused) nextWindow.focus()
            } catch (error) {
                console.error(`Failed to update title bar for chat window ${state.roomId}`, error)
            }
        }),
    )
}

/** 关闭独立聊天窗口 */
export const closeChatWindow = (roomId: number) => {
    const win = chatWindows.get(roomId)
    if (win && !win.isDestroyed()) {
        win.close()
    }
}

function createFlashTransferWindow(route: string, detail: boolean) {
    const area = screen.getPrimaryDisplay().workAreaSize
    const win = newIcalinguaWindow(
        {
            width: Math.min(detail ? 1160 : 1320, area.width),
            height: Math.min(850, area.height),
            minWidth: detail ? 680 : 760,
            minHeight: 540,
            backgroundColor: themes.getThemeBackgroundColor(),
            autoHideMenuBar: true,
            webPreferences: { nodeIntegration: true, contextIsolation: false },
        },
        { stableTitle: detail ? 'Icalingua++ 闪传详情' : 'Icalingua++ QQ 闪传' },
    )
    registerWindowOpenHandler(win)
    win.webContents.on('will-navigate', (event) => event.preventDefault())
    win.webContents.on('did-finish-load', () => {
        if (win.isDestroyed()) return
        win.webContents.setZoomFactor(getConfig().zoomFactor / 100)
        const data = themes.getThemeData()
        if (Object.keys(data || {}).length) win.webContents.send('theme:sync-theme-data', data)
    })
    win.loadURL(getWinUrl() + route)
    return win
}

export const showFlashTransferWindow = () => {
    judgeLocked(() => {
        if (flashTransferWindow && !flashTransferWindow.isDestroyed()) {
            if (flashTransferWindow.isMinimized()) flashTransferWindow.restore()
            flashTransferWindow.show()
            flashTransferWindow.focus()
            return
        }
        const win = createFlashTransferWindow('#/flashTransfer', false)
        flashTransferWindow = win
        win.on('closed', () => {
            if (flashTransferWindow === win) flashTransferWindow = null
        })
    })
}

export const showFlashTransferDetailWindow = (value = '') => {
    const input = flashTransferInput(value)
    judgeLocked(() => {
        const previous = flashTransferDetailWindows.get(input)
        if (previous && !previous.isDestroyed()) {
            if (previous.isMinimized()) previous.restore()
            previous.show()
            previous.focus()
            return
        }
        const win = createFlashTransferWindow('#/flashTransfer/detail?input=' + encodeURIComponent(input), true)
        flashTransferDetailWindows.set(input, win)
        win.on('closed', () => {
            if (flashTransferDetailWindows.get(input) === win) flashTransferDetailWindows.delete(input)
        })
    })
}
