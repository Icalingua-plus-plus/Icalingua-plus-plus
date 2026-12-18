import assert from 'node:assert/strict'
import test from 'node:test'
import {
    buildChooseFileTypeTitle,
    buildSendMessagePayloads,
    getFileDisplayName,
    hasMediaCandidate,
    normalizeDroppedFileType,
    processFiles,
    splitFileName,
} from './processFiles'

test('splitFileName and getFileDisplayName handle normal, multi-dot, extensionless and dotfiles', () => {
    assert.deepEqual(splitFileName('report.pdf'), { name: 'report', extension: 'pdf' })
    assert.deepEqual(splitFileName('archive.tar.gz'), { name: 'archive.tar', extension: 'gz' })
    assert.deepEqual(splitFileName('Makefile'), { name: 'Makefile', extension: '' })
    assert.deepEqual(splitFileName('.gitignore'), { name: '.gitignore', extension: '' })

    assert.equal(getFileDisplayName({ name: 'report', extension: 'pdf' }), 'report.pdf')
    assert.equal(getFileDisplayName({ name: 'Makefile', extension: '' }), 'Makefile')
    assert.equal(getFileDisplayName({ name: '.gitignore', extension: '' }), '.gitignore')
    assert.equal(getFileDisplayName({ name: '粘贴的图片' }), '粘贴的图片')
})

test('normalizeDroppedFileType, hasMediaCandidate and buildChooseFileTypeTitle', () => {
    assert.equal(normalizeDroppedFileType('voice.slk', 'application/octet-stream'), 'audio/silk')
    assert.equal(normalizeDroppedFileType('voice.SILK', ''), 'audio/silk')
    assert.equal(normalizeDroppedFileType('voice.amr', ''), 'audio/amr')
    assert.equal(normalizeDroppedFileType('design.psd', 'image/vnd.adobe.photoshop'), '')
    assert.equal(normalizeDroppedFileType('icon.svg', 'image/svg+xml'), '')
    assert.equal(normalizeDroppedFileType('photo.png', 'image/png', true), '')
    assert.equal(normalizeDroppedFileType('photo.png', 'image/png', false), 'image/png')

    assert.equal(hasMediaCandidate([{ name: 'a.pdf', type: 'application/pdf' }]), false)
    assert.equal(hasMediaCandidate([{ name: 'a.psd', type: 'image/vnd.adobe.photoshop' }]), false)
    assert.equal(
        hasMediaCandidate([
            { name: 'a.pdf', type: 'application/pdf' },
            { name: 'b.png', type: 'image/png' },
        ]),
        true,
    )
    assert.equal(hasMediaCandidate([{ name: 'voice.slk', type: '' }]), true)
    assert.equal(hasMediaCandidate([{ name: 'clip.mp4', type: 'video/mp4' }]), true)

    assert.equal(buildChooseFileTypeTitle([{ name: 'a.png' }]), '选择文件 a.png 的发送方式')
    assert.equal(buildChooseFileTypeTitle([{ name: 'a.png' }, { name: 'b.pdf' }]), '选择 2 个文件的发送方式')
})

test('processFiles preserves all uploaded files, videos and audios instead of keeping only the last one', async () => {
    const imgBlob = new Blob([Buffer.from('fake-png')], { type: 'image/png' })
    const audioBlob = new Blob([Buffer.from('fake-audio')], { type: 'audio/mp3' })

    const processed = await processFiles([
        { name: 'pic', extension: 'png', size: imgBlob.size, type: 'image/png', blob: imgBlob, path: '/tmp/pic.png' },
        { name: 'doc1', extension: 'pdf', size: 1200, type: 'application/pdf', path: '/tmp/doc1.pdf' },
        { name: 'Makefile', extension: '', size: 300, type: '', path: '/tmp/Makefile' },
        { name: 'video', extension: 'mp4', size: 5000, type: 'video/mp4', path: '/tmp/video.mp4' },
        {
            name: 'voice',
            extension: 'mp3',
            size: audioBlob.size,
            type: 'audio/mp3',
            blob: audioBlob,
            path: '/tmp/voice.mp3',
        },
        { name: 'edited', extension: 'jpg', size: 100, type: 'image/jpeg', localUrl: 'https://example.com/a.jpg' },
    ])

    assert.equal(processed.media.length, 2)
    assert.ok(processed.media[0].b64?.startsWith('data:image/png;base64,'))
    assert.equal(processed.media[1].url, 'https://example.com/a.jpg')

    assert.equal(processed.audios.length, 1)
    assert.equal(processed.audios[0].file.path, '/tmp/voice.mp3')
    assert.ok(processed.audios[0].media.b64?.startsWith('data:audio;base64,'))

    assert.deepEqual(
        processed.uploadFiles.map((item) => ({ content: item.content, path: item.file.path })),
        [
            { content: 'doc1.pdf', path: '/tmp/doc1.pdf' },
            { content: 'Makefile', path: '/tmp/Makefile' },
            { content: 'video.mp4', path: '/tmp/video.mp4' },
        ],
    )
})

test('processFiles triggers warnLargeFile callback for oversized image and audio', async () => {
    const warnings: string[] = []
    const largeBuffer = Buffer.alloc(10_485_760)
    const largeImg = new Blob([largeBuffer], { type: 'image/png' })
    const largeAudio = new Blob([largeBuffer], { type: 'audio/wav' })

    await processFiles(
        [
            { name: 'big', extension: 'png', size: largeImg.size, type: 'image/png', blob: largeImg },
            { name: 'rec', extension: 'wav', size: largeAudio.size, type: 'audio/wav', blob: largeAudio },
        ],
        (msg) => warnings.push(msg),
    )

    assert.equal(warnings.length, 2)
})

test('buildSendMessagePayloads orders text+images first with replyMessage, then audios, then upload files', async () => {
    const imgBlob = new Blob([Buffer.from('img')], { type: 'image/png' })
    const audioBlob1 = new Blob([Buffer.from('a1')], { type: 'audio/ogg' })
    const audioBlob2 = new Blob([Buffer.from('a2')], { type: 'audio/ogg' })
    const replyMessage = { _id: 'reply-1', content: 'hi' }
    const room = { roomId: -12345 } as any

    const payloads = await buildSendMessagePayloads({
        content: '请查收',
        roomId: -12345,
        room,
        replyMessage,
        messageType: 'text',
        files: [
            { name: 'a', extension: 'pdf', size: 10, type: 'application/pdf', path: '/tmp/a.pdf' },
            { name: 'img', extension: 'png', size: imgBlob.size, type: 'image/png', blob: imgBlob },
            {
                name: 'v1',
                extension: 'ogg',
                size: audioBlob1.size,
                type: 'audio/ogg',
                blob: audioBlob1,
                path: '/tmp/v1.ogg',
            },
            { name: 'b', extension: 'zip', size: 20, type: 'application/zip', path: '/tmp/b.zip' },
            {
                name: 'v2',
                extension: 'ogg',
                size: audioBlob2.size,
                type: 'audio/ogg',
                blob: audioBlob2,
                path: '/tmp/v2.ogg',
            },
        ],
    })

    assert.equal(payloads.length, 5)
    // 第 1 条：图文消息携带回复与文本
    assert.equal(payloads[0].content, '请查收')
    assert.equal(payloads[0].file, null)
    assert.equal(payloads[0].media?.length, 1)
    assert.deepEqual(payloads[0].replyMessage, replyMessage)

    // 第 2、3 条：音频独立发出，不再重复携带 replyMessage
    assert.equal(payloads[1].file?.path, '/tmp/v1.ogg')
    assert.equal(payloads[1].replyMessage, null)
    assert.equal(payloads[2].file?.path, '/tmp/v2.ogg')

    // 第 4、5 条：普通文件逐个发出，各自携带完整文件名
    assert.equal(payloads[3].content, 'a.pdf')
    assert.equal(payloads[3].file?.path, '/tmp/a.pdf')
    assert.equal(payloads[3].replyMessage, null)
    assert.equal(payloads[4].content, 'b.zip')
    assert.equal(payloads[4].file?.path, '/tmp/b.zip')
})

test('buildSendMessagePayloads preserves replyMessage on first audio when there is no text or image', async () => {
    const audioBlob = new Blob([Buffer.from('a1')], { type: 'audio/ogg' })
    const replyMessage = { _id: 'reply-2', content: 'hello' }

    const payloads = await buildSendMessagePayloads({
        content: '',
        roomId: 10001,
        replyMessage,
        files: [
            {
                name: 'v1',
                extension: 'ogg',
                size: audioBlob.size,
                type: 'audio/ogg',
                blob: audioBlob,
                path: '/tmp/v1.ogg',
            },
            { name: 'doc', extension: 'txt', size: 10, type: 'text/plain', path: '/tmp/doc.txt' },
        ],
    })

    assert.equal(payloads.length, 2)
    assert.deepEqual(payloads[0].replyMessage, replyMessage)
    assert.equal(payloads[0].file?.path, '/tmp/v1.ogg')
    assert.equal(payloads[1].replyMessage, null)
    assert.equal(payloads[1].content, 'doc.txt')
})
