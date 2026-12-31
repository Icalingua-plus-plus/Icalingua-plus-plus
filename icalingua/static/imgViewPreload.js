const { ipcRenderer } = require('electron')

ipcRenderer.on('imageViewer:theme', (_, glass, dark) => {
    const root = document.documentElement
    root.dataset.colorScheme = dark ? 'dark' : 'light'
    root.toggleAttribute('data-chat-glass', glass)
    window.dispatchEvent(new Event('viewer-theme-change'))
})

window.copyImage = (url) => ipcRenderer.send('copyImage', url)
window.saveSticker = (url) => ipcRenderer.send('saveSticker', url)
window.downloadImage = (url, saveAs = false) => ipcRenderer.send('downloadImage', url, saveAs)
window.getNTPicURLbyFileid = (fileId, appid) => ipcRenderer.invoke('getNTPicURLbyFileid', fileId, appid)
window.loadOlderViewerImages = () => ipcRenderer.invoke('imageViewer:loadOlderImages')

// 在 preload 阶段立即注册初始化监听，避免 did-finish-load 与页面脚本执行之间产生竞态丢包
let cachedInitPayload = null
let initListener = null

ipcRenderer.on('imageViewer:init', (_, payload) => {
    cachedInitPayload = payload
    if (typeof initListener === 'function') {
        initListener(payload)
    }
})

window.onImageViewerInit = (callback) => {
    initListener = callback
    if (cachedInitPayload !== null && typeof callback === 'function') {
        callback(cachedInitPayload)
    }
}
