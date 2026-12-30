const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const assert = require('node:assert/strict')
const compiler = require('vue-template-compiler')
const ts = require('typescript')
const { glassEnabled, whileGlassActive } = require('../../../../utils/chatSurface')
const { glassLightPosition, glassLightOverlaps } = require('../../../../utils/glassLens')
const { observeGlassFooter } = require('../../../../utils/observeGlassFooter')

// Run the real Vue options without mounting Electron, media components or IPC.
function roomOptions() {
    const source = compiler.parseComponent(fs.readFileSync(path.join(__dirname, 'Room.vue'), 'utf8')).script.content
    const js = ts.transpileModule(source, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    }).outputText
    const exports = {}
    const dependencies = (id) => {
        if (id.endsWith('/chatSurface')) return { glassEnabled }
        if (id === 'path') return path
        if (id.endsWith('/getStaticPath')) return () => ''
        return {}
    }
    new Function('exports', 'require', js)(exports, dependencies)
    return exports.default
}

const { watch, methods } = roomOptions()

function roomState() {
    const actions = []
    return {
        actions,
        roomId: 12,
        $route: { name: 'chat-page' },
        messageListSnapshot: { roomId: 11, length: 2, firstId: 1, lastId: 2 },
        visibleViewport: { head: 8, tail: 10 },
        infiniteState: { head: null },
        optimizeMethod: 'infinite-loading',
        $refs: { scrollContainer: {} },
        queueScrollToBottom: () => actions.push('bottom'),
        lifecycleScope: { timeout() {}, cancelTimeout: (id) => actions.push(id) },
    }
}

test('forwarded history starts at the first message before setResId and keeps the reading position', () => {
    const state = roomState()
    state.$route.name = 'history-page'
    state.roomId = 0
    state.optimizeMethod = 'none'
    state.messageListSnapshot = { roomId: 0, length: 0 }
    const scroll = state.$refs.scrollContainer
    scroll.scrollTop = 500
    const messages = Array.from({ length: 120 }, (_, _id) => ({ _id }))
    watch.messages.call(state, messages)
    assert.deepEqual(state.visibleViewport, { head: 0, tail: 120 })
    assert.equal(scroll.scrollTop, 0)
    scroll.scrollTop = 320
    watch.messages.call(state, messages.slice())
    assert.equal(scroll.scrollTop, 320)
    assert.deepEqual(state.actions, [])
})

test('a same-length room replacement resets the visible slice and follows the latest message', () => {
    const state = roomState()
    watch.messages.call(state, [{ _id: 3 }, { _id: 4 }])
    assert.deepEqual(state.visibleViewport, { head: 0, tail: 2 })
    assert.deepEqual(state.actions, ['bottom'])
})

test('a single incoming message in a newly opened room is initial history, not an unread append', () => {
    const state = roomState()
    state.messageListSnapshot.length = 0
    watch.messages.call(state, [{ _id: 1, senderId: 99 }])
    assert.deepEqual(state.actions, ['bottom'])
})

test('opening a page around an older message does not jump to the end', () => {
    const state = roomState()
    state.canLoadAfter = true
    watch.messages.call(state, [{ _id: 1, senderId: 99 }])
    assert.deepEqual(state.actions, [])
})

test('changing rooms cancels old scroll work and resets direction', async () => {
    const state = {
        ...roomState(),
        lastScrollPosition: { top: 125 },
        onScrolling: 43,
        cancelQueuedScrollToBottom() {
            this.actions.push('cancel')
        },
        clearAudioSessions() {},
        closeForwardPanel() {},
        updateGroupMembers() {},
    }
    await watch.room.call(state, { roomId: 12 }, { roomId: 11 })
    assert.deepEqual(state.actions, ['cancel', 43])
    assert.equal(state.lastScrollPosition.top, 0)
    assert.equal(state.onScrolling, null)
})

test('a taller composer follows the bottom without displacing a history reader', (t) => {
    const original = globalThis.ResizeObserver
    let resize,
        cleanup,
        disconnected = false
    globalThis.ResizeObserver = class {
        constructor(callback) {
            resize = callback
        }
        observe() {}
        disconnect() {
            disconnected = true
        }
    }
    t.after(() => {
        if (original) globalThis.ResizeObserver = original
        else delete globalThis.ResizeObserver
    })
    let overlap = 0
    const footer = { offsetHeight: 76 }
    const room = {
        clientHeight: 500,
        style: {
            removeProperty(name) {
                assert.equal(name, '--glass-footer-height')
                overlap = 0
            },
            setProperty(name, value) {
                assert.equal(name, '--glass-footer-height')
                overlap = parseFloat(value)
            },
        },
    }
    let top = 576
    const scroll = {
        get clientHeight() {
            return room.clientHeight - footer.offsetHeight + overlap
        },
        get scrollHeight() {
            return 1000 + overlap
        },
        get scrollTop() {
            return top
        },
        set scrollTop(y) {
            top = Math.min(y, this.scrollHeight - this.clientHeight)
        },
    }
    cleanup = observeGlassFooter(room, scroll, footer)
    footer.offsetHeight = 199
    resize()
    assert.equal(top, 699)
    top = 150
    footer.offsetHeight = 76
    resize()
    assert.equal(top, 150)
    cleanup()
    assert.equal(disconnected, true)
    assert.equal(overlap, 0)
})

test('glow follows both coordinates of the host at fractional zoom', () => {
    for (const zoom of [1, 1.25, 1.5625, 1.75]) {
        const rect = { left: 319.5, top: 420.25, width: 640 * zoom, height: 52 * zoom }
        const point = glassLightPosition(rect, rect.left + 0.68 * rect.width, rect.top + 0.75 * rect.height)
        assert.ok(Math.abs(point.x - 68) < 0.001)
        assert.ok(Math.abs(point.y - 75) < 0.001)
    }
    assert.equal(glassLightPosition({ left: 0, top: 0, width: 0, height: 0 }, 0, 0), null)
})

test('switching glass on and off releases each effect exactly once', async () => {
    const { nextTick } = require('vue')
    const actions = []
    const stop = whileGlassActive(() => {
        actions.push('attach')
        return () => actions.push('dispose')
    })
    for (const enabled of [true, false, true, false]) {
        glassEnabled.value = enabled
        await nextTick()
    }
    stop()
    assert.deepEqual(actions, ['attach', 'dispose', 'attach', 'dispose'])
})

test('nearby glass cards share the glow across a gap at different zoom levels', () => {
    for (const zoom of [1, 1.25, 1.5625]) {
        const lit = (x, y) => {
            const rect = { left: 0, top: 0, width: 200 * zoom, height: 60 * zoom }
            return glassLightOverlaps(glassLightPosition(rect, x * zoom, y * zoom), 200, 60)
        }
        assert.ok(lit(208, 30) && lit(-8, 30))
        assert.ok(lit(100, -12) && lit(100, 72))
        assert.ok(lit(-10, -10))
        assert.ok(!lit(280, 30) && !lit(100, 108) && !lit(-70, -40))
    }
})

test('glass jumps center and mark only the latest target, including repeated jumps', (t) => {
    glassEnabled.value = true
    t.after(() => {
        glassEnabled.value = false
    })
    const pending = new Set()
    const state = {
        lifecycleScope: {
            timeout(fn, delay) {
                assert.equal(delay, 3000)
                pending.add(fn)
                return fn
            },
            cancelTimeout: (fn) => pending.delete(fn),
        },
    }
    const marked = new Set()
    const target = () => {
        const el = {
            classList: { add: () => marked.add(el), remove: () => marked.delete(el) },
            scrollIntoView: (options) => assert.equal(options.block, 'center'),
        }
        return el
    }
    const first = target()
    const second = target()
    for (const el of [first, second, second]) {
        methods.showJumpTarget.call(state, el)
        assert.equal(pending.size, 1)
        assert.deepEqual([...marked], [el])
    }
    pending.forEach((fn) => fn())
    assert.equal(marked.size, 0)
})

test('classic jumps keep the original row highlight and scroll position', () => {
    const row = {
        style: {},
        scrollIntoView() {
            this.scrolled = true
        },
    }
    const state = {
        lifecycleScope: {
            timeout(fn, delay) {
                assert.equal(row.style.background, 'var(--chat-message-bg-color-reply)')
                assert.equal(delay, 3000)
                fn()
            },
        },
    }
    methods.showJumpTarget.call(state, { parentElement: row })
    assert.equal(row.scrolled, true)
    assert.equal(row.style.background, '')
})
