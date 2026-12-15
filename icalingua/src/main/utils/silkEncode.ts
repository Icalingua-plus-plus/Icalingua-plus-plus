import fs from 'fs'
import pathModule from 'path'
import getStaticPath from '../../utils/getStaticPath'
import runSilkChild from './silkChildProcess'
import { extractSilkPcm } from './pcmWav'

export default async (path: string) => {
    if (fs.existsSync(path + '.slk')) {
        return path + '.slk'
    }
    await encodeSilk(path)
    return path + '.slk'
}

const encodeSilk = (path: string): Promise<void> => {
    const childPath = pathModule.join(getStaticPath(), 'silkEncodeChild.js')
    const pcmPath = path + '.pcm'
    return (async () => {
        // 本地录音生成的标准 PCM WAV 与 ffmpeg 的转码产物同构：直接交给 SILK 编码器，
        // 跳过 FFmpeg；直通失败时清理残留并回退到原 FFmpeg 流程。
        const pcm = await fs.promises
            .readFile(path)
            .then(extractSilkPcm)
            .catch(() => null)
        if (pcm) {
            try {
                await fs.promises.writeFile(pcmPath, pcm)
                await runSilkChild(childPath, { path, pcm: true })
                return
            } catch (error) {
                console.warn('SILK 直通编码失败，回退 FFmpeg:', error instanceof Error ? error.message : error)
                await Promise.all([
                    fs.promises.rm(path + '.slk', { force: true }),
                    fs.promises.rm(pcmPath, { force: true }),
                ])
            }
        }
        await runSilkChild(childPath, path)
    })()
}
