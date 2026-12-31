<template>
    <transition name="vac-slide-up">
        <div v-if="showForwardPanel" v-glass-lens="16" class="vac-forward-container" role="group" aria-label="多选消息">
            <div class="vac-forward-box">
                <el-button
                    v-if="!standalone"
                    type="primary"
                    @click="stopForward(true, false)"
                    :disabled="msgsToForward.length === 0"
                    icon="el-icon-share"
                    >逐条转发</el-button
                >
                <el-button
                    v-if="!standalone"
                    type="primary"
                    @click="stopForward(true)"
                    @contextmenu.prevent.native="stopForward(true, true, true)"
                    :disabled="msgsToForward.length === 0"
                    icon="el-icon-share"
                    title="右键合并转发（隐藏发送者）"
                    >合并转发</el-button
                >
                <el-button
                    type="primary"
                    @click="recallMsgs"
                    :disabled="msgsToForward.length === 0"
                    icon="el-icon-refresh-left"
                    >批量撤回</el-button
                >
                <el-button
                    type="danger"
                    @click="removeMsgs"
                    :disabled="msgsToForward.length === 0"
                    icon="el-icon-delete"
                    >批量删除</el-button
                >
                <el-button
                    type="primary"
                    @click="downloadImages"
                    :disabled="msgsToForward.length === 0"
                    icon="el-icon-download"
                    >批量存图</el-button
                >
                <el-button
                    type="primary"
                    @click="batchPlusOne"
                    :disabled="msgsToForward.length === 0"
                    icon="el-icon-plus"
                    >+1</el-button
                >
            </div>

            <div class="vac-icon-forward">
                <button type="button" class="vac-svg-button" aria-label="退出多选" @click="stopForward(false)">
                    <slot name="forward-close-icon">
                        <svg-icon name="close-outline" />
                    </slot>
                </button>
            </div>
            <div class="vac-selected-counter" role="status" aria-live="polite">
                已选 {{ msgsToForward.length }} 条消息
            </div>
        </div>
    </transition>
</template>

<script>
import SvgIcon from '../../components/SvgIcon'
import ipc from '../../../../utils/ipc'
import createPlusOneMessage from '../../../../../utils/createPlusOneMessage'
export default {
    name: 'RoomForwardMessage',
    components: {
        SvgIcon,
    },

    props: {
        msgsToForward: { type: Array, required: true },
        showForwardPanel: { type: Boolean, required: true },
        account: { type: Number, required: true },
        username: { type: String, required: true },
        roomId: { type: [String, Number], required: true },
        standalone: { type: Boolean, default: false },
    },
    methods: {
        stopForward(isCreate, multi = true, anonymous = false) {
            if (isCreate) this.$emit('choose-forward-target', multi, anonymous)
            else this.$emit('close-forward-panel')
        },
        recallMsgs() {
            this.msgsToForward.forEach((msg, index) => {
                const waitTime = Math.floor(index / 5) * 1000
                setTimeout(
                    () => {
                        ipc.deleteMessage(this.roomId, msg._id)
                    },
                    index * 200 + waitTime,
                )
            })
            this.stopForward(false)
        },
        removeMsgs() {
            const ids = this.msgsToForward.map((msg) => msg._id).filter((id) => id !== undefined && id !== null)
            if (ids.length) {
                this.$emit('request-remove-messages', ids)
            }
        },
        async downloadImages() {
            const msgsToForward = this.msgsToForward.slice()
            this.stopForward(false)
            let count = 0
            for (const msg of msgsToForward) {
                if (msg.files && msg.files.length > 0) {
                    for (const file of msg.files) {
                        if (String(file.type).startsWith('image')) {
                            count++
                            ipc.downloadImage(file.url)
                            await new Promise((resolve) => setTimeout(resolve, 1000))
                        }
                    }
                }
            }
            if (count > 0) {
                this.$message.success(`已下载 ${count} 张图片`)
            } else {
                this.$message.warning('选择的消息中没有图片')
            }
        },
        async batchPlusOne() {
            const msgsToForward = this.msgsToForward.slice()
            this.stopForward(false)
            let count = 0
            for (const msg of msgsToForward) {
                const type = msg.file?.type
                if (!msg.flash && !msg.markdown && (!type || type.startsWith('image/') || type.startsWith('audio/'))) {
                    const msgToSend = createPlusOneMessage(msg, {
                        roomId: this.roomId,
                    })
                    ipc.sendMessage(msgToSend)
                    count++
                    if (count < msgsToForward.length) {
                        await new Promise((resolve) => setTimeout(resolve, 500))
                    }
                }
            }
        },
    },
}
</script>

<style lang="scss">
.vac-forward-container {
    position: relative;
    display: flex;
    padding: 10px 10px 0 10px;
    background: var(--chat-footer-bg-color);
    align-items: center;
    width: calc(100% - 20px);

    .vac-forward-box {
        width: 100%;
        overflow: hidden;
        background: var(--chat-footer-bg-color-forward, transparent);
        border-radius: 4px;
        padding: 8px 10px;
        display: flex;
        flex-wrap: wrap;
        gap: 8px;

        .el-button {
            margin-left: 0;
        }

        .el-button + .el-button {
            margin-left: 0;
        }
    }

    .vac-forward-info {
        overflow: hidden;
    }

    .vac-forward-username {
        color: var(--chat-message-color-forward-username, inherit);
        font-size: 12px;
        line-height: 15px;
        margin-bottom: 2px;
    }

    .vac-forward-content {
        font-size: 12px;
        color: var(--chat-message-color-forward-content, inherit);
        white-space: pre-line;
    }

    .vac-icon-forward {
        margin-left: 10px;

        button {
            background: transparent;
            border: 0;
            padding: 0;
        }

        svg {
            height: 20px;
            width: 20px;
        }
    }

    .vac-image-forward {
        max-height: 100px;
        margin-right: 10px;
        border-radius: 4px;
    }
}

@media only screen and (max-width: 768px) {
    .vac-forward-container {
        padding: 5px 8px;
        width: calc(100% - 16px);
    }

    .vac-forward-box {
        padding: 6px 8px;
        gap: 6px;

        .el-button {
            padding: 8px 10px;
        }
    }
}

.vac-selected-counter {
    position: absolute;
    align-items: center;
    bottom: calc(100% + 14px);
    right: 20px;
    padding: 8px;
    background: var(--chat-footer-bg-color);
    border-radius: 4px;
    display: flex;
    z-index: 10;
    pointer-events: none;
    box-shadow: 0 0 10px 0 rgba(0, 0, 0, 0.2);
}
</style>
