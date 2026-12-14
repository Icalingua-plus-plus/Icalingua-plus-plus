const assert = require('node:assert/strict')
const test = require('node:test')

const { extractSilkPcm } = require('../utils/pcmWav.ts')

// 与 CPUI/egui 录音端一致的 PCM WAV 写入器；参数可造出各种不合直通条件的变体。
const buildWav = ({
    sampleRate = 24000,
    channels = 1,
    bitsPerSample = 16,
    audioFormat = 1,
    samples = 2400,
    extraChunk = null,
    declaredDataSize = null,
    declaredRiffSize = null,
} = {}) => {
    const bytesPerSample = bitsPerSample / 8
    const blockAlign = channels * bytesPerSample
    const dataSize = samples * blockAlign
    const fmt = Buffer.alloc(24)
    fmt.write('fmt ', 0, 'latin1')
    fmt.writeUInt32LE(16, 4)
    fmt.writeUInt16LE(audioFormat, 8)
    fmt.writeUInt16LE(channels, 10)
    fmt.writeUInt32LE(sampleRate, 12)
    fmt.writeUInt32LE(sampleRate * blockAlign, 16)
    fmt.writeUInt16LE(blockAlign, 20)
    fmt.writeUInt16LE(bitsPerSample, 22)
    const payload = Buffer.alloc(dataSize)
    if (audioFormat === 1 && bitsPerSample === 16) {
        for (let i = 0; i < samples; i++) {
            const value = Math.round(Math.sin((2 * Math.PI * 440 * i) / sampleRate) * 8000)
            for (let channel = 0; channel < channels; channel++) {
                payload.writeInt16LE(value, (i * channels + channel) * 2)
            }
        }
    }
    const data = Buffer.alloc(8)
    data.write('data', 0, 'latin1')
    data.writeUInt32LE(declaredDataSize ?? dataSize, 4)
    const chunks = [fmt]
    if (extraChunk) {
        const head = Buffer.alloc(8)
        head.write(extraChunk.id, 0, 'latin1')
        head.writeUInt32LE(extraChunk.body.length, 4)
        chunks.push(head, extraChunk.body)
    }
    chunks.push(data, payload)
    const riffSize = 4 + chunks.reduce((sum, chunk) => sum + chunk.length, 0)
    const header = Buffer.alloc(12)
    header.write('RIFF', 0, 'latin1')
    header.writeUInt32LE(declaredRiffSize ?? riffSize, 4)
    header.write('WAVE', 8, 'latin1')
    return { buffer: Buffer.concat([header, ...chunks]), payload }
}

test('只有单声道 16 位 24 kHz 的 PCM WAV 可以直通 SILK', () => {
    const standard = buildWav()
    const pcm = extractSilkPcm(standard.buffer)
    assert.ok(Buffer.isBuffer(pcm))
    assert.ok(pcm.equals(standard.payload), '直通数据应恰好是 data 块的 PCM')

    // 带其他元数据块（按字对齐跳过）的 WAV 也能取出同一段 PCM。
    const withList = buildWav({ extraChunk: { id: 'LIST', body: Buffer.from('INFOISFT') } })
    assert.ok(extractSilkPcm(withList.buffer).equals(withList.payload))
    // 流式写入时 RIFF 长度写 0 也接受，仍按真实边界校验。
    assert.ok(extractSilkPcm(buildWav({ declaredRiffSize: 0 }).buffer))

    const rejected = {
        采样率不是24k: buildWav({ sampleRate: 16000 }),
        立体声: buildWav({ channels: 2 }),
        '八位 PCM': buildWav({ bitsPerSample: 8 }),
        浮点格式: buildWav({ audioFormat: 3, bitsPerSample: 32, samples: 600 }),
        扩展格式: buildWav({ audioFormat: 0xfffe }),
        空数据: buildWav({ samples: 0 }),
        半个采样: buildWav({ samples: 10, declaredDataSize: 19 }),
        数据块越界: buildWav({ samples: 100, declaredDataSize: 4096 }),
        文件被截断: { buffer: buildWav().buffer.subarray(0, 100) },
        RIFF长度不符: buildWav({ declaredRiffSize: 12 }),
        乱码: { buffer: Buffer.from('not a wav file at all') },
    }
    for (const [name, { buffer }] of Object.entries(rejected)) {
        assert.equal(extractSilkPcm(buffer), null, `${name} 不应直通`)
    }
    assert.equal(extractSilkPcm(Buffer.from('RIFF')), null)
})

test('PCM WAV 跳过 FFmpeg 直接编码为 SILK，其余输入仍走原转码流程', async () => {
    // ts-node 已随 Bridge 的开发依赖安装；用它的转译加载真实入口，不依赖构建产物。
    require('ts-node').register({ transpileOnly: true, compilerOptions: { module: 'CommonJS' } })
    const { encodeAudioBufferToSilk } = require('../utils/silkEncode.ts')
    const previous = process.env.FFMPEG_PATH
    // 指向不存在的程序：一旦走 FFmpeg 路径就必然失败，从而证明直通与回退各自走了哪条路。
    process.env.FFMPEG_PATH = require('node:path').join(require('node:os').tmpdir(), 'ica-missing-ffmpeg')
    try {
        const silk = await encodeAudioBufferToSilk(buildWav().buffer)
        assert.ok(silk.length > 10)
        assert.match(silk.subarray(0, 10).toString('latin1'), /#!SILK_V3$/)

        // 已是 SILK / AMR 的输入原样返回，不经过编码器。
        const already = Buffer.from('#!SILK_V3-already-encoded')
        assert.equal(await encodeAudioBufferToSilk(already), already)

        // 未通过校验的 WAV（16 kHz）仍交给 FFmpeg；这里 FFmpeg 不可用，因此报错。
        await assert.rejects(encodeAudioBufferToSilk(buildWav({ sampleRate: 16000 }).buffer), /ffmpeg/)

        // 直通编码失败时回退到原来的 FFmpeg 流程：让第一次子进程调用失败，第二次放行到真实子进程。
        const child = require('../utils/silkChildProcess')
        const realRunSilkChild = child.default
        const calls = []
        child.default = async (scriptPath, payload, timeoutMs) => {
            calls.push(payload)
            if (calls.length === 1) throw new Error('模拟编码器不可用')
            return realRunSilkChild(scriptPath, payload, timeoutMs)
        }
        try {
            const original = console.warn
            console.warn = () => {}
            try {
                await assert.rejects(encodeAudioBufferToSilk(buildWav().buffer), /ffmpeg/)
            } finally {
                console.warn = original
            }
        } finally {
            child.default = realRunSilkChild
        }
        assert.equal(calls.length, 2, '直通失败后应再走一次原始转码')
        assert.equal(calls[0].pcm, true)
        assert.equal(calls[1].pcm, undefined)
    } finally {
        if (previous === undefined) delete process.env.FFMPEG_PATH
        else process.env.FFMPEG_PATH = previous
    }
})
