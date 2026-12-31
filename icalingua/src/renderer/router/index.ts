import FlashTransferManager from '../views/FlashTransferManager.vue'
import FlashTransferDetail from '../views/FlashTransferDetail.vue'
import Vue from 'vue'
import Router from 'vue-router'
import ChatView from '../views/ChatView.vue'
import HistoryView from '../views/HistoryView.vue'
import LoginView from '../views/LoginView.vue'
import Aria2Settings from '../views/Aria2Settings.vue'
import IgnoreManage from '../views/IgnoreManageView.vue'
import GroupNickEdit from '../views/GroupNickEdit.vue'
import RemarkNameEdit from '../views/RemarkNameEdit.vue'
import FriendRequest from '../views/FriendRequest.vue'
import KickAndExit from '../views/KickAndExit.vue'
import OpenForward from '../views/OpenForward.vue'
import MuteUser from '../views/MuteUser.vue'
import MakeForward from '../views/MakeForward.vue'
import UnlockView from '../views/UnlockView.vue'
import SetLockPasswordView from '../views/SetLockPasswordView.vue'
import CardSourceView from '../views/CardSourceView.vue'
import DeviceManager from '../views/DeviceManager.vue'
import FavoritesManager from '../views/FavoritesManager.vue'
import ChatWindowView from '../views/ChatWindowView.vue'
import ImageGalleryView from '../views/ImageGalleryView.vue'
import MemberHistoryView from '../views/MemberHistoryView.vue'
import MessageSearchView from '../views/MessageSearchView.vue'
import SettingsView from '../views/SettingsView.vue'

Vue.use(Router)

// Use toolWindow for simple forms and workspace for views that manage their own padding.
const workspace = { appClass: 'window-surface' }
const toolWindow = { ...workspace, viewClass: 'tool-window' }
const chatWindow = { viewClass: 'glass-chat' }

export default new Router({
    routes: [
        { path: '/flashTransfer', name: 'flash-transfer-manager', component: FlashTransferManager, meta: workspace },
        {
            path: '/flashTransfer/detail',
            name: 'flash-transfer-detail',
            component: FlashTransferDetail,
            meta: workspace,
        },
        {
            path: '/main',
            name: 'chat-page',
            component: ChatView,
        },
        {
            path: '/groupNickEdit/:gin/:gn/:nick',
            name: 'group-nick-edit-page',
            component: GroupNickEdit,
            meta: toolWindow,
        },
        {
            path: '/remarkNameEdit/:uin/:gin/:name/:remark',
            name: 'remark-name-edit-page',
            component: RemarkNameEdit,
            meta: toolWindow,
        },
        {
            path: '/kickAndExit/:action/:gin/:uin/:groupName/:userName',
            name: 'lick-and-exit-confirm-page',
            component: KickAndExit,
            meta: toolWindow,
        },
        {
            path: '/muteUser/:gin/:uin/:groupName/:userName/:anonymousflag',
            name: 'mute-user-confirm-page',
            component: MuteUser,
            meta: toolWindow,
        },
        {
            path: '/history',
            name: 'history-page',
            component: HistoryView,
            meta: { appClass: 'glass-chat history-window' },
        },
        {
            path: '/login',
            name: 'login-page',
            component: LoginView,
        },
        {
            path: '/aria2',
            name: 'aria2-page',
            component: Aria2Settings,
            meta: toolWindow,
        },
        {
            path: '/settings',
            name: 'settings-page',
            component: SettingsView,
            meta: workspace,
        },
        {
            path: '/ignoreManage',
            name: 'ignore-manage-page',
            component: IgnoreManage,
            meta: toolWindow,
        },
        {
            path: '/friendRequest',
            name: 'friend-request-page',
            component: FriendRequest,
            meta: toolWindow,
        },
        {
            path: '/openForward',
            name: 'open-forward-page',
            component: OpenForward,
            meta: toolWindow,
        },
        {
            path: '/makeForward',
            name: 'make-forward-page',
            component: MakeForward,
            meta: toolWindow,
        },
        {
            path: '/unlock',
            name: 'unlock-page',
            component: UnlockView,
            meta: toolWindow,
        },
        {
            path: '/setLockPassword',
            name: 'set-lock-password-page',
            component: SetLockPasswordView,
            meta: toolWindow,
        },
        {
            path: '/cardSource',
            name: 'card-source-page',
            component: CardSourceView,
        },
        {
            path: '/deviceManager',
            name: 'device-manager-page',
            component: DeviceManager,
            meta: toolWindow,
        },
        {
            path: '/favorites',
            name: 'favorites-manager-page',
            component: FavoritesManager,
            meta: workspace,
        },
        {
            path: '/chatWindow/:roomId',
            name: 'chat-window-page',
            component: ChatWindowView,
            meta: chatWindow,
        },
        {
            path: '/imageGallery/:roomId/:roomName',
            name: 'image-gallery-page',
            component: ImageGalleryView,
            meta: workspace,
        },
        {
            path: '/memberHistory',
            name: 'member-history-page',
            component: MemberHistoryView,
            meta: chatWindow,
        },
        {
            path: '/messageSearch',
            name: 'message-search-page',
            component: MessageSearchView,
            meta: workspace,
        },
    ],
})
