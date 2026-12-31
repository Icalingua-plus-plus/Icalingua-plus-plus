<template>
    <div class="contacts-root" :class="{ 'is-embedded': embedded }">
        <div class="contacts-head-container">
            <div class="contacts-head">
                <el-input
                    v-model="searchContext"
                    placeholder="搜索联系人 / 群聊"
                    prefix-icon="el-icon-search"
                    clearable
                />
                <span
                    class="el-icon-refresh-right icon-button"
                    title="刷新列表"
                    aria-label="刷新列表"
                    @click="refresh"
                />
            </div>
        </div>

        <div class="contacts-content">
            <el-tabs v-model="activeName" :stretch="true">
                <el-tab-pane v-if="showRecentTab" label="最近" name="recent" />
                <el-tab-pane label="好友" name="friends" />
                <el-tab-pane label="群聊" name="groups" />
                <el-tab-pane label="分组" name="categories" v-if="chatGroups != null" />
            </el-tabs>
            <VirtualList
                ref="list"
                :items="contactRows"
                item-key="key"
                :estimated-item-height="estimateRowHeight"
                :reset-key="activeName + ':' + searchContext"
            >
                <template #default="{ item, viewport }">
                    <VirtualContactGroup
                        v-if="item.members"
                        :title="item.title"
                        :items="item.members"
                        :expanded="item.expanded"
                        :contact="item.category ? categoryContact : friendContact"
                        :viewport="viewport"
                        :selectable="selectable"
                        :selectedIds="selectedIds"
                        @toggle="toggleGroup(item.index)"
                        @click="(id, name) => $emit('click', id, name)"
                        @dblclick="(id, name) => $emit('dblclick', id, name)"
                    />
                    <ContactEntry
                        v-else
                        :id="item.id"
                        :remark="item.remark"
                        :name="item.name"
                        :group-context="item.groupContext"
                        :removeEmotes="item.removeEmotes"
                        :selectable="selectable"
                        :checked="selectedIdSet.has(item.id)"
                        @click="$emit('click', item.id, item.chatName)"
                        @dblclick="$emit('dblclick', item.id, item.chatName)"
                    />
                </template>
            </VirtualList>
        </div>
    </div>
</template>

<script>
import { ipcRenderer } from 'electron'
import ContactEntry from './ContactEntry.vue'
import VirtualList from './VirtualList.vue'
import VirtualContactGroup from './VirtualContactGroup.vue'
// 使用相对路径，兼容 VirtualList.electron.test.cjs 的模块加载器
import { buildRoomActivityMap, compareContactsByActivity, matchesContactQuery } from '../utils/forwardTarget'

export default {
    components: { ContactEntry, VirtualList, VirtualContactGroup },
    props: {
        removeGroupNameEmotes: Boolean,
        chatGroups: Array,
        rooms: {
            type: Array,
            default: () => [],
        },
        selectable: {
            type: Boolean,
            default: false,
        },
        selectedIds: {
            type: Array,
            default: () => [],
        },
        embedded: {
            type: Boolean,
            default: false,
        },
        showRecentTab: {
            type: Boolean,
            default: false,
        },
    },
    data() {
        return {
            activeName: this.showRecentTab ? 'recent' : 'friends',
            groupsAll: [],
            /**
             * @type GroupOfFriend[]
             */
            friendsAll: [],
            searchContextEdit: '',
            activeFriendGroup: [],
            friendsFallback: [],
            activeChatGroups: [0, 1],
        }
    },
    computed: {
        searchContext: {
            get() {
                return this.searchContextEdit
            },
            set(val) {
                this.searchContextEdit = val
            },
        },
        selectedIdSet() {
            return new Set(this.selectedIds)
        },
        roomActivityMap() {
            return buildRoomActivityMap(this.rooms)
        },
        sortedFriendGroups() {
            const activityMap = this.roomActivityMap
            return this.friendsAll.map((group, index) => ({
                ...group,
                index,
                friends: [...group.friends].sort((a, b) =>
                    compareContactsByActivity(
                        { id: a.uin, label: a.remark || a.nick || '' },
                        { id: b.uin, label: b.remark || b.nick || '' },
                        activityMap,
                    ),
                ),
            }))
        },
        sortedFriendsFallback() {
            const activityMap = this.roomActivityMap
            return [...this.friendsFallback].sort((a, b) =>
                compareContactsByActivity(
                    { id: a.uin, label: a.remark || a.nick || '' },
                    { id: b.uin, label: b.remark || b.nick || '' },
                    activityMap,
                ),
            )
        },
        sortedGroups() {
            const activityMap = this.roomActivityMap
            return [...this.groupsAll].sort((a, b) =>
                compareContactsByActivity(
                    { id: -a.group_id, label: a.group_remark || a.group_name || '' },
                    { id: -b.group_id, label: b.group_remark || b.group_name || '' },
                    activityMap,
                ),
            )
        },
        recentRooms() {
            if (!this.showRecentTab) return []
            const activityMap = this.roomActivityMap
            return [...this.rooms]
                .sort((a, b) =>
                    compareContactsByActivity(
                        { id: a.roomId, label: a.roomName || '' },
                        { id: b.roomId, label: b.roomName || '' },
                        activityMap,
                    ),
                )
                .filter((room) => matchesContactQuery(this.searchContext, [room.roomName, room.roomId]))
        },
        filteredFriendGroups() {
            return this.sortedFriendGroups.map((group) => ({
                ...group,
                friends: this.searchContext
                    ? group.friends.filter((friend) =>
                          matchesContactQuery(this.searchContext, [friend.sc, friend.remark, friend.nick, friend.uin]),
                      )
                    : group.friends,
            }))
        },
        contactInfo() {
            const info = new Map()
            for (const group of this.friendsAll) {
                for (const friend of group.friends) info.set(friend.uin, friend)
            }
            for (const friend of this.friendsFallback) info.set(friend.uin, friend)
            for (const group of this.groupsAll) info.set(-group.group_id, group)
            for (const room of this.rooms) {
                if (room && !info.has(room.roomId)) {
                    info.set(room.roomId, { name: room.roomName, remark: room.roomName })
                }
            }
            return info
        },
        filteredCategories() {
            const activityMap = this.roomActivityMap
            return (this.chatGroups || []).map((group, index) => {
                const members = group.rooms
                    .filter((id) => id !== -1)
                    .sort((a, b) =>
                        compareContactsByActivity(
                            { id: a, label: this.getRemark(a) },
                            { id: b, label: this.getRemark(b) },
                            activityMap,
                        ),
                    )
                const filtered = this.searchContext
                    ? members.filter((id) =>
                          matchesContactQuery(this.searchContext, [this.getRemark(id), this.getName(id), Math.abs(id)]),
                      )
                    : members
                return {
                    index,
                    name: group.name,
                    members: filtered,
                }
            })
        },
        contactRows() {
            const rows = []
            if (this.activeName === 'recent') {
                for (const room of this.recentRooms) {
                    rows.push({
                        key: `recent:${room.roomId}`,
                        id: room.roomId,
                        name: room.roomName,
                        remark: room.roomName,
                        chatName: room.roomName,
                        removeEmotes: room.roomId < 0 && this.removeGroupNameEmotes,
                    })
                }
            } else if (this.activeName === 'friends') {
                for (const group of this.filteredFriendGroups) {
                    if (!group.friends.length) continue
                    const expanded = this.activeFriendGroup.includes(group.index)
                    rows.push({
                        key: `friend-group:${group.index}`,
                        index: group.index,
                        title: `${group.name} (${group.friends.length})`,
                        expanded,
                        members: group.friends,
                    })
                }
                for (const friend of this.sortedFriendsFallback) {
                    if (matchesContactQuery(this.searchContext, [friend.sc, friend.remark, friend.nick, friend.uin])) {
                        rows.push(this.friendRow(friend, 'fallback'))
                    }
                }
            } else if (this.activeName === 'groups') {
                for (const group of this.sortedGroups) {
                    if (
                        !matchesContactQuery(this.searchContext, [
                            group.sc,
                            group.group_remark,
                            group.group_name,
                            group.group_id,
                        ])
                    )
                        continue
                    rows.push({
                        key: `group:${group.group_id}`,
                        id: -group.group_id,
                        name: group.group_name,
                        remark: group.group_remark || group.group_name,
                        chatName: group.group_name,
                        groupContext: { groupId: group.group_id, ownerId: group.owner_id },
                        removeEmotes: this.removeGroupNameEmotes,
                    })
                }
            } else {
                for (const group of this.filteredCategories) {
                    if (this.searchContext && !group.members.length) continue
                    const expanded = this.activeChatGroups.includes(group.index)
                    rows.push({
                        key: `category:${group.index}`,
                        index: group.index,
                        title: group.name,
                        expanded,
                        category: true,
                        members: group.members,
                    })
                }
            }
            return rows
        },
    },
    watch: {
        showRecentTab(enabled) {
            if (!enabled && this.activeName === 'recent') {
                this.activeName = 'friends'
            } else if (enabled && this.activeName === 'friends' && !this.searchContext) {
                this.activeName = 'recent'
            }
        },
        searchContext() {
            const friendMatches = this.filteredFriendGroups
                .filter((group) => group.friends.length)
                .map((group) => group.index)
            this.activeFriendGroup =
                friendMatches.length > 3 ? [] : [...new Set([...this.activeFriendGroup, ...friendMatches])]
            if (this.activeName === 'categories') {
                const categoryMatches = this.filteredCategories
                    .filter((group) => group.members.length)
                    .map((group) => group.index)
                if (categoryMatches.length <= 3) {
                    this.activeChatGroups = [...new Set([...this.activeChatGroups, ...categoryMatches])]
                }
            }
        },
    },
    created() {
        this.loadContacts()
    },
    methods: {
        async loadContacts() {
            const { friends, groups, friendsFallback } = await ipcRenderer.invoke('getFriendsAndGroups')
            if (this._isDestroyed) return
            this.friendsAll = Object.freeze(friends || [])
            this.groupsAll = Object.freeze(groups || [])
            this.friendsFallback = Object.freeze(friendsFallback || [])
        },
        async refresh() {
            this.friendsAll = this.groupsAll = this.friendsFallback = []
            this.$refs.list.resetScroll()
            await this.loadContacts()
            if (!this._isDestroyed) this.$message.success('已刷新')
        },
        estimateRowHeight(item) {
            return item.members ? 49 + (item.expanded ? item.members.length * 71 : 0) : 71
        },
        friendContact(friend) {
            return { id: friend.uin, name: friend.nick, remark: friend.remark, chatName: friend.remark }
        },
        categoryContact(id) {
            const remark = this.getRemark(id)
            return { id, name: this.getName(id), remark, chatName: remark }
        },
        friendRow(friend, group) {
            return {
                key: `friend:${group}:${friend.uin}`,
                id: friend.uin,
                name: friend.nick,
                remark: friend.remark,
                chatName: friend.remark,
            }
        },
        toggleGroup(index) {
            const field = this.activeName === 'friends' ? 'activeFriendGroup' : 'activeChatGroups'
            const expanded = this[field]
            this[field] = expanded.includes(index) ? expanded.filter((value) => value !== index) : [...expanded, index]
        },
        getRemark(uin) {
            if (uin == -1) return ''
            const target = this.contactInfo.get(uin)
            if (!target) return 'null'
            return target.remark || target.name || target.group_remark || target.group_name
        },
        getName(uin) {
            if (uin == -1) return ''
            const target = this.contactInfo.get(uin)
            if (!target) return 'null'
            return target.nick || target.name || target.group_name
        },
    },
}
</script>

<style>
.contacts-root .el-tabs__header {
    margin: unset !important;
    position: sticky;
    top: 0;
    z-index: 10;
    background-color: var(--panel-background);
}

:where(.contacts-root) .el-tabs__item {
    padding: 0;
}

.contacts-root {
    height: 75vh;
    display: flex;
    flex-direction: column;
}

.contacts-root.is-embedded {
    height: 100%;
    flex: 1;
    min-height: 0;
}

.contacts-head-container {
    background-color: var(--panel-header-bg);
}

.contacts-head {
    margin-right: 12px;
    display: flex;
    align-items: center;
}

.contacts-content {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
}

.icon-button {
    cursor: pointer;
    font-size: larger;
    color: #909399;
    margin-left: 10px;
}
</style>
