<template>
    <div
        @dblclick="$emit('dblclick')"
        @click.right="ctx"
        @click.left="$emit('click')"
        :role="selectable ? 'checkbox' : undefined"
        :aria-checked="selectable ? String(checked) : undefined"
    >
        <div class="contact-entry-root" :class="{ 'is-selectable': selectable, 'is-checked': selectable && checked }">
            <div class="contact-entry-entry">
                <span v-if="selectable" class="contact-check" :class="{ checked }" aria-hidden="true">
                    <i v-if="checked" class="el-icon-check"></i>
                </span>
                <div class="contact-entry-left">
                    <el-avatar size="large" :src="getAvatarUrl(id)" />
                </div>
                <div class="contact-entry-right">
                    <div class="contact-entry-flex contact-entry-l1">
                        <div class="contact-entry-name">
                            {{ removeEmotes ? removeGroupNameEmotes(remark) : remark }}
                            <span class="contact-entry-rawname" v-show="name && name !== remark">
                                ({{ removeEmotes ? removeGroupNameEmotes(name) : name }})
                            </span>
                        </div>
                    </div>
                    <div class="contact-entry-flex">
                        <div class="contact-entry-desc">
                            {{ displayId }}
                        </div>
                        <div class="contact-entry-role">{{ roleName }}</div>
                    </div>
                </div>
            </div>
        </div>
    </div>
</template>

<script>
import ipc from '../utils/ipc'
import getAvatarUrl from '../../utils/getAvatarUrl'
import removeGroupNameEmotes from '../../utils/removeGroupNameEmotes'

export default {
    name: 'ContactEntry',
    props: {
        id: [Number, String],
        name: String,
        remark: String,
        groupContext: Object,
        type: String,
        removeEmotes: Boolean,
        role: String,
        selectable: {
            type: Boolean,
            default: false,
        },
        checked: {
            type: Boolean,
            default: false,
        },
    },
    computed: {
        displayId() {
            return Math.abs(this.id)
        },
        roleName() {
            if (this.role === 'owner') {
                return '群主'
            } else if (this.role === 'admin') {
                return '管理员'
            } else {
                return ''
            }
        },
    },
    methods: {
        ctx(e) {
            if (this.selectable) return
            if (this.type === 'groupmember') {
                ipc.popupGroupMemberMenu(e, this.remark, this.name, this.displayId, this.groupContext)
            } else {
                ipc.popupContactMenu(e, this.remark, this.name, this.displayId, this.groupContext)
            }
        },
        getAvatarUrl,
        removeGroupNameEmotes,
    },
}
</script>

<style>
.contact-entry-root {
    padding: 0 15px;
    transition: background-color 0.3s;
    cursor: default;
}

.contact-entry-root:hover {
    background-color: var(--panel-item-bg-hover);
}

.contact-entry-root.is-selectable {
    cursor: pointer;
}

.contact-entry-root.is-checked {
    background-color: var(--panel-item-bg);
}

.contact-check {
    flex: 0 0 18px;
    width: 18px;
    height: 18px;
    margin-right: 10px;
    border-radius: 50%;
    border: 1.5px solid var(--panel-color-icon, #909399);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    font-size: 11px;
    color: #fff;
    transition:
        background-color 0.15s ease,
        border-color 0.15s ease;
}

.contact-check.checked {
    background-color: var(--glass-accent, var(--chat-icon-color-file, #1976d2));
    border-color: var(--glass-accent, var(--chat-icon-color-file, #1976d2));
}

@media (prefers-reduced-motion: reduce) {
    .contact-check {
        transition: none;
    }
}

div.contact-entry-entry {
    padding: 10px 0;
    height: 50px;
    display: flex;
    align-items: center;
    border-bottom: var(--chat-border-style);
}

.contact-entry-left {
    width: max-content;
    float: left;
    padding-top: 5px;
}

.contact-entry-right {
    margin-left: 15px;
    width: 100%;
}

.contact-entry-desc {
    color: var(--panel-color-desc);
    font-size: 12px;
    text-overflow: ellipsis;
    overflow: hidden;
    white-space: nowrap;
    width: 0;
    flex: 1;
}

.contact-entry-role {
    color: var(--panel-color-desc);
    font-size: 12px;
    text-overflow: ellipsis;
    overflow: hidden;
    white-space: nowrap;
}

.contact-entry-name {
    font-weight: bold;
    color: var(--panel-color-name);
    text-overflow: ellipsis;
    overflow: hidden;
    white-space: nowrap;
    width: 0;
    flex: 1;
    font-size: 16px;
}

.contact-entry-flex {
    display: flex;
    height: 18px;
}

.contact-entry-l1 {
    height: 25px;
}

.contact-entry-rawname {
    color: var(--panel-color-icon);
    font-size: 14px;
}
</style>
