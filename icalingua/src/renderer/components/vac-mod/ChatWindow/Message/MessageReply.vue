<template>
    <div class="vac-reply-message">
        <div class="vac-reply-username">
            <span v-if="message.replyMessage.username">{{ message.replyMessage.username }}</span>
            <span v-else>{{ replySenderId }}</span>
            <div style="float: right; width: 15px; height: 15px; cursor: pointer" @click="scrollToOrigin">
                <svg
                    width="15"
                    height="15"
                    viewBox="0 0 48 48"
                    fill="none"
                    xmlns="http://www.w3.org/2000/svg"
                    style="stroke: var(--chat-message-color)"
                >
                    <path
                        d="M24.0083 14.1005V42"
                        stroke-width="5"
                        stroke-linecap="round"
                        stroke-linejoin="round"
                    ></path>
                    <path d="M12 26L24 14L36 26" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"></path>
                    <path d="M12 6H36" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"></path>
                </svg>
            </div>
        </div>

        <template v-if="orderedReplyParts">
            <div v-for="part in orderedReplyParts" :key="part.key" class="vac-reply-content">
                <div
                    v-if="part.type === 'image' && !hideChatImageByDefault"
                    class="vac-image-reply-container"
                    @click="openImage(part.file, $event)"
                >
                    <el-image
                        :src="getReplyImageUrl(part.file)"
                        fit="cover"
                        referrer-policy="no-referrer"
                        class="vac-message-image-reply"
                        @error="onReplyImageError(part.file)"
                    >
                        <div slot="error" class="image-slot">
                            <i class="el-icon-picture-outline"></i>
                        </div>
                    </el-image>
                </div>
                <format-message
                    v-else-if="part.type === 'text'"
                    :content="part.content"
                    :text-formatting="true"
                    :linkify="linkify"
                    :showForwardPanel="showForwardPanel"
                    :forward-res-id="forwardResId"
                    :code="message.replyMessage.code"
                    :usePanguJs="usePanguJs"
                    :legacy-at-compat="true"
                    @open-forward="$emit('open-forward', $event)"
                />
            </div>
        </template>
        <template v-else>
            <div
                v-if="isImage && !hideChatImageByDefault"
                class="vac-image-reply-container"
                @click="openImage(message.replyMessage.file, $event)"
            >
                <el-image
                    :src="getReplyImageUrl(message.replyMessage.file)"
                    fit="cover"
                    referrer-policy="no-referrer"
                    class="vac-message-image-reply"
                    @error="onReplyImageError(message.replyMessage.file)"
                >
                    <div slot="error" class="image-slot">
                        <i class="el-icon-picture-outline"></i>
                    </div>
                </el-image>
            </div>

            <div class="vac-reply-content">
                <format-message
                    :content="message.replyMessage.content"
                    :text-formatting="true"
                    :linkify="linkify"
                    :showForwardPanel="showForwardPanel"
                    :forward-res-id="forwardResId"
                    :code="message.replyMessage.code"
                    :usePanguJs="usePanguJs"
                    :legacy-at-compat="true"
                    @open-forward="$emit('open-forward', $event)"
                />
            </div>
        </template>
    </div>
</template>

<script>
import FormatMessage from '../../components/FormatMessage'
import { ipcRenderer } from 'electron'
import { getOrderedMessageParts } from '../../utils/messageMediaOrder'
import { parseReplySenderId } from '../../utils/parseReplySenderId'
import { shouldUseMessageImageThumbnail } from '../../../../utils/imageVisualKind'
import { extractNtPicParams, toQqImageOriginalUrl, toQqImageThumbnailUrl } from '../../../../utils/qqImageUrl'

const { isImageFile } = require('../../utils/mediaFile')

export default {
    name: 'MessageReply',
    components: { FormatMessage },

    props: {
        linkify: { type: Boolean, default: true },
        message: { type: Object, required: true },
        showForwardPanel: { type: Boolean, required: true },
        forwardResId: { type: String, required: false },
        hideChatImageByDefault: { type: Boolean, required: true },
        useChatImageThumbnail: { type: Boolean, default: true },
        localImageViewerByDefault: { type: Boolean, required: true },
        usePanguJs: { type: Boolean, required: false, default: false },
    },

    data() {
        return {
            retriedFileIds: new Set(),
            fallbackOriginalUrls: new Set(),
        }
    },

    computed: {
        isImage() {
            return isImageFile(this.message.replyMessage.file)
        },
        orderedReplyParts() {
            return getOrderedMessageParts(this.message.replyMessage)
        },
        replySenderId() {
            return parseReplySenderId(this.message.replyMessage)
        },
    },

    methods: {
        scrollToOrigin() {
            if (this.showForwardPanel) return
            this.$emit('scroll-to-message', this.message.replyMessage._id)
        },
        getReplyImageUrl(file) {
            const url = file?.url
            if (!url) return ''
            if (
                this.useChatImageThumbnail &&
                !this.fallbackOriginalUrls.has(url) &&
                shouldUseMessageImageThumbnail(file, true)
            ) {
                return toQqImageThumbnailUrl(url)
            }
            return toQqImageOriginalUrl(url)
        },
        async onReplyImageError(file) {
            const currentUrl = file?.url
            if (!currentUrl) return

            const ntParams = extractNtPicParams(currentUrl)
            if (ntParams) {
                try {
                    const retryKey = `${ntParams.appid}:${ntParams.fileId}`
                    if (!this.retriedFileIds.has(retryKey)) {
                        this.retriedFileIds.add(retryKey)
                        const newUrl = await ipcRenderer.invoke('getNTPicURLbyFileid', ntParams.fileId, ntParams.appid)
                        if (newUrl && newUrl !== currentUrl) {
                            this.fallbackOriginalUrls.delete(currentUrl)
                            file.url = newUrl
                            this.$forceUpdate()
                            return
                        }
                    }
                } catch (e) {
                    console.error('回复图片刷新链接失败:', e)
                }
            }

            if (
                this.useChatImageThumbnail &&
                !this.fallbackOriginalUrls.has(currentUrl) &&
                shouldUseMessageImageThumbnail(file, true) &&
                toQqImageOriginalUrl(currentUrl) !== toQqImageThumbnailUrl(currentUrl)
            ) {
                this.fallbackOriginalUrls.add(currentUrl)
                this.$forceUpdate()
            }
        },
        openImage(file, e) {
            if (this.showForwardPanel) return
            ipcRenderer.send('openImage', toQqImageOriginalUrl(file.url), this.localImageViewerByDefault)
            e.stopPropagation()
        },
    },
}
</script>

<style lang="scss">
.vac-reply-message {
    background: var(--chat-message-bg-color-reply);
    border-radius: 4px;
    margin: -1px -5px 8px;
    padding: 8px 10px;

    .vac-reply-username {
        color: var(--chat-message-color-reply-username);
        font-size: 12px;
        line-height: 15px;
        margin-bottom: 2px;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .vac-image-reply-container {
        width: 70px;

        .vac-message-image-reply {
            height: 70px;
            width: 70px;
            margin: 4px auto 3px;
            cursor: pointer;
        }
    }

    .vac-reply-content {
        font-size: 12px;
        color: var(--chat-message-color-reply-content);
    }
}
</style>
