const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

const source = fs.readFileSync(path.join(__dirname, 'wallpaper.ts'), 'utf8')
const js = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText

// Run the actual IPC handler against a private clock, in-memory files and a fake Bing response.
function fixture() {
    const config = { uiStyle: 'glass', theme: 'auto', wallpaper: { source: 'builtin' } }
    const files = new Map()
    const events = []
    const photos = ['A', 'A', 'B', 'C']
    const calls = []
    let handle, tick
    let now = new Date(2026, 11, 30, 12).getTime()
    class Clock extends Date {
        constructor() {
            super(now)
        }
        static now() {
            return now
        }
    }
    const http = {
        isCancel: () => false,
        async get(url) {
            calls.push(url)
            if (url.includes('HPImageArchive')) {
                return { data: { images: photos.map((title) => ({ title, urlbase: '/th?id=OHR.' + title })) } }
            }
            return { data: Buffer.from('jpeg') }
        },
    }
    const modules = {
        electron: {
            app: { getPath: () => 'mock', once() {} },
            BrowserWindow: { fromWebContents: () => ({}) },
            dialog: { showOpenDialog: async () => ({ filePaths: ['local.jpg'] }) },
            ipcMain: { handle: (_, fn) => (handle = fn) },
            nativeImage: {
                createFromBuffer: (bytes) => ({
                    isEmpty: () => !bytes.length,
                    getSize: () => ({ width: 1920, height: 1080 }),
                    toJPEG: () => bytes,
                }),
            },
        },
        'fs/promises': {
            mkdir: async () => {},
            stat: async () => ({ size: 12 }),
            readFile: async () => Buffer.from('custom'),
            writeFile: async (file, bytes) => files.set(file, bytes),
            unlink: async (file) => files.delete(file),
        },
        axios: http,
        '../utils/configManager': { getConfig: () => config, saveConfigFile() {} },
        '../utils/themes': { sendThemeToWindows: (_, value) => events.push(value) },
    }
    const api = {}
    new Function('exports', 'require', 'Date', 'setInterval', js)(
        api,
        (id) => modules[id] || require(id),
        Clock,
        (fn) => {
            tick = fn
            return { unref() {} }
        },
    )
    api.registerWallpaper()
    return {
        config,
        files,
        calls,
        events,
        photos,
        http,
        run: (action) => handle({}, action),
        async advance(hours) {
            now += hours * 3600000
            tick()
            await new Promise((resolve) => setImmediate(resolve))
        },
    }
}

test('manual rotation deduplicates pictures and preserves pause across days', async () => {
    const f = fixture()
    await f.run('get')
    assert.equal(f.calls.length, 0)
    assert.equal((await f.run('bing')).title, 'A')
    await f.run('pause')
    const manual = await f.run('next')
    assert.equal(manual.title, 'B')
    assert.equal(manual.paused, true)
    f.photos.unshift('D')
    await f.advance(24)
    assert.equal(f.config.wallpaper, manual)
    assert.equal(f.calls.length, 4)
    assert.equal((await f.run('resume')).title, 'D')
    assert.equal(f.files.size, 1)
    await f.run('reset')
    assert.equal(f.files.size, 0)
})

test('daily update keeps the manual selection until a new image arrives and skips CLASSIC', async () => {
    const f = fixture()
    await f.run('bing')
    const choice = await f.run('next')
    await f.advance(1)
    assert.equal(f.calls.length, 4)
    await f.advance(24)
    assert.equal(f.config.wallpaper, choice)
    f.photos.unshift('D')
    f.config.uiStyle = 'classic'
    await f.advance(1)
    assert.equal(f.calls.length, 5)
    f.config.uiStyle = 'glass'
    await f.advance(1)
    assert.equal(f.config.wallpaper.title, 'D')
    assert.equal(f.events.length, 3)
})

test('an interrupted download cannot overwrite a custom file, and failure keeps the last image', async () => {
    const f = fixture()
    await f.run('bing')
    let finish
    const get = f.http.get
    f.http.get = (url) =>
        url.includes('HPImageArchive')
            ? get(url)
            : new Promise((resolve) => {
                  finish = resolve
              })
    const downloading = f.run('next')
    await new Promise((resolve) => setImmediate(resolve))
    const local = await f.run('custom')
    finish({ data: Buffer.from('valid but stale') })
    await assert.rejects(downloading, { name: 'AbortError' })
    assert.equal(f.config.wallpaper, local)
    f.http.get = async () => {
        throw new Error('offline')
    }
    await assert.rejects(f.run('bing'), /offline/)
    await f.advance(24)
    assert.equal(f.config.wallpaper, local)
    assert.equal(f.files.size, 1)
    assert.equal(f.events.length, 2)
})

test('all built-in wallpapers work offline, reset to coast, and stop Bing updates', async () => {
    const f = fixture()
    for (const builtin of ['coast', 'summit', 'forest', 'lake']) {
        const selected = await f.run(builtin)
        assert.deepEqual(selected, { source: 'builtin', builtin })
        assert.equal(await f.run('get'), selected)
        assert.equal(f.events.at(-1), selected)
    }
    assert.deepEqual(await f.run('reset'), { source: 'builtin', builtin: 'coast' })
    assert.equal(f.calls.length, 0)
    await f.run('bing')
    await f.run('forest')
    const calls = f.calls.length
    await f.advance(24)
    assert.equal(f.calls.length, calls)
    assert.equal(f.config.wallpaper.builtin, 'forest')
    assert.equal(f.files.size, 0)
})
