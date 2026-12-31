<template>
    <div
        v-show="(isMobile && !showRoomsList) || !isMobile || singleRoom"
        class="vac-col-messages"
        :class="{ 'vac-empty-window-drag-region': windowDragEnabled && !room.roomId }"
    >
        <slot v-if="(!rooms.length && !loadingRooms) || (!room.roomId && !loadFirstRoom)" name="no-room-selected">
            <div class="vac-container-center vac-room-empty">
                <div>{{ textMessages.ROOM_EMPTY }}</div>
            </div>
        </slot>

        <room-header
            v-else
            :current-user-id="currentUserId"
            :text-messages="textMessages"
            :single-room="singleRoom"
            :show-rooms-list="showRoomsList"
            :is-mobile="isMobile"
            :room-info="roomInfo"
            :menu-actions="menuActions"
            :room="room"
            :members-count="membersCount"
            :showSinglePanel="showSinglePanel"
            :removeEmotes="removeHeaderEmotes"
            :window-drag-enabled="windowDragEnabled"
            @toggle-rooms-list="$emit('toggle-rooms-list')"
            @menu-action-handler="$emit('menu-action-handler', $event)"
            @pokefriend="$emit('pokefriend')"
            @room-menu="roomMenu"
            @open-group-announcements="openGroupAnnouncements"
            @open-group-files="openGroupFiles"
            @open-group-album="openGroupAlbum"
            @open-group-essence="openGroupEssence"
            @back-contact="$emit('back-contact')"
            @open-group-member-panel="$emit('open-group-member-panel')"
        >
            <template v-for="(index, name) in $scopedSlots" #[name]="data">
                <template v-if="name !== 'messages-top'">
                    <slot :name="name" v-bind="data" />
                </template>
            </template>
        </room-header>

        <MessageReactionPicker
            v-if="reactionPickerMessage"
            :key="reactionPicker.messageId + ':' + reactionPicker.x + ':' + reactionPicker.y"
            :x="reactionPicker.x"
            :y="reactionPicker.y"
            :reactions="reactionPickerMessage.emoji_reactions"
            @pick="pickMessageReaction"
            @close="reactionPicker = null"
        />

        <div ref="scrollContainer" class="vac-container-scroll" @scroll="containerScroll">
            <slot name="messages-top" />
            <loader :show="loadingMessages" />
            <div
                ref="messagesContainer"
                class="vac-messages-container"
                @mousedown.left="startMouseSelect"
                @dragstart="$event.stopPropagation()"
            >
                <div v-if="mouseSelecting" ref="mouseSelectArea" class="vac-mouse-select-area"></div>
                <div :class="{ 'vac-messages-hidden': loadingMessages }">
                    <transition name="vac-fade-message">
                        <div v-if="showNoMessages" class="vac-text-started">
                            <slot name="messages-empty">
                                {{ textMessages.MESSAGES_EMPTY }}
                            </slot>
                        </div>
                        <div v-if="showMessagesStarted" class="vac-text-started">
                            {{ textMessages.CONVERSATION_STARTED }}
                            {{ messages[0].date }}
                        </div>
                    </transition>
                    <transition name="vac-fade-message">
                        <infinite-loading
                            v-if="messages.length && optimizeMethod === 'none' && $route.name !== 'history-page'"
                            :class="{ 'vac-infinite-loading': !messagesLoaded }"
                            spinner="spiral"
                            direction="top"
                            :distance="40"
                            @infinite="_loadMoreMessages"
                        >
                            <div slot="spinner">
                                <loader :show="true" :infinite="true" />
                            </div>
                            <div slot="no-results" />
                            <div slot="no-more" />
                        </infinite-loading>
                    </transition>
                    <transition name="vac-fade-message">
                        <infinite-loading
                            v-if="
                                messages.length &&
                                optimizeMethod === 'infinite-loading' &&
                                !(messagesLoaded && visibleViewport.head === 0)
                            "
                            :class="{ 'vac-infinite-loading': !(messagesLoaded && visibleViewport.head === 0) }"
                            spinner="spiral"
                            direction="top"
                            :distance="40"
                            @infinite="loadHeadMessages"
                        >
                            <div slot="spinner">
                                <loader :show="true" :infinite="true" />
                            </div>
                            <div slot="no-results" />
                            <div slot="no-more" />
                        </infinite-loading>
                    </transition>
                    <transition-group :key="roomId" name="vac-fade-message">
                        <div
                            v-for="(m, i) in messages.slice(visibleViewport.head, visibleViewport.tail)"
                            :key="messageKey ? messageKey(m) : m._id"
                            class="vac-message-item"
                            :data-message-index="i + visibleViewport.head"
                            :data-message-key="messageKey ? messageKey(m) : null"
                            @dblclick="replyMessage(m, $event)"
                        >
                            <message
                                :current-user-id="currentUserId"
                                :message="m"
                                :date-refresh-key="dateRefreshKey"
                                :show-date="
                                    i + visibleViewport.head > 0 &&
                                    m.date !== messages[i + visibleViewport.head - 1].date
                                "
                                :message-offset="
                                    i + visibleViewport.head > 0 &&
                                    m.senderId !== messages[i + visibleViewport.head - 1].senderId
                                "
                                :audio-session="getAudioSession(m)"
                                :edited-message="editedMessage"
                                :room-users="room.users"
                                :text-messages="textMessages"
                                :show-new-messages-divider="
                                    (showNewMessagesDivider || unreadDividerTargetId !== null) &&
                                    unreadDividerMessageId !== null &&
                                    String(unreadDividerMessageId) === String(m._id)
                                "
                                :text-formatting="textFormatting"
                                :showForwardPanel="showForwardPanel"
                                :selected="selectedMessageIds.has(String(m._id))"
                                :linkify="linkify"
                                :forward-res-id="forwardResId"
                                :usePanguJs="usePanguJsRecv"
                                @open-file="openFile"
                                @ctx="msgctx($event, m)"
                                :can-react="canReactToMessage(m)"
                                @toggle-reaction="toggleMessageReaction(m, $event)"
                                @avatar-ctx="avatarCtx(m, $event)"
                                @download-image="$emit('download-image', $event)"
                                @open-image="openMessageImage"
                                @poke="$emit('pokegroup', m.senderId)"
                                @open-forward="$emit('open-forward', $event)"
                                @start-chat="(e, f) => $emit('start-chat', e, f)"
                                @add-msg-to-forward="addmsgToForward"
                                @del-msg-to-forward="delmsgToForward"
                                @scroll-to-message="(id) => scrollToMessage(id, true)"
                                @reply="replyMessage(m, $event)"
                                @inline-command="useMessageInlineCommand(m, $event)"
                                :hide-chat-image-by-default="hideChatImageByDefault"
                                :use-chat-image-thumbnail="useChatImageThumbnail"
                                :hide-chat-video-by-default="hideChatVideoByDefault"
                                :play-chat-video-in-new-window="playChatVideoInNewWindow"
                                :local-image-viewer-by-default="localImageViewerByDefault"
                                :disableQLottie="disableQLottie"
                                :record-path="recordPath"
                                :isSteamVrRunning="isSteamVrRunning"
                            />
                        </div>
                    </transition-group>
                    <transition name="vac-fade-message">
                        <infinite-loading
                            v-if="
                                (visibleViewport.tail !== messages.length || canLoadAfter) &&
                                optimizeMethod === 'infinite-loading'
                            "
                            :key="'tail-' + canLoadAfter"
                            :class="{
                                'vac-infinite-loading-bottom': visibleViewport.tail !== messages.length || canLoadAfter,
                            }"
                            spinner="spiral"
                            direction="bottom"
                            :distance="100"
                            @infinite="loadTailMessages"
                        >
                            <div slot="spinner">
                                <loader :show="true" :infinite="true" />
                            </div>
                            <div slot="no-results" />
                            <div slot="no-more" />
                        </infinite-loading>
                    </transition>
                </div>
            </div>
        </div>
        <div v-if="!loadingMessages">
            <transition name="vac-bounce">
                <div v-if="lastUnreadAt" class="vac-icon-last-at-message" @click="scrollToLastAtMessage">
                    <transition name="vac-bounce">
                        <div v-if="lastUnreadAt" class="vac-badge-counter vac-messages-count">@</div>
                    </transition>
                    <slot name="scroll-icon">
                        <svg-icon name="dropdown" style="transform: rotate(180deg)" />
                    </slot>
                </div>
            </transition>
            <transition name="vac-bounce">
                <div
                    v-if="!lastUnreadAt && lastUnreadCount >= 10"
                    class="vac-icon-last-message"
                    @click="scrollToLastMessage"
                >
                    <transition name="vac-bounce">
                        <div v-if="!lastUnreadAt && lastUnreadCount" class="vac-badge-counter vac-messages-count">
                            {{ lastUnreadCount }}
                        </div>
                    </transition>
                    <slot name="scroll-icon">
                        <svg-icon name="dropdown" style="transform: rotate(180deg)" />
                    </slot>
                </div>
            </transition>
            <transition name="vac-bounce">
                <div
                    v-if="
                        scrollIcon ||
                        pendingMessagesCount ||
                        (visibleViewport.tail !== messages.length && messages.length !== 0)
                    "
                    class="vac-icon-scroll"
                    @click="scrollToBottom"
                >
                    <transition name="vac-bounce">
                        <div v-if="newMessagesCount" class="vac-badge-counter vac-messages-count">
                            {{ newMessagesCount }}
                        </div>
                    </transition>
                    <slot name="scroll-icon">
                        <svg-icon name="dropdown" param="scroll" />
                    </slot>
                </div>
            </transition>
        </div>
        <div
            v-show="hasValidRoom"
            ref="roomFooter"
            class="vac-room-footer"
            :class="{ 'vac-app-box-shadow': (showFooter && (messageReply || editAndResend)) || showForwardPanel }"
        >
            <room-message-reply
                v-show="showFooter"
                :room="room"
                :message-reply="messageReply"
                :linkify="linkify"
                :showForwardPanel="showForwardPanel"
                :usePanguJs="usePanguJsRecv"
                :use-chat-image-thumbnail="useChatImageThumbnail"
                @reset-message="resetMessage"
                @open-forward="$emit('open-forward', $event)"
            >
                <template v-for="(index, name) in $scopedSlots" #[name]="data">
                    <template v-if="name !== 'messages-top'">
                        <slot :name="name" v-bind="data" />
                    </template>
                </template>
            </room-message-reply>
            <RoomForwardMessage
                :showForwardPanel="showForwardPanel"
                :msgsToForward="msgsToForward"
                v-on="$listeners"
                @close-forward-panel="closeForwardPanel"
                :account="account"
                :username="username"
                :roomId="roomId"
                :standalone="standalone"
            />
            <div
                v-glass-lens="16"
                class="vac-edit-notice"
                style="padding-top: 10px; padding-left: 10px; color: var(--panel-color-desc)"
                v-if="editAndResend"
                v-show="showFooter"
            >
                编辑重发
            </div>

            <!-- 待发送附件预览条：位于输入框上方，统一展示图片与文件 -->
            <transition name="vac-slide-up">
                <div v-if="files.length && showFooter" v-glass-lens="16" class="vac-attached-images-bar">
                    <div class="vac-attached-images-list" @wheel.prevent="onImageListWheel">
                        <template v-for="(file, idx) in files">
                            <div v-if="isAttachedImage(file)" :key="idx" class="vac-attached-image-item">
                                <img :src="file.localUrl || file.url" @click="openImage(file.localUrl || file.url)" />
                                <div class="vac-attached-image-remove" @click="removeFile(idx)">
                                    <svg-icon name="close" param="image" />
                                </div>
                            </div>
                            <div v-else :key="idx" class="vac-attached-file-item" :title="getAttachedFileName(file)">
                                <div class="vac-attached-file-icon">
                                    <svg-icon :name="isAttachedAudio(file) ? 'microphone' : 'file'" />
                                </div>
                                <div class="vac-attached-file-meta">
                                    <div class="vac-attached-file-name">{{ getAttachedFileName(file) }}</div>
                                    <div v-if="formatAttachedFileSize(file.size)" class="vac-attached-file-size">
                                        {{ formatAttachedFileSize(file.size) }}
                                    </div>
                                </div>
                                <div class="vac-attached-image-remove" @click="removeFile(idx)">
                                    <svg-icon name="close" param="image" />
                                </div>
                            </div>
                        </template>
                    </div>
                    <div class="vac-icon-reply">
                        <div class="vac-svg-button" @click="resetMediaFile">
                            <svg-icon name="close-outline" />
                        </div>
                    </div>
                </div>
            </transition>

            <div v-glass-lens="22" class="vac-box-footer" v-show="showFooter">
                <el-dialog
                    title="发送语音"
                    :visible.sync="audioDialogVisible"
                    width="360px"
                    append-to-body
                    :close-on-click-modal="false"
                    :close-on-press-escape="false"
                    :show-close="!isAudioSending"
                    @close="handleAudioDialogClose"
                >
                    <div class="vac-audio-dialog-body">
                        <div class="vac-audio-dialog-status">
                            <span v-if="isAudioRecording" class="vac-audio-recording-dot"></span>
                            <i v-else-if="isAudioStarting" class="el-icon-loading"></i>
                            <span>{{ audioRecordingStatus }}</span>
                            <strong>{{ formatAudioDuration(audioDuration) }}</strong>
                        </div>

                        <p v-if="isAudioStarting || isAudioRecording" class="vac-audio-dialog-hint">
                            {{ audioRecordingHint }}
                        </p>
                        <message-audio
                            v-else-if="audioRecordUrl"
                            class="vac-audio-preview"
                            :src="audioRecordUrl"
                            :audio-session="audioPreviewSession"
                        />
                    </div>

                    <span slot="footer" class="dialog-footer">
                        <template v-if="isAudioStarting || isAudioRecording">
                            <el-button @click="cancelAudioRecording">取消</el-button>
                            <el-button
                                type="primary"
                                :loading="isAudioStarting"
                                :disabled="isAudioStarting"
                                @click="stopAudioRecording"
                            >
                                完成
                            </el-button>
                        </template>
                        <template v-else>
                            <el-button :disabled="isAudioSending" @click="cancelAudioRecording">取消</el-button>
                            <el-button :disabled="isAudioSending" @click="reRecordAudio">重录</el-button>
                            <el-button
                                type="primary"
                                :loading="isAudioSending"
                                :disabled="isAudioSending"
                                @click="sendAudioRecording"
                            >
                                发送
                            </el-button>
                        </template>
                    </span>
                </el-dialog>

                <transition name="vac-fade-search-input">
                    <SearchInput
                        ref="quickface"
                        v-show="isQuickFaceOn"
                        v-slot="{ id, name }"
                        virtual-scroll
                        :list="faceNames"
                        description="face(s)"
                        searchMethod="startsWith"
                        inputSize="80"
                        @cancel="closeQuickFace"
                        @confirm="useQuickFace"
                    >
                        <p>{{ name }}</p>
                        <img :src="`file://${faceDir}/${id}`" />
                    </SearchInput>
                </transition>

                <transition name="vac-fade-search-input">
                    <SearchInput
                        ref="quickat"
                        v-show="isQuickAtOn && room.roomId < 0"
                        v-slot="{ id, name }"
                        :count-excluded-ids="[0]"
                        virtual-scroll
                        :list="
                            groupMembers
                                ? groupMembers.map(({ card, nickname, user_id }) => [
                                      card || nickname || String(user_id),
                                      user_id,
                                  ])
                                : []
                        "
                        description="member(s)"
                        searchMethod="includes"
                        inputSize="280"
                        @cancel="closeQuickAt"
                        @confirm="useQuickAt"
                        @nomatch="nomatchQuickAt"
                    >
                        <el-avatar
                            v-if="id !== 0"
                            class="quick-at-avatar"
                            size="small"
                            :src="`https://q1.qlogo.cn/g?b=qq&nk=${id}&s=40`"
                        />
                        <p class="quick-at-name" :title="name">{{ name }}</p>
                        <p v-if="id !== 0" class="quick-at-id">{{ id }}</p>
                    </SearchInput>
                </transition>

                <textarea
                    ref="roomTextarea"
                    :placeholder="textMessages.TYPE_MESSAGE"
                    class="vac-textarea"
                    :class="{
                        'vac-textarea-outline': editAndResend,
                    }"
                    @input="onChangeInput"
                    @keydown="onTextareaKeydown"
                    @click.right="textctx"
                    spellcheck="false"
                />

                <div class="vac-icon-textarea">
                    <div v-if="editAndResend || isSteamVrRunning" class="vac-svg-button" @click="resetMessage">
                        <slot name="edit-close-icon">
                            <svg-icon name="close-outline" class="icon-fill" />
                        </slot>
                    </div>

                    <div
                        v-if="isSteamVrRunning"
                        class="vac-svg-button"
                        @click="paste"
                        style="width: 38px; height: 24px; display: flex; justify-content: center; align-items: center"
                    >
                        <img :src="pasteIcon" alt="" style="height: 20px; width: 20px" />
                    </div>

                    <div class="vac-svg-button" @click="$emit('stickers-panel')" @click.right="stickersMenu($event)">
                        <svg-icon name="emoji" />
                    </div>

                    <div
                        v-if="showAudio"
                        class="vac-svg-button vac-record-button"
                        :class="{
                            'vac-recording': isAudioRecording,
                            'vac-recording-pending': isAudioStarting || isAudioSending,
                        }"
                        :title="isAudioStarting ? '正在启动麦克风' : isAudioRecording ? '停止录音' : '录音'"
                        @click="toggleAudioRecording"
                    >
                        <slot name="audio-icon">
                            <svg-icon :name="isAudioRecording ? 'microphone-off' : 'microphone'" />
                        </slot>
                    </div>

                    <el-popover placement="top" trigger="hover" popper-class="file-send-menu">
                        <div
                            slot="reference"
                            v-if="showFiles"
                            class="vac-svg-button"
                            @click="launchFilePicker(false)"
                            @click.right="launchFilePicker(true)"
                        >
                            <slot name="paperclip-icon">
                                <svg-icon name="paperclip" />
                            </slot>
                        </div>
                        <el-button
                            type="text"
                            icon="el-icon-picture-outline"
                            @click="launchFilePicker(false)"
                            style="text-align: center; width: 100%"
                        >
                            识别媒体发送<span class="file-send-hint">图标左键</span>
                        </el-button>
                        <!-- 分割线-->
                        <div
                            class="file-send-divider"
                            style="height: 1px; background-color: #ebebeb; margin: 0 5px"
                        ></div>
                        <el-button
                            type="text"
                            icon="el-icon-paperclip"
                            @click="launchFilePicker(true)"
                            style="text-align: center; width: 100%"
                        >
                            仅以文件发送<span class="file-send-hint">图标右键</span>
                        </el-button>
                    </el-popover>

                    <div v-if="textareaAction" class="vac-svg-button" @click="textareaActionHandler">
                        <slot name="custom-action-icon">
                            <svg-icon name="deleted" />
                        </slot>
                    </div>

                    <input
                        v-if="showFiles"
                        ref="file"
                        type="file"
                        :accept="acceptedFiles"
                        multiple
                        style="display: none"
                        @change="onFileChange($event.target.files)"
                    />

                    <input
                        v-if="showFiles"
                        ref="fileForce"
                        type="file"
                        :accept="acceptedFiles"
                        multiple
                        style="display: none"
                        @change="onFileChange($event.target.files, true)"
                    />

                    <div
                        v-if="showSendIcon"
                        class="vac-svg-button chat-send"
                        title="发送"
                        :class="{ 'vac-send-disabled': isMessageEmpty }"
                        @click.left="sendMessage"
                        @click.middle="sendStructMessage"
                        @click.right="sendStructMessage"
                    >
                        <slot name="send-icon">
                            <svg-icon name="send" :param="isMessageEmpty ? 'disabled' : ''" />
                        </slot>
                    </div>
                </div>
            </div>
        </div>
    </div>
</template>

<script>
import fs from 'fs'
import path from 'path'
import { ipcRenderer, webUtils } from 'electron'

import InfiniteLoading from 'vue-infinite-loading'
import vClickOutside from 'v-click-outside'

import Loader from '../../components/Loader'
import SvgIcon from '../../components/SvgIcon'

import RoomHeader from './RoomHeader'
import RoomMessageReply from './RoomMessageReply'
import RoomForwardMessage from './RoomForwardMessage'
import Message from '../Message/Message'
import MessageAudio from '../Message/MessageAudio'
import MessageReactionPicker from '../Message/MessageReactionPicker'
import SearchInput from '../../../SearchInput'

import faceNames from '../../../../../../static/faceNames'
import getStaticPath from '../../../../../utils/getStaticPath'

import ipc from '../../../../utils/ipc'
import formatFileSize from '../../../../../utils/formatFileSize'
import {
    getFileDisplayName,
    hasMediaCandidate,
    normalizeDroppedFileType,
    splitFileName,
} from '../../../../utils/processFiles'
import { buildRoomViewerImageList } from '../../../../utils/imageVisualKind'
import { createRoomViewerHistoryContext } from '../../../../../utils/imageViewerHistory'
import { toQqImageOriginalUrl } from '../../../../utils/qqImageUrl'
import { playMessageDissolve } from '../../../../utils/messageDissolveEffect'
import { compareMessageOrder, messageIdKey } from '../../../../utils/messageOrder'
import { glassEnabled, whileGlassActive } from '../../../../utils/chatSurface'
import { observeGlassFooter } from '../../../../utils/observeGlassFooter'
import { createRendererLifecycleScope } from '../../../../utils/rendererLifecycleScope'
import { detectMobile, iOSDevice } from '../../utils/mobileDetection'
import { isImageFile, isAudioFile } from '../../utils/mediaFile'
import { getOrderedMessageParts } from '../../utils/messageMediaOrder'
import Recorder from '../../utils/recorder'
import groupMemberCache from '@/utils/groupMemberCache'
import { decodeIcalinguaAtName, findIcalinguaAtMarkup } from '../../../../../utils/icalinguaAt'

const faceDir = path.join(getStaticPath(), 'face')
const messageDraftStorageKey = 'icalingua:message-draft'
const messageDraftThrottleMs = 500

/** @type 'Enter'|'CtrlEnter'|'ShiftEnter' */
let keyToSendMessage

// scroll
const scrollOffset = 300

function getCurrentDateKey(date = new Date()) {
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

export default {
    name: 'Room',
    components: {
        InfiniteLoading,
        Loader,
        SvgIcon,
        RoomHeader,
        RoomMessageReply,
        RoomForwardMessage,
        Message,
        MessageAudio,
        MessageReactionPicker,
        SearchInput,
    },
    directives: {
        clickOutside: vClickOutside.directive,
    },
    props: {
        currentUserId: { type: [String, Number], required: true },
        singleRoom: { type: Boolean, required: true },
        showRoomsList: { type: Boolean, required: true },
        isMobile: { type: Boolean, required: true },
        rooms: { type: Array, required: true },
        roomId: { type: [String, Number], required: true },
        loadFirstRoom: { type: Boolean, required: true },
        messages: { type: Array, required: true },
        messageKey: { type: Function, default: null },
        messagesLoaded: { type: Boolean, required: true },
        menuActions: { type: Array, required: true },
        messageActions: { type: Array, required: true },
        showSendIcon: { type: Boolean, required: true },
        showFiles: { type: Boolean, required: true },
        showAudio: { type: Boolean, required: true },
        showEmojis: { type: Boolean, required: true },
        showReactionEmojis: { type: Boolean, required: true },
        showNewMessagesDivider: { type: Boolean, required: true },
        unreadDividerCount: { type: Number, default: 0 },
        unreadDividerTargetId: { type: [String, Number], default: null },
        showFooter: { type: Boolean, required: true },
        showHeader: { type: Boolean, default: true },
        acceptedFiles: { type: String, required: true },
        textFormatting: { type: Boolean, required: true },
        loadingRooms: { type: Boolean, required: true },
        roomInfo: { type: Function, default: null },
        textareaAction: { type: Function, default: null },
        linkify: { type: Boolean, default: true },
        account: { type: Number, required: true },
        username: { type: String, required: true },
        forwardResId: { type: String, required: false },
        lastUnreadCount: { type: Number, required: false, default: 0 },
        lastUnreadAt: { type: Boolean, required: false, default: false },
        showSinglePanel: { type: Boolean, require: true, default: false },
        removeHeaderEmotes: { type: Boolean, required: false, default: false },
        usePanguJsRecv: { type: Boolean, required: false, default: false },
        isSteamVrRunning: { type: Boolean, required: false, default: false },
        canLoadAfter: { type: Boolean, required: false, default: false },
        pendingMessagesCount: { type: Number, required: false, default: 0 },
        standalone: { type: Boolean, default: false },
        windowDragEnabled: { type: Boolean, default: false },
        canLoadImageHistory: { type: Boolean, default: true },
    },
    data() {
        return {
            editedMessage: {},
            messageReply: null,
            messageReactionsEnabled: false,
            reactionPicker: null,
            sendingReactions: new Set(),
            loadingMessages: false,
            loadingHeadMessages: false,
            loadingTailMessages: false,
            files: [],
            attachedObjectUrls: new Set(),
            fileDialog: false,
            emojiOpened: false,
            scrollIcon: false,
            scrollMessagesCount: 0,
            keepKeyboardOpen: false,
            textareaCursorPosition: null,
            textMessages: require('../../locales').default,
            editAndResend: false,
            msgsToForward: [],
            showForwardPanel: false,
            isQuickFaceOn: false,
            isQuickAtOn: false,
            faceNames,
            faceDir,
            groupMembers: null,
            useAtKey: false,
            visibleViewport: {
                head: 0,
                tail: 0,
            },
            onScrolling: null,
            lastScrollPosition: {
                top: 0,
                bottom: 0,
            },
            infiniteState: {
                head: null,
                tail: null,
            },
            optimizeMethod: 'infinite-loading',
            hideChatImageByDefault: false,
            useChatImageThumbnail: true,
            hideChatVideoByDefault: false,
            playChatVideoInNewWindow: null,
            localImageViewerByDefault: false,
            disableQLottie: false,
            recordPath: '',
            mouseSelecting: false,
            mouseSelectArea: null,
            mouseSelectIds: null,
            mouseSelectFrame: null,
            mouseSelectBounds: null,
            isMessageEmpty: true,
            membersCount: 0,
            scrollToBottomTimer: null,
            scrollToBottomGeneration: 0,
            textareaResizeScheduled: false,
            pasteIcon: `file://${__static}/Clipboard.svg`,
            audioSessions: {},
            audioPreviewSession: { audio: new Audio() },
            audioRecorder: null,
            isAudioStarting: false,
            isAudioRecording: false,
            isAudioSending: false,
            audioDialogVisible: false,
            audioRecord: null,
            audioRecordUrl: '',
            audioDuration: 0,
            audioDurationTimer: null,
            audioRecordingStartedAt: 0,
            messageDraftSaveTimer: null,
            pendingMessageDraft: '',
            dateRefreshKey: getCurrentDateKey(),
            dateRefreshTimer: null,
            messageListSnapshot: {
                roomId: this.roomId,
                length: Array.isArray(this.messages) ? this.messages.length : 0,
                firstId: Array.isArray(this.messages) && this.messages.length ? this.messages[0]._id : null,
                lastId:
                    Array.isArray(this.messages) && this.messages.length
                        ? this.messages[this.messages.length - 1]._id
                        : null,
            },
        }
    },
    computed: {
        newMessagesCount() {
            return Math.max(Number(this.scrollMessagesCount) || 0, Number(this.pendingMessagesCount) || 0)
        },
        room() {
            return this.rooms.find((room) => room.roomId === this.roomId) || {}
        },
        canReactInRoom() {
            return (
                this.messageReactionsEnabled &&
                this.room.roomId < 0 &&
                !this.forwardResId &&
                this.$route.name !== 'history-page' &&
                this.$route.name !== 'member-history-page'
            )
        },
        reactionPickerMessage() {
            if (!this.reactionPicker || this.reactionPicker.roomId !== this.room.roomId) return null
            const message = this.findMessageById(this.reactionPicker.messageId)
            return this.canReactToMessage(message) ? message : null
        },
        hasValidRoom() {
            const roomId = Number(this.room.roomId)
            return Number.isFinite(roomId) && roomId !== 0 && Object.keys(this.room).length
        },
        showNoMessages() {
            return this.room.roomId && !this.messages.length && !this.loadingMessages && !this.loadingRooms
        },
        showMessagesStarted() {
            return this.messages.length && this.messagesLoaded && this.visibleViewport.head === 0
        },
        maxViewportLength() {
            const w = window.visualViewport ? window.visualViewport : window
            const height = w.height || w.innerHeight
            // 每条消息估算高度 60px，乘以 5 倍缓冲确保快速滚动不会出现空白
            return Math.ceil(height / 60) * 5
        },
        selectedMessageIds() {
            const ids = new Set()
            for (const message of this.msgsToForward || []) {
                if (message) ids.add(messageIdKey(message._id))
            }
            return ids
        },
        unreadDividerMessageId() {
            if (this.unreadDividerTargetId !== null && this.unreadDividerTargetId !== undefined) {
                const targetId = messageIdKey(this.unreadDividerTargetId)
                const target = this.messages.find((message) => message && messageIdKey(message._id) === targetId)
                return target ? target._id : null
            }

            let remaining = this.unreadDividerCount
            if (remaining <= 0) return null

            for (let index = this.messages.length - 1; index >= 0; index--) {
                const message = this.messages[index]
                if (!message || message.system) continue
                remaining--
                if (remaining === 0) return message._id
            }
            return null
        },
        audioRecordingStatus() {
            if (this.isAudioStarting) return '正在启动麦克风'
            if (this.isAudioRecording) return '正在录音'
            return '录音预览'
        },
        audioRecordingHint() {
            return this.isAudioStarting ? '准备完成后再开始说话' : '点击“完成”结束录音'
        },
        imageFiles() {
            return this.files.filter((file) => this.isAttachedImage(file)).map((file) => file.localUrl || file.url)
        },
    },
    watch: {
        hasValidRoom(val) {
            if (val) this.scheduleTextareaResize()
        },
        showFooter(val) {
            if (val) this.scheduleTextareaResize()
        },
        canLoadAfter(val) {
            if (!val) {
                // 到达最新消息后，向后请求可能返回空页，不能依赖 messages watcher 收尾。
                this.settleTailLoading(false)
                return
            }
            // 当 canLoadAfter 变为 true 且已在底部时，自动触发加载
            if (
                val &&
                this.optimizeMethod === 'infinite-loading' &&
                this.visibleViewport.tail >= this.messages.length
            ) {
                this.$emit('fetch-messages-after')
            }
        },
        loadingMessages(val) {
            if (val) this.infiniteState.head = null
            else if (!val) this.focusTextarea(true)
        },
        visibleViewport: {
            deep: true,
            handler() {
                if (!this.mouseSelecting) return
                this.mouseSelectBounds = null
            },
        },
        async room(newVal, oldVal) {
            if (newVal.roomId !== oldVal.roomId) {
                this.reactionPicker = null
                this.cancelQueuedScrollToBottom()
                if (this.onScrolling !== null) {
                    this.lifecycleScope.cancelTimeout(this.onScrolling)
                    this.onScrolling = null
                }
                this.lastScrollPosition.top = 0
            }
            if (newVal.roomId && newVal.roomId !== oldVal.roomId) {
                this.clearAudioSessions()
                this.loadingMessages = true
                this.scrollIcon = false
                this.scrollMessagesCount = 0
                //this.resetMessage(true)

                this.editAndResend = false
                this.messageReply = null
                this.closeForwardPanel()
                await this.updateGroupMembers()
            } else if (newVal.roomId === 0) {
                this.scrollIcon = false
                this.scrollMessagesCount = 0
            }
        },
        messages(newVal) {
            if (this.mouseSelecting) this.mouseSelectBounds = null
            const currentSnapshot = {
                roomId: this.roomId,
                length: newVal ? newVal.length : 0,
                firstId: newVal && newVal.length ? newVal[0]._id : null,
                lastId: newVal && newVal.length ? newVal[newVal.length - 1]._id : null,
            }
            // Vue can batch in-place appends and array replacements in the same update.
            const previousSnapshot = this.messageListSnapshot
            this.messageListSnapshot = currentSnapshot

            const element = this.$refs.scrollContainer
            if (!element) return

            const newLen = currentSnapshot.length
            // Forwarded conversations arrive as a complete document, before setResId.
            // Never treat that batch as a live chat append or follow its tail.
            if (this.$route.name === 'history-page') {
                this.visibleViewport.head = 0
                this.visibleViewport.tail = newLen
                if (!previousSnapshot.length) element.scrollTop = 0
                return
            }

            // A batched room switch can replace a whole page with another of the same length.
            const oldLen = previousSnapshot.roomId === currentSnapshot.roomId ? previousSnapshot.length : 0
            const offset = newLen - oldLen
            const wasLoadingTailMessages = this.loadingTailMessages

            // 头部加载历史消息（最后一条消息相同 = 在前面插入了历史消息）
            if (oldLen && newLen && previousSnapshot.lastId === currentSnapshot.lastId) {
                const scrollTop = this.getTopScroll(element)
                const scrollBottom = this.getBottomScroll(element)
                if (scrollTop < scrollBottom) {
                    // 接近顶部，扩展尾部保持视觉稳定
                    this.visibleViewport.tail = Math.min(newLen, this.visibleViewport.head + this.maxViewportLength)
                }
                if (scrollTop > scrollBottom) {
                    // 接近底部，向右平移视口
                    this.visibleViewport.tail = Math.min(newLen, this.visibleViewport.tail + offset)
                    this.visibleViewport.head = Math.max(0, this.visibleViewport.tail - this.maxViewportLength)
                }
            }

            // 初始加载或不使用优化模式
            if (!oldLen || this.optimizeMethod === 'none') {
                this.visibleViewport.head = 0
                this.visibleViewport.tail = newLen
            }

            // 向后加载完成不能依赖消息数组一定有变化：空页和随后到达的单条新消息
            // 都可能让后面的单条消息分支提前 return。
            if (this.loadingTailMessages) {
                const hasMore = this.canLoadAfter && newLen > oldLen
                if (hasMore) {
                    this.visibleViewport.tail = newLen
                    this.visibleViewport.head = Math.max(0, this.visibleViewport.tail - this.maxViewportLength)
                }
                this.settleTailLoading(hasMore)
            }

            // 新增单条消息
            if (oldLen > 0 && oldLen === newLen - 1) {
                this.loadingMessages = false

                // A one-message final tail page is pagination, not a live message.
                // Keep the current position instead of taking the generic auto-scroll path.
                if (wasLoadingTailMessages) return

                if (
                    newVal[newLen - 1].senderId === this.currentUserId ||
                    (this.getBottomScroll(element) < 60 &&
                        (this.visibleViewport.tail === oldLen || this.optimizeMethod === 'none'))
                ) {
                    // 自己发的或在底部：自动滚动到底
                    this.queueScrollToBottom()
                    return
                } else {
                    // 不在底部：显示新消息提示
                    this.scrollIcon = true
                    return this.scrollMessagesCount++
                }
            }

            // 防御性修复：只要消息列表非空就清除 loading 状态
            // 解决 addMessage 与 fetchMessage 竞态导致 loadingMessages 永远为 true 的问题
            if (newLen > 0 && this.loadingMessages) {
                this.loadingMessages = false
            }

            if (this.infiniteState.head) {
                this.infiniteState.head.loaded()
            } else if (
                newLen &&
                !this.scrollIcon &&
                newLen !== oldLen &&
                !this.canLoadAfter &&
                !wasLoadingTailMessages
            ) {
                // 不在 gotoMessage 模式时才自动滚动到底部
                this.queueScrollToBottom()
            }

            this.lifecycleScope.timeout(() => (this.loadingHeadMessages = false), 0)
        },
        messagesLoaded(val) {
            if (val) this.loadingMessages = false
            if (this.infiniteState.head) {
                if (this.optimizeMethod !== 'none') this.infiniteState.head.loaded()
                else this.infiniteState.head.complete()
            }
        },
        files() {
            this.updateMessageEmptyState()
        },
        msgsToForward(list) {
            this.$emit('forward-selection-change', Array.isArray(list) ? list.length : 0)
        },
    },
    async mounted() {
        this.restoreMessageDraft()
        if (this.$el.closest('.glass-chat')) {
            this.lifecycleScope.addCleanup(
                whileGlassActive(() => observeGlassFooter(this.$el, this.$refs.scrollContainer, this.$refs.roomFooter)),
            )
        }

        this.lifecycleScope.onEvent(window, 'paste', (event) => {
            console.log(event.clipboardData.files)
            const imageHTML = event.clipboardData.getData('text/html') || '.'
            console.log(imageHTML)
            if (event.clipboardData.files && event.clipboardData.files.length) {
                this.handleIncomingFiles(event.clipboardData.files)
            } else if (imageHTML.indexOf('<img ') !== -1) {
                try {
                    const imageMatch = imageHTML.match(/<img [^>]*>/)[0]
                    const imageURL = imageMatch.match(/src="(.*?)"/)
                    if (imageURL) {
                        this.onPasteGif(imageURL[1].replace(/\\\//g, '/').replace(/&amp;/g, '&'))
                    }
                } catch (e) {
                    console.error(e)
                }
            }
        })

        //drag and drop https://www.geeksforgeeks.org/drag-and-drop-files-in-electronjs/
        this.lifecycleScope.onEvent(document, 'drop', (event) => {
            event.preventDefault()
            event.stopPropagation()
            console.log(event)
            //纯文本
            if (event.dataTransfer.getData('text')) {
                if (event.target.className === 'vac-textarea') {
                    this.appendMessageText(event.dataTransfer.getData('text'))
                    this.focusTextarea()
                }
            }
            if (event.dataTransfer.files.length) {
                this.handleIncomingFiles(event.dataTransfer.files)
            } else if (event.dataTransfer.getData('text/html')) {
                //富文本中的图片
                const imageHTML = event.dataTransfer.getData('text/html')
                if (imageHTML.indexOf('<img ') !== -1) {
                    try {
                        const imageMatch = imageHTML.match(/<img [^>]*>/)[0]
                        const imageURL = imageMatch.match(/src="(.*?)"/)
                        if (imageURL) {
                            this.onPasteGif(imageURL[1].replace(/\\\//g, '/').replace(/&amp;/g, '&'))
                        }
                    } catch (e) {
                        console.error(e)
                    }
                }
            }
        })
    },
    async created() {
        this.lifecycleScope = createRendererLifecycleScope()
        this.scheduleDateRefresh()
        this.lifecycleScope.onIpc('openMessageReactionPicker', (_, target) => {
            if (target.roomId === this.room.roomId && this.canReactToMessage(this.findMessageById(target.messageId))) {
                this.reactionPicker = target
            }
        })
        this.lifecycleScope.onIpc('gotOnlineData', (_, data) => {
            this.messageReactionsEnabled = data.canSetMessageReaction === true
        })
        ipc.canSetMessageReaction().then((enabled) => {
            this.messageReactionsEnabled = enabled
        })
        const routeOptimizeMethod = this.$route.name === 'history-page' ? 'none' : null
        this.optimizeMethod = routeOptimizeMethod || (await ipc.getOptimizeMethodSetting())
        keyToSendMessage = await ipc.getKeyToSendMessage()
        this.lifecycleScope.onIpc('setOptimizeMethodSetting', (_, method) => {
            if (!routeOptimizeMethod) this.optimizeMethod = method
        })
        this.lifecycleScope.onIpc('startForward', (_, _id) => {
            if (this.showForwardPanel) return
            const message = this.findMessageById(_id)
            if (!message) return
            this.msgsToForward = [message]
            this.showForwardPanel = true
        })
        this.lifecycleScope.onIpc('replyMessage', (_, message) => this.replyMessage(message))
        this.lifecycleScope.onIpc('setKeyToSendMessage', (_, key) => {
            keyToSendMessage = key
        })
        this.lifecycleScope.onIpc('addMessageText', (_, message) => {
            this.appendMessageText(message)
            this.focusTextarea()
        })
        this.lifecycleScope.onIpc('setMessageText', (_, message) => {
            this.setMessageText(message)
            this.focusTextarea()
        })
        this.lifecycleScope.onIpc('pasteGif', (_, GifURL) => {
            this.onPasteGif(GifURL)
            this.$emit('close-stickers-panel')
        })
        this.hideChatImageByDefault = await ipc.getHideChatImageByDefault()
        this.lifecycleScope.onIpc('setHideChatImageByDefault', (_, hideChatImageByDefault) => {
            this.hideChatImageByDefault = hideChatImageByDefault
        })
        const { hideChatVideoByDefault, playChatVideoInNewWindow, useChatImageThumbnail } = await ipc.getSettings()
        this.hideChatVideoByDefault = hideChatVideoByDefault
        this.playChatVideoInNewWindow = playChatVideoInNewWindow
        this.useChatImageThumbnail = typeof useChatImageThumbnail === 'boolean' ? useChatImageThumbnail : true
        this.lifecycleScope.onIpc('setHideChatVideoByDefault', (_, enabled) => {
            this.hideChatVideoByDefault = enabled
        })
        this.lifecycleScope.onIpc('setPlayChatVideoInNewWindow', (_, enabled) => {
            this.playChatVideoInNewWindow = enabled
        })
        this.lifecycleScope.onIpc('setUseChatImageThumbnail', (_, enabled) => {
            this.useChatImageThumbnail = enabled
        })
        this.localImageViewerByDefault = (await ipc.getSettings()).localImageViewerByDefault
        this.lifecycleScope.onIpc('setLocalImageViewerByDefault', (_, localImageViewerByDefault) => {
            this.localImageViewerByDefault = localImageViewerByDefault
        })
        this.disableQLottie = (await ipc.getSettings()).disableQLottie
        this.lifecycleScope.onIpc('setDisableQLottie', (_, a) => {
            this.disableQLottie = a
        })
        const isAdapter = (await ipc.getSettings()).adapter === 'socketIo'
        if (isAdapter) {
            this.recordPath = (await ipc.getSettings()).server + '/records'
        } else {
            this.recordPath = 'file://' + (await ipc.getStorePath()) + '/records'
        }
        this.lifecycleScope.onIpc('forwardSingleMessage', (_, _id) => {
            const message = this.findMessageById(_id)
            if (!message) return
            if (!this.showForwardPanel) {
                this.msgsToForward = [message]
                this.showForwardPanel = true
            } else {
                this.addmsgToForward(message)
            }
        })
    },
    beforeDestroy() {
        this.scrollToBottomGeneration++
        this.lifecycleScope?.dispose()
        this.textareaResizeScheduled = false
        this.saveMessageDraft(this.getMessageText(), true)
        this.disposeAudioRecorder()
        if (this.onScrolling) {
            this.lifecycleScope.cancelTimeout(this.onScrolling)
            this.onScrolling = null
        }
        if (this.scrollToBottomTimer) {
            this.lifecycleScope.cancelAnimationFrame(this.scrollToBottomTimer)
            this.scrollToBottomTimer = null
        }
        if (this.mouseSelectFrame !== null) {
            this.lifecycleScope.cancelAnimationFrame(this.mouseSelectFrame)
            this.mouseSelectFrame = null
        }
        if (this.mouseSelecting) {
            window.removeEventListener('mousemove', this.continueMouseSelect)
            window.removeEventListener('mouseup', this.endMouseSelect)
            this.mouseSelecting = false
        }
        this.mouseSelectBounds = null
        this.releaseAttachedObjectUrls()
        this.clearAudioSessions()
    },
    methods: {
        scheduleDateRefresh() {
            const now = new Date()
            const nextDay = new Date(now)
            nextDay.setHours(24, 0, 0, 100)
            const delay = Math.max(nextDay.getTime() - now.getTime(), 1000)

            this.dateRefreshTimer = this.lifecycleScope.timeout(() => {
                this.dateRefreshTimer = null
                this.dateRefreshKey = getCurrentDateKey()
                this.scheduleDateRefresh()
            }, delay)
        },
        createAudioRecorder() {
            if (this.audioRecorder) return this.audioRecorder

            this.audioRecorder = new Recorder({
                sampleRate: 24000,
                bitRate: 16,
                afterRecording: (record) => this.handleAudioRecord(record),
                micFailed: (error) => this.handleAudioRecordError(error),
            })
            return this.audioRecorder
        },
        async startAudioRecording() {
            this.clearAudioRecord()
            this.audioDialogVisible = true
            this.audioDuration = 0
            this.isAudioStarting = true
            this.isAudioRecording = false
            try {
                const recorder = this.createAudioRecorder()
                const result = await recorder.start()
                if (!result) return
                if (!this.isAudioStarting || !this.audioDialogVisible) {
                    recorder.cancel()
                    return
                }

                this.audioDuration = Number(recorder.duration) || 0
                this.audioRecordingStartedAt = Date.now() - this.audioDuration * 1000
                this.isAudioStarting = false
                this.isAudioRecording = true
                this.startAudioDurationTimer()
            } catch (error) {
                this.handleAudioRecordError(error)
            }
        },
        toggleAudioRecording() {
            if (!this.showAudio || this.isAudioStarting || this.isAudioSending || this.audioRecord) return

            if (this.isAudioRecording) {
                this.stopAudioRecording()
                return
            }

            this.startAudioRecording()
        },
        handleAudioRecord(record) {
            this.isAudioStarting = false
            this.isAudioRecording = false
            this.stopAudioDurationTimer()
            // Ignore a recording that contains no captured audio frames.
            if (!record || !record.blob || !record.blob.size || !record.duration) {
                this.clearAudioRecord()
                this.audioDialogVisible = false
                return
            }

            this.audioRecord = record
            this.audioRecordUrl = record.url || ''
            this.audioDuration = record.duration
            this.audioDialogVisible = true
        },
        stopAudioRecording() {
            if (this.isAudioStarting) return
            const recorder = this.audioRecorder
            if (!recorder) return
            try {
                recorder.stop()
            } catch (error) {
                this.handleAudioRecordError(error)
            }
        },
        startAudioDurationTimer() {
            this.stopAudioDurationTimer()
            this.audioDurationTimer = this.lifecycleScope.interval(() => {
                if (!this.isAudioRecording) return
                this.audioDuration = (Date.now() - this.audioRecordingStartedAt) / 1000
            }, 200)
        },
        stopAudioDurationTimer() {
            if (!this.audioDurationTimer) return
            this.lifecycleScope.cancelInterval(this.audioDurationTimer)
            this.audioDurationTimer = null
        },
        formatAudioDuration(seconds) {
            const duration = Math.max(0, Math.floor(Number(seconds) || 0))
            const minutes = Math.floor(duration / 60)
            const remainder = String(duration % 60).padStart(2, '0')
            return `${minutes}:${remainder}`
        },
        cancelAudioRecording() {
            if (this.isAudioSending) return
            if (this.isAudioStarting || this.isAudioRecording) this.audioRecorder?.cancel?.()
            this.stopAudioDurationTimer()
            this.isAudioStarting = false
            this.isAudioRecording = false
            this.audioDialogVisible = false
            this.clearAudioRecord()
        },
        reRecordAudio() {
            if (this.isAudioStarting || this.isAudioSending || this.isAudioRecording) return

            this.startAudioRecording()
        },
        async sendAudioRecording() {
            if (!this.audioRecord || this.isAudioSending) return

            this.isAudioSending = true
            try {
                const file = await this.persistAudioRecord(this.audioRecord)
                const messageType = await ipc.getMessgeTypeSetting()
                this.$emit('send-message', {
                    content: '',
                    files: [file],
                    replyMessage: this.messageReply,
                    messageType,
                })
                this.audioDialogVisible = false
                this.clearAudioRecord()
                this.resetMessage(true)
            } catch (error) {
                console.error('Failed to save recording:', error)
                this.$message.error('录音保存失败，无法发送语音')
            } finally {
                this.isAudioSending = false
            }
        },
        clearAudioRecord() {
            const recordUrl = this.audioRecord?.url
            const previewUrl = this.audioRecordUrl
            const recorder = this.audioRecorder
            this.resetAudioSession(this.audioPreviewSession)
            this.audioRecord = null
            this.audioRecordUrl = ''
            if (recorder?.clearRecords) recorder.clearRecords()
            else if (recordUrl) URL.revokeObjectURL(recordUrl)
            if (previewUrl && previewUrl !== recordUrl) URL.revokeObjectURL(previewUrl)
        },
        handleAudioRecordError(error) {
            if (error) console.error('Microphone access failed:', error)
            this.stopAudioDurationTimer()
            this.isAudioStarting = false
            this.isAudioRecording = false
            this.isAudioSending = false
            this.audioDialogVisible = false
            this.clearAudioRecord()
            this.$message.error('无法访问麦克风，请检查麦克风权限')
        },
        handleAudioDialogClose() {
            if (this.isAudioStarting || this.isAudioRecording) this.audioRecorder?.cancel?.()
            this.stopAudioDurationTimer()
            this.isAudioStarting = false
            this.isAudioRecording = false
            this.audioDialogVisible = false
            this.clearAudioRecord()
        },
        async persistAudioRecord(record) {
            const recordsDir = path.join(await ipc.getStorePath(), 'records')
            await fs.promises.mkdir(recordsDir, { recursive: true })

            const filename = `record-${Date.now()}.wav`
            const filePath = path.join(recordsDir, filename)
            const buffer = Buffer.from(await record.blob.arrayBuffer())
            await fs.promises.writeFile(filePath, buffer)

            return {
                blob: record.blob,
                name: filename,
                size: buffer.length,
                type: 'audio/wav',
                extension: 'wav',
                path: filePath,
                localUrl: record.url,
            }
        },
        disposeAudioRecorder() {
            this.stopAudioDurationTimer()
            this.audioDialogVisible = false
            this.clearAudioRecord()

            const recorder = this.audioRecorder
            if (recorder) {
                try {
                    if (typeof recorder.dispose === 'function') {
                        recorder.dispose()
                    } else if (typeof recorder.cancel === 'function') {
                        recorder.cancel()
                    } else {
                        recorder.stream?.getTracks().forEach((track) => track.stop())
                        recorder.input?.disconnect()
                        recorder.processor?.disconnect()
                        recorder.context?.close()
                    }
                } catch (error) {
                    console.warn('Failed to dispose audio recorder:', error)
                }
            }
            this.audioRecorder = null
            this.isAudioStarting = false
            this.isAudioRecording = false
            this.isAudioSending = false
        },
        getMessageText() {
            return this.$refs.roomTextarea?.value || ''
        },
        persistMessageDraft() {
            try {
                if (this.pendingMessageDraft) localStorage.setItem(messageDraftStorageKey, this.pendingMessageDraft)
                else localStorage.removeItem(messageDraftStorageKey)
            } catch (error) {
                console.warn('Failed to save message draft:', error)
            }
        },
        saveMessageDraft(message, immediate = false) {
            if (this.$route.name === 'history-page' || this.$route.name === 'member-history-page') return

            this.pendingMessageDraft = message == null ? '' : String(message)
            if (immediate) {
                if (this.messageDraftSaveTimer) {
                    this.lifecycleScope.cancelTimeout(this.messageDraftSaveTimer)
                    this.messageDraftSaveTimer = null
                }
                this.persistMessageDraft()
                return
            }

            if (this.messageDraftSaveTimer) return
            this.messageDraftSaveTimer = this.lifecycleScope.timeout(() => {
                this.messageDraftSaveTimer = null
                this.persistMessageDraft()
            }, messageDraftThrottleMs)
        },
        restoreMessageDraft() {
            if (this.$route.name === 'history-page' || this.$route.name === 'member-history-page') return

            try {
                const draft = localStorage.getItem(messageDraftStorageKey)
                if (!draft || this.getMessageText()) return

                this.setMessageText(draft, false)
            } catch (error) {
                console.warn('Failed to restore message draft:', error)
            }
        },
        setMessageText(message, saveDraft = true) {
            const textarea = this.$refs.roomTextarea
            if (!textarea) return

            textarea.value = message == null ? '' : String(message)
            if (saveDraft) this.saveMessageDraft(textarea.value, !textarea.value)
            this.updateMessageEmptyState(textarea.value)
            this.scheduleTextareaResize()
        },
        scheduleTextareaResize() {
            if (this.textareaResizeScheduled) return
            this.textareaResizeScheduled = true
            this.$nextTick(() => {
                if (!this.textareaResizeScheduled) return
                const frame = this.lifecycleScope.animationFrame(() => {
                    this.textareaResizeScheduled = false
                    this.resizeTextarea()
                })
                if (frame === null) this.textareaResizeScheduled = false
            })
        },
        appendMessageText(message) {
            this.setMessageText(this.getMessageText() + message)
        },
        updateMessageEmptyState(message = this.getMessageText()) {
            const isEmpty = !this.files.length && !message.trim()
            if (isEmpty !== this.isMessageEmpty) this.isMessageEmpty = isEmpty
        },
        onTextareaKeydown(event) {
            if (event.isComposing) return

            if (event.key === 'Enter') {
                this.onEnterKeydown(event)
            } else if (event.key === 'ArrowUp') {
                if (event.ctrlKey) {
                    // Ctrl + ↑ 选择上一条消息进行回复
                    event.preventDefault()
                    this.moveReplySelection(-1)
                } else if (!this.getMessageText()) {
                    // 编辑重发上一条消息
                    event.preventDefault()
                    this.editLastOwnMessage()
                }
            } else if (event.key === 'ArrowDown' && event.ctrlKey) {
                // Ctrl + ↓ 选择下一条消息进行回复
                event.preventDefault()
                this.moveReplySelection(1)
            } else if (event.key === 'e' && event.ctrlKey) {
                // 快捷表情选择
                this.isQuickFaceOn = true
                this.$nextTick(() => this.$refs.quickface.focus())
            } else if (event.key === 'n' && event.ctrlKey && this.room.roomId < 0) {
                // 快捷 at 选择
                this.isQuickAtOn = true
                this.$nextTick(() => this.$refs.quickat.focus())
            }
        },
        onEnterKeydown(event) {
            const shouldSend =
                (keyToSendMessage === 'Enter' && !event.ctrlKey && !event.shiftKey) ||
                (keyToSendMessage === 'CtrlEnter' && event.ctrlKey) ||
                (keyToSendMessage === 'ShiftEnter' && !event.ctrlKey && event.shiftKey)

            if (shouldSend) {
                event.preventDefault()
                this.sendMessage()
                return
            }

            const shouldInsertLineBreak =
                event.ctrlKey && (keyToSendMessage === 'Enter' || keyToSendMessage === 'ShiftEnter')
            if (shouldInsertLineBreak) {
                event.preventDefault()
                this.useMessageContent('\n')
                this.onChangeInput()
            }
        },
        moveReplySelection(direction) {
            if (direction > 0 && !this.messageReply) return

            const messages = this.messages.filter((message) => !message.system && !message.flash)
            if (!messages.length) return

            if (!this.messageReply) {
                // 如果当前没有回复消息，选择最后一条消息
                this.messageReply = messages[messages.length - 1]
            } else {
                // 如果已经有回复消息，找到当前消息的位置，向前切换
                const currentIndex = messages.findIndex((message) => message._id === this.messageReply._id)
                if (currentIndex === -1) {
                    if (direction < 0) {
                        this.$nextTick(() => this.highlightMessage(this.messageReply._id))
                    }
                    this.focusTextarea()
                    return
                }

                const nextIndex = currentIndex + direction
                if (nextIndex >= 0 && nextIndex < messages.length) {
                    this.messageReply = messages[nextIndex]
                } else if (direction > 0 && currentIndex === messages.length - 1) {
                    this.messageReply = null
                }
            }

            if (this.messageReply) {
                this.$nextTick(() => this.highlightMessage(this.messageReply._id))
            }
            this.focusTextarea()
        },
        async editLastOwnMessage() {
            const ownMessages = this.messages.filter((message) => message.senderId === this.currentUserId)
            if (!ownMessages.length) return

            const lastMessage = ownMessages[ownMessages.length - 1]
            const orderedParts = getOrderedMessageParts(lastMessage)
            const imageFiles = orderedParts
                ? orderedParts.filter((part) => part.type === 'image').map((part) => part.file)
                : (lastMessage.files || [lastMessage.file]).filter((file) => file && isImageFile(file))

            if (imageFiles.length) {
                for (const file of imageFiles) {
                    await this.onPasteGif(file.url)
                }
            } else if (lastMessage.file) {
                return
            }

            this.messageReply = lastMessage.replyMessage
            this.setMessageText(lastMessage.content)
            this.$nextTick(() => {
                const end = this.getMessageText().length
                this.$refs.roomTextarea.setSelectionRange(end, end)
            })
            this.editAndResend = lastMessage._id
        },
        createAudioSession(messageId) {
            const session = {
                audio: new Audio(),
                mountedCount: 0,
                releaseTimer: null,
                eventHandlers: null,
                disposed: false,
                onMount: null,
                onUnmount: null,
            }

            const scheduleRelease = () => this.scheduleAudioSessionRelease(messageId, session)
            session.eventHandlers = {
                play: () => this.cancelAudioSessionRelease(session),
                pause: scheduleRelease,
                ended: scheduleRelease,
                error: scheduleRelease,
            }
            Object.entries(session.eventHandlers).forEach(([eventName, handler]) => {
                session.audio.addEventListener(eventName, handler)
            })

            session.onMount = () => {
                if (session.disposed) return
                session.mountedCount++
                this.cancelAudioSessionRelease(session)
            }
            session.onUnmount = () => {
                if (session.disposed) return
                session.mountedCount = Math.max(0, session.mountedCount - 1)
                if (!session.mountedCount) this.scheduleAudioSessionRelease(messageId, session)
            }

            return session
        },
        isAudioSessionPlaying(session) {
            const audio = session?.audio
            return !!audio && !audio.paused && !audio.ended && !audio.error
        },
        cancelAudioSessionRelease(session) {
            if (!session || session.releaseTimer === null || session.releaseTimer === undefined) return
            this.lifecycleScope?.cancelTimeout(session.releaseTimer)
            session.releaseTimer = null
        },
        scheduleAudioSessionRelease(messageId, session) {
            if (session.disposed || session.mountedCount || session.releaseTimer !== null) return

            const release = () => {
                session.releaseTimer = null
                if (session.disposed || session.mountedCount || this.isAudioSessionPlaying(session)) return
                this.releaseAudioSession(messageId, session)
            }
            const timer = this.lifecycleScope?.timeout(release, 0)
            if (timer !== null && timer !== undefined) session.releaseTimer = timer
            else release()
        },
        disposeAudioSession(session) {
            if (!session || session.disposed) return
            session.disposed = true
            this.cancelAudioSessionRelease(session)
            if (session.eventHandlers) {
                Object.entries(session.eventHandlers).forEach(([eventName, handler]) => {
                    session.audio.removeEventListener(eventName, handler)
                })
                session.eventHandlers = null
            }
            this.resetAudioSession(session)
            session.onMount = null
            session.onUnmount = null
            session.mountedCount = 0
        },
        releaseAudioSession(messageId, session) {
            if (this.audioSessions[messageId] !== session) return
            if (session.mountedCount || this.isAudioSessionPlaying(session)) return
            this.disposeAudioSession(session)
            this.$delete(this.audioSessions, messageId)
        },
        getAudioSession(message) {
            if (!message || !message._id || !message.file || !isAudioFile(message.file)) return null
            if (message.file.name === 'decoding' || message.file.url === 'decoding') return null
            if (!this.audioSessions[message._id]) {
                this.$set(this.audioSessions, message._id, this.createAudioSession(message._id))
            }
            return this.audioSessions[message._id]
        },
        resetAudioSession(session) {
            const audio = session?.audio
            if (!audio) return
            audio.pause()
            audio.removeAttribute('src')
            audio.load()
        },
        clearAudioSessions() {
            Object.values(this.audioSessions).forEach((session) => this.disposeAudioSession(session))
            this.audioSessions = {}
        },
        sendForward(targetsOrId, nameOrMulti, multiArg = true, anonymousArg = false) {
            const isJSON = (str) => {
                try {
                    if (typeof JSON.parse(str) == 'object') return true
                } catch (e) {}
                return false
            }
            if (this.msgsToForward.length <= 0) {
                console.log('No Message Selected.')
                return 0
            }
            let targetList
            let multi
            let anonymous
            if (Array.isArray(targetsOrId)) {
                targetList = targetsOrId.filter((item) => item && typeof item.id === 'number')
                multi = typeof nameOrMulti === 'boolean' ? nameOrMulti : true
                anonymous = Boolean(multiArg)
            } else {
                targetList = [{ id: targetsOrId, name: nameOrMulti }]
                multi = multiArg
                anonymous = anonymousArg
            }
            if (!targetList.length) return 0

            const ForwardMessages = []
            const forwardedMessageIds = new Set()
            for (const message of this.msgsToForward || []) {
                const key = messageIdKey(message._id)
                if (forwardedMessageIds.has(key)) continue
                forwardedMessageIds.add(key)
                ForwardMessages.push(message)
            }
            const messagesToSend = []
            ForwardMessages.forEach((msg) => {
                const singleMessage = {
                    user_id: 0,
                    message: [],
                    nickname: '',
                    time: 0,
                    id: msg._id,
                    consistent: true,
                    bubble_id: msg.bubble_id,
                }
                if (msg) {
                    let content = msg.content
                    const orderedParts = getOrderedMessageParts(msg)
                    const forwardedImageIndexes = new Set()
                    singleMessage.user_id = msg.senderId
                    if (msg.replyMessage) {
                        singleMessage.message.push({
                            type: 'reply',
                            data: {
                                id: msg.replyMessage._id,
                                text: msg.replyMessage.content,
                            },
                        })
                    }
                    if (content || orderedParts) {
                        const messageParts = orderedParts || [{ type: 'text', content }]
                        for (const messagePart of messageParts) {
                            if (messagePart.type === 'image') {
                                const file = messagePart.file
                                forwardedImageIndexes.add(messagePart.fileIndex)
                                singleMessage.message.push({
                                    type: 'image',
                                    data: {
                                        file: file.url.startsWith('data:image')
                                            ? 'base64://' + file.url.replace(/^data:.+;base64,/, '')
                                            : file.url,
                                        type: 'image',
                                    },
                                })
                                continue
                            }

                            let partContent = messagePart.content
                            let icalinguaAt = findIcalinguaAtMarkup(partContent)
                            while (icalinguaAt) {
                                const name = decodeIcalinguaAtName(icalinguaAt.encodedName)
                                partContent = partContent.replace(icalinguaAt.raw, name)
                                icalinguaAt = findIcalinguaAtMarkup(partContent)
                            }

                            const FACE_REGEX = /\[Face: (\d+)]/
                            const parts = []
                            while (FACE_REGEX.test(partContent)) {
                                const exec = FACE_REGEX.exec(partContent)
                                const index = exec.index
                                const before = partContent.substr(0, index)
                                const text = exec[0]
                                partContent = partContent.substr(index + text.length)
                                before && parts.push(before)
                                parts.push(text)
                            }
                            parts.push(partContent)
                            for (const part of parts) {
                                const isFace = FACE_REGEX.test(part)
                                if (isFace) {
                                    const faceId = FACE_REGEX.exec(part)[1]
                                    singleMessage.message.push({
                                        type: 'face',
                                        data: {
                                            id: Number.parseInt(faceId, 10),
                                        },
                                    })
                                } else if (part) {
                                    singleMessage.message.push({
                                        type: 'text',
                                        data: {
                                            text: part,
                                        },
                                    })
                                }
                            }
                        }
                    }
                    if (msg.files) {
                        msg.files.forEach((file, fileIndex) => {
                            if (forwardedImageIndexes.has(fileIndex)) return
                            if (file.type.startsWith('image/')) {
                                singleMessage.message.push({
                                    type: 'image',
                                    data: {
                                        file: file.url.startsWith('data:image')
                                            ? 'base64://' + file.url.replace(/^data:.+;base64,/, '')
                                            : file.url,
                                        type: 'image',
                                    },
                                })
                            } else if (file.name === file.url && file.type.toLowerCase().includes('audio/')) {
                                singleMessage.message.push({
                                    type: 'record',
                                    data: {
                                        file: file.fid,
                                    },
                                })
                                if (multi) {
                                    singleMessage.message.push({
                                        type: 'text',
                                        data: {
                                            text: '[语音] 语音无法合并转发',
                                        },
                                    })
                                }
                            } else {
                                singleMessage.message.push({
                                    type: 'text',
                                    data: {
                                        text: ' 该文件不支持转发',
                                    },
                                })
                            }
                        })
                    }
                    if (msg.code) {
                        if (isJSON(msg.code)) {
                            let jsonCode = msg.code
                            const jsonObj = JSON.parse(msg.code)
                            if (jsonObj.app === 'com.tencent.multimsg') {
                                const extra = jsonObj.extra
                                if (typeof extra !== 'string') {
                                    let resId, fileName
                                    try {
                                        resId = jsonObj.meta.detail.resid
                                        fileName = jsonObj.meta.detail.uniseq
                                    } catch (e) {
                                        console.error(e)
                                    }
                                    if (resId && fileName) jsonObj.extra = `{"tsum":1,"filename":"${fileName}"}`
                                    jsonCode = JSON.stringify(jsonObj)
                                }
                            }
                            singleMessage.message = [{ type: 'json', data: { data: jsonCode } }]
                        } else {
                            singleMessage.message = [{ type: 'xml', data: { data: msg.code } }]
                        }
                    }
                    const idReg =
                        content.match(/\[QLottie: (\d+)\,(\d+)\]/) || content.match(/\[QLottie: (\d+)\,(\d+)\,(\d+)\]/)
                    if (idReg && content === idReg[0]) {
                        singleMessage.message = [
                            {
                                type: 'face',
                                data: {
                                    id: parseInt(idReg[2]),
                                    qlottie: idReg[1],
                                    extra: idReg[3] ? JSON.stringify({ lottieType: 2, resultId: idReg[3] }) : undefined,
                                },
                            },
                        ]
                    }
                    singleMessage.nickname = msg.senderId !== this.account ? msg.username : this.username
                    singleMessage.time = Math.floor(msg.time / 1000)
                    if (anonymous) {
                        singleMessage.user_id = 1094950020
                        singleMessage.nickname = 'QQ用户'
                        if (singleMessage.bubble_id) singleMessage.bubble_id = -1
                    }
                    messagesToSend.push(singleMessage)
                }
            })
            const origin = parseInt(String(this.roomId))
            for (const target of targetList) {
                this.$emit('ensure-room', target.id, target.name)
            }

            if (!multi) {
                let sendIndex = 0
                for (const target of targetList) {
                    for (const msg of messagesToSend) {
                        const delay = ++sendIndex * 1000
                        const content = JSON.stringify(msg.message)
                        this.lifecycleScope.timeout(() => {
                            this.$emit('send-message', {
                                roomId: target.id,
                                content,
                                messageType: 'raw',
                            })
                        }, delay)
                    }
                }
            } else {
                targetList.forEach((target, index) => {
                    const dm = target.id > 0
                    const forwardOrigin = origin < 0 ? -origin : undefined
                    const dispatch = () => ipc.makeForward(messagesToSend, dm, forwardOrigin, target.id)
                    if (index === 0) {
                        dispatch()
                    } else {
                        this.lifecycleScope.timeout(dispatch, index * 300)
                    }
                })
            }
            this.closeForwardPanel()
            return targetList.length
        },
        closeForwardPanel() {
            this.showForwardPanel = false
            this.msgsToForward = []
            this.$emit('forward-panel-closed')
            console.log('closeForwardPanel')
        },
        dissolveMessages(messageIds, onStarted) {
            const ids = Array.isArray(messageIds) ? messageIds : [messageIds]
            playMessageDissolve({
                containerEl: this.$refs.scrollContainer,
                messageIds: ids,
                onStarted,
            })
        },
        findMessageById(messageId) {
            const key = messageIdKey(messageId)
            return this.messages.find((message) => message && messageIdKey(message._id) === key)
        },
        addmsgToForward(message) {
            const selectedMessage = message && typeof message === 'object' ? message : this.findMessageById(message)
            if (!selectedMessage) return
            const key = messageIdKey(selectedMessage._id)
            if (!this.selectedMessageIds.has(key)) {
                const nextMessages = this.msgsToForward.slice()
                let low = 0
                let high = nextMessages.length
                while (low < high) {
                    const middle = (low + high) >>> 1
                    if (compareMessageOrder(nextMessages[middle], selectedMessage) <= 0) low = middle + 1
                    else high = middle
                }
                nextMessages.splice(low, 0, selectedMessage)
                this.msgsToForward = nextMessages
            }
            console.log('addmsgToForward')
        },
        delmsgToForward(message) {
            const messageId = message && typeof message === 'object' ? message._id : message
            const key = messageIdKey(messageId)
            this.msgsToForward = this.msgsToForward.filter(
                (selectedMessage) => selectedMessage && messageIdKey(selectedMessage._id) !== key,
            )
            if (this.msgsToForward.length === 0) {
                this.closeForwardPanel()
            }
            console.log('delmsgToForward')
        },
        highlightMessage(messageId) {
            const message = document.getElementById(messageId)
            if (message) this.showJumpTarget(message, true)
        },
        showJumpTarget(message, replySelection = false) {
            const row = message.parentElement || message
            if (!glassEnabled.value) {
                if (replySelection) message.scrollIntoView({ behavior: 'smooth', block: 'center' })
                else row.scrollIntoView()
                row.style.background = 'var(--chat-message-bg-color-reply)'
                this.lifecycleScope.timeout(
                    () => {
                        row.style.background = ''
                    },
                    replySelection ? 200 : 3000,
                )
                return
            }

            if (this._jumpTarget) {
                this.lifecycleScope.cancelTimeout(this._jumpTimer)
                this._jumpTarget.classList.remove('vac-jump-target')
            }
            const smooth = replySelection && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
            message.scrollIntoView({ behavior: smooth ? 'smooth' : 'instant', block: 'center' })
            message.classList.add('vac-jump-target')
            this._jumpTarget = message
            this._jumpTimer = this.lifecycleScope.timeout(() => {
                message.classList.remove('vac-jump-target')
                this._jumpTarget = null
            }, 3000)
        },
        scrollToMessage(messageId, autoLoad = false, isRetry = false) {
            this.cancelQueuedScrollToBottom()
            const targetMessageId = String(messageId)
            let judgeSameMessage = () => false
            const parsed = Buffer.from(targetMessageId, 'base64')
            let messageSeq = 0
            try {
                if (parsed.length === 21) {
                    //group
                    messageSeq = parsed.readUInt32BE(8)
                } else if (parsed.length === 17) {
                    //c2c
                    messageSeq = parsed.readUInt32BE(4)
                }
            } catch (e) {}
            if (this.$route.name === 'history-page' || this.$route.name === 'member-history-page') {
                judgeSameMessage = (a) => {
                    const seqA = Number(String(a).split('|')[1])
                    if (seqA !== messageSeq) return false
                    return true
                }
            } else {
                const parsedB = parsed
                judgeSameMessage = (a) => {
                    //shitcode?
                    if (String(a) === targetMessageId) return true
                    try {
                        const parsedA = Buffer.from(String(a), 'base64')
                        if (this.roomId < 0) {
                            // 群消息 ID 格式: | groupId(0) | senderId(4) | seq(8) | random(12) | time(16) | pktnum(20) |
                            // 如果任意一方的 senderId 或 time 为 0，或为 Milky ID（random=0），跳过对应字段以兼容跨协议与时间偏差
                            const isMilkyA = parsedA.readUInt32BE(12) === 0
                            const isMilkyB = parsedB.readUInt32BE(12) === 0
                            const senderIdIsZero = parsedA.readUInt32BE(4) === 0 || parsedB.readUInt32BE(4) === 0
                            const timeIsZero = parsedA.readUInt32BE(16) === 0 || parsedB.readUInt32BE(16) === 0
                            for (let i = 0; i <= 16; i += 4) {
                                if (i === 12) continue // 跳过 random 字段
                                if (i === 4 && senderIdIsZero) continue // senderId 为 0 时跳过
                                if (i === 16 && (timeIsZero || isMilkyA || isMilkyB)) continue
                                if (parsedA.readUInt32BE(i) !== parsedB.readUInt32BE(i)) return false
                            }
                            if (parsedA.readUInt8(20) !== parsedB.readUInt8(20)) return false
                        } else {
                            // 私聊消息 ID 格式: | peerId(0) | seq(4) | random(8) | time(12) | flag(16) |
                            // Milky ID（random=0）可能携带 replyTime>0 或固定 flag=0，跳过 time 与 flag 严格比较
                            const isMilkyA = parsedA.readUInt32BE(8) === 0
                            const isMilkyB = parsedB.readUInt32BE(8) === 0
                            const timeIsZero = parsedA.readUInt32BE(12) === 0 || parsedB.readUInt32BE(12) === 0
                            for (let i = 0; i <= 12; i += 4) {
                                if (i === 8) continue // 跳过 random 字段
                                if (i === 12 && (timeIsZero || isMilkyA || isMilkyB)) continue
                                if (parsedA.readUInt32BE(i) !== parsedB.readUInt32BE(i)) return false
                            }
                            if (!isMilkyA && !isMilkyB && parsedA.readUInt8(16) !== parsedB.readUInt8(16)) return false
                        }
                        return true
                    } catch (e) {}
                }
            }
            const message = document.getElementById(targetMessageId)
            if (message) {
                this.showJumpTarget(message)
                return true
            } else {
                const index = this.messages.findIndex((e) => judgeSameMessage(e._id))
                if (index !== -1) {
                    // 将目标消息放在视口中心位置
                    const halfViewport = Math.floor(this.maxViewportLength / 2)
                    let head = Math.max(0, index - halfViewport)
                    let tail = Math.min(head + this.maxViewportLength, this.messages.length)
                    // 修正头部确保视口大小一致
                    if (tail - head < this.maxViewportLength) {
                        head = Math.max(0, tail - this.maxViewportLength)
                    }
                    if (this.optimizeMethod !== 'none') {
                        this.visibleViewport.head = head
                        this.visibleViewport.tail = tail
                    }
                    this.$nextTick(() => {
                        const el = document.getElementById(this.messages[index]._id)
                        if (el) this.showJumpTarget(el)
                    })
                    return true
                }
            }

            // 回复消息未找到时，由外层先尝试加载附近历史，再按需切换到稳定的中间窗口。
            if (autoLoad && !isRetry) {
                if (!(this.$route.name === 'history-page' || this.$route.name === 'member-history-page')) {
                    this.$emit('locate-message', messageId)
                    return false
                }
            }

            if (!isRetry) {
                this.$message.error('被回复的消息太远啦')
            }
            return false
        },
        resetMessage(disableMobileFocus = null, editFile = null) {
            this.$emit('typing-message', null)
            this.releaseAttachedObjectUrls()

            if (editFile) {
                this.files = []
                this.setMessageText('')
                return
            }

            this.resetTextareaSize()
            this.setMessageText('')
            this.editedMessage = {}
            this.messageReply = null
            this.files = []
            this.emojiOpened = false
            this.editAndResend = false
            this.preventKeyboardFromClosing()
            this.lifecycleScope.timeout(() => this.focusTextarea(disableMobileFocus), 0)
        },
        async paste() {
            this.appendMessageText(await navigator.clipboard.readText())
            const read = await navigator.clipboard.read()
            console.log(read)
            if (!read[0]) return
            const type = read[0].types.find((it) => it.startsWith('image/'))
            if (!type) return

            const blob = await read[0].getType(type)
            if (this._isBeingDestroyed || this._isDestroyed) return
            const url = this.registerAttachedObjectUrl(URL.createObjectURL(blob))
            this.files.push({
                name: '粘贴的图片',
                type: type,
                url: url,
                blob,
            })
            this.focusTextarea()
        },
        registerAttachedObjectUrl(url) {
            if (typeof url === 'string' && url.startsWith('blob:')) this.attachedObjectUrls.add(url)
            return url
        },
        releaseAttachedObjectUrl(url) {
            if (!this.attachedObjectUrls.has(url)) return
            URL.revokeObjectURL(url)
            this.attachedObjectUrls.delete(url)
        },
        releaseAttachedObjectUrls(urls = this.attachedObjectUrls) {
            for (const url of urls) this.releaseAttachedObjectUrl(url)
        },
        resetMediaFile() {
            this.releaseAttachedObjectUrls()
            this.editedMessage.file = null
            this.files = []
            this.focusTextarea()
            this.scheduleTextareaResize()
        },
        isAttachedImage(file) {
            return Boolean(isImageFile(file))
        },
        isAttachedAudio(file) {
            return Boolean(isAudioFile(file))
        },
        getAttachedFileName(file) {
            return getFileDisplayName(file)
        },
        formatAttachedFileSize(size) {
            return Number.isFinite(size) ? formatFileSize(size) : ''
        },
        getLocalFilePath(file) {
            if (!file) return ''
            if (file.path) return file.path
            if (webUtils && webUtils.getPathForFile) {
                try {
                    return webUtils.getPathForFile(file) || ''
                } catch (e) {
                    console.error(e)
                }
            }
            return ''
        },
        handleIncomingFiles(fileList) {
            const incoming = Array.from(fileList || [])
            if (!incoming.length) return
            const hasLocalPath = incoming.some((file) => Boolean(this.getLocalFilePath(file)))
            if (!hasLocalPath || !hasMediaCandidate(incoming)) {
                this.onFileChange(incoming)
                return
            }
            this.$emit('open-choose-file-type', incoming)
        },
        removeFile(idx) {
            const file = this.files[idx]
            this.releaseAttachedObjectUrl(file?.localUrl)
            this.releaseAttachedObjectUrl(file?.url)
            this.files.splice(idx, 1)
            if (!this.files.length) {
                this.resetMediaFile()
            }
        },
        onImageListWheel(e) {
            const el = e.currentTarget
            el.scrollLeft += e.deltaY
        },
        resetTextareaSize() {
            if (!this.$refs.roomTextarea) return
            this.$refs.roomTextarea.style.height = '20px'
        },
        useMessageContent(content) {
            const textarea = this.$refs.roomTextarea
            const { selectionStart, selectionEnd } = textarea
            const message = this.getMessageText()
            this.setMessageText(message.slice(0, selectionStart) + content + message.slice(selectionEnd))
            const newStart = selectionStart + content.length
            this.$nextTick(() => textarea.setSelectionRange(newStart, newStart))
        },
        focusTextarea(disableMobileFocus) {
            if (detectMobile() && disableMobileFocus) return
            if (!this.$refs.roomTextarea) return
            this.$refs.roomTextarea.focus({ preventScroll: true })
        },
        preventKeyboardFromClosing() {
            if (this.keepKeyboardOpen) this.focusTextarea()
        },
        closeQuickFace() {
            this.isQuickFaceOn = false
            this.focusTextarea()
        },
        useQuickFace(id) {
            this.isQuickFaceOn = false
            if (typeof id === 'string') {
                this.useMessageContent(`[Face: ${id}]`)
            }
            this.lifecycleScope.timeout(() => this.focusTextarea(), 0)
        },
        closeQuickAt() {
            this.isQuickAtOn = false
            this.useAtKey = false
            this.focusTextarea()
        },
        useQuickAt(id, name) {
            this.isQuickAtOn = false
            if (typeof id === 'number') {
                const atName = name || String(id)
                const atText = `@${atName}`
                if (id !== 0 && atName !== '全体成员') {
                    ipc.pushAtCache({
                        text: atText,
                        id: id,
                    })
                } else if (id === 0 && name === '全体成员') {
                    ipc.pushAtCache({
                        id: 'all',
                        text: '@全体成员',
                    })
                }
                this.useMessageContent((this.useAtKey ? atName : atText) + ' ')
            }
            this.useAtKey = false
            this.lifecycleScope.timeout(() => this.focusTextarea(), 0)
        },
        nomatchQuickAt(search) {
            if (!this.useAtKey) return
            this.isQuickAtOn = false
            this.useAtKey = false
            this.useMessageContent(search)
            this.lifecycleScope.timeout(() => this.focusTextarea(), 0)
        },
        async sendMessage() {
            const message = this.getMessageText()
            this.setMessageText('')

            if ((!this.files || !this.files.length) && !message) return

            const messageType = await ipc.getMessgeTypeSetting()

            if (messageType === 'raw') {
                const { action } = await this.$confirm('你确定要发送 OICQ 原始消息吗？？', '提示', {
                    confirmButtonText: '确定',
                    cancelButtonText: '取消',
                    type: 'warning',
                })
                if (action === 'cancel') return
            }

            this.$emit('send-message', {
                content: message,
                files: this.files,
                replyMessage: this.messageReply,
                resend: this.editAndResend,
                messageType: messageType,
            })

            this.resetMessage(true)
        },
        async sendStructMessage(e) {
            const isJSON = (str) => {
                try {
                    if (typeof JSON.parse(str) == 'object') return true
                } catch (e) {}
                return false
            }
            const debugmode = await ipc.getDebugSetting()
            const message = this.getMessageText().trim()

            if ((!this.files || !this.files.length) && !message) return

            if (!debugmode && message.match(/serviceID[\s]*?=[\s]*?('|")(13|60|76|83)('|")/g)) return

            const map = [
                '73686f7773656e646572',
                '636f6d2e74656e63656e742e6175746f7265706c79',
                '6a712e71712e636f6d',
                '76696577526563656970744d657373616765',
                '636f6d2e74656e63656e742e6d6f62696c6571712e72656164696e67',
                '74692e71712e636f6d',
            ]
            const mode = Buffer.from('aGV4', 'base64').toString()
            if (!debugmode) {
                for (let i of map) {
                    if (message.toLowerCase().includes(Buffer.from(i, mode).toString())) {
                        this.resetMessage(true)
                        return
                    }
                }
            }

            const msgType = isJSON(message) ? 'json' : 'xml'

            this.$emit('send-message', {
                content: message,
                file: this.files && this.files.length ? this.files[0] : null,
                replyMessage: this.messageReply,
                resend: this.editAndResend,
                messageType: msgType,
            })

            this.resetMessage(true)
        },
        loadMoreMessages() {
            this.lifecycleScope.timeout(
                () => {
                    if (this.loadingHeadMessages) return
                    if (!this.messages || this.messages.length === 0) return
                    this.$emit('fetch-messages')
                    this.loadingHeadMessages = true
                },
                // prevent scroll bouncing issue on iOS devices
                iOSDevice() ? 500 : 0,
            )
        },
        messageActionHandler({ action, message }) {
            switch (action.name) {
                case 'replyMessage':
                    return this.replyMessage(message)
                case 'editMessage':
                    return this.editMessage(message)
                case 'deleteMessage':
                    return this.$emit('delete-message', message._id)
                default:
                    return this.$emit('message-action-handler', { action, message })
            }
        },
        replyMessage(message, e) {
            if (this.showForwardPanel && e) return
            if (e && e.path && e.path[1].classList.contains('el-avatar')) return // prevent avatar dblclick
            if (message.system || message.flash) return
            this.messageReply = message
            this.focusTextarea()
        },
        useMessageInlineCommand(message, inlineCommand) {
            const senderId = Number(message.senderId)
            const senderName = message.username || String(message.senderId)
            const atText = `@${senderName}`
            const command = inlineCommand.command.trimEnd()
            if (!command) return

            if (Number.isFinite(senderId)) {
                ipc.pushAtCache({
                    id: senderId,
                    text: atText,
                })
            }
            this.setMessageText(`${atText} ${command} `)
            if (inlineCommand.reply) this.replyMessage(message)
            else this.focusTextarea()

            this.$nextTick(() => {
                const textarea = this.$refs.roomTextarea
                const end = this.getMessageText().length
                textarea?.setSelectionRange(end, end)
            })
        },
        editMessage(message) {
            this.resetMessage()
            this.editedMessage = { ...message }

            if (message.file) {
                this.files = [message.file]
            }

            this.setMessageText(message.content)
        },
        getTopScroll(element) {
            const { scrollTop } = element
            return scrollTop
        },
        getBottomScroll(element) {
            const { scrollHeight, clientHeight, scrollTop } = element
            return scrollHeight - clientHeight - scrollTop
        },
        scrollToBottom() {
            if (this.canLoadAfter) {
                this.$emit('return-to-latest')
                return
            }
            this.queueScrollToBottom(true)
        },
        cancelQueuedScrollToBottom() {
            this.scrollToBottomGeneration++
            if (this.scrollToBottomTimer) {
                this.lifecycleScope.cancelAnimationFrame(this.scrollToBottomTimer)
                this.scrollToBottomTimer = null
            }
        },
        queueScrollToBottom(smooth = false) {
            const element = this.$refs.scrollContainer
            if (!element) return
            this.loadingMessages = false
            this.cancelQueuedScrollToBottom()
            const generation = this.scrollToBottomGeneration
            if (this.optimizeMethod !== 'none') {
                this.visibleViewport.tail = this.messages.length
                this.visibleViewport.head = Math.max(this.messages.length - this.maxViewportLength, 0)
            }
            this.scrollMessagesCount = 0
            this.scrollIcon = false
            this.$nextTick(() => {
                if (generation !== this.scrollToBottomGeneration) return
                this.scrollToBottomTimer = this.lifecycleScope.animationFrame(() => {
                    if (generation !== this.scrollToBottomGeneration) return
                    this.scrollToBottomTimer = null
                    element.scrollTo({ top: element.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
                })
            })
        },
        async scrollToLastMessage() {
            const lastUnreadCount = this.lastUnreadCount
            if (lastUnreadCount === 0) return
            this.$emit('clear-last-unread-count')
            this.$emit('locate-unread-message', lastUnreadCount)
        },
        async scrollToLastAtMessage() {
            this.$emit('clear-last-unread-at')
        },
        onChangeInput(event) {
            const message = event?.target?.value ?? this.getMessageText()
            this.keepKeyboardOpen = true
            this.saveMessageDraft(message, !message)
            this.updateMessageEmptyState(message)
            this.scheduleTextareaResize()
            this.$emit('typing-message', message)
            const selectionStart = this.$refs.roomTextarea.selectionStart
            if (
                this.room.roomId < 0 &&
                message.slice(selectionStart - 1, selectionStart) === '@' &&
                !event?.isComposing
            ) {
                this.useAtKey = true
                this.isQuickAtOn = true
                this.$nextTick(() => this.$refs.quickat.focus())
            }
        },
        resizeTextarea() {
            const el = this.$refs.roomTextarea

            if (!el) return

            const padding = window.getComputedStyle(el, null).getPropertyValue('padding-top').replace('px', '')

            el.style.height = 0
            el.style.height = el.scrollHeight - padding * 2 + 'px'
        },
        launchFilePicker(force) {
            if (force) {
                this.$refs.fileForce.value = ''
                this.$refs.fileForce.click()
                return
            }
            this.$refs.file.value = ''
            this.$refs.file.click()
        },
        async onFileChange(files, force = false) {
            const incoming = Array.from(files || [])
            if (!incoming.length) return

            this.fileDialog = true
            const skippedDirs = []

            for (const file of incoming) {
                const filePath = this.getLocalFilePath(file)
                if (filePath) {
                    try {
                        const stat = await fs.promises.stat(filePath)
                        if (stat.isDirectory()) {
                            skippedDirs.push(file.name || path.basename(filePath))
                            continue
                        }
                    } catch (e) {
                        // 忽略 stat 异常，继续按文件处理
                    }
                }

                const { name, extension } = splitFileName(file.name || '')
                const normalizedType = normalizeDroppedFileType(file.name || '', file.type || '', force)
                const fileObj = {
                    name,
                    size: file.size,
                    type: normalizedType,
                    extension,
                    path: filePath,
                }

                const isImage = isImageFile(fileObj)
                const isAudio = isAudioFile(fileObj)

                if (
                    filePath &&
                    !isImage &&
                    this.files.some((existing) => existing.path === filePath && (existing.type || '') === fileObj.type)
                ) {
                    continue
                }

                const generatedObjectUrl = !filePath && (isImage || isAudio)
                const fileURL = filePath || (generatedObjectUrl ? URL.createObjectURL(file) : '')
                fileObj.localUrl = fileURL

                // File 本身就是惰性 Blob。仅图片和音频在发送阶段需要读取内容；
                // 普通文件与视频走路径上传，避免添加附件时把大文件完整读入渲染进程。
                if (isImage || isAudio) fileObj.blob = file
                if (generatedObjectUrl) this.registerAttachedObjectUrl(fileURL)
                this.files.push(fileObj)
            }

            if (skippedDirs.length) {
                this.$message.warning(`暂不支持直接发送文件夹，已跳过：${skippedDirs.join('、')}`)
            }

            this.lifecycleScope.timeout(() => {
                this.fileDialog = false
                this.focusTextarea()
            }, 500)
        },
        async onPasteGif(GifURL) {
            this.fileDialog = true

            const blobFile = await fetch(GifURL).then((res) => res.blob())
            if (this._isBeingDestroyed || this._isDestroyed) return
            const fileURL = this.registerAttachedObjectUrl(URL.createObjectURL(blobFile))
            const { name, extension } = splitFileName(GifURL)

            const fileObj = {
                blob: blobFile,
                name,
                size: blobFile.size,
                type: blobFile.type,
                extension,
                localUrl: fileURL,
                path: GifURL,
            }

            this.files.push(fileObj)
            this.lifecycleScope.timeout(() => {
                this.fileDialog = false
                this.focusTextarea()
            }, 500)
        },
        openFile({ message, action }) {
            this.$emit('open-file', { message, action, room: this.room })
        },
        textareaActionHandler() {
            this.$emit('textarea-action-handler', this.getMessageText())
        },
        canReactToMessage(message) {
            return this.canReactInRoom && !!message && !message.deleted && !message.hide && !message.system
        },
        pickMessageReaction(option) {
            const message = this.reactionPickerMessage
            this.reactionPicker = null
            if (message) this.toggleMessageReaction(message, option)
        },
        async toggleMessageReaction(message, { id, type }) {
            if (!this.canReactToMessage(message)) return
            const roomId = this.room.roomId
            const messageId = String(message._id)
            const key = JSON.stringify([roomId, messageId, type, id])
            if (this.sendingReactions.has(key)) return

            const reaction = message.emoji_reactions?.find((item) => item.type === type && item.id === id)
            this.sendingReactions.add(key)
            try {
                await ipc.setMessageReaction({ roomId, messageId, id, type, set: !reaction?.is_clicked })
            } catch (error) {
                this.$message.error(error.message)
            } finally {
                this.sendingReactions.delete(key)
            }
        },
        msgctx(e, message) {
            const _message = Object.assign({}, message)
            delete _message.__v_skip
            const sect = window.getSelection().toString()
            ipc.popupMessageMenu(
                e,
                this.room,
                _message,
                sect,
                this.$route.name === 'history-page' || this.$route.name === 'member-history-page',
                this.canReactToMessage(message),
            )
        },
        avatarCtx(message, e) {
            const _message = Object.assign({}, message)
            delete _message.__v_skip
            ipc.popupAvatarMenu(_message, this.room, e)
        },
        containerScroll(e) {
            if (this.mouseSelecting) this.mouseSelectBounds = null
            if (this.onScrolling) {
                this.lifecycleScope.cancelTimeout(this.onScrolling)
                this.onScrolling = null
            }
            this.onScrolling = this.lifecycleScope.timeout(() => {
                this.onScrolling = null
                if (!e.target) return

                const bottomScroll = this.getBottomScroll(e.target)
                if (bottomScroll < 60 && this.visibleViewport.tail >= this.messages.length) this.scrollMessagesCount = 0
                this.scrollIcon = bottomScroll > 500 || this.scrollMessagesCount

                const topScroll = this.getTopScroll(e.target)

                const scrollDirection = this.lastScrollPosition.top ? topScroll - this.lastScrollPosition.top : 0
                this.lastScrollPosition.top = topScroll

                if (this.optimizeMethod !== 'scroll') return
                if (topScroll < scrollOffset && scrollDirection <= 0) {
                    if (this.visibleViewport.head === 0) this.$nextTick(() => this.loadMoreMessages())
                    else {
                        this.visibleViewport.head = Math.max(0, this.visibleViewport.head - 10)
                        this.visibleViewport.tail = Math.max(
                            this.visibleViewport.head + this.maxViewportLength,
                            this.visibleViewport.tail - 10,
                        )
                    }
                }
                if (bottomScroll < scrollOffset && scrollDirection >= 0) {
                    this.visibleViewport.tail = Math.min(this.visibleViewport.tail + 10, this.messages.length)
                    this.visibleViewport.head = Math.max(0, this.visibleViewport.tail - this.maxViewportLength)
                    // 如果已经到达消息列表末尾且可以向后加载，触发加载更多
                    if (this.visibleViewport.tail >= this.messages.length && this.canLoadAfter) {
                        this.$emit('fetch-messages-after')
                    }
                }
                if (this.getTopScroll(e.target) <= 0) e.target.scrollTo({ top: 1 })
                if (this.getBottomScroll(e.target) <= 0 && this.visibleViewport.tail !== this.messages.length)
                    e.target.scrollTo({ top: e.target.scrollHeight - 1 - e.target.clientHeight })
            }, 24)
        },
        loadHeadMessages(infiniteState) {
            if (this.optimizeMethod !== 'infinite-loading') return
            this.lifecycleScope.timeout(
                () => {
                    this.infiniteState.head = infiniteState
                    if (this.loadingHeadMessages && this.visibleViewport.head === 0) return

                    if ((this.messagesLoaded && this.visibleViewport.head === 0) || !this.room.roomId) {
                        return infiniteState.loaded()
                    }
                    if (this.visibleViewport.head === 0) {
                        this.$emit('fetch-messages')
                        this.loadingHeadMessages = true
                    } else {
                        this.visibleViewport.head = Math.max(0, this.visibleViewport.head - 10)
                        this.visibleViewport.tail = Math.max(
                            this.visibleViewport.head + this.maxViewportLength,
                            this.visibleViewport.tail - 10,
                        )
                        infiniteState.loaded()
                    }
                },
                iOSDevice() ? 500 : 0,
            )
        },
        settleTailLoading(hasMore) {
            const infiniteState = this.infiniteState.tail
            this.loadingTailMessages = false
            this.infiniteState.tail = null

            if (!infiniteState) return
            if (hasMore) infiniteState.loaded()
            else infiniteState.complete()
        },
        loadTailMessages(infiniteState) {
            if (this.optimizeMethod !== 'infinite-loading') return
            if (this.loadingTailMessages) return
            this.visibleViewport.tail = Math.min(this.visibleViewport.tail + 10, this.messages.length)
            this.visibleViewport.head = Math.max(0, this.visibleViewport.tail - this.maxViewportLength)
            this.infiniteState.tail = infiniteState
            // 如果已经到达消息列表末尾且可以向后加载，触发加载更多
            if (this.visibleViewport.tail >= this.messages.length && this.canLoadAfter) {
                this.loadingTailMessages = true
                this.$emit('fetch-messages-after')
            } else if (this.visibleViewport.tail >= this.messages.length && !this.canLoadAfter) {
                // 真正到底了，没有更多可加载
                infiniteState.complete()
            } else {
                infiniteState.loaded()
            }
        },
        _loadMoreMessages(infiniteState) {
            this.lifecycleScope.timeout(
                () => {
                    if (this.loadingHeadMessages) return
                    if (this.messagesLoaded || !this.room.roomId) {
                        return infiniteState.complete()
                    }
                    this.infiniteState.head = infiniteState
                    this.$emit('fetch-messages')
                    this.loadingHeadMessages = true
                },
                // prevent scroll bouncing issue on iOS devices
                iOSDevice() ? 500 : 0,
            )
        },
        textctx: ipc.popupTextAreaMenu,
        roomMenu(e) {
            ipc.popupRoomMenu(this.room.roomId, e)
        },
        openGroupAnnouncements() {
            ipc.openGroupAnnouncements(this.room.roomId)
        },
        openGroupFiles() {
            ipc.openGroupFiles(this.room.roomId)
        },
        openGroupAlbum() {
            ipc.openGroupAlbum(this.room.roomId)
        },
        openGroupEssence() {
            ipc.openGroupEssence(this.room.roomId)
        },
        stickersMenu(e) {
            ipc.popupStickerMenu(e, false)
        },
        async updateGroupMembers() {
            const debugmode = await ipc.getDebugSetting()
            const { roomId } = this.room
            if (roomId < 0) {
                const group = await ipc.getGroup(-roomId)
                if (!group) {
                    // 退了的群获取不到成员数和成员列表
                    this.membersCount = 0
                    return
                }
                this.membersCount = group.member_count
                const gms = await groupMemberCache.getGroupMembers(-roomId, true)
                const ownerMembers = []
                const adminMembers = []
                const normalMembers = []
                for (const member of gms) {
                    if (member.role === 'owner') ownerMembers.push(member)
                    else if (member.role === 'admin') adminMembers.push(member)
                    else normalMembers.push(member)
                }
                const groupMembers = [...ownerMembers, ...adminMembers, ...normalMembers]
                if (roomId !== this.room.roomId) return
                const self = groupMembers.find((member) => member.user_id === this.currentUserId)
                if ((self && (self.role === 'owner' || self.role === 'admin')) || debugmode) {
                    groupMembers.unshift({
                        card: '全体成员',
                        nickname: '全体成员',
                        user_id: 0,
                    })
                }
                this.groupMembers = groupMembers
            } else this.membersCount = 0
        },
        refreshMouseSelectBounds() {
            const container = this.$refs.messagesContainer
            if (!container) {
                this.mouseSelectBounds = []
                return
            }

            this.mouseSelectBounds = [...container.querySelectorAll('.vac-message-box')]
                .map((msgBox) => {
                    const msgCard = msgBox.querySelector('.vac-message-card')
                    const messageItem = msgBox.closest('.vac-message-item')
                    const messageIndex = messageItem ? Number(messageItem.dataset.messageIndex) : -1
                    const message = Number.isInteger(messageIndex) ? this.messages[messageIndex] : null
                    if (!msgCard || !message) return null
                    const { x, y, width, height } = msgCard.getBoundingClientRect()
                    return {
                        id: msgBox.id,
                        message,
                        x1: x,
                        y1: y,
                        x2: x + width,
                        y2: y + height,
                    }
                })
                .filter(Boolean)
        },
        updateMouseSelectAreaStyleImmediately() {
            const el = this.$refs.mouseSelectArea
            const area = this.mouseSelectArea
            if (!el || !area) return

            const ax1 = Math.min(area.x1, area.x2)
            const ax2 = Math.max(area.x1, area.x2)
            const ay1 = Math.min(area.y1, area.y2)
            const ay2 = Math.max(area.y1, area.y2)
            el.style.left = ax1 + 'px'
            el.style.top = ay1 + 'px'
            el.style.width = ax2 - ax1 + 'px'
            el.style.height = ay2 - ay1 + 'px'

            if (this.mouseSelectBounds === null) this.refreshMouseSelectBounds()
            const selectedBounds = (this.mouseSelectBounds || []).filter(
                (bound) => !(ax2 < bound.x1 || bound.x2 < ax1 || ay2 < bound.y1 || bound.y2 < ay1),
            )
            const selectedIds = selectedBounds.map((bound) => bound.id)
            const currentIds = this.mouseSelectIds || []
            const selectionUnchanged =
                selectedIds.length === currentIds.length && selectedIds.every((id, index) => id === currentIds[index])
            if (selectionUnchanged) return

            const oldMouseSelectIds = new Set(currentIds.map((id) => messageIdKey(id)))
            const nextForwardIds = new Set()
            const nextForwardMessages = []
            for (const message of this.msgsToForward || []) {
                if (!message) continue
                const key = messageIdKey(message._id)
                if (!oldMouseSelectIds.has(key) && !nextForwardIds.has(key)) {
                    nextForwardIds.add(key)
                    nextForwardMessages.push(message)
                }
            }
            for (const bound of selectedBounds) {
                const message = bound.message
                if (!message) continue
                const key = messageIdKey(bound.id)
                if (!nextForwardIds.has(key)) {
                    nextForwardIds.add(key)
                    nextForwardMessages.push(message)
                }
            }

            this.msgsToForward = nextForwardMessages.sort(compareMessageOrder)
            this.mouseSelectIds = selectedIds
        },
        scheduleMouseSelectUpdate() {
            if (this.mouseSelectFrame !== null) return
            this.mouseSelectFrame = this.lifecycleScope.animationFrame(() => {
                this.mouseSelectFrame = null
                if (this.mouseSelecting) this.updateMouseSelectAreaStyleImmediately()
            })
        },
        flushMouseSelectUpdate() {
            if (this.mouseSelectFrame !== null) {
                this.lifecycleScope.cancelAnimationFrame(this.mouseSelectFrame)
                this.mouseSelectFrame = null
            }
            this.updateMouseSelectAreaStyleImmediately()
        },
        startMouseSelect(e) {
            if (this.$route.name === 'history-page' || this.$route.name === 'member-history-page') return
            if (this.mouseSelecting) return

            for (let el = e.target; el.className !== 'vac-messages-container'; el = el.parentElement) {
                if (el.className.includes && el.className.includes('vac-message-container')) return
            }

            this.mouseSelecting = true

            window.addEventListener('mousemove', this.continueMouseSelect)
            window.addEventListener('mouseup', this.endMouseSelect)

            const { pageX: x, pageY: y } = e
            this.mouseSelectArea = {
                x1: x,
                y1: y,
                x2: x,
                y2: y,
            }
            this.mouseSelectIds = []
            this.mouseSelectBounds = null

            this.updateMouseSelectAreaStyleImmediately()
        },
        continueMouseSelect(e) {
            if (!this.mouseSelecting) return

            const { pageX: x, pageY: y } = e

            this.mouseSelectArea.x2 = x
            this.mouseSelectArea.y2 = y

            this.scheduleMouseSelectUpdate()
        },
        endMouseSelect(e) {
            if (!this.mouseSelecting) return

            const { pageX: x, pageY: y } = e
            this.mouseSelectArea.x2 = x
            this.mouseSelectArea.y2 = y
            this.flushMouseSelectUpdate()

            this.mouseSelecting = false

            window.removeEventListener('mousemove', this.continueMouseSelect)
            window.removeEventListener('mouseup', this.endMouseSelect)

            if (this.mouseSelectIds.length) {
                this.showForwardPanel = true
            }
            this.mouseSelectBounds = null
        },
        async openImage(src) {
            if (this.imageFiles.length > 1) {
                ipcRenderer.send('openImage', src, false, [...this.imageFiles])
            } else {
                ipcRenderer.send('openImage', src, this.localImageViewerByDefault)
            }
        },
        async openMessageImage({ url, messageId, imageIndex }) {
            const messages = this.messages
            const originalUrl = toQqImageOriginalUrl(url)
            const { singleImageMode } = await ipc.getSettings()
            if (singleImageMode || this.localImageViewerByDefault) {
                ipcRenderer.send('openImage', originalUrl, this.localImageViewerByDefault)
                return
            }

            const { targetUrl, urlList } = buildRoomViewerImageList(messages, {
                url: originalUrl,
                messageId,
                imageIndex,
            })
            const numericRoomId = Number(this.roomId)
            const historyContext =
                this.canLoadImageHistory &&
                !this.forwardResId &&
                Number.isSafeInteger(numericRoomId) &&
                numericRoomId !== 0
                    ? createRoomViewerHistoryContext(numericRoomId, messages, {
                          url: originalUrl,
                          messageId,
                          imageIndex,
                      })
                    : null
            ipcRenderer.send('openImage', targetUrl, false, urlList, historyContext)
        },
    },
}
</script>

<style lang="scss">
.file-send-hint::before {
    content: ' (';
}
.file-send-hint::after {
    content: ')';
}

.quick-at-avatar {
    flex: 0 0 auto;
    margin-right: 5px;
}

.quick-at-name {
    min-width: 0;
    flex: 1 1 auto;
    margin: 4px 0 0;
    overflow-y: visible;
    overflow-x: clip;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.quick-at-id {
    flex: 0 0 auto;
    margin: 4px 0 0;
    font-family: monospace;
}

.vac-container-center {
    height: 100%;
    width: 100%;
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    text-align: center;
}

.vac-room-empty {
    font-size: 14px;
    color: #9ca6af;
    font-style: italic;
    line-height: 20px;
    white-space: pre-line;

    div {
        padding: 0 10%;
    }
}

.vac-col-messages {
    position: relative;
    height: 100%;
    flex: 1;
    overflow: hidden;
    display: flex;
    flex-flow: column;
}

.vac-empty-window-drag-region {
    -webkit-app-region: drag;
    user-select: none;
}

.vac-container-scroll {
    background: var(--chat-content-bg-color);
    flex: 1;
    overflow-y: auto;
    margin-top: 60px;
    -webkit-overflow-scrolling: touch;
}

.db-upgrade-banner {
    position: sticky;
    top: 0;
    z-index: 5;
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 36px;
    padding: 6px 12px;
    color: var(--chat-message-color);
    background: var(--chat-content-bg-color);
    background: color-mix(in srgb, var(--chat-content-bg-color) 82%, transparent);
    border-bottom: 1px solid var(--chat-message-divider-color, rgba(128, 128, 128, 0.25));

    .el-icon-loading {
        flex: 0 0 auto;
    }

    .db-upgrade-banner-message {
        flex: 0 1 auto;
        white-space: nowrap;
    }

    .el-progress {
        flex: 1 1 auto;
        min-width: 80px;
    }
}

.vac-messages-container {
    padding: 0 5px 5px;
}

.vac-text-started {
    font-size: 14px;
    color: var(--chat-message-color-started);
    font-style: italic;
    text-align: center;
    margin-top: 30px;
    margin-bottom: 20px;
}

.vac-infinite-loading {
    height: 68px;
}

.vac-infinite-loading-bottom {
    height: 0px;
}

.vac-icon-last-message {
    position: absolute;
    top: 80px;
    right: 20px;
    padding: 8px;
    background: var(--chat-bg-scroll-icon);
    border-radius: 50%;
    box-shadow:
        0 1px 1px -1px rgba(0, 0, 0, 0.2),
        0 1px 1px 0 rgba(0, 0, 0, 0.14),
        0 1px 2px 0 rgba(0, 0, 0, 0.12);
    display: flex;
    cursor: pointer;
    z-index: 10;

    svg {
        height: 25px;
        width: 25px;
    }
}

.vac-icon-last-at-message {
    position: absolute;
    top: 80px;
    right: 20px;
    padding: 8px;
    background: var(--chat-bg-scroll-icon);
    border-radius: 50%;
    box-shadow:
        0 1px 1px -1px rgba(0, 0, 0, 0.2),
        0 1px 1px 0 rgba(0, 0, 0, 0.14),
        0 1px 2px 0 rgba(0, 0, 0, 0.12);
    display: flex;
    cursor: pointer;
    z-index: 20;

    svg {
        height: 25px;
        width: 25px;
    }
}

.vac-icon-scroll {
    position: absolute;
    bottom: 80px;
    right: 20px;
    padding: 8px;
    background: var(--chat-bg-scroll-icon);
    border-radius: 50%;
    box-shadow:
        0 1px 1px -1px rgba(0, 0, 0, 0.2),
        0 1px 1px 0 rgba(0, 0, 0, 0.14),
        0 1px 2px 0 rgba(0, 0, 0, 0.12);
    display: flex;
    cursor: pointer;
    z-index: 10;

    svg {
        height: 25px;
        width: 25px;
    }
}

.vac-messages-count {
    position: absolute;
    top: -8px;
    left: 11px;
    background-color: var(--chat-message-bg-color-scroll-counter);
    color: var(--chat-message-color-scroll-counter);
}

.vac-room-footer {
    display: flex;
    flex-direction: column;
    width: 100%;
    border-bottom-right-radius: 4px;
    z-index: 10;
}

.vac-box-footer {
    display: flex;
    position: relative;
    background: var(--chat-footer-bg-color);
    padding: 10px 8px 10px;
}

.vac-textarea {
    height: 20px;
    min-height: 20px;
    width: 100%;
    max-height: 50vh;
    line-height: 20px;
    overflow: auto;
    outline: 0;
    resize: none;
    border-radius: 20px;
    padding: 12px 16px 12px 12px;
    box-sizing: content-box;
    font-size: 16px;
    background: var(--chat-bg-color-input);
    color: var(--chat-color);
    caret-color: var(--chat-color-caret);
    border: var(--chat-border-style-input);

    &::placeholder {
        color: var(--chat-color-placeholder);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
}

.vac-record-button {
    align-self: flex-end;
    flex: 0 0 auto;
}

.vac-record-button svg {
    width: 20px;
}

.vac-recording {
    color: var(--chat-color-primary, #f56c6c);
}

.vac-recording svg {
    fill: var(--chat-color-primary, #f56c6c) !important;
}

.vac-recording-pending {
    pointer-events: none;
    opacity: 0.6;
}

.vac-audio-dialog-body {
    display: flex;
    flex-direction: column;
    gap: 12px;
}

.vac-audio-dialog-status {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 22px;
    font-size: 14px;
}

.vac-audio-dialog-status strong {
    margin-left: auto;
    font-variant-numeric: tabular-nums;
    font-weight: 600;
}

.vac-audio-dialog-hint {
    margin: 0;
    color: var(--panel-color-desc, #606266);
    font-size: 13px;
}

.vac-audio-recording-dot {
    display: inline-block;
    width: 9px;
    height: 9px;
    flex: 0 0 9px;
    border-radius: 50%;
    background: #f56c6c;
    box-shadow: 0 0 0 0 rgba(245, 108, 108, 0.45);
    animation: vac-audio-recording-pulse 1.4s infinite;
}

.vac-audio-preview {
    align-self: center;
    width: 100%;
    max-width: 300px;
    margin: 2px 0 4px;
}

@keyframes vac-audio-recording-pulse {
    0%,
    100% {
        box-shadow: 0 0 0 0 rgba(245, 108, 108, 0.45);
    }
    50% {
        box-shadow: 0 0 0 5px rgba(245, 108, 108, 0);
    }
}

.vac-textarea-outline {
    border: 1px solid var(--chat-border-color-input-selected);
    box-shadow: inset 0px 0px 0px 1px var(--chat-border-color-input-selected);
}

.vac-icon-textarea {
    display: flex;
    margin: 12px 0 10px 5px;
    align-items: flex-end;

    svg,
    .vac-wrapper {
        margin: 0 7px;
    }
}

.vac-attached-images-bar {
    display: flex;
    align-items: center;
    padding: 6px 10px;
    border-top: var(--chat-border-style);
    background: var(--chat-footer-bg-color);
    gap: 4px;

    .vac-icon-reply {
        margin-left: 10px;

        svg {
            height: 20px;
            width: 20px;
        }
    }
}

.vac-attached-images-list {
    display: flex;
    flex-wrap: nowrap;
    gap: 6px;
    overflow-x: auto;
    flex: 1;
    min-width: 0;
    padding: 2px 0;
    scrollbar-width: thin;
}

.vac-attached-image-item {
    position: relative;
    flex-shrink: 0;
    width: 72px;
    height: 72px;
    border-radius: 8px;
    overflow: hidden;
    border: 1px solid var(--chat-border-style-color, rgba(0, 0, 0, 0.1));

    img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        cursor: pointer;
        display: block;
    }
}

.vac-attached-image-remove {
    position: absolute;
    top: 2px;
    right: 2px;
    width: 18px;
    height: 18px;
    border-radius: 50%;
    background: rgba(0, 0, 0, 0.55);
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    opacity: 0;
    transition: opacity 0.15s;

    svg {
        width: 10px;
        height: 10px;
        fill: #fff;
    }
}

.vac-attached-image-item:hover .vac-attached-image-remove,
.vac-attached-file-item:hover .vac-attached-image-remove {
    opacity: 1;
}

.vac-attached-file-item {
    position: relative;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: 8px;
    width: 172px;
    height: 72px;
    padding: 8px 10px;
    box-sizing: border-box;
    border-radius: 8px;
    background: var(--chat-bg-color-input);
    border: 1px solid var(--chat-border-style-color, rgba(0, 0, 0, 0.1));
    color: var(--chat-color, #333);
}

.vac-attached-file-icon {
    flex-shrink: 0;
    width: 28px;
    height: 28px;
    display: flex;
    align-items: center;
    justify-content: center;
    opacity: 0.85;

    svg {
        width: 22px;
        height: 22px;
        fill: var(--chat-color, #333);
    }
}

.vac-attached-file-meta {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 4px;
}

.vac-attached-file-name {
    font-size: 12px;
    line-height: 1.3;
    overflow: hidden;
    text-overflow: ellipsis;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    word-break: break-all;
}

.vac-attached-file-size {
    font-size: 11px;
    line-height: 1.2;
    color: var(--chat-color-timestamp, #888);
    white-space: nowrap;
}

.vac-send-disabled,
.vac-send-disabled svg {
    cursor: none !important;
    pointer-events: none !important;
    transform: none !important;
}

.vac-messages-hidden {
    opacity: 0;
}

.vac-mouse-select-area {
    position: fixed;
    z-index: 2;
    background: rgba(#c2dcf2, 0.5);
    border: 2px solid #c2dcf2;
    border-radius: 2px;
}

@media only screen and (max-width: 768px) {
    .vac-container-scroll {
        margin-top: 50px;
    }

    .vac-infinite-loading {
        height: 58px;
    }

    .vac-box-footer {
        border-top: var(--chat-border-style-input);
        padding: 7px 2px 7px 7px;
    }

    .vac-text-started {
        margin-top: 20px;
    }

    .vac-textarea {
        padding: 7px;
        line-height: 18px;

        &::placeholder {
            color: transparent;
        }
    }

    .vac-icon-textarea {
        margin: 6px 0 6px 5px;

        svg,
        .wrapper {
            margin: 0 5px;
        }
    }

    .vac-room-footer {
        width: 100%;
    }

    .vac-icon-scroll {
        bottom: 70px;
    }
}

.icon-fill * {
    fill: #1976d2 !important;
}
</style>
