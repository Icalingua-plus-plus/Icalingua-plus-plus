const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const asar = require('@electron/asar')

// IMAGE_FILE_MACHINE values from the Windows PE specification.
const machines = { ia32: 0x014c, x64: 0x8664, arm64: 0xaa64 }

function readPeMachine(file) {
    const fd = fs.openSync(file, 'r')
    try {
        const dos = Buffer.alloc(64)
        if (fs.readSync(fd, dos, 0, dos.length, 0) !== dos.length || dos.toString('ascii', 0, 2) !== 'MZ') {
            throw new Error(`Invalid PE DOS header: ${file}`)
        }
        const offset = dos.readUInt32LE(0x3c)
        const pe = Buffer.alloc(24)
        if (
            offset < dos.length ||
            offset > fs.fstatSync(fd).size - pe.length ||
            fs.readSync(fd, pe, 0, pe.length, offset) !== pe.length ||
            pe.readUInt32LE(0) !== 0x00004550
        ) {
            throw new Error(`Invalid PE signature or COFF header: ${file}`)
        }
        return pe.readUInt16LE(4)
    } finally {
        fs.closeSync(fd)
    }
}

function checkWindowsSqlite(arch, appDirectory) {
    if (!Object.hasOwn(machines, arch)) throw new Error(`Unsupported Windows architecture: ${arch}`)
    const archive = path.resolve(appDirectory, 'resources/app.asar')
    if (!fs.existsSync(archive)) throw new Error(`Missing application ASAR: ${archive}`)

    const stat = (member) => asar.statFile(archive, path.normalize(member))
    const read = (member) => asar.extractFile(archive, path.normalize(member))
    const exists = (member) => {
        try {
            return !stat(member).files
        } catch {
            return false
        }
    }
    const rootManifest = 'node_modules/better-sqlite3/package.json'
    if (!exists(rootManifest)) throw new Error(`Missing packaged SQLite dependency: ${rootManifest} in ${archive}`)
    const manifests = new Set([
        rootManifest,
        ...asar
            .listPackage(archive)
            .map((member) => member.replace(/\\/g, '/').replace(/^\//, ''))
            .filter((member) => /(^|\/)node_modules\/better-sqlite3\/package\.json$/.test(member)),
    ])

    const results = []
    for (const manifest of manifests) {
        const packageRoot = path.posix.dirname(manifest)
        const pkg = JSON.parse(read(manifest).toString('utf8'))
        if (pkg.name !== 'better-sqlite3') throw new Error(`Unexpected SQLite package metadata: ${manifest}`)
        const loader = `${packageRoot}/lib/binding.js`
        if (!exists(loader)) throw new Error(`Missing or unsupported packaged SQLite loader: ${loader}`)

        // Simulate the target process using the packaged loader. Never load a native binary on the build host.
        let selected
        const module = { exports: {} }
        const virtualMember = (filename) => {
            const member = path.posix.normalize(filename).replace(/^\//, '')
            if (!member.startsWith(`${packageRoot}/`)) {
                throw new Error(`SQLite loader selected a path outside its package: ${filename}`)
            }
            return member
        }
        const context = vm.createContext({
            module,
            exports: module.exports,
            __dirname: `/${packageRoot}/lib`,
            process: { platform: 'win32', arch },
            require: (id) => {
                if (id === 'fs') return { existsSync: (filename) => exists(virtualMember(filename)) }
                if (id === 'path') return path.posix
                if (!id.endsWith('.node')) throw new Error(`Unsupported SQLite loader import: ${id}`)
                selected = virtualMember(id)
                if (!exists(selected)) throw new Error(`Missing SQLite native library for ${arch}: ${selected}`)
                return {}
            },
        })
        vm.runInContext(read(loader).toString('utf8'), context, { filename: loader, timeout: 1000 })
        vm.runInContext('module.exports.getBinding()', context, { timeout: 1000 })
        if (!selected) throw new Error(`SQLite loader did not select a native library for ${arch}: ${loader}`)

        const entry = stat(selected)
        if (!entry.unpacked) throw new Error(`SQLite native library must be unpacked from ASAR: ${selected}`)
        const nativeFile = path.join(`${archive}.unpacked`, ...selected.split('/'))
        if (!fs.existsSync(nativeFile)) throw new Error(`Missing unpacked SQLite native library: ${nativeFile}`)
        if (fs.statSync(nativeFile).size !== entry.size) {
            throw new Error(`Unpacked SQLite native library size differs from ASAR metadata: ${nativeFile}`)
        }
        const machine = readPeMachine(nativeFile)
        if (machine !== machines[arch]) {
            const actual = Object.entries(machines).find(([, value]) => value === machine)?.[0] || 'unknown'
            throw new Error(
                `SQLite architecture mismatch: expected ${arch} (0x${machines[arch].toString(16)}), ` +
                    `got ${actual} (0x${machine.toString(16)}) in ${nativeFile}`,
            )
        }
        results.push({ version: pkg.version, nativeFile, machine })
    }
    return results
}

module.exports = { checkWindowsSqlite, readPeMachine }

if (require.main === module) {
    try {
        const [arch, appDirectory] = process.argv.slice(2)
        if (!arch || !appDirectory)
            throw new Error('Usage: node .github/check-windows-sqlite.cjs <arch> <app-directory>')
        for (const result of checkWindowsSqlite(arch, appDirectory)) {
            console.log(`[SQLite architecture] ${arch}: better-sqlite3 ${result.version}: ${result.nativeFile}`)
        }
    } catch (error) {
        console.error(`[SQLite architecture] ${error.message}`)
        process.exitCode = 1
    }
}
