<template>
    <section class="wallpaper" aria-label="聊天壁纸">
        <div class="wallpaper-info">
            <div v-if="wallpaper.source !== 'builtin'" class="preview" aria-hidden="true"></div>
            <div class="caption">
                <strong>壁纸 · {{ isBing ? 'Bing' : wallpaper.source === 'custom' ? '本地图片' : '内置图片' }}</strong>
                <span :title="wallpaper.title">{{ wallpaper.title || builtinWallpapers.coast }}</span>
                <span v-if="wallpaper.credit" :title="wallpaper.credit">{{ wallpaper.credit }}</span>
            </div>
            <div v-if="isBing" class="daily">
                <span>{{ wallpaper.paused ? '已暂停' : '每日更新' }}</span>
                <el-switch
                    aria-label="每日更新 Bing 壁纸"
                    :value="!wallpaper.paused"
                    :disabled="!!busy"
                    @change="change($event ? 'resume' : 'pause')"
                />
            </div>
        </div>
        <div class="presets" role="group" aria-label="内置壁纸">
            <button
                v-for="(name, id) in builtinWallpapers"
                :key="id"
                type="button"
                :aria-pressed="activePreset === id ? 'true' : 'false'"
                :disabled="!!busy"
                @click="change(id)"
            >
                <span class="thumbnail" :style="{ backgroundImage: 'var(--wallpaper-' + id + ')' }">
                    <i v-if="activePreset === id" class="el-icon-check" aria-hidden="true"></i>
                </span>
                {{ name }}
            </button>
        </div>
        <div class="actions">
            <el-button
                size="small"
                icon="el-icon-picture-outline"
                :disabled="!!busy"
                :loading="busy === 'custom'"
                title="选择不超过 24 MB 的 JPG 或 PNG 图片"
                @click="change('custom')"
                >选择图片</el-button
            >
            <el-button
                v-if="!isBing"
                size="small"
                icon="el-icon-date"
                :disabled="!!busy"
                :loading="busy === 'bing'"
                @click="change('bing')"
                >启用 Bing 每日壁纸</el-button
            >
            <el-button
                v-else
                size="small"
                icon="el-icon-refresh"
                :disabled="!!busy"
                :loading="busy === 'next'"
                title="轮换 Bing 近期壁纸，保留每日更新开关状态"
                @click="change('next')"
                >换一张</el-button
            >
            <el-button
                v-if="activePreset !== 'coast'"
                size="small"
                type="text"
                :disabled="!!busy"
                @click="change('reset')"
                >恢复默认</el-button
            >
        </div>
    </section>
</template>

<script>
import { builtinWallpapers, wallpaper } from '../utils/wallpaper'
import ipc from '../utils/ipc'

export default {
    name: 'WallpaperSettings',
    setup() {
        return { builtinWallpapers, wallpaper }
    },
    data() {
        return { busy: '' }
    },
    computed: {
        activePreset() {
            return this.wallpaper.source === 'builtin' ? this.wallpaper.builtin || 'coast' : null
        },
        isBing() {
            return this.wallpaper.source === 'bing'
        },
    },
    methods: {
        async change(action) {
            if (this.busy || action === this.activePreset) return
            this.busy = action
            try {
                await ipc.wallpaper(action)
            } catch (error) {
                const reason = error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
                this.$message.error('壁纸更新失败：' + reason)
            } finally {
                this.busy = ''
            }
        },
    },
}
</script>

<style scoped>
.wallpaper {
    border-top: 1px solid var(--settings-border);
    padding: 14px 0;
}
.wallpaper-info,
.actions,
.daily {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
}
.preview {
    width: 96px;
    aspect-ratio: 16 / 9;
    border-radius: 9px;
    background: var(--glass-wallpaper-image) center / cover;
    box-shadow: inset 0 0 0 1px var(--glass-line);
}
.caption {
    flex: 1 1 120px;
    min-width: 0;
    font-size: 12px;
}
.caption span {
    display: block;
    margin-top: 3px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--settings-muted);
    font-size: 11px;
}
.daily {
    font-size: 12px;
}
.presets {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 10px;
    margin-top: 12px;
}
.presets button {
    padding: 0;
    border: 0;
    background: none;
    color: var(--settings-muted);
    cursor: pointer;
    font-size: 12px;
}
.thumbnail {
    display: block;
    aspect-ratio: 16 / 9;
    position: relative;
    border-radius: 9px;
    margin-bottom: 6px;
    background: center / cover;
    box-shadow: inset 0 0 0 1px var(--glass-line);
}
.presets button:hover .thumbnail,
.presets button:focus-visible .thumbnail,
.presets button[aria-pressed='true'] .thumbnail {
    outline: 2px solid var(--settings-accent);
    outline-offset: 2px;
}
.presets button[aria-pressed='true'] {
    color: var(--settings-accent);
    font-weight: 600;
}
.thumbnail i {
    position: absolute;
    bottom: 5px;
    right: 5px;
    padding: 3px;
    border-radius: 50%;
    background: var(--popup-action);
    color: white;
    font-weight: bold;
}
@media (max-width: 680px) {
    .presets {
        grid-template-columns: repeat(2, minmax(0, 1fr));
    }
}
.actions {
    margin-top: 12px;
}
.actions .el-button {
    margin: 0;
}
</style>
