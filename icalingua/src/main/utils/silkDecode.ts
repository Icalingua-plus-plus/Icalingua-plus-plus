import axios from 'axios'
import crypto from 'crypto'
import { app } from 'electron'
import fs from 'fs'
import path from 'path'
import getStaticPath from '../../utils/getStaticPath'
import errorHandler from './errorHandler'
import runSilkChild from './silkChildProcess'

const CONVERSION_RESULT_GRACE_MS = 5000
const CONVERSION_RESULT_POLL_MS = 50
const inflightDecodes = new Map<string, Promise<string>>()

const waitForConvertedFile = async (filePath: string, timeoutMs: number) => {
    if (fs.existsSync(filePath)) return true

    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, CONVERSION_RESULT_POLL_MS))
        if (fs.existsSync(filePath)) return true
    }

    return fs.existsSync(filePath)
}

export const silkDecodeBuffer = async (rawBuffer: Buffer): Promise<string> => {
    const md5 = crypto.createHash('md5').update(rawBuffer).digest('hex')
    const recordsDir = path.join(app.getPath('userData'), 'records')
    const filePath = path.join(recordsDir, md5 + '.ogg')
    const rawFilePath = path.join(recordsDir, md5)
    if (fs.existsSync(filePath)) {
        return md5 + '.ogg'
    }

    const existing = inflightDecodes.get(md5)
    if (existing) {
        return existing
    }

    const task = (async () => {
        if (!fs.existsSync(recordsDir)) {
            fs.mkdirSync(recordsDir, { recursive: true })
        }
        if (fs.existsSync(filePath)) {
            return md5 + '.ogg'
        }
        if (!fs.existsSync(rawFilePath)) {
            fs.writeFileSync(rawFilePath, rawBuffer)
        }
        const tmpFilePath = path.join(recordsDir, `${md5}.${process.pid}.${crypto.randomUUID()}.ogg.tmp`)
        try {
            try {
                await conventSilk(rawFilePath, tmpFilePath)
            } catch (e) {
                fs.rmSync(tmpFilePath, { force: true })
                // 其他转换任务可能已经完成了同一份语音，给它一个短暂的发布窗口。
                if (await waitForConvertedFile(filePath, CONVERSION_RESULT_GRACE_MS)) {
                    return md5 + '.ogg'
                }
                errorHandler(e)
                throw e
            }

            if (!(await waitForConvertedFile(tmpFilePath, CONVERSION_RESULT_GRACE_MS))) {
                const error = new Error('语音转换完成但未生成 OGG 文件')
                errorHandler(error)
                throw error
            }

            fs.renameSync(tmpFilePath, filePath)
            return md5 + '.ogg'
        } finally {
            fs.rmSync(tmpFilePath, { force: true })
        }
    })()

    inflightDecodes.set(md5, task)
    try {
        return await task
    } finally {
        inflightDecodes.delete(md5)
    }
}

export default async (url: string) => {
    const res = await axios.get<Buffer>(url, {
        responseType: 'arraybuffer',
        proxy: false,
    })
    return silkDecodeBuffer(Buffer.isBuffer(res.data) ? res.data : Buffer.from(res.data))
}

const conventSilk = (rawFilePath: string, filePath: string): Promise<void> => {
    return runSilkChild(path.join(getStaticPath(), 'silkchild.js'), {
        rawFilePath,
        filePath,
    })
}
