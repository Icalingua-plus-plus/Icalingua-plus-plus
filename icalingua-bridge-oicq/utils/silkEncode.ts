import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import runSilkChild from './silkChildProcess'

// 获取 silkEncodeChild.js 的路径，兼容开发环境和 esbuild 打包后的环境
const getSilkEncodeChildPath = (): string => {
    const bundledPath = path.join(__dirname, 'static/silkEncodeChild.js')
    if (fs.existsSync(bundledPath)) {
        return bundledPath
    }
    return path.join(__dirname, '../static/silkEncodeChild.js')
}

export const encodeAudioBufferToSilk = async (audioBuf: Buffer): Promise<Buffer> => {
    const head = audioBuf.subarray(0, 7).toString('latin1')
    if (head.includes('SILK') || head.includes('AMR')) {
        return audioBuf
    }

    const tempDir = path.join(os.tmpdir(), 'icalingua-bridge-silk')
    fs.mkdirSync(tempDir, { recursive: true })
    const id = crypto.randomUUID()
    const inputPath = path.join(tempDir, `voice-${id}.in`)
    const outputPath = path.join(tempDir, `voice-${id}.slk`)

    try {
        fs.writeFileSync(inputPath, audioBuf)
        await runSilkChild(getSilkEncodeChildPath(), {
            inputPath,
            outputPath,
        })
        if (!fs.existsSync(outputPath)) {
            throw new Error('SILK 编码完成但未生成输出文件')
        }
        const silkBuf = fs.readFileSync(outputPath)
        if (!silkBuf.length) {
            throw new Error('SILK 输出文件为空')
        }
        return silkBuf
    } finally {
        fs.rmSync(inputPath, { force: true })
        fs.rmSync(`${inputPath}.pcm`, { force: true })
        fs.rmSync(outputPath, { force: true })
    }
}
