import net from 'net'
import crypto from 'crypto'
import fs from 'fs'
import Room from '@icalingua/types/Room'
import { getConfig } from './configManager'
import { tryToShowMainWindow } from './windowManager'
import ui from './ui'
import argv from './argv'
import { canUseNotifyMode } from '../ipc/botAndStorage'
import { getEffectiveNotificationMode, shouldIncludeUnreadRoom } from '../../utils/notificationMode'

function getSocketPath(): string {
    if (argv.config) {
        const hash = crypto.createHash('md5').update(argv.config).digest('hex').slice(0, 8)
        return `/tmp/icalingua-noctalia-${hash}.sock`
    }
    return '/tmp/icalingua-noctalia.sock'
}

let socketPath: string
let server: net.Server | null = null
const clients = new Set<net.Socket>()
let lastState = ''
let debounceTimer: ReturnType<typeof setTimeout> | null = null

let currentUin = 0
let currentNickname = ''
let currentRooms: Room[] = []

export function startNoctaliaServer() {
    if (process.platform !== 'linux') return
    socketPath = getSocketPath()

    if (fs.existsSync(socketPath)) {
        try {
            fs.unlinkSync(socketPath)
        } catch (e) {
            console.error('[NoctaliaServer] Failed to remove stale socket:', e)
            return
        }
    }

    server = net.createServer((socket) => {
        clients.add(socket)
        if (lastState) {
            socket.write(lastState + '\n')
        }
        let buf = ''
        socket.on('data', (data) => {
            buf += data.toString()
            let newlineIdx: number
            while ((newlineIdx = buf.indexOf('\n')) !== -1) {
                const line = buf.slice(0, newlineIdx).trim()
                buf = buf.slice(newlineIdx + 1)
                if (line) handleCommand(line)
            }
        })
        socket.on('close', () => clients.delete(socket))
        socket.on('error', () => clients.delete(socket))
    })

    server.on('error', (err) => {
        console.error('[NoctaliaServer] Server error:', err)
    })

    server.listen(socketPath, () => {
        try {
            fs.chmodSync(socketPath, 0o777)
        } catch (e) {}
        console.log('[NoctaliaServer] Listening on', socketPath)
    })
}

export function stopNoctaliaServer() {
    if (debounceTimer) clearTimeout(debounceTimer)
    for (const client of clients) {
        client.destroy()
    }
    clients.clear()
    if (server) {
        server.close()
        server = null
    }
    if (fs.existsSync(socketPath)) {
        try {
            fs.unlinkSync(socketPath)
        } catch (e) {}
    }
}

export function updateNoctaliaOnlineData(uin: number, nickname: string) {
    currentUin = uin
    currentNickname = nickname
    debouncedBroadcast()
}

export function updateNoctaliaRooms(rooms: Room[]) {
    currentRooms = rooms
    debouncedBroadcast()
}

export function refreshNoctalia() {
    debouncedBroadcast()
}

function debouncedBroadcast() {
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(broadcast, 100)
}

function handleCommand(line: string) {
    try {
        const cmd = JSON.parse(line)
        if (cmd.action === 'open' && cmd.roomId != null) {
            tryToShowMainWindow(() => {
                ui.chroom(cmd.roomId)
            })
        }
    } catch (e) {}
}

function broadcast() {
    if (clients.size === 0) return

    const cfg = getConfig()
    const mode = getEffectiveNotificationMode(cfg.notificationMode, canUseNotifyMode())
    const unreadRooms = currentRooms
        .filter((r) =>
            shouldIncludeUnreadRoom(r, {
                mode,
                globalPriority: cfg.priority,
                countAtAll: !cfg.disableAtAll,
                includeAtInPriority: false,
            }),
        )
        .sort((a, b) => b.priority - a.priority || b.utime - a.utime)
        .map((r) => ({
            roomId: r.roomId,
            roomName: r.roomName,
            unreadCount: r.unreadCount,
            priority: r.priority,
            at: r.at,
            lastMessage: r.lastMessage,
        }))

    const state = JSON.stringify({
        uin: currentUin,
        nickname: currentNickname,
        unreadCount: unreadRooms.length,
        rooms: unreadRooms,
    })

    if (state === lastState) return
    lastState = state

    const payload = state + '\n'
    for (const client of clients) {
        try {
            client.write(payload)
        } catch (e) {
            clients.delete(client)
        }
    }
}
