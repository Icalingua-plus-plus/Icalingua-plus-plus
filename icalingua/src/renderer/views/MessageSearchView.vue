<template>
    <div class="message-search icalingua-theme-holder">
        <div class="search-header">
            <span class="search-title">{{ searchTitle }}</span>
        </div>
        <div class="search-bar">
            <el-input
                v-model="keyword"
                class="keyword-input"
                :placeholder="searchPlaceholder"
                prefix-icon="el-icon-search"
                clearable
                size="medium"
                @keydown.enter.native="doSearch"
                @clear="clearResults"
            />
            <el-date-picker
                v-model="dateRange"
                class="date-range-picker"
                type="daterange"
                range-separator="至"
                start-placeholder="开始日期"
                end-placeholder="结束日期"
                format="yyyy-MM-dd"
                size="medium"
                clearable
                :disabled="loading"
                :picker-options="datePickerOptions"
                align="right"
                popper-class="message-search-calendar"
                @change="handleDateRangeChange"
            />
            <el-button type="primary" size="medium" @click="doSearch" :loading="loading">搜索</el-button>
        </div>
        <VirtualList
            class="search-results"
            :items="messages"
            :item-key="resultKey"
            :estimated-item-height="100"
            :reset-key="activeSearch"
            :has-more="Boolean(activeSearch) && !noMore"
            :loading="loading"
            @end-reached="fetchResults"
        >
            <template #default="{ item: msg }">
                <div class="result-item">
                    <div class="result-avatar">
                        <img :src="getAvatar(msg)" @error="handleAvatarError" />
                    </div>
                    <div class="result-content">
                        <div class="result-header">
                            <div class="result-identity">
                                <span class="result-sender">{{ msg.username }}</span>
                                <span v-if="isGlobalSearch" class="result-room" :title="getRoomName(msg)">
                                    <i :class="msg.roomId < 0 ? 'el-icon-chat-dot-square' : 'el-icon-user'"></i>
                                    {{ getRoomName(msg) }}
                                </span>
                            </div>
                            <span class="result-time">{{ formatTime(msg.time) }}</span>
                        </div>
                        <div class="result-text" v-html="highlightKeyword(msg.content)"></div>
                    </div>
                    <div class="result-action">
                        <el-button type="text" size="small" @click="jumpToMessage(msg)">
                            <i class="el-icon-position"></i> 跳转
                        </el-button>
                    </div>
                </div>
            </template>
            <template #footer>
                <div v-if="messages.length === 0 && searched && !loading && !searchError" class="empty-state">
                    <i class="el-icon-search"></i>
                    <p>未找到相关消息</p>
                </div>
                <div v-if="searchError" class="search-error">{{ searchError }}</div>
                <div v-if="loading" class="loading-indicator"><i class="el-icon-loading"></i> 搜索中...</div>
                <div v-if="noMore && messages.length > 0" class="no-more">没有更多结果了</div>
            </template>
        </VirtualList>
    </div>
</template>

<script>
import ipc from '../utils/ipc'
import VirtualList from '../components/VirtualList.vue'
import { createRendererLifecycleScope } from '../utils/rendererLifecycleScope'
import '../utils/themes'

export default {
    name: 'MessageSearchView',
    components: { VirtualList },
    data() {
        return {
            roomId: 0,
            roomName: '',
            senderId: null,
            senderName: '',
            keyword: '',
            dateRange: null,
            messages: [],
            activeSearch: null,
            loading: false,
            noMore: false,
            searched: false,
            searchError: '',
            datePickerOptions: {
                disabledDate(date) {
                    return date > new Date()
                },
            },
        }
    },
    computed: {
        highlightPattern() {
            if (!this.activeSearch?.keyword) return null
            const escapedKeyword = this.escapeHtml(this.activeSearch.keyword)
            return new RegExp(escapedKeyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
        },
        isGlobalSearch() {
            return this.roomId === 0
        },
        hasSenderFilter() {
            return this.senderId !== null
        },
        searchTitle() {
            if (this.hasSenderFilter) {
                const scopeName = this.isGlobalSearch ? '全部会话' : this.roomName
                return `${scopeName} - 搜索 ${this.senderName || this.senderId} 的消息`
            }
            return this.isGlobalSearch ? '全局消息搜索' : `${this.roomName} - 搜索聊天记录`
        },
        searchPlaceholder() {
            if (this.hasSenderFilter) return `输入关键词搜索 ${this.senderName || this.senderId} 的消息`
            return this.isGlobalSearch ? '搜索全部会话中的消息' : '输入关键词搜索当前会话'
        },
    },
    async created() {
        this.lifecycleScope = createRendererLifecycleScope()
        document.title = '搜索聊天记录'
        this.lifecycleScope.onIpc('initMessageSearch', (event, { roomId, roomName, senderId, senderName }) => {
            this.clearResults()
            this.roomId = roomId
            this.roomName = roomName
            this.senderId = senderId ?? null
            this.senderName = senderName || ''
            document.title = this.searchTitle
        })
    },
    beforeDestroy() {
        this.lifecycleScope?.dispose()
    },
    methods: {
        async doSearch() {
            if (this.loading) return
            const keyword = this.keyword.trim()
            const { startTime, endTime } = this.getSearchTimeRange()
            if (!keyword && startTime === undefined) return
            this.clearResults()
            this.activeSearch = { roomId: this.roomId, keyword, senderId: this.senderId, startTime, endTime }
            this.searched = true
            await this.fetchResults()
        },
        async fetchResults() {
            const search = this.activeSearch
            if (!search || this.loading || this.noMore) return
            const { roomId, keyword, senderId, startTime, endTime } = search
            const offset = this.messages.length
            const last = this.messages[offset - 1]
            const cursorRoomId = roomId || Number(last?.roomId)
            const cursorTime = Number(last?.time)
            // SQL renders a missing stored timestamp as zero.
            const pagination =
                cursorTime !== 0 && Number.isFinite(cursorTime) && Number.isSafeInteger(cursorRoomId)
                    ? { time: cursorTime, id: last._id, roomId: cursorRoomId, offset }
                    : offset
            this.loading = true
            try {
                const msgs = await ipc.searchMessages(
                    roomId,
                    keyword,
                    pagination,
                    senderId ?? undefined,
                    startTime,
                    endTime,
                )
                if (this.activeSearch !== search) return
                if (msgs && msgs.length) {
                    this.messages.push(...msgs)
                }
                if (!msgs || msgs.length < 20) {
                    this.noMore = true
                }
            } catch (e) {
                if (this.activeSearch !== search) return
                console.error('Search failed:', e)
                this.searchError = '搜索失败，请稍后重试'
                this.noMore = true
            } finally {
                if (this.activeSearch === search) this.loading = false
            }
        },
        clearResults() {
            this.activeSearch = null
            this.messages = []
            this.loading = false
            this.noMore = false
            this.searched = false
            this.searchError = ''
        },
        handleDateRangeChange() {
            this.clearResults()
        },
        getSearchTimeRange() {
            if (!Array.isArray(this.dateRange) || this.dateRange.length !== 2) return {}
            const start = new Date(this.dateRange[0])
            const end = new Date(this.dateRange[1])
            if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return {}
            start.setHours(0, 0, 0, 0)
            end.setHours(23, 59, 59, 999)
            return { startTime: start.getTime(), endTime: end.getTime() }
        },
        jumpToMessage(msg) {
            const targetRoomId = this.isGlobalSearch ? Number(msg.roomId) : this.roomId
            if (!targetRoomId) {
                this.$message.error('无法确定消息所属会话')
                return
            }
            ipc.gotoMessage(targetRoomId, String(msg._id))
        },
        resultKey(msg) {
            return `${msg.roomId ?? this.roomId}:${typeof msg._id}:${msg._id}`
        },
        getRoomName(msg) {
            if (msg._roomName) return msg._roomName
            if (msg.roomId === undefined) return '未知会话'
            return `${msg.roomId < 0 ? '群聊' : '私聊'} ${Math.abs(msg.roomId)}`
        },
        getAvatar(msg) {
            if (msg.head_img) return msg.head_img
            const senderId = msg.senderId || 0
            return `https://q1.qlogo.cn/g?b=qq&nk=${senderId}&s=140`
        },
        handleAvatarError(e) {
            e.target.src = 'https://q1.qlogo.cn/g?b=qq&nk=0&s=140'
        },
        formatTime(time) {
            if (!time) return ''
            const date = new Date(time)
            const now = new Date()
            const isToday = date.toDateString() === now.toDateString()
            const pad = (n) => String(n).padStart(2, '0')
            const timeStr = `${pad(date.getHours())}:${pad(date.getMinutes())}`
            if (isToday) return timeStr
            return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${timeStr}`
        },
        highlightKeyword(content) {
            const escapedContent = this.escapeHtml(content || '')
            if (!this.highlightPattern) return escapedContent
            return escapedContent.replace(this.highlightPattern, (match) => `<span class="highlight">${match}</span>`)
        },
        escapeHtml(value) {
            const entities = {
                '&': '&amp;',
                '<': '&lt;',
                '>': '&gt;',
                '"': '&quot;',
                "'": '&#039;',
            }
            return String(value).replace(/[&<>"']/g, (character) => entities[character])
        },
    },
}
</script>

<style lang="scss" scoped>
.message-search {
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
    background: var(--chat-content-bg-color, #f5f5f5);
    color: var(--chat-color, #333);
}

.search-header {
    display: flex;
    align-items: center;
    padding: 12px 16px;
    background: var(--chat-header-bg-color, #fff);
    border-bottom: 1px solid var(--chat-border-color, #e0e0e0);
    -webkit-app-region: drag;

    .search-title {
        font-size: 16px;
        font-weight: 500;
    }
}

.search-bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    padding: 12px 16px;
    gap: 8px;
    background: var(--chat-header-bg-color, #fff);
    border-bottom: 1px solid var(--chat-border-color, #e0e0e0);
    -webkit-app-region: no-drag;
}

.keyword-input {
    flex: 1;
    min-width: min(140px, 100%);
}

.date-range-picker {
    flex: 0 1 350px;
    width: 350px;
    max-width: 100%;
}

@media (max-width: 680px) {
    .keyword-input {
        flex-basis: 100%;
    }
    .date-range-picker {
        flex: 1 1 0;
        min-width: 0;
    }
}

.search-results {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
}

.result-item {
    display: flex;
    align-items: flex-start;
    padding: 10px 16px;
    gap: 10px;
    cursor: default;
    transition: background 0.15s;

    &:hover {
        background: var(--chat-sidemenu-bg-color-hover, rgba(0, 0, 0, 0.04));
    }
}

.result-avatar {
    flex-shrink: 0;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    overflow: hidden;

    img {
        width: 100%;
        height: 100%;
        object-fit: cover;
    }
}

.result-content {
    flex: 1;
    min-width: 0;
    overflow: hidden;
}

.result-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 4px;
}

.result-identity {
    display: flex;
    align-items: center;
    min-width: 0;
    gap: 8px;
}

.result-sender {
    font-size: 13px;
    font-weight: 500;
    color: var(--chat-color, #333);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.result-room {
    display: inline-flex;
    align-items: center;
    max-width: 240px;
    gap: 4px;
    padding: 1px 6px;
    border-radius: 10px;
    background: var(--panel-item-bg, rgba(0, 0, 0, 0.05));
    color: var(--chat-header-color-info, #999);
    font-size: 11px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.result-time {
    flex-shrink: 0;
    font-size: 11px;
    color: var(--chat-header-color-info, #999);
}

.result-text {
    font-size: 13px;
    color: var(--chat-color, #333);
    line-height: 1.4;
    word-break: break-all;
    display: -webkit-box;
    -webkit-line-clamp: 3;
    -webkit-box-orient: vertical;
    overflow: hidden;
}

.result-text ::v-deep .highlight {
    background: #ffeb3b;
    color: #333;
    border-radius: 2px;
    padding: 0 1px;
}

.result-action {
    flex-shrink: 0;
    display: flex;
    align-items: center;
}

.loading-indicator,
.no-more,
.empty-state,
.search-error {
    text-align: center;
    padding: 20px;
    color: var(--chat-header-color-info, #999);
}

.search-error {
    color: #f56c6c;
}

.empty-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    height: 60%;

    i {
        font-size: 64px;
        margin-bottom: 16px;
        opacity: 0.5;
    }

    p {
        font-size: 14px;
    }
}
</style>

<style lang="scss">
@import '../components/vac-mod/styles/index.scss';

// Element mounts the calendar under body, outside the clipped search surface.
.el-date-range-picker.message-search-calendar {
    box-sizing: border-box;
    width: min(646px, calc(100vw - 128px));
    .el-picker-panel__body-wrapper {
        max-height: max(120px, calc(100vh - 142px));
        overflow-y: auto;
        border-radius: inherit;
    }
    .el-picker-panel__body {
        min-width: 0;
    }
    @media (max-width: 680px) {
        width: min(340px, calc(100vw - 40px));
        .el-picker-panel__body-wrapper {
            max-height: max(120px, calc(100vh - 184px));
        }
        .el-date-range-picker__content {
            width: 100%;
            padding: 8px 12px;
            border: 0;
        }
    }
    @media (max-width: 480px) {
        inset-inline: 0 !important;
        margin-inline: auto;
    }
}
</style>
