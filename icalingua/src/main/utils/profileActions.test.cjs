const assert = require('node:assert/strict')
const test = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const vm = require('node:vm')

const root = path.resolve(__dirname, '../../../..')
const methods = [
    'getUserProfile',
    'getSelfProfile',
    'setSelfNickname',
    'setSelfSignature',
    'setSelfAvatar',
    'setGroupCard',
    'setGroupAdmin',
    'setGroupSpecialTitle',
    'setGroupName',
    'setGroupEssence',
    'getGroupEssenceMessages',
    'getGroupHonorInfo',
]
const files = {
    local: 'icalingua/src/main/adapters/oicqAdapter.ts',
    bridge: 'icalingua-bridge-oicq/adapters/oicqAdapter.ts',
    remote: 'icalingua/src/main/adapters/socketIoAdapter.ts',
}
const sources = new Map()
function source(file) {
    if (!sources.has(file))
        sources.set(
            file,
            ts.createSourceFile(file, fs.readFileSync(path.join(root, file), 'utf8'), ts.ScriptTarget.Latest, true),
        )
    return sources.get(file)
}
function adapterProperties(file) {
    let object
    const visit = (node) => {
        if (ts.isVariableDeclaration(node) && node.name.getText(source(file)) === 'adapter') object = node.initializer
        ts.forEachChild(node, visit)
    }
    visit(source(file))
    return new Map(object.properties.filter((p) => p.name).map((p) => [p.name.getText(source(file)), p]))
}
// Execute the real adapter methods with protocol/transport stubs, without booting Electron.
function loadMethods(file, globals, names = methods) {
    const properties = adapterProperties(file)
    const code = 'module.exports = {' + names.map((name) => properties.get(name).getText(source(file))).join(',') + '}'
    const context = { module: { exports: {} }, Error, Buffer, URL, fs, path, ...globals }
    vm.runInNewContext(
        ts.transpileModule(code, {
            compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
        }).outputText,
        context,
    )
    context.adapter = { ...context.module.exports, sendOnlineData: globals.sendOnlineData || (() => {}) }
    return context.module.exports
}

const bridgeArity = {
    getUserProfile: 1,
    getSelfProfile: 0,
    setSelfNickname: 1,
    setSelfSignature: 1,
    setSelfAvatar: 1,
    setGroupCard: 3,
    setGroupAdmin: 3,
    setGroupSpecialTitle: 4,
    setGroupName: 2,
    setGroupEssence: 5,
    getGroupEssenceMessages: 3,
    getGroupHonorInfo: 2,
}
function invoke(file, adapter, name, ...args) {
    if (file !== files.bridge) return adapter[name](...args)
    while (args.length < bridgeArity[name]) args.push(undefined)
    return new Promise((resolve, reject) => {
        Promise.resolve(adapter[name](...args, resolve)).catch(reject)
    })
}

test('new interfaces are required and Bridge interfaces accept resolve', () => {
    const declaration = source('packages/types/Adapter.d.ts').statements.find(
        (n) => ts.isInterfaceDeclaration(n) && n.name.text === 'Adapter',
    )
    assert.deepEqual(
        declaration.members.filter(
            (n) => ts.isMethodSignature(n) && methods.includes(n.name.getText()) && n.questionToken,
        ),
        [],
    )
    for (const file of Object.values(files))
        for (const method of methods) assert.ok(adapterProperties(file).has(method), file + ': ' + method)
    for (const file of [
        files.bridge,
        'icalingua-bridge-oicq/adapters/milkyAdapter.ts',
        'icalingua-bridge-oicq/adapters/onebotAdapter.ts',
    ]) {
        for (const name of methods)
            assert.equal(
                adapterProperties(file).get(name).parameters.at(-1).name.getText(),
                'resolve',
                file + ': ' + name,
            )
        for (const name of ['setGroupKick', 'setGroupLeave', 'setGroupBan', 'setGroupNick']) {
            assert.equal(
                adapterProperties(file)
                    .get(name)
                    .parameters.some((p) => p.name.getText() === 'resolve'),
                false,
                file + ': ' + name,
            )
        }
    }
})

test('untouched local group operations preserve baseline behavior', async () => {
    const requests = [],
        notifications = []
    const bot = {
        async setGroupLeave(...args) {
            requests.push(['leave', ...args])
        },
        async setGroupBan(...args) {
            requests.push(['ban', ...args])
        },
    }
    const adapter = loadMethods(
        files.local,
        {
            bot,
            ui: {
                getSelectedRoomId: () => 12345,
                setShutUp: (value) => notifications.push(value),
            },
        },
        ['setGroupLeave', 'setGroupBan'],
    )
    adapter.setGroupLeave(12345)
    assert.deepEqual(requests[0], ['leave', 12345])
    assert.deepEqual(notifications, [true])
    adapter.setGroupBan(12345, 54321)
    assert.deepEqual(requests.at(-1), ['ban', 12345, 54321, undefined])
})

test('both oicq adapters preserve protocol results, nickname updates and avatar inputs', async () => {
    for (const file of [files.local, files.bridge]) {
        const calls = []
        let changed = 0
        const bot = {
            uin: 12345,
            nickname: 'old',
            async getUserProfile(uin) {
                return { retcode: 0, data: { user_id: uin, nickname: 'new', signature: 'sign' } }
            },
            async setNickname(name) {
                calls.push(['nickname', name])
                return { retcode: 0 }
            },
            async setSignature() {
                return { retcode: 102, error: { message: 'denied' } }
            },
            async setPortrait(bytes) {
                calls.push(['avatar', bytes])
                return { retcode: 0 }
            },
            async setGroupEssence(...args) {
                calls.push(['essence', ...args])
                return { retcode: 0 }
            },
        }
        const adapter = loadMethods(file, {
            bot,
            sendOnlineData: () => {
                changed++
            },
            sendOnlineState: () => {
                changed++
            },
        })
        assert.equal((await invoke(file, adapter, 'getSelfProfile')).profile.uin, 12345)
        assert.equal((await invoke(file, adapter, 'setSelfNickname', ' new ')).ok, true)
        assert.equal(bot.nickname, 'new')
        assert.equal(changed, 1)
        assert.equal((await invoke(file, adapter, 'setSelfSignature', 'sign')).error, 'denied')
        assert.equal((await invoke(file, adapter, 'setSelfNickname', ' ')).ok, false)
        const bytes = Buffer.from('avatar')
        const avatar = 'base64://' + bytes.toString('base64')
        assert.equal((await invoke(file, adapter, 'setSelfAvatar', avatar)).ok, true)
        assert.equal(calls.find((c) => c[0] === 'avatar')[1], avatar)
        assert.equal((await invoke(file, adapter, 'setGroupEssence', 12345, 'id', false, 7, 8)).ok, true)
        assert.deepEqual(calls.at(-1), ['essence', 12345, 'id', false, 7, 8])
        assert.equal((await invoke(file, adapter, 'getGroupEssenceMessages', 12345)).ok, false)
        assert.equal((await invoke(file, adapter, 'getGroupHonorInfo', 12345)).ok, false)
        if (file === files.bridge) {
            let callbackProfile
            await adapter.getUserProfile(12345, (value) => {
                callbackProfile = value
            })
            assert.equal(callbackProfile.nickname, 'new')
        } else {
            assert.equal((await adapter.getUserProfile(12345)).nickname, 'new')
        }
    }
})

test('Socket.IO forwards ACK results and cleans avatar files on success or transport failure', async () => {
    const calls = [],
        uploads = [],
        written = [],
        removed = [],
        directories = []
    let fail = false,
        release,
        tempCount = 0
    const socket = {
        connected: true,
        timeout(ms) {
            assert.equal(ms, 30000)
            return this
        },
        async emitWithAck(event, ...args) {
            calls.push([event, ...args])
            if (!this.connected) throw Error('disconnected')
            if (fail) throw Error('timeout')
            if (event === 'setSelfNickname')
                return await new Promise((resolve) => {
                    release = resolve
                })
            if (event === 'setGroupName') return { ok: false, error: 'denied' }
            return event === 'getUserProfile' ? { nickname: 'profile' } : { ok: true }
        },
    }
    const adapter = loadMethods(files.remote, {
        socket,
        app: { getPath: () => '/tmp' },
        fileURLToPath: require('node:url').fileURLToPath,
        fs: {
            promises: {
                stat: async () => ({ size: 6 }),
                mkdtemp: async (prefix) => prefix + ++tempCount,
                writeFile: async (file, bytes) => {
                    written.push([file, bytes])
                },
                rm: async (file) => {
                    removed.push(file)
                },
                rmdir: async (dir) => {
                    directories.push(dir)
                },
            },
        },
        uploadFileToBridge: async (...args) => {
            uploads.push(args)
            return 'hash'
        },
    })
    let finished = false
    const pending = adapter.setSelfNickname('new').then((res) => {
        finished = true
        return res
    })
    await Promise.resolve()
    assert.equal(finished, false)
    release({ ok: true })
    assert.equal((await pending).ok, true)
    assert.equal((await adapter.getUserProfile(12345)).nickname, 'profile')
    await adapter.setGroupSpecialTitle(12345, 54321, 'title')
    assert.deepEqual(calls.at(-1), ['setGroupSpecialTitle', 12345, 54321, 'title', -1])
    await adapter.getGroupEssenceMessages(12345)
    assert.deepEqual(calls.at(-1), ['getGroupEssenceMessages', 12345, 0, 20])
    await adapter.getGroupHonorInfo(12345)
    assert.deepEqual(calls.at(-1), ['getGroupHonorInfo', 12345, 'all'])
    assert.equal((await adapter.setGroupName(12345, 'name')).error, 'denied')
    await adapter.setSelfAvatar(Buffer.from('avatar'))
    assert.deepEqual(calls.at(-1), ['setSelfAvatar', 'hash'])
    assert.deepEqual(written[0][1], Buffer.from('avatar'))
    assert.equal(removed[0], written[0][0])
    assert.equal(directories.length, 1)
    const localPath = path.join(root, 'avatar.png')
    await adapter.setSelfAvatar(require('node:url').pathToFileURL(localPath).href)
    assert.deepEqual(uploads.at(-1), [localPath, 'avatar'])
    assert.equal(written.length, 1)
    fail = true
    await assert.rejects(adapter.setGroupAdmin(12345, 54321, true), /timeout/)
    fail = false
    socket.connected = false
    await assert.rejects(adapter.getSelfProfile(), /disconnected/)
    await assert.rejects(adapter.setSelfAvatar('base64://' + Buffer.from('avatar').toString('base64')), /disconnected/)
    assert.equal(removed.at(-1), written.at(-1)[0])
    assert.equal(directories.length, 2)
})

test('Bridge backends report upstream failures through resolve exactly once', async () => {
    for (const file of [
        files.bridge,
        'icalingua-bridge-oicq/adapters/milkyAdapter.ts',
        'icalingua-bridge-oicq/adapters/onebotAdapter.ts',
    ]) {
        const adapter = loadMethods(
            file,
            {
                nickname: '',
                bot: {
                    async setSignature() {
                        return { error: { message: 'denied' } }
                    },
                    async setBio() {
                        throw new Error('denied')
                    },
                    async setQqProfile() {
                        throw new Error('denied')
                    },
                },
            },
            ['setSelfSignature'],
        )
        const responses = []
        const returned = await adapter.setSelfSignature('signature', (response) => responses.push(response))
        assert.equal(returned, undefined)
        assert.equal(responses.length, 1)
        assert.equal(responses[0].ok, false)
        assert.equal(responses[0].error, 'denied')
    }
})

test('main IPC exposes all profile/group methods and normalizes cloned avatar bytes', async () => {
    const file = 'icalingua/src/main/ipc/botAndStorage.ts',
        handlers = new Map(),
        calls = []
    const registrations = source(file).statements.filter(
        (n) =>
            ts.isExpressionStatement(n) &&
            ts.isCallExpression(n.expression) &&
            n.expression.expression.getText(source(file)) === 'ipcMain.handle' &&
            ts.isStringLiteral(n.expression.arguments[0]) &&
            methods.includes(n.expression.arguments[0].text),
    )
    const adapter = Object.fromEntries(
        methods.map((method) => [
            method,
            async (...args) => {
                calls.push([method, ...args])
                return { ok: true }
            },
        ]),
    )
    const context = { ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, adapter, Buffer }
    vm.runInNewContext(
        ts.transpileModule(registrations.map((n) => n.getText(source(file))).join('\n'), {
            compilerOptions: { module: ts.ModuleKind.CommonJS },
        }).outputText,
        context,
    )
    assert.deepEqual([...handlers.keys()].sort(), [...methods].sort())
    for (const method of methods) if (method !== 'setSelfAvatar') await handlers.get(method)({}, 1, 2, 3, 4, 5)
    await handlers.get('setSelfAvatar')({}, new Uint8Array([1, 2, 3]))
    assert.ok(Buffer.isBuffer(calls.at(-1)[1]))
    assert.deepEqual(calls.at(-1)[1], Buffer.from([1, 2, 3]))
})
