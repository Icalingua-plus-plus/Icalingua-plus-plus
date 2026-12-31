<template>
    <div class="forward-panel">
        <div class="forward-panel-head">
            <div class="forward-panel-title-row">
                <span class="forward-panel-title">转发消息</span>
                <button
                    type="button"
                    class="forward-close-btn"
                    title="关闭转发面板"
                    aria-label="关闭转发面板"
                    @click="$emit('cancel')"
                >
                    <i class="el-icon-close" aria-hidden="true"></i>
                </button>
            </div>
            <div class="forward-mode-row">
                <div class="forward-mode-switch" role="radiogroup" aria-label="转发方式">
                    <button
                        type="button"
                        role="radio"
                        class="forward-mode-btn"
                        :class="{ active: !forwardMulti }"
                        :aria-checked="String(!forwardMulti)"
                        @click="$emit('update:forwardMulti', false)"
                    >
                        逐条
                    </button>
                    <button
                        type="button"
                        role="radio"
                        class="forward-mode-btn"
                        :class="{ active: forwardMulti }"
                        :aria-checked="String(forwardMulti)"
                        @click="$emit('update:forwardMulti', true)"
                    >
                        合并
                    </button>
                </div>
                <el-checkbox
                    v-if="forwardMulti"
                    class="forward-anonymous-check"
                    :value="forwardAnonymous"
                    @input="$emit('update:forwardAnonymous', $event)"
                >
                    隐藏发送者
                </el-checkbox>
            </div>
        </div>

        <div class="forward-panel-body">
            <TheContactsPanel
                embedded
                selectable
                :rooms="rooms"
                :chatGroups="chatGroups"
                :removeGroupNameEmotes="removeGroupNameEmotes"
                :selectedIds="selectedTargetIds"
                :showRecentTab="showRecentTab"
                @click="onToggleTarget"
            />
        </div>

        <div class="forward-panel-footer">
            <div v-if="selectedTargets.length > 0" class="forward-selected-area">
                <div class="forward-selected-list">
                    <span v-for="target in selectedTargets" :key="target.id" class="forward-target-chip">
                        <el-avatar class="forward-chip-avatar" :size="18" :src="getAvatarUrl(target.id)" />
                        <span class="forward-chip-name" :title="displayTargetName(target)">
                            {{ displayTargetName(target) }}
                        </span>
                        <button
                            type="button"
                            class="forward-chip-remove"
                            :aria-label="`移除 ${displayTargetName(target)}`"
                            @click="$emit('remove-target', target.id)"
                        >
                            <i class="el-icon-close" aria-hidden="true"></i>
                        </button>
                    </span>
                </div>
                <el-button
                    v-if="selectedTargets.length >= 2"
                    type="text"
                    size="mini"
                    class="forward-clear-btn"
                    @click="$emit('clear-targets')"
                >
                    清空
                </el-button>
            </div>
            <div class="forward-action-row">
                <el-button size="small" @click="$emit('cancel')">取消</el-button>
                <el-button
                    size="small"
                    type="primary"
                    :disabled="selectedTargets.length === 0 || selectedMessageCount === 0"
                    @click="$emit('confirm')"
                >
                    {{ selectedTargets.length ? `转发 (${selectedTargets.length})` : '转发' }}
                </el-button>
            </div>
        </div>
    </div>
</template>

<script>
import TheContactsPanel from './TheContactsPanel.vue'
import getAvatarUrl from '../../utils/getAvatarUrl'
import removeGroupNameEmotes from '../../utils/removeGroupNameEmotes'

export default {
    name: 'TheForwardPanel',
    components: { TheContactsPanel },
    props: {
        rooms: {
            type: Array,
            default: () => [],
        },
        chatGroups: {
            type: Array,
            default: () => [],
        },
        removeGroupNameEmotes: {
            type: Boolean,
            default: false,
        },
        selectedTargets: {
            type: Array,
            default: () => [],
        },
        selectedMessageCount: {
            type: Number,
            default: 0,
        },
        forwardMulti: {
            type: Boolean,
            default: false,
        },
        forwardAnonymous: {
            type: Boolean,
            default: false,
        },
        showRecentTab: {
            type: Boolean,
            default: false,
        },
    },
    computed: {
        selectedTargetIds() {
            return this.selectedTargets.map((item) => item.id)
        },
    },
    methods: {
        getAvatarUrl,
        onToggleTarget(id, name) {
            if (typeof id !== 'number') return
            this.$emit('toggle-target', { id, name: name || String(Math.abs(id)) })
        },
        displayTargetName(target) {
            const raw = target.name || String(Math.abs(target.id))
            return target.id < 0 && this.removeGroupNameEmotes ? removeGroupNameEmotes(raw) : raw
        },
    },
}
</script>

<style scoped lang="scss">
.forward-panel {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    background-color: var(--panel-background);
    border-left: var(--chat-border-style);
    color: var(--panel-color-name, #303133);
}

.forward-panel-head {
    flex: 0 0 auto;
    padding: 12px 12px 8px;
    background-color: var(--panel-header-bg);
    border-bottom: var(--chat-border-style);
}

.forward-panel-title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 10px;
}

.forward-panel-title {
    font-size: 16px;
    font-weight: 600;
    color: var(--panel-color-name, #303133);
}

.forward-close-btn {
    width: 28px;
    height: 28px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: var(--panel-color-icon, #909399);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    font-size: 16px;
    transition:
        background-color 0.15s ease,
        color 0.15s ease;

    &:hover {
        background-color: var(--panel-item-bg-hover);
        color: var(--panel-color-name, #303133);
    }

    &:focus-visible {
        outline: 2px solid var(--glass-accent, var(--chat-icon-color-file, #1976d2));
        outline-offset: 1px;
    }
}

.forward-mode-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    min-height: 28px;
}

.forward-mode-switch {
    display: inline-flex;
    padding: 2px;
    border-radius: 8px;
    background-color: var(--panel-item-bg-hover, #f2f6fc);
    border: var(--chat-border-style);
}

.forward-mode-btn {
    border: 0;
    border-radius: 6px;
    padding: 4px 12px;
    font-size: 12px;
    line-height: 16px;
    background: transparent;
    color: var(--panel-color-desc, #606266);
    cursor: pointer;
    transition:
        background-color 0.15s ease,
        color 0.15s ease;

    &.active {
        background-color: var(--glass-accent, var(--chat-icon-color-file, #1976d2));
        color: #fff;
        font-weight: 500;
    }

    &:focus-visible {
        outline: 2px solid var(--glass-accent, var(--chat-icon-color-file, #1976d2));
        outline-offset: 1px;
    }
}

.forward-anonymous-check {
    margin-right: 0;
    white-space: nowrap;

    ::v-deep .el-checkbox__label {
        padding-left: 6px;
        font-size: 12px;
        color: var(--panel-color-desc, #606266);
    }
}

.forward-panel-body {
    flex: 1 1 0;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;

    ::v-deep .contacts-head {
        margin: 8px 10px 6px;
    }
}

.forward-panel-footer {
    flex: 0 0 auto;
    padding: 10px 12px 12px;
    background-color: var(--panel-header-bg);
    border-top: var(--chat-border-style);
}

.forward-selected-area {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    margin-bottom: 10px;
}

.forward-selected-list {
    flex: 1;
    min-width: 0;
    max-height: 92px;
    overflow-y: auto;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}

.forward-target-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 100%;
    padding: 2px 6px 2px 3px;
    border-radius: 12px;
    background-color: var(--panel-item-bg, #e5effa);
    color: var(--panel-color-name, #303133);
    font-size: 12px;
    line-height: 18px;
}

.forward-chip-avatar {
    flex: 0 0 18px;
}

.forward-chip-name {
    max-width: 130px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.forward-chip-remove {
    width: 16px;
    height: 16px;
    border: 0;
    border-radius: 50%;
    padding: 0;
    background: transparent;
    color: var(--panel-color-icon, #909399);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    font-size: 11px;

    &:hover {
        background-color: var(--panel-item-bg-hover);
        color: var(--panel-color-name, #303133);
    }

    &:focus-visible {
        outline: 2px solid var(--glass-accent, var(--chat-icon-color-file, #1976d2));
        outline-offset: 1px;
    }
}

.forward-clear-btn {
    flex: 0 0 auto;
    padding: 2px 4px;
}

.forward-action-row {
    display: flex;
    justify-content: flex-end;
    gap: 8px;

    .el-button + .el-button {
        margin-left: 0;
    }
}

@media (prefers-reduced-motion: reduce) {
    .forward-close-btn,
    .forward-mode-btn {
        transition: none;
    }
}
</style>
