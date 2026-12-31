/**
 * 所有的全局配置文件里面的东西还有初始设置啥的都在这里面
 */
import AllConfig from '@icalingua/types/AllConfig'
import Aria2Config from '@icalingua/types/Aria2Config'
import LoginForm from '@icalingua/types/LoginForm'
import OnlineStatusType from '@icalingua/types/OnlineStatusType'
import WinSize from '@icalingua/types/WinSize'
import { app, screen } from 'electron'
import fs from 'fs'
import path from 'path'
import YAML from 'yaml'
import argv from './argv'
import migrateData from './migrateData'

const configFilePath = argv.config || path.join(app.getPath('userData'), 'config.yaml')
const oldConfigFilePath = argv.config || path.join(app.getPath('userData'), '../electron-qq/config.yaml')

let config: AllConfig

type WinSizeMinimum = Pick<WinSize, 'width' | 'height'>

export const MAIN_WINDOW_MIN_SIZE: WinSizeMinimum = {
    width: 800,
    height: 600,
}
export const IMAGE_VIEWER_MIN_SIZE: WinSizeMinimum = {
    width: 480,
    height: 320,
}

export const ensureWinSizeMinimum = (winSize: WinSize, minimum: WinSizeMinimum) => {
    if (!Number.isFinite(winSize.width) || winSize.width < minimum.width) winSize.width = minimum.width
    if (!Number.isFinite(winSize.height) || winSize.height < minimum.height) winSize.height = minimum.height
    return winSize
}

export const saveConfigFile = () => {
    ensureWinSizeMinimum(config.winSize, MAIN_WINDOW_MIN_SIZE)
    ensureWinSizeMinimum(config.imageViewerSize, IMAGE_VIEWER_MIN_SIZE)
    fs.writeFileSync(configFilePath, YAML.stringify(config), 'utf8')
}
/**
 * 要记得保存哦
 */
export const getConfig = () => config

const emptyLoginForm: LoginForm = {
    mdbConnStr: 'mongodb://localhost',
    rdsHost: '127.0.0.1',
    storageType: 'sqlite',
    sqlHost: '127.0.0.1',
    sqlUsername: '',
    sqlPassword: '',
    sqlDatabase: '',
    username: '',
    password: '',
    protocol: 64,
    autologin: false,
    onlineStatus: OnlineStatusType.Online,
    signAPIAddress: '',
    signAPIKey: '',
    forceAlgoT544: false,
    useNT: true,
    forceWt: false,
    apkInfo: '',
}
const defaultAria2Config: Aria2Config = {
    enabled: false,
    slient: false,
    host: '127.0.0.1',
    port: 6800,
    secure: false,
    allowSelfSigned: false,
    secret: '',
    path: '/jsonrpc',
}
const size = screen.getPrimaryDisplay().size
const defaultWinSize: WinSize = {
    height: Math.max(size.height - 200, MAIN_WINDOW_MIN_SIZE.height),
    width: Math.max(MAIN_WINDOW_MIN_SIZE.width, Math.min(size.width - 300, 1440)),
    max: false,
}
const defaultImageViewerSize: WinSize = {
    width: 800,
    height: 600,
    max: false,
}
const defaultConfig: AllConfig = {
    privateKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    server: '',
    account: emptyLoginForm,
    priority: 3,
    notificationMode: 'priority',
    aria2: defaultAria2Config,
    darkTaskIcon: 'auto',
    winSize: defaultWinSize,
    socketIo: '',
    adapter: 'oicq',
    fetchHistoryOnChatOpen: false,
    //给 @rain15z3 一点面子，而且第一次用的人也没有本地表情
    lastUsedStickerType: 'remote',
    keyToSendMessage: 'Enter',
    clearRoomsBehavior: 'disabled',
    theme: 'auto',
    uiStyle: 'classic',
    wallpaper: { source: 'builtin' },
    updateCheck: 'ask',
    disableBridgeVersionCheck: false,
    shortcuts: {},
    zoomFactor: 100,
    debugmode: false,
    anonymous: false,
    linkify: true,
    roomPanelAvatarOnly: false,
    roomPanelWidth: null,
    sendRawMessage: false,
    custom: false,
    fetchHistoryOnStart: false,
    showAppMenu: true,
    optimizeMethod: 'infinite-loading',
    silentFetchHistory: false,
    hideChatImageByDefault: false,
    useChatImageThumbnail: false,
    hideChatVideoByDefault: false,
    playChatVideoInNewWindow: true,
    disableChatGroups: false,
    singleImageMode: false,
    disableChatGroupsRedPoint: false,
    countAtAllInChatGroups: true,
    localImageViewerByDefault: false,
    disableQLottie: false,
    disableNotification: false,
    lockPassword: '',
    useSinglePanel: false,
    disableAtAll: false,
    removeGroupNameEmotes: false,
    usePanguJsSend: false,
    usePanguJsRecv: false,
    descSortStickersByTime: true,
    sortRoomsByPriority: false,
    sendSilkAudio: true,
    disableChooseFileType: false,
    disableImgViewTouchPad: false,
    externalGfsBrowser: '',
    imageViewerSize: defaultImageViewerSize,
    hideTray: false,
    hideTitleBar: false,
    disableQuitShortcut: false,
    stickerPanelBottom: false,
    stickerPanelHeight: 320,
    compressImages: false,
    bridgeLocalDatabaseSync: false,
    bridgeStickerSync: false,
    downloadPath: '',
}
if (!fs.existsSync(configFilePath) && fs.existsSync(oldConfigFilePath)) {
    migrateData()
}

const oldDatabasesPath = path.join(app.getPath('userData'), 'databases')
const newDatabasesPath = path.join(app.getPath('userData'), 'data', 'databases')
if (fs.existsSync(oldDatabasesPath)) {
    // Chromium 128 (Electron 32) 起弃用 databases 目录并且会直接删除导致数据丢失
    // 所以这里需要迁移数据
    if (!fs.existsSync(newDatabasesPath)) {
        fs.mkdirSync(newDatabasesPath, { recursive: true })
    }
    for (const file of fs.readdirSync(oldDatabasesPath)) {
        if (file.startsWith('eqq')) {
            const oldDatabaseFilePath = path.join(oldDatabasesPath, file)
            const newDatabaseFilePath = path.join(newDatabasesPath, file)
            if (fs.existsSync(newDatabaseFilePath)) {
                fs.renameSync(newDatabaseFilePath, newDatabaseFilePath + '.' + Date.now() + '.bak')
            }
            fs.renameSync(oldDatabaseFilePath, newDatabaseFilePath)
        }
    }
}

if (fs.existsSync(configFilePath)) {
    config = YAML.parse(fs.readFileSync(configFilePath, 'utf8'))
    for (const i in defaultConfig) {
        //检查目前的配置文件是否完整，用于升级的情况
        if (!(i in config)) {
            config[i] = defaultConfig[i]
        }
    }
    for (const i in emptyLoginForm) {
        if (!(i in config['account'])) {
            config['account'][i] = emptyLoginForm[i]
        }
    }
    for (const i in defaultAria2Config) {
        if (!(i in config['aria2'])) {
            config['aria2'][i] = defaultAria2Config[i]
        }
    }
    for (const i in defaultWinSize) {
        if (!(i in config['winSize'])) {
            config['winSize'][i] = defaultWinSize[i]
        }
    }
    ensureWinSizeMinimum(config.winSize, MAIN_WINDOW_MIN_SIZE)
    if (!config['imageViewerSize']) {
        config['imageViewerSize'] = defaultImageViewerSize
    } else {
        for (const i in defaultImageViewerSize) {
            if (!(i in config['imageViewerSize'])) {
                config['imageViewerSize'][i] = defaultImageViewerSize[i]
            }
        }
    }
    ensureWinSizeMinimum(config.imageViewerSize, IMAGE_VIEWER_MIN_SIZE)

    if (typeof config.darkTaskIcon === 'boolean') config.darkTaskIcon = config.darkTaskIcon ? 'true' : 'false'
    saveConfigFile()
} else {
    config = defaultConfig
    saveConfigFile()
}
