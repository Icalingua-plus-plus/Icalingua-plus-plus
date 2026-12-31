import { execFileSync, execFile } from 'child_process'
import which from 'which'
import { BrowserWindow, app, ipcMain } from 'electron'
import path from 'path'
import querystring from 'querystring'
import getStaticPath from '../../utils/getStaticPath'
import ui from '../utils/ui'
import { getStickerGroups, getStickersDir } from '../utils/stickerGroups'
import md5 from 'md5'
import { newIcalinguaWindow } from '../../utils/IcalinguaWindow'
import { registerImageViewerTheme } from '../utils/themes'
import { getMainWindowScreen } from '../utils/windowManager'
import { toInteger } from 'lodash'
import { ensureWinSizeMinimum, getConfig, IMAGE_VIEWER_MIN_SIZE, saveConfigFile } from '../utils/configManager'
import { download, downloadImage2Open, getImageExt } from './downloadManager'
import { fetchImageMessages } from './botAndStorage'
import {
    createViewerHistorySession,
    ImageViewerHistoryContext,
    loadOlderViewerImagesPage,
    ViewerHistorySession,
} from '../../utils/imageViewerHistory'

let viewer = ''
const VIEWERS = ['gwenview', 'eog', 'eom', 'ristretto', 'okular', 'gimp', 'xdg-open', 'open']

try {
    const xdgDefault = execFileSync('xdg-mime', ['query', 'default', 'image/jpeg']).toString()
    for (const i of VIEWERS) {
        if (xdgDefault.includes(i)) {
            viewer = i
            break
        }
    }
} catch (e) {}

if (!viewer) {
    for (const i of VIEWERS) {
        const resolved = which.sync(i, { nothrow: true })
        if (resolved) {
            viewer = i
            break
        }
    }
}

if (!viewer) {
    console.log('Cannot find an external image viewer')
}

const builtinViewers = new Map<string, BrowserWindow>()
const viewerHistorySessions = new Map<number, ViewerHistorySession>()

const openImage = (
    url: string,
    external: boolean = false,
    urlList: Array<string> = [],
    historyContext?: ImageViewerHistoryContext,
) => {
    if (!external) {
        const urlMd5 = md5(url)
        if (builtinViewers.get(urlMd5)) {
            const viewerWindow = builtinViewers.get(urlMd5)
            viewerWindow.focus()
        } else {
            // 获取保存的窗口大小
            const imageViewerSize = getConfig().imageViewerSize
            const viewerWindow = newIcalinguaWindow(
                {
                    width: imageViewerSize.width,
                    height: imageViewerSize.height,
                    minWidth: IMAGE_VIEWER_MIN_SIZE.width,
                    minHeight: IMAGE_VIEWER_MIN_SIZE.height,
                    show: false,
                    backgroundColor: '#000000',
                    autoHideMenuBar: true,
                    webPreferences: {
                        contextIsolation: false,
                        preload: path.join(getStaticPath(), 'imgViewPreload.js'),
                    },
                },
                { stableTitle: 'Icalingua++ ImageViewer' },
            )
            // get main window screen location
            const bound = viewerWindow.getBounds()
            const screen = getMainWindowScreen()
            if (screen) {
                const alignX = toInteger(screen.workArea.x + screen.workArea.width / 2 - bound.width / 2)
                const alignY = toInteger(screen.workArea.y + screen.workArea.height / 2 - bound.height / 2)
                viewerWindow.setBounds({
                    x: alignX,
                    y: alignY,
                    width: imageViewerSize.width,
                    height: imageViewerSize.height,
                })
            }
            // 如果上次是最大化的，则最大化窗口
            if (imageViewerSize.max) {
                viewerWindow.maximize()
            }
            registerImageViewerTheme(viewerWindow)
            viewerWindow.loadURL(
                'file://' + path.join(getStaticPath(), 'imgView.html') + '?' + querystring.stringify({ url }),
            )
            viewerWindow.show()
            //viewerWindow.maximize()
            // 监听窗口关闭事件，保存窗口大小
            viewerWindow.on('close', () => {
                const normalBounds = viewerWindow.getNormalBounds()
                const isMaximized = viewerWindow.isMaximized()
                getConfig().imageViewerSize = {
                    width: isMaximized ? imageViewerSize.width : normalBounds.width,
                    height: isMaximized ? imageViewerSize.height : normalBounds.height,
                    max: isMaximized,
                }
                ensureWinSizeMinimum(getConfig().imageViewerSize, IMAGE_VIEWER_MIN_SIZE)
                saveConfigFile()
            })
            const hasHistory = Boolean(
                historyContext &&
                Number.isSafeInteger(historyContext.roomId) &&
                historyContext.roomId !== 0 &&
                !getConfig().singleImageMode,
            )
            const enableGalleryNav = !getConfig().singleImageMode && (urlList.length > 1 || hasHistory)
            const imgs = enableGalleryNav ? (urlList.length > 0 ? urlList : [url]) : [url]
            if (!enableGalleryNav) {
                viewerWindow.on('closed', () => builtinViewers.delete(urlMd5))
                builtinViewers.set(urlMd5, viewerWindow)
            }
            const wcId = viewerWindow.webContents.id
            if (hasHistory) {
                viewerWindow.on('closed', () => viewerHistorySessions.delete(wcId))
            }
            viewerWindow.webContents.on('did-finish-load', () => {
                if (hasHistory) {
                    viewerHistorySessions.set(wcId, createViewerHistorySession(historyContext, imgs))
                }
                viewerWindow.webContents.send('imageViewer:init', {
                    url,
                    imgs,
                    disableTouchPad: getConfig().disableImgViewTouchPad,
                    enableGalleryNav,
                    history: hasHistory
                        ? {
                              enabled: true,
                              olderDirection: historyContext.olderDirection,
                              hasMore: true,
                          }
                        : {
                              enabled: false,
                              olderDirection: null,
                              hasMore: false,
                          },
                })
            })
        }
    } else if (viewer) {
        execFile(viewer, [url])
    } else if (process.platform === 'win32' || process.platform === 'darwin') {
        downloadImage2Open(url)
    } else {
        ui.messageError('找不到可用的本地查看器')
    }
}
ipcMain.on(
    'openImage',
    (
        e,
        url: string,
        external: boolean = false,
        urlList: Array<string> = [],
        historyContext?: ImageViewerHistoryContext,
    ) => openImage(url, external, urlList, historyContext),
)
ipcMain.handle('imageViewer:loadOlderImages', async (e) => {
    const session = viewerHistorySessions.get(e.sender.id)
    if (!session) {
        return { urls: [], hasMore: false, reachedScanLimit: false }
    }
    try {
        return await loadOlderViewerImagesPage(session, fetchImageMessages)
    } catch (err) {
        console.error('图片查看器加载更早聊天图片失败:', err)
        return { urls: [], hasMore: session.hasMore, reachedScanLimit: false, error: true }
    }
})
ipcMain.on('saveSticker', async (e, url: string) => {
    const { Menu } = require('electron') as typeof import('electron')
    const stickersDir = getStickersDir()
    const subdirs = getStickerGroups()
    const items: Electron.MenuItemConstructorOptions[] = [
        {
            label: '默认',
            click: async () => {
                const imgExt = await getImageExt(url)
                download(url, String(new Date().getTime()) + '.' + imgExt, stickersDir)
            },
        },
    ]
    for (const dir of subdirs) {
        items.push({
            label: dir,
            click: async () => {
                const imgExt = await getImageExt(url)
                download(url, String(new Date().getTime()) + '.' + imgExt, path.join(stickersDir, dir))
            },
        })
    }
    Menu.buildFromTemplate(items).popup({ window: BrowserWindow.fromWebContents(e.sender) })
})
export default openImage
