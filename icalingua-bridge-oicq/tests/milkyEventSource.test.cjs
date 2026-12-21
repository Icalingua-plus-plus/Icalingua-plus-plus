const assert = require('node:assert/strict')
const http = require('node:http')
const Module = require('node:module')
const path = require('node:path')
const test = require('node:test')
const { buildSync } = require('esbuild')

function loadMilkyClient() {
    const entry = path.join(__dirname, '../clients/MilkyClient.ts')
    const result = buildSync({
        entryPoints: [entry],
        bundle: true,
        platform: 'node',
        target: 'node20',
        format: 'cjs',
        write: false,
        external: ['eventemitter3', 'eventsource'],
    })
    const code = result.outputFiles[0].text
    const filename = path.join(__dirname, '../clients/.MilkyClient.test.cjs')
    const mod = new Module(filename, module)
    mod.filename = filename
    mod.paths = Module._nodeModulePaths(path.dirname(filename))
    mod._compile(code, filename)
    return mod.exports.default
}

function createMockMilkyServer(expectedToken) {
    const sseClients = new Set()
    const eventRequests = []

    const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1')

        if (req.method === 'POST' && url.pathname === '/api/get_login_info') {
            if (req.headers.authorization !== `Bearer ${expectedToken}`) {
                res.writeHead(401, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ status: 'failed', retcode: 401, message: 'Unauthorized' }))
                return
            }
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { uin: 123456, nickname: 'tester' } }))
            return
        }

        if (req.method === 'GET' && url.pathname === '/event') {
            eventRequests.push({
                authorization: req.headers.authorization || null,
                accessToken: url.searchParams.get('access_token'),
                legacyToken: url.searchParams.get('token'),
            })

            const authHeader = req.headers.authorization || ''
            const headerToken = authHeader.toLowerCase().startsWith('bearer ') ? authHeader.slice(7).trim() : ''
            const queryToken = url.searchParams.get('access_token') || ''
            if (headerToken !== expectedToken && queryToken !== expectedToken) {
                res.writeHead(401, { 'Content-Type': 'application/json' })
                res.end(JSON.stringify({ status: 'failed', retcode: 401, message: 'Unauthorized' }))
                return
            }

            res.writeHead(200, {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache',
                Connection: 'keep-alive',
            })
            res.flushHeaders()
            sseClients.add(res)
            req.on('close', () => {
                sseClients.delete(res)
            })
            return
        }

        res.writeHead(404)
        res.end('Not Found')
    })

    return {
        server,
        sseClients,
        eventRequests,
        async listen() {
            await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
            const addr = server.address()
            return `http://127.0.0.1:${addr.port}`
        },
        sendEvent(payload, eventName) {
            const chunk = eventName
                ? `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`
                : `data: ${JSON.stringify(payload)}\n\n`
            for (const client of sseClients) {
                client.write(chunk)
            }
        },
        async close() {
            for (const client of sseClients) {
                client.end()
            }
            sseClients.clear()
            await new Promise((resolve) => server.close(() => resolve()))
        },
    }
}

async function waitFor(predicate, timeoutMs = 2000) {
    const start = Date.now()
    while (Date.now() - start < timeoutMs) {
        if (predicate()) return
        await new Promise((resolve) => setTimeout(resolve, 20))
    }
    throw new Error('Timed out waiting for condition')
}

test('MilkyClient sends Bearer header and access_token query, receives milky_event and message events, and disposes cleanly', async () => {
    const MilkyClient = loadMilkyClient()
    const token = 'test-secret-token'
    const mock = createMockMilkyServer(token)
    const baseUrl = await mock.listen()
    const client = new MilkyClient(baseUrl, token)

    try {
        const received = []
        client.on('message', (msg) => received.push(msg))

        await client.connect()
        assert.equal(client.uin, 123456)
        assert.equal(client.nickname, 'tester')

        await waitFor(() => mock.sseClients.size === 1)
        assert.equal(mock.eventRequests.length, 1)
        assert.deepEqual(mock.eventRequests[0], {
            authorization: `Bearer ${token}`,
            accessToken: token,
            legacyToken: null,
        })

        // lucky-lillia-plugin-milky (9.x) pushes named event: milky_event
        const msg1 = {
            message_scene: 'friend',
            peer_id: 10001,
            message_seq: 1,
            sender_id: 10001,
            time: 1,
            segments: [],
        }
        mock.sendEvent({ event_type: 'message_receive', data: msg1 }, 'milky_event')

        // 旧版服务端可能发送默认 message 事件（不带 event: 行）
        const msg2 = { message_scene: 'group', peer_id: 20002, message_seq: 2, sender_id: 10002, time: 2, segments: [] }
        mock.sendEvent({ event_type: 'message_receive', data: msg2 })

        await waitFor(() => received.length === 2)
        assert.deepEqual(received, [msg1, msg2])

        client.dispose()
        await waitFor(() => mock.sseClients.size === 0)
        assert.equal(mock.eventRequests.length, 1)
    } finally {
        client.dispose()
        await mock.close()
    }
})

test('MilkyClient does not open SSE when login fails', async () => {
    const MilkyClient = loadMilkyClient()
    const mock = createMockMilkyServer('correct-token')
    const baseUrl = await mock.listen()
    const client = new MilkyClient(baseUrl, 'wrong-token')

    try {
        await assert.rejects(() => client.connect())
        assert.equal(mock.eventRequests.length, 0)
    } finally {
        client.dispose()
        await mock.close()
    }
})
