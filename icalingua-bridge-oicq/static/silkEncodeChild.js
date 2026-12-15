const silk = require('silk-ilpp')
const fs = require('fs')
const runFfmpeg = require('./ffmpegRunner')

let finished = false

const getErrorMessage = (error) => (error instanceof Error ? error.message : String(error))

const finish = (type, message) => {
    if (finished) return
    finished = true

    const done = () => {
        process.exitCode = type === 'success' ? 0 : 1
        if (process.connected) process.disconnect()
    }

    if (!process.send || !process.connected) {
        done()
        return
    }

    try {
        process.send({ type, message }, (error) => {
            if (error) console.error(error)
            done()
        })
    } catch (error) {
        console.error(error)
        done()
    }
}

process.once('message', async (pathConfig) => {
    const inputPath = pathConfig?.inputPath
    const outputPath = pathConfig?.outputPath
    if (!inputPath || !outputPath) {
        finish('error', '缺少输入或输出音频路径')
        return
    }
    const pcmPath = `${inputPath}.pcm`
    // pcm 模式：父进程已校验并解出单声道 16 位 24 kHz PCM，跳过 FFmpeg 直接喂 SILK 编码器。
    const directPcm = pathConfig?.pcm === true
    try {
        if (!directPcm) {
            await runFfmpeg([
                '-y',
                '-hide_banner',
                '-i',
                inputPath,
                '-f',
                's16le',
                '-ar',
                '24000',
                '-ac',
                '1',
                '-fs',
                '52428800',
                pcmPath,
            ])
            if (!fs.existsSync(pcmPath)) throw new Error('ffmpeg 未生成 PCM 文件')
        }
        const pcmBuf = fs.readFileSync(directPcm ? inputPath : pcmPath)
        if (!pcmBuf.length) throw new Error('PCM 音频数据为空')
        const result = await silk.encode(pcmBuf, 24000)
        fs.writeFileSync(outputPath, Buffer.from(result.data))
        finish('success', 'silk convert success!')
    } catch (error) {
        console.error(error)
        finish('error', getErrorMessage(error))
    } finally {
        if (fs.existsSync(pcmPath)) {
            fs.rmSync(pcmPath, { force: true })
        }
    }
})
