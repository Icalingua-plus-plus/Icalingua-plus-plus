import assert from 'node:assert/strict'
import test from 'node:test'
import Message from '@icalingua/types/Message'
import { MessagePagination } from '@icalingua/types/MessagePage'
import {
    createGalleryViewerHistoryContext,
    createRoomViewerHistoryContext,
    createViewerHistorySession,
    getViewerImageDedupeKey,
    loadOlderViewerImagesPage,
} from './imageViewerHistory'

const createMessage = (
    _id: string | number,
    time: number,
    files: Message['files'],
    extra: Partial<Message> = {},
): Message => ({
    _id,
    time,
    username: 'tester',
    content: '',
    files,
    ...extra,
})

test('createRoomViewerHistoryContext uses oldest message cursor and detects photo vs sticker', () => {
    const messages: Message[] = [
        createMessage('m2', 2000, [{ type: 'image/png', url: 'https://example.com/s.png', isFace: true }]),
        createMessage('m1', 1000, [{ type: 'image/jpeg', url: 'https://example.com/p1.jpg', isFace: false }]),
    ]

    const photoCtx = createRoomViewerHistoryContext(-100, messages, {
        url: 'https://example.com/p1.jpg',
        messageId: 'm1',
        imageIndex: 0,
    })
    assert.deepEqual(photoCtx, {
        roomId: -100,
        olderDirection: 'prev',
        visualKind: 'photo',
        pagination: { time: 1000, id: 'm1', roomId: -100, offset: 0 },
        endTime: 1000,
        excludeDeleted: true,
    })

    const stickerCtx = createRoomViewerHistoryContext(-100, messages, {
        url: 'https://example.com/s.png',
        messageId: 'm2',
        imageIndex: 0,
    })
    assert.equal(stickerCtx?.visualKind, 'sticker')

    assert.equal(createRoomViewerHistoryContext(0, messages, { url: '', messageId: 'm1', imageIndex: 0 }), null)
    assert.equal(createRoomViewerHistoryContext(-100, [], { url: '', messageId: 'm1', imageIndex: 0 }), null)
    assert.equal(
        createRoomViewerHistoryContext(-100, [createMessage('m0', 0, [])], {
            url: '',
            messageId: 'm0',
            imageIndex: 0,
        }),
        null,
    )
})

test('createGalleryViewerHistoryContext respects noMore and preserves endTime', () => {
    assert.equal(
        createGalleryViewerHistoryContext(-100, {
            isSticker: false,
            nextPage: 30,
            noMore: true,
        }),
        null,
    )

    assert.deepEqual(
        createGalleryViewerHistoryContext(-100, {
            isSticker: true,
            nextPage: { time: 5000, id: 'g1', roomId: -100, offset: 30 },
            endTime: 9000,
            noMore: false,
        }),
        {
            roomId: -100,
            olderDirection: 'next',
            visualKind: 'sticker',
            pagination: { time: 5000, id: 'g1', roomId: -100, offset: 30 },
            endTime: 9000,
            excludeDeleted: false,
        },
    )
})

test('loadOlderViewerImagesPage orders room history oldest-to-newest, skips deleted, and dedupes across rkey changes', async () => {
    const initialNtOld =
        'https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=F1&rkey=old&spec=0&message_id=m10&img_index=0'
    assert.equal(getViewerImageDedupeKey(initialNtOld), 'msg:m10:0')

    const context = createRoomViewerHistoryContext(
        -100,
        [createMessage('m10', 10000, [{ type: 'image/jpeg', url: 'https://example.com/p10.jpg', isFace: false }])],
        { url: 'https://example.com/p10.jpg', messageId: 'm10', imageIndex: 0 },
    )!
    const session = createViewerHistorySession(context, [initialNtOld])

    const calls: Array<{ roomId: number; pagination: MessagePagination; endTime?: number }> = []
    const result = await loadOlderViewerImagesPage(session, async (roomId, pagination, endTime) => {
        calls.push({ roomId, pagination, endTime })
        // 数据库按时间倒序返回（新 -> 旧）
        return [
            // 与 initial 同一条消息但 rkey 变更（模拟旧 Bridge offset 回退时再次返回）
            createMessage('m10', 10000, [
                {
                    type: 'image/jpeg',
                    url: 'https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=F1&rkey=new&spec=720',
                    isFace: false,
                },
            ]),
            createMessage('m9', 9000, [{ type: 'image/jpeg', url: 'https://example.com/deleted.jpg', isFace: false }], {
                deleted: true,
            }),
            createMessage('m8', 8000, [{ type: 'image/png', url: 'https://example.com/sticker.png', isFace: true }]),
            createMessage('m7', 7000, [
                { type: 'image/jpeg', url: 'https://example.com/p7_0.jpg', isFace: false },
                { type: 'image/jpeg', url: 'https://example.com/p7_1.jpg', isFace: false },
            ]),
            createMessage('m6', 6000, [{ type: 'image/jpeg', url: 'https://example.com/p6.jpg', isFace: false }]),
        ]
    })

    assert.equal(calls.length, 1)
    assert.equal(result.hasMore, true)
    assert.equal(result.reachedScanLimit, false)
    // 应反转为旧 -> 新，且单条消息内多图保持 0 -> 1 顺序
    assert.deepEqual(result.urls, [
        'https://example.com/p6.jpg&message_id=m6&img_index=0',
        'https://example.com/p7_0.jpg&message_id=m7&img_index=0',
        'https://example.com/p7_1.jpg&message_id=m7&img_index=1',
    ])
    assert.deepEqual(session.pagination, { time: 6000, id: 'm6', roomId: -100, offset: 5 })
})

test('loadOlderViewerImagesPage keeps gallery descending order', async () => {
    const context = createGalleryViewerHistoryContext(-100, {
        isSticker: false,
        nextPage: 2,
        noMore: false,
    })!
    const session = createViewerHistorySession(context, [])

    const result = await loadOlderViewerImagesPage(session, async () => [
        createMessage('g2', 2000, [{ type: 'image/jpeg', url: 'https://example.com/g2.jpg', isFace: false }]),
        createMessage('g1', 1000, [{ type: 'image/jpeg', url: 'https://example.com/g1.jpg', isFace: false }]),
    ])

    assert.deepEqual(result.urls, [
        'https://example.com/g2.jpg&message_id=g2&img_index=0',
        'https://example.com/g1.jpg&message_id=g1&img_index=0',
    ])
})

test('loadOlderViewerImagesPage skips mismatched pages and respects maxScanPages', async () => {
    const context = createRoomViewerHistoryContext(
        -100,
        [createMessage('m100', 100000, [{ type: 'image/jpeg', url: 'https://example.com/p.jpg', isFace: false }])],
        { url: 'https://example.com/p.jpg', messageId: 'm100', imageIndex: 0 },
    )!
    const session = createViewerHistorySession(context, [])

    let pageCall = 0
    const fetchStub = async (): Promise<Message[]> => {
        pageCall++
        if (pageCall <= 3) {
            return [
                createMessage(`s${pageCall}`, 100000 - pageCall * 1000, [
                    { type: 'image/png', url: 'https://example.com/sticker.png', isFace: true },
                ]),
            ]
        }
        return [
            createMessage('p_old', 50000, [
                { type: 'image/jpeg', url: 'https://example.com/found.jpg', isFace: false },
            ]),
        ]
    }

    // maxScanPages = 2 时前两页全为表情包，应停止并报告 reachedScanLimit = true 且 hasMore = true
    const firstTry = await loadOlderViewerImagesPage(session, fetchStub, 2)
    assert.deepEqual(firstTry, { urls: [], hasMore: true, reachedScanLimit: true })

    // 继续查询应从第 3 页继续扫描直到第 4 页找到照片
    const secondTry = await loadOlderViewerImagesPage(session, fetchStub, 5)
    assert.deepEqual(secondTry, {
        urls: ['https://example.com/found.jpg&message_id=p_old&img_index=0'],
        hasMore: true,
        reachedScanLimit: false,
    })

    // 最终返回空页时标记 hasMore = false
    const emptyEnd = await loadOlderViewerImagesPage(session, async () => [])
    assert.deepEqual(emptyEnd, { urls: [], hasMore: false, reachedScanLimit: false })
})

test('loadOlderViewerImagesPage terminates safely if pagination stops advancing', async () => {
    const context = createRoomViewerHistoryContext(
        -100,
        [createMessage('m10', 1000, [{ type: 'image/jpeg', url: 'https://example.com/p.jpg', isFace: false }])],
        { url: 'https://example.com/p.jpg', messageId: 'm10', imageIndex: 0 },
    )!
    const session = createViewerHistorySession(context, [])

    let calls = 0
    const res = await loadOlderViewerImagesPage(session, async () => {
        calls++
        // 模拟后端异常返回与当前游标完全相同的最后一条消息，验证不会陷入死循环
        return [createMessage('m10', 1000, [{ type: 'image/png', url: 'https://example.com/s.png', isFace: true }])]
    })
    assert.equal(calls, 1)
    assert.equal(res.urls.length, 0)
    assert.equal(res.hasMore, false)
})
