<template>
    <div class="image-gallery icalingua-theme-holder">
        <div class="gallery-header">
            <span class="gallery-title">{{ roomName }} 的聊天图片</span>
            <div class="gallery-controls">
                <el-radio-group v-model="activeMode" size="small" class="mode-selector" @change="handleModeChange">
                    <el-radio-button label="all">全部</el-radio-button>
                    <el-radio-button label="photos">图片</el-radio-button>
                    <el-radio-button label="stickers">表情</el-radio-button>
                </el-radio-group>
                <el-date-picker
                    v-model="selectedMonth"
                    type="month"
                    placeholder="跳转到月份"
                    size="small"
                    class="month-selector"
                    :picker-options="pickerOptions"
                    format="yyyy年M月"
                    @change="jumpToMonth"
                />
            </div>
        </div>
        <div class="gallery-content" ref="galleryContent" @scroll="handleScroll">
            <template v-for="(group, index) in groupedImages">
                <div :key="group.month" class="month-group" :ref="'month-' + group.month">
                    <div class="month-divider">
                        <span class="month-label">{{ group.label }}</span>
                    </div>
                    <div class="image-grid" :class="{ 'sticker-grid': activeMode === 'stickers' }">
                        <div
                            v-for="img in group.images"
                            :key="img.id"
                            class="image-item"
                            :class="{ 'is-sticker': img.isSticker }"
                            @click="openImage(img)"
                            @contextmenu.prevent="showContextMenu($event, img)"
                        >
                            <img
                                :src="getDisplayImageUrl(img)"
                                loading="lazy"
                                referrerpolicy="no-referrer"
                                :class="{ 'flash-image': img.flash }"
                                @error="handleImageError(img)"
                            />
                            <div v-if="img.flash" class="flash-indicator">
                                <i class="el-icon-lightning"></i>
                            </div>
                        </div>
                    </div>
                </div>
            </template>
            <div v-if="loading" class="loading-indicator"><i class="el-icon-loading"></i> 加载中...</div>
            <div v-else-if="!noMore && needsManualLoadMore && filteredImages.length > 0" class="load-more-container">
                <el-button size="small" @click="loadMoreManually">加载更早记录</el-button>
            </div>
            <div v-if="noMore && filteredImages.length > 0" class="no-more">{{ noMoreText }}</div>
            <div v-if="!loading && filteredImages.length === 0" class="empty-state">
                <i class="el-icon-picture-outline"></i>
                <p>{{ emptyStateText }}</p>
                <el-button
                    v-if="!noMore && needsManualLoadMore"
                    size="small"
                    class="empty-load-more"
                    @click="loadMoreManually"
                >
                    加载更早记录
                </el-button>
            </div>
        </div>
    </div>
</template>

<script>
import { ipcRenderer } from 'electron'
import ipc from '../utils/ipc'
import {
    buildGalleryViewerImageList,
    isMessageImageFile,
    isMessageImageSticker,
    matchesGalleryMode,
    shouldUseMessageImageThumbnail,
} from '../utils/imageVisualKind'
import { createGalleryViewerHistoryContext } from '../../utils/imageViewerHistory'
import { getNextMessagePage } from '../utils/messageOrder'
import { extractNtPicParams, toQqImageOriginalUrl, toQqImageThumbnailUrl } from '../utils/qqImageUrl'
import { createRendererLifecycleScope } from '../utils/rendererLifecycleScope'
import '../utils/themes'

// 限制单轮连续自动补页上限，避免在几乎只有另一类媒体的大群里无限扫库
const MAX_AUTO_FILL_PAGES = 10
const IMAGE_LOAD_FAILED_PLACEHOLDER =
    'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect fill="%23ddd" width="100" height="100"/><text x="50%" y="50%" dominant-baseline="middle" text-anchor="middle" fill="%23999" font-size="12">加载失败</text></svg>'

export default {
    name: 'ImageGalleryView',
    data() {
        return {
            roomId: 0,
            roomName: '',
            images: [],
            activeMode: 'all',
            useChatImageThumbnail: true,
            loading: false,
            noMore: false,
            nextPage: 0,
            loadGeneration: 0,
            autoFillPages: 0,
            needsManualLoadMore: false,
            endTime: null, // 用于从指定月份开始加载
            selectedMonth: null,
            pickerOptions: {
                disabledDate(date) {
                    return date > new Date()
                },
            },
        }
    },
    computed: {
        filteredImages() {
            return this.images.filter((img) => matchesGalleryMode(img.isSticker, this.activeMode))
        },
        groupedImages() {
            const groups = {}
            for (const img of this.filteredImages) {
                const monthKey = img.monthKey
                if (!groups[monthKey]) {
                    groups[monthKey] = {
                        month: monthKey,
                        label: img.monthLabel,
                        images: [],
                    }
                }
                groups[monthKey].images.push(img)
            }
            // 按月份倒序排列
            return Object.values(groups).sort((a, b) => b.month.localeCompare(a.month))
        },
        emptyStateText() {
            if (this.activeMode === 'stickers') return '暂无聊天表情'
            return '暂无聊天图片'
        },
        noMoreText() {
            if (this.activeMode === 'stickers') return '没有更多表情了'
            if (this.activeMode === 'photos') return '没有更多图片了'
            return '没有更多内容了'
        },
    },
    async created() {
        this.lifecycleScope = createRendererLifecycleScope()
        this.lifecycleScope.onIpc('setUseChatImageThumbnail', (_, enabled) => {
            this.useChatImageThumbnail = enabled
        })
        this.roomId = Number(this.$route.params.roomId)
        this.roomName = decodeURIComponent(this.$route.params.roomName || '聊天')
        document.title = `${this.roomName} 的聊天图片`
        try {
            const settings = await ipc.getSettings()
            this.useChatImageThumbnail = settings.useChatImageThumbnail !== false
        } catch (e) {
            console.error('获取图片缩略图设置失败:', e)
        }
        await this.loadImages()
    },
    beforeDestroy() {
        this.loadGeneration++
        this.lifecycleScope?.dispose()
    },
    methods: {
        async loadImages(isAutoFill = false) {
            if (this.loading || this.noMore) return
            if (!isAutoFill) {
                this.autoFillPages = 0
                this.needsManualLoadMore = false
            }
            const generation = this.loadGeneration
            this.loading = true
            try {
                const messages = await ipc.fetchImageMessages(this.roomId, this.nextPage, this.endTime)
                if (generation !== this.loadGeneration) return
                if (messages.length === 0) {
                    this.noMore = true
                } else {
                    const newImages = this.extractImages(messages)
                    this.images.push(...newImages)
                    this.nextPage = getNextMessagePage(
                        this.nextPage,
                        messages.length,
                        messages[messages.length - 1],
                        this.roomId,
                    )
                    // 如果当前筛选结果不够填满屏幕，在上限内继续补页
                    this.$nextTick(() => {
                        if (generation !== this.loadGeneration) return
                        const content = this.$refs.galleryContent
                        if (content && content.scrollHeight <= content.clientHeight && !this.noMore) {
                            if (this.autoFillPages < MAX_AUTO_FILL_PAGES) {
                                this.autoFillPages++
                                this.loadImages(true)
                            } else {
                                this.needsManualLoadMore = true
                            }
                        }
                    })
                }
            } catch (e) {
                console.error('Failed to load images:', e)
            } finally {
                if (generation === this.loadGeneration) this.loading = false
            }
        },
        extractImages(messages) {
            const images = []
            for (const msg of messages) {
                if (!msg.files || !Array.isArray(msg.files)) continue
                const msgDate = new Date(msg.time)
                const monthKey = `${msgDate.getFullYear()}-${String(msgDate.getMonth() + 1).padStart(2, '0')}`
                const monthLabel = `${msgDate.getFullYear()}年${msgDate.getMonth() + 1}月`
                let imgIndex = 0
                for (const file of msg.files) {
                    if (isMessageImageFile(file)) {
                        images.push({
                            id: `${typeof msg._id}:${msg._id}-${imgIndex}`,
                            url: file.url,
                            type: file.type,
                            file,
                            isSticker: isMessageImageSticker(file),
                            flash: msg.flash || false,
                            time: msg.time,
                            monthKey,
                            monthLabel,
                            message: msg,
                            imgIndex,
                            ntRetried: false,
                            thumbnailFallback: false,
                            loadFailed: false,
                        })
                        imgIndex++
                    }
                }
            }
            return images
        },
        handleModeChange() {
            this.autoFillPages = 0
            this.needsManualLoadMore = false
            const content = this.$refs.galleryContent
            if (content) content.scrollTop = 0
            this.$nextTick(() => {
                const container = this.$refs.galleryContent
                if (!this.loading && !this.noMore && container && container.scrollHeight <= container.clientHeight) {
                    this.loadImages(false)
                }
            })
        },
        loadMoreManually() {
            this.loadImages(false)
        },
        handleScroll(e) {
            const { scrollTop, scrollHeight, clientHeight } = e.target
            // 距离底部 200px 时加载更多
            if (scrollHeight - scrollTop - clientHeight < 200) {
                this.loadImages()
            }
        },
        async jumpToMonth(date) {
            if (!date) return
            const targetYear = date.getFullYear()
            const targetMonth = date.getMonth() + 1

            // 计算该月份最后一天的时间戳（下个月第一天的 00:00:00 减 1 毫秒）
            const endOfMonth = new Date(targetYear, targetMonth, 1, 0, 0, 0, 0).getTime() - 1

            // 重置状态，从指定月份开始加载
            this.loadGeneration++
            this.images = []
            this.nextPage = 0
            this.loading = false
            this.noMore = false
            this.autoFillPages = 0
            this.needsManualLoadMore = false
            this.endTime = endOfMonth

            await this.loadImages()
        },
        scrollToMonth(monthKey) {
            const ref = this.$refs['month-' + monthKey]
            if (ref && ref[0]) {
                ref[0].scrollIntoView({ behavior: 'smooth', block: 'start' })
            }
        },
        openImage(img) {
            // 即使在「全部」视图下，打开大图查看器时也只翻阅同类型（图片/表情）
            const { targetUrl, urlList } = buildGalleryViewerImageList(this.filteredImages, img)
            const historyContext = createGalleryViewerHistoryContext(this.roomId, {
                isSticker: img.isSticker,
                nextPage: this.nextPage,
                endTime: this.endTime,
                noMore: this.noMore,
            })
            // 调用 openImage IPC
            ipcRenderer.send('openImage', targetUrl, false, urlList, historyContext)
        },
        getDisplayImageUrl(img) {
            if (img.loadFailed) return IMAGE_LOAD_FAILED_PLACEHOLDER
            if (
                this.useChatImageThumbnail &&
                !img.thumbnailFallback &&
                shouldUseMessageImageThumbnail({ ...img.file, url: img.url }, true)
            ) {
                return toQqImageThumbnailUrl(img.url)
            }
            return toQqImageOriginalUrl(img.url)
        },
        async handleImageError(img) {
            if (!img || img.loadFailed) return

            const currentUrl = img.url
            const ntParams = extractNtPicParams(currentUrl)
            if (!img.ntRetried && ntParams) {
                img.ntRetried = true
                try {
                    const newUrl = await ipc.getNTPicURLbyFileid(ntParams.fileId, ntParams.appid)
                    if (newUrl && newUrl !== currentUrl) {
                        img.url = newUrl
                        img.thumbnailFallback = false
                        return
                    }
                } catch (e) {
                    console.error('图片墙刷新图片链接失败:', e)
                }
            }

            if (
                this.useChatImageThumbnail &&
                !img.thumbnailFallback &&
                shouldUseMessageImageThumbnail({ ...img.file, url: currentUrl }, true) &&
                toQqImageOriginalUrl(currentUrl) !== toQqImageThumbnailUrl(currentUrl)
            ) {
                img.thumbnailFallback = true
                return
            }

            img.loadFailed = true
        },
        showContextMenu(event, img) {
            ipcRenderer.send('popupImageGalleryMenu', {
                x: event.screenX,
                y: event.screenY,
                roomId: this.roomId,
                messageId: img.message._id,
                imageUrl: toQqImageOriginalUrl(img.url),
            })
        },
    },
}
</script>

<style lang="scss" scoped>
.image-gallery {
    display: flex;
    flex-direction: column;
    height: 100vh;
    overflow: hidden;
    background: var(--chat-content-bg-color, #f5f5f5);
    color: var(--chat-color, #333);
}

.gallery-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 16px;
    background: var(--chat-header-bg-color, #fff);
    border-bottom: 1px solid var(--chat-border-color, #e0e0e0);
    -webkit-app-region: drag;

    .gallery-title {
        font-size: 16px;
        font-weight: 500;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    .gallery-controls {
        display: flex;
        align-items: center;
        gap: 10px;
        flex-shrink: 0;
        -webkit-app-region: no-drag;
    }

    .month-selector {
        width: 140px;
    }
}

.gallery-content {
    flex: 1;
    overflow-y: auto;
    padding: 16px;
}

.month-group {
    margin-bottom: 24px;
}

.month-divider {
    display: flex;
    align-items: center;
    margin-bottom: 12px;

    &::before,
    &::after {
        content: '';
        flex: 1;
        height: 1px;
        background: var(--chat-border-color, #e0e0e0);
    }

    .month-label {
        padding: 0 12px;
        font-size: 13px;
        color: var(--chat-header-color-info, #999);
    }
}

.image-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
    gap: 8px;

    &.sticker-grid {
        grid-template-columns: repeat(auto-fill, minmax(96px, 1fr));
    }
}

.image-item {
    position: relative;
    aspect-ratio: 1;
    border-radius: 8px;
    overflow: hidden;
    cursor: pointer;
    background: var(--chat-bg-color-input, #eee);
    transition:
        transform 0.2s,
        box-shadow 0.2s;

    &:hover {
        transform: scale(1.02);
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
    }

    img {
        width: 100%;
        height: 100%;
        object-fit: cover;

        &.flash-image {
            filter: blur(20px);
        }
    }

    &.is-sticker img {
        object-fit: contain;
        padding: 6px;
        box-sizing: border-box;
    }

    .flash-indicator {
        position: absolute;
        top: 50%;
        left: 50%;
        transform: translate(-50%, -50%);
        font-size: 24px;
        color: #fff;
        text-shadow: 0 2px 4px rgba(0, 0, 0, 0.5);
    }
}

.loading-indicator,
.load-more-container,
.no-more,
.empty-state {
    text-align: center;
    padding: 20px;
    color: var(--chat-header-color-info, #999);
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

    .empty-load-more {
        margin-top: 8px;
    }
}
</style>

<style lang="scss">
@import '../components/vac-mod/styles/index.scss';
</style>
