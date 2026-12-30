<template>
    <transition name="vac-slide-up">
        <div v-if="messageReply" v-glass-lens="16" class="vac-reply-container">
            <div class="vac-reply-box">
                <img v-if="isImageFile" :src="replyImageUrl" class="vac-image-reply" @error="onReplyImageError" />
                <div class="vac-reply-info">
                    <div class="vac-reply-username">
                        {{ messageReply.username || replySenderId }}
                    </div>
                    <div class="vac-reply-content">
                        <format-message
                            :content="messageReply.content"
                            :text-formatting="true"
                            :linkify="linkify"
                            :showForwardPanel="showForwardPanel"
                            :code="messageReply.code"
                            :usePanguJs="usePanguJs"
                            :legacy-at-compat="true"
                            @open-forward="$emit('open-forward', $event)"
                        />
                    </div>
                </div>
            </div>

            <div class="vac-icon-reply">
                <div class="vac-svg-button" @click="$emit('reset-message')">
                    <slot name="reply-close-icon">
                        <svg-icon name="close-outline" />
                    </slot>
                </div>
            </div>
        </div>
    </transition>
</template>

<script>
import SvgIcon from '../../components/SvgIcon'
import FormatMessage from '../../components/FormatMessage'
import { parseReplySenderId } from '../../utils/parseReplySenderId'
import { shouldUseMessageImageThumbnail } from '../../../../utils/imageVisualKind'
import { toQqImageOriginalUrl, toQqImageThumbnailUrl } from '../../../../utils/qqImageUrl'

const { isImageFile } = require('../../utils/mediaFile')

export default {
    name: 'RoomMessageReply',
    components: {
        SvgIcon,
        FormatMessage,
    },

    props: {
        room: { type: Object, required: true },
        messageReply: { type: Object, default: null },
        linkify: { type: Boolean, default: true },
        showForwardPanel: { type: Boolean, required: true },
        usePanguJs: { type: Boolean, required: false, default: false },
        useChatImageThumbnail: { type: Boolean, default: true },
    },

    data() {
        return {
            fallbackOriginalForUrl: '',
        }
    },

    computed: {
        isImageFile() {
            return isImageFile(this.messageReply.file)
        },
        replySenderId() {
            return parseReplySenderId(this.messageReply)
        },
        useThumbnail() {
            return (
                this.useChatImageThumbnail &&
                this.fallbackOriginalForUrl !== this.messageReply?.file?.url &&
                shouldUseMessageImageThumbnail(this.messageReply?.file, true)
            )
        },
        replyImageUrl() {
            const url = this.messageReply?.file?.url
            if (!url) return ''
            return this.useThumbnail ? toQqImageThumbnailUrl(url) : toQqImageOriginalUrl(url)
        },
    },

    methods: {
        onReplyImageError() {
            const currentUrl = this.messageReply?.file?.url
            if (currentUrl && this.useThumbnail && toQqImageOriginalUrl(currentUrl) !== this.replyImageUrl) {
                this.fallbackOriginalForUrl = currentUrl
            }
        },
    },
}
</script>

<style lang="scss">
.vac-reply-container {
    position: relative;
    display: flex;
    padding: 10px 10px 0 10px;
    background: var(--chat-footer-bg-color);
    align-items: center;
    width: calc(100% - 20px);

    .vac-reply-box {
        width: 100%;
        overflow: hidden;
        background: var(--chat-footer-bg-color-reply);
        border-radius: 4px;
        padding: 8px 10px;
        display: flex;
    }

    .vac-reply-info {
        overflow: hidden;
    }

    .vac-reply-username {
        color: var(--chat-message-color-reply-username);
        font-size: 12px;
        line-height: 15px;
        margin-bottom: 2px;
    }

    .vac-reply-content {
        font-size: 12px;
        color: var(--chat-message-color-reply-content);
        white-space: pre-line;
        display: -webkit-box;
        -webkit-line-clamp: 5;
        -webkit-box-orient: vertical;
        overflow: hidden;
    }

    .vac-icon-reply {
        margin-left: 10px;

        svg {
            height: 20px;
            width: 20px;
        }
    }

    .vac-image-reply {
        max-height: 100px;
        max-width: 100%;
        margin-right: 10px;
        border-radius: 4px;
    }
}

@media only screen and (max-width: 768px) {
    .vac-reply-container {
        padding: 5px 8px;
        width: calc(100% - 16px);
    }
}
</style>
