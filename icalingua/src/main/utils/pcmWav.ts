// PCM WAV 直通判定：只有与 ffmpeg 转码产物完全同构的 WAV（单声道、16 位、24 kHz PCM）
// 才能跳过 FFmpeg 直接交给 SILK 编码器；其余格式一律回退到原有转码流程。

const HEADER_BYTES = 12
const SILK_SAMPLE_RATE = 24_000
const SILK_BYTES_PER_SAMPLE = 2
// 与旧路径 ffmpeg 的 -fs 52428800 上限保持一致。
const MAX_PCM_BYTES = 52_428_800

/**
 * 校验并取出可直接喂给 SILK 编码器的 s16le 单声道 24 kHz PCM。
 * 返回 null 表示不满足直通条件，调用方应继续走 FFmpeg。
 */
export const extractSilkPcm = (audioBuf: Buffer): Buffer | null => {
    if (!Buffer.isBuffer(audioBuf) || audioBuf.length < HEADER_BYTES + 8) return null
    if (audioBuf.toString('latin1', 0, 4) !== 'RIFF' || audioBuf.toString('latin1', 8, 12) !== 'WAVE') return null
    const riffSize = audioBuf.readUInt32LE(4)
    // 标准写入会给出完整长度；流式写 0 的也接受，但后面仍按真实文件边界逐块校验。
    if (riffSize !== 0 && riffSize + 8 !== audioBuf.length) return null

    let formatOk = false
    let pcm: Buffer | null = null
    let offset = HEADER_BYTES
    while (offset + 8 <= audioBuf.length) {
        const id = audioBuf.toString('latin1', offset, offset + 4)
        const size = audioBuf.readUInt32LE(offset + 4)
        const body = offset + 8
        if (body + size > audioBuf.length) return null
        if (id === 'fmt ') {
            // 只认单个标准 PCM 格式块；WAVE_FORMAT_EXTENSIBLE（0xFFFE）等变体交给 FFmpeg。
            if (formatOk || size < 16) return null
            const audioFormat = audioBuf.readUInt16LE(body)
            const channels = audioBuf.readUInt16LE(body + 2)
            const sampleRate = audioBuf.readUInt32LE(body + 4)
            const byteRate = audioBuf.readUInt32LE(body + 8)
            const blockAlign = audioBuf.readUInt16LE(body + 12)
            const bitsPerSample = audioBuf.readUInt16LE(body + 14)
            if (
                audioFormat !== 1 ||
                channels !== 1 ||
                sampleRate !== SILK_SAMPLE_RATE ||
                bitsPerSample !== 16 ||
                blockAlign !== SILK_BYTES_PER_SAMPLE ||
                byteRate !== SILK_SAMPLE_RATE * SILK_BYTES_PER_SAMPLE
            ) {
                return null
            }
            formatOk = true
        } else if (id === 'data') {
            // data 必须出现在 fmt 之后，且只允许一个非空的完整帧数据块。
            if (!formatOk || pcm !== null) return null
            if (size === 0 || size % SILK_BYTES_PER_SAMPLE !== 0 || size > MAX_PCM_BYTES) return null
            pcm = audioBuf.subarray(body, body + size)
        }
        offset = body + size + (size % 2)
    }
    return pcm
}
