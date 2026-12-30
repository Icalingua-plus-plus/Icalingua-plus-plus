import { app, Menu, protocol } from 'electron'
import { destroyWindow, getLoginWindow, showLoginWindow, tryToShowAllWindows } from './utils/windowManager'
import { createBot, logOut } from './ipc/botAndStorage'
import { getConfig } from './utils/configManager'
import { startNoctaliaServer, stopNoctaliaServer } from './utils/noctaliaServer'
import repl from 'repl'
import { registerWallpaper } from './ipc/wallpaper'

require('./utils/configManager')
require('./ipc/system')
require('./ipc/botAndStorage')
require('./ipc/openImage')
app.setAppUserModelId('Icalingua++')
app.setAsDefaultProtocolClient('icalingua')
startNoctaliaServer()
registerWallpaper()
protocol.registerBufferProtocol('jsbridge', () => {})
if (process.env.NODE_ENV === 'development')
    protocol.registerFileProtocol('file', (request, cb) => {
        const pathname = request.url.replace('file:///', '')
        cb(pathname)
    })
if (getConfig().account.autologin || getConfig().adapter === 'socketIo') {
    if (getConfig().account.autologin) showLoginWindow() && getLoginWindow().hide()
    createBot(getConfig().account)
} else {
    showLoginWindow()
}

app.on('activate', tryToShowAllWindows)

app.on('window-all-closed', () => {
    logOut()
    setTimeout(() => {
        app.quit()
    }, 1000)
})

app.on('second-instance', (_event, argv) => {
    // 处理协议 URL
    const protocolUrl = argv.find((arg) => arg.startsWith('icalingua:'))
    if (protocolUrl) {
        import('./utils/protocolHandler').then(({ handleProtocolUrl }) => {
            handleProtocolUrl(protocolUrl)
        })
    } else {
        // 没有协议 URL 时才弹出窗口（双开时的行为）
        tryToShowAllWindows()
    }
})

app.on('before-quit', () => {
    logOut()
    stopNoctaliaServer()
    destroyWindow()
})

app.on('will-quit', () => {
    logOut()
    destroyWindow()
})

repl.start('icalingua> ')
