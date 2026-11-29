import { fork, type Serializable } from 'child_process'

type SilkChildMessage = {
    type: 'success' | 'error'
    message?: string
}

const DEFAULT_SILK_CHILD_TIMEOUT_MS = 90 * 1000

const toError = (error: unknown) => (error instanceof Error ? error : new Error(String(error)))

export default (scriptPath: string, payload: Serializable, timeoutMs = DEFAULT_SILK_CHILD_TIMEOUT_MS): Promise<void> =>
    new Promise((resolve, reject) => {
        const child = fork(scriptPath)
        let settled = false
        let timeout: NodeJS.Timeout | undefined

        const clearTimer = () => {
            if (timeout) {
                clearTimeout(timeout)
                timeout = undefined
            }
        }

        const resolveOnce = () => {
            if (settled) return
            settled = true
            clearTimer()
            resolve()
        }
        const rejectOnce = (error: unknown) => {
            if (settled) return
            settled = true
            clearTimer()
            reject(toError(error))
        }

        timeout = setTimeout(() => {
            // 防止 ffmpeg 之后 SILK WASM 编码大文件卡死，导致发消息永久挂起
            child.kill()
            rejectOnce(new Error(`语音处理超时（超过 ${timeoutMs / 1000} 秒）`))
        }, timeoutMs)

        child.on('message', (value: unknown) => {
            if (!value || typeof value !== 'object') {
                rejectOnce(new Error('语音子进程返回了无效结果'))
                return
            }

            const result = value as SilkChildMessage
            if (result.type === 'success') {
                resolveOnce()
            } else if (result.type === 'error') {
                rejectOnce(new Error(result.message || '语音转换失败'))
            } else {
                rejectOnce(new Error('语音子进程返回了未知结果'))
            }
        })
        child.on('error', rejectOnce)
        child.on('exit', (code, signal) => {
            if (settled) return
            if (code !== 0) {
                rejectOnce(new Error(`语音子进程退出，代码 ${code}${signal ? `，信号 ${signal}` : ''}`))
            } else {
                rejectOnce(new Error('语音子进程退出但没有返回结果'))
            }
        })

        try {
            child.send(payload, (error) => {
                if (error) rejectOnce(error)
            })
        } catch (error) {
            rejectOnce(error)
        }
    })
