const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { test } = require('node:test')
const asar = require('@electron/asar')
const yaml = require('js-yaml')
const { checkWindowsSqlite, readPeMachine } = require('./check-windows-sqlite.cjs')

const packageRoot = path.dirname(require.resolve('better-sqlite3/package.json'))
const bindingSource = fs.readFileSync(path.join(packageRoot, 'lib/binding.js'))
const machines = { ia32: 0x014c, x64: 0x8664, arm64: 0xaa64 }

function pe(machine) {
    const bytes = Buffer.alloc(128)
    bytes.write('MZ')
    bytes.writeUInt32LE(64, 0x3c)
    bytes.writeUInt32LE(0x4550, 64)
    bytes.writeUInt16LE(machine, 68)
    return bytes
}

async function fixture(t, { files = {}, unpack = true, unpackPackage = false, rootPackage = true, nestedFiles } = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'icalingua-sqlite-arch-'))
    const source = path.join(root, 'source')
    const app = path.join(root, 'app')
    const archive = path.join(app, 'resources/app.asar')
    t.after(() => {
        asar.uncache(archive)
        assert.equal(path.dirname(root), path.resolve(os.tmpdir()))
        assert(path.basename(root).startsWith('icalingua-sqlite-arch-'))
        fs.rmSync(root, { recursive: true, force: true })
    })
    fs.mkdirSync(source, { recursive: true })
    fs.mkdirSync(path.dirname(archive), { recursive: true })
    const writePackage = (relative, binaries) => {
        const directory = path.join(source, relative)
        fs.mkdirSync(path.join(directory, 'lib'), { recursive: true })
        fs.writeFileSync(
            path.join(directory, 'package.json'),
            JSON.stringify({ name: 'better-sqlite3', version: '13.0.3' }),
        )
        fs.writeFileSync(path.join(directory, 'lib/binding.js'), bindingSource)
        for (const [name, content] of Object.entries(binaries)) {
            const destination = path.join(directory, name)
            fs.mkdirSync(path.dirname(destination), { recursive: true })
            fs.writeFileSync(destination, Buffer.isBuffer(content) ? content : pe(content))
        }
    }
    if (rootPackage) writePackage('node_modules/better-sqlite3', files)
    if (nestedFiles) writePackage('node_modules/knex/node_modules/better-sqlite3', nestedFiles)
    await asar.createPackageWithOptions(
        source,
        archive,
        unpackPackage ? { unpackDir: 'node_modules/better-sqlite3' } : unpack ? { unpack: '*.node' } : {},
    )
    return { app, archive }
}

for (const arch of ['x64', 'ia32', 'arm64']) {
    test(`${arch}: validates the selected binary while allowing other architecture prebuilds`, async (t) => {
        const { app } = await fixture(t, {
            files: {
                'prebuilds/win32-x64.node': machines.x64,
                'prebuilds/win32-arm64.node': machines.arm64,
                'build/Release/better_sqlite3.node': machines.ia32,
            },
        })
        const [result] = checkWindowsSqlite(arch, app)
        assert.equal(result.machine, machines[arch])
        assert(result.nativeFile.endsWith(arch === 'ia32' ? 'better_sqlite3.node' : `win32-${arch}.node`))
    })

    test(`${arch}: wrong selected architecture fails the CLI`, async (t) => {
        const binary = arch === 'ia32' ? 'build/Release/better_sqlite3.node' : `prebuilds/win32-${arch}.node`
        const wrongMachine = arch === 'x64' ? machines.arm64 : machines.x64
        const { app } = await fixture(t, { files: { [binary]: wrongMachine } })
        const result = spawnSync(process.execPath, [path.join(__dirname, 'check-windows-sqlite.cjs'), arch, app], {
            encoding: 'utf8',
        })
        assert.equal(result.status, 1)
        assert.match(result.stderr, new RegExp(`SQLite architecture mismatch: expected ${arch}`))
    })
}

test('the packaged loader prefers Debug over Release when no target prebuild exists', async (t) => {
    const { app } = await fixture(t, {
        files: {
            'build/Debug/better_sqlite3.node': machines.x64,
            'build/Release/better_sqlite3.node': machines.ia32,
        },
    })
    assert.throws(() => checkWindowsSqlite('ia32', app), /SQLite architecture mismatch/)
})

test('a target prebuild takes precedence over a differently compiled fallback', async (t) => {
    const { app } = await fixture(t, {
        files: {
            'prebuilds/win32-arm64.node': machines.arm64,
            'build/Debug/better_sqlite3.node': machines.x64,
        },
    })
    assert.equal(checkWindowsSqlite('arm64', app)[0].machine, machines.arm64)
})

test('a matching rebuilt fallback is accepted when there is no target prebuild', async (t) => {
    const { app } = await fixture(t, { files: { 'build/Release/better_sqlite3.node': machines.x64 } })
    assert.equal(checkWindowsSqlite('x64', app)[0].machine, machines.x64)
})

test('the whole SQLite package may live in app.asar.unpacked', async (t) => {
    const { app, archive } = await fixture(t, {
        files: { 'prebuilds/win32-x64.node': machines.x64 },
        unpackPackage: true,
    })
    const manifest = path.normalize('node_modules/better-sqlite3/package.json')
    assert.equal(asar.statFile(archive, manifest).unpacked, true)
    assert(fs.existsSync(path.join(`${archive}.unpacked`, manifest)))
    const [result] = checkWindowsSqlite('x64', app)
    assert.equal(result.machine, machines.x64)
    assert(result.nativeFile.startsWith(`${archive}.unpacked${path.sep}`))
})

test('missing SQLite dependency and missing target binary both fail', async (t) => {
    const missingPackage = await fixture(t, { rootPackage: false })
    assert.throws(() => checkWindowsSqlite('x64', missingPackage.app), /Missing packaged SQLite dependency/)
    const missingBinary = await fixture(t)
    assert.throws(() => checkWindowsSqlite('arm64', missingBinary.app), /Missing SQLite native library/)
})

test('a native library embedded in ASAR instead of unpacked fails', async (t) => {
    const { app } = await fixture(t, { files: { 'prebuilds/win32-x64.node': machines.x64 }, unpack: false })
    assert.throws(() => checkWindowsSqlite('x64', app), /must be unpacked from ASAR/)
})

test('a missing or truncated external native library fails', async (t) => {
    const { app, archive } = await fixture(t, { files: { 'prebuilds/win32-x64.node': machines.x64 } })
    const native = path.join(`${archive}.unpacked`, 'node_modules/better-sqlite3/prebuilds/win32-x64.node')
    fs.truncateSync(native, 10)
    assert.throws(() => checkWindowsSqlite('x64', app), /size differs from ASAR metadata/)
    fs.unlinkSync(native)
    assert.throws(() => checkWindowsSqlite('x64', app), /Missing unpacked SQLite native library/)
})

test('malformed DOS and COFF headers fail', async (t) => {
    const invalidDos = await fixture(t, { files: { 'prebuilds/win32-x64.node': Buffer.alloc(128) } })
    assert.throws(() => checkWindowsSqlite('x64', invalidDos.app), /Invalid PE DOS header/)
    const bytes = pe(machines.x64)
    bytes.writeUInt32LE(0xffff, 0x3c)
    const invalidCoff = await fixture(t, { files: { 'prebuilds/win32-x64.node': bytes } })
    assert.throws(() => checkWindowsSqlite('x64', invalidCoff.app), /Invalid PE signature or COFF header/)
})

test('an incompatible nested SQLite copy fails even if the root dependency is correct', async (t) => {
    const { app } = await fixture(t, {
        files: { 'prebuilds/win32-x64.node': machines.x64 },
        nestedFiles: { 'prebuilds/win32-x64.node': machines.arm64 },
    })
    assert.throws(() => checkWindowsSqlite('x64', app), /SQLite architecture mismatch/)
})

test('unsupported architectures and missing applications fail', () => {
    assert.throws(() => checkWindowsSqlite('arm', 'missing-app'), /Unsupported Windows architecture/)
    assert.throws(() => checkWindowsSqlite('x64', 'missing-app'), /Missing application ASAR/)
})

test('the PE parser identifies the shipped Windows x64 and ARM64 prebuilds', () => {
    for (const arch of ['x64', 'arm64']) {
        assert.equal(readPeMachine(path.join(packageRoot, `prebuilds/win32-${arch}.node`)), machines[arch])
    }
})

test('all architectures are checked before upload and before the first signing request', () => {
    const workflow = yaml.load(fs.readFileSync(path.join(__dirname, 'workflows/main.yml'), 'utf8'))
    const build = workflow.jobs['build-windows']
    assert.deepEqual(build.strategy.matrix.include.map((entry) => entry.arch).sort(), ['arm64', 'ia32', 'x64'])
    const check = build.steps.find((step) => step.name === 'Check SQLite native architecture')
    assert(check.run.includes('${{ matrix.arch }}') && check.run.includes('${{ matrix.directory }}'))
    assert.equal(check.if, undefined)
    assert(build.steps.indexOf(check) < build.steps.findIndex((step) => step.name === 'Upload unpacked application'))
    const steps = workflow.jobs['sign-and-pack-windows'].steps
    const downloadedCheck = steps.find((step) => step.name === 'Check downloaded SQLite native architectures')
    assert(downloadedCheck.run.includes("@('x64', 'ia32', 'arm64')"))
    assert(downloadedCheck.run.includes('if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }'))
    assert.equal(downloadedCheck.if, undefined)
    assert(
        steps.indexOf(downloadedCheck) > steps.findIndex((step) => step.name === 'Download all unpacked applications'),
    )
    assert(steps.indexOf(downloadedCheck) < steps.findIndex((step) => step.name === 'Sign all three applications'))
})
