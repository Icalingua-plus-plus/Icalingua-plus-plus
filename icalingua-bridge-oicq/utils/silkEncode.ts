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
    const head = audioBuf.subarray(0, 10).toString('latin1')
    if (head.startsWith('#!SILK_V3') || head.startsWith('\x02#!SILK_V3') || head.startsWith('#!AMR')) {
        return audioBuf
    }

    const tempDir = path.join(os.tmpdir(), 'icalingua-bridge-silk')
    await fs.promises.mkdir(tempDir, { recursive: true })
    const id = crypto.randomUUID()
    const inputPath = path.join(tempDir, `voice-${id}.in`)
    const outputPath = path.join(tempDir, `voice-${id}.slk`)

    try {
        await fs.promises.writeFile(inputPath, audioBuf)
        await runSilkChild(getSilkEncodeChildPath(), {
            inputPath,
            outputPath,
        })
        let silkBuf: Buffer
        try {
            silkBuf = await fs.promises.readFile(outputPath)
        } catch (error: any) {
            if (error?.code === 'ENOENT') {
                throw new Error('SILK 编码完成但未生成输出文件')
            }
            throw error
        }
        if (!silkBuf.length) {
            throw new Error('SILK 输出文件为空')
        }
        return silkBuf
    } finally {
        await Promise.all([
            fs.promises.rm(inputPath, { force: true }),
            fs.promises.rm(`${inputPath}.pcm`, { force: true }),
            fs.promises.rm(outputPath, { force: true }),
        ])
    }
}
