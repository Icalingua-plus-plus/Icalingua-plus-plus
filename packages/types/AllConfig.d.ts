import Aria2Config from '@icalingua/types/Aria2Config'
import LoginForm from '@icalingua/types/LoginForm'
import WinSize from '@icalingua/types/WinSize'

export type BuiltinWallpaper = 'coast' | 'summit' | 'forest' | 'lake'
export type WallpaperAction = BuiltinWallpaper | 'get' | 'custom' | 'bing' | 'next' | 'pause' | 'resume' | 'reset'
export type Wallpaper = {
    source: 'builtin' | 'custom' | 'bing'
    builtin?: BuiltinWallpaper
    file?: string
    title?: string
    credit?: string
    paused?: boolean
    bingId?: string
    latestId?: string
    checkedDay?: string
}

type AllConfig = {
    account: LoginForm
    priority: 1 | 2 | 3 | 4 | 5
    notificationMode: 'priority' | 'qq'
    aria2: Aria2Config
    darkTaskIcon: 'auto' | 'true' | 'false'
    winSize: WinSize
    socketIo: string
    adapter: 'oicq' | 'socketIo' | 'readOnly'
    server: string
    privateKey: string
    fetchHistoryOnChatOpen: boolean
    lastUsedStickerType: 'face' | 'remote' | 'stickers' | 'emojis'
    keyToSendMessage: 'Enter' | 'CtrlEnter' | 'ShiftEnter'
    clearRoomsBehavior: 'AllUnpined' | '1WeekAgo' | '1DayAgo' | '1HourAgo' | 'disabled'
    theme: string
    uiStyle: 'classic' | 'glass'
    wallpaper: Wallpaper
    updateCheck: 'ask' | boolean
    disableBridgeVersionCheck: boolean
    shortcuts: { [key: string]: number }
    zoomFactor: number
    debugmode: boolean
    anonymous: boolean
    linkify: boolean
    roomPanelAvatarOnly: boolean
    roomPanelWidth: number
    sendRawMessage: boolean
    custom: boolean
    fetchHistoryOnStart: boolean
    showAppMenu: boolean
    optimizeMethod: string
    silentFetchHistory: boolean
    hideChatImageByDefault: boolean
    useChatImageThumbnail: boolean
    hideChatVideoByDefault: boolean
    playChatVideoInNewWindow: boolean
    disableChatGroups: boolean
    singleImageMode: boolean
    disableChatGroupsRedPoint: boolean
    countAtAllInChatGroups: boolean
    localImageViewerByDefault: boolean
    disableQLottie: boolean
    disableNotification: boolean
    lockPassword: string
    useSinglePanel: boolean
    disableAtAll: boolean
    removeGroupNameEmotes: boolean
    usePanguJsSend: boolean
    usePanguJsRecv: boolean
    descSortStickersByTime: boolean
    sortRoomsByPriority: boolean
    sendSilkAudio: boolean
    disableChooseFileType: boolean
    disableImgViewTouchPad: boolean
    externalGfsBrowser: string
    imageViewerSize: WinSize
    hideTray: boolean
    hideTitleBar: boolean
    disableQuitShortcut: boolean
    stickerPanelBottom: boolean
    stickerPanelHeight: number
    compressImages: boolean
    bridgeLocalDatabaseSync: boolean
    bridgeStickerSync: boolean
    downloadPath: string
}

export default AllConfig
