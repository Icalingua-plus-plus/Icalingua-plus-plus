<template>
    <div id="app" :class="$route.meta.appClass">
        <router-view :class="$route.meta.viewClass" />
    </div>
</template>

<script>
import fs from 'fs'
import path from 'path'
import ipc from './utils/ipc'
import * as themes from './utils/themes'
import { watchWallpaper } from './utils/wallpaper'
import { createRendererLifecycleScope } from './utils/rendererLifecycleScope'

function dynamicLoadCss(url) {
    const head = document.getElementsByTagName('head')[0]
    const link = document.createElement('link')
    link.type = 'text/css'
    link.rel = 'stylesheet'
    link.href = url
    head.appendChild(link)
}

function dynamicLoadJs(url) {
    const head = document.getElementsByTagName('head')[0]
    const script = document.createElement('script')
    script.type = 'text/javascript'
    script.src = url
    head.appendChild(script)
}

export default {
    name: 'app',
    async created() {
        this.lifecycleScope = createRendererLifecycleScope()
        const isLogin = this.$route.path === '/login'
        if (isLogin) themes.applyLightTheme()

        const STORE_PATH = await ipc.getStorePath()
        if (!isLogin) {
            this.lifecycleScope.addCleanup(watchWallpaper(STORE_PATH))
            themes.$$DON_CALL$$fetchThemes(STORE_PATH)
        }
        if (fs.existsSync(path.join(STORE_PATH, 'style.css'))) {
            console.log('custom CSS applied')
            dynamicLoadCss('file://' + path.join(STORE_PATH, 'style.css'))
        }
        if (fs.existsSync(path.join(STORE_PATH, 'addon.js'))) {
            console.log('custom js applied')
            dynamicLoadJs('file://' + path.join(STORE_PATH, 'addon.js'))
        }
    },
    beforeDestroy() {
        this.lifecycleScope.dispose()
    },
}
</script>

<style>
@import url('./assets/stylesheet.css');
@import url('./assets/scrollbar.css');
@import url('./assets/element-theme.css');

@font-face {
    font-family: 'msyh';
    src: url('./assets/msyh.ttf');
}

@font-face {
    font-family: 'twemoji';
    src: url('./assets/Twemoji.ttf');
}

html,
body {
    /*height: 100%;*/
    width: 100%;
    margin: 0;
    color: #303133;
}

* {
    font-family: font, 'CircularSpotifyTxT Book Web', msyh, twemoji, 'PingFang SC', sans-serif;
}

:focus {
    outline: none;
}

div#app {
    -webkit-user-select: none;
}
</style>

<style lang="scss" src="./assets/chat-glass.scss"></style>
