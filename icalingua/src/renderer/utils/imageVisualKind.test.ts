import assert from 'node:assert/strict'
import test from 'node:test'
import Message from '@icalingua/types/Message'
import {
    buildGalleryViewerImageList,
    buildRoomViewerImageList,
    classifyMessageImage,
    isMessageImageSticker,
    matchesGalleryMode,
    resolveMessagePreviewImageUrl,
    shouldUseMessageImageThumbnail,
} from './imageVisualKind'

const createMessage = (_id: string | number, files: Message['files'], extra: Partial<Message> = {}): Message => ({
    _id,
    username: 'tester',
    content: '',
    files,
    ...extra,
})

test('isMessageImageSticker distinguishes stickers and photos accurately', () => {
    assert.equal(
        isMessageImageSticker({
            type: 'image/jpeg',
            url: 'https://gchat.qpic.cn/gchatpic_new/0/0-0-ABCD/0',
            isFace: true,
            width: 300,
            height: 300,
        }),
        true,
    )
    assert.equal(
        isMessageImageSticker({
            type: 'image/jpeg',
            url: 'https://example.com/sticker.png',
            asface: 1,
        }),
        true,
    )
    assert.equal(
        isMessageImageSticker({
            type: 'image/jpeg',
            url: 'https://example.com/sticker2.png',
            sub_type: 1,
        }),
        true,
    )
    assert.equal(
        isMessageImageSticker({
            type: 'image/jpeg',
            url: 'https://example.com/sticker3.png',
            subType: 'sticker',
        }),
        true,
    )
    assert.equal(
        isMessageImageSticker({
            type: 'image/webp',
            url: 'https://gxh.vip.qq.com/club/item/parcel/item/ab/abcdef0123456789/raw300.gif',
        }),
        true,
    )
    assert.equal(
        isMessageImageSticker({
            type: 'image/gif',
            url: 'https://example.com/meme.gif',
            width: 240,
            height: 240,
        }),
        true,
    )
    assert.equal(
        isMessageImageSticker({
            type: 'image/gif',
            url: 'https://example.com/unknown-size.gif',
        }),
        true,
    )
    assert.equal(
        isMessageImageSticker({
            type: 'image/gif',
            url: 'https://example.com/screencast.gif',
            width: 1280,
            height: 720,
        }),
        false,
    )
    assert.equal(
        isMessageImageSticker({
            type: 'image/webp',
            url: 'https://example.com/small-sticker.webp',
            width: 512,
            height: 512,
        }),
        true,
    )
    assert.equal(
        isMessageImageSticker({
            type: 'image/webp',
            url: 'https://example.com/large-photo.webp',
            width: 1200,
            height: 900,
        }),
        false,
    )
    assert.equal(
        classifyMessageImage({
            type: 'image/jpeg',
            url: 'https://gchat.qpic.cn/gchatpic_new/0/0-0-PHOTO/0',
            width: 1080,
            height: 1920,
            isFace: false,
        }),
        'photo',
    )
    assert.equal(
        isMessageImageSticker({
            type: 'video/mp4',
            url: 'https://example.com/video.mp4',
            isFace: true,
        }),
        false,
    )
    assert.equal(
        isMessageImageSticker({
            type: 'image/png',
            url: '   ',
            isFace: true,
        }),
        false,
    )
})

test('matchesGalleryMode filters photos and stickers correctly', () => {
    assert.equal(matchesGalleryMode(false, 'all'), true)
    assert.equal(matchesGalleryMode(true, 'all'), true)
    assert.equal(matchesGalleryMode(false, 'photos'), true)
    assert.equal(matchesGalleryMode(true, 'photos'), false)
    assert.equal(matchesGalleryMode(false, 'stickers'), false)
    assert.equal(matchesGalleryMode(true, 'stickers'), true)
})

test('buildRoomViewerImageList separates photos and stickers while preserving legacy and deleted behavior', () => {
    const stickerUrl = 'https://example.com/sticker.png'
    const photo1Url = 'https://example.com/photo1.jpg'
    const photo2Url = 'https://example.com/photo2.jpg'
    const deletedPhotoUrl = 'https://example.com/deleted.jpg'

    const messages: Message[] = [
        createMessage('m1', [{ type: 'image/jpeg', url: photo1Url, isFace: false }]),
        createMessage('m2', [{ type: 'image/png', url: stickerUrl, isFace: true }]),
        createMessage('m3', [{ type: 'image/jpeg', url: deletedPhotoUrl }], { deleted: true }),
        createMessage('m4', [], {
            file: { type: 'image/jpeg', url: photo2Url },
        }),
        createMessage('m5', [{ type: 'image/png', url: stickerUrl, isFace: true }]),
    ]

    const photoResult = buildRoomViewerImageList(messages, {
        url: photo1Url,
        messageId: 'm1',
        imageIndex: 0,
    })
    assert.deepEqual(photoResult, {
        targetUrl: `${photo1Url}&message_id=m1&img_index=0`,
        urlList: [`${photo1Url}&message_id=m1&img_index=0`, `${photo2Url}&message_id=m4&img_index=0`],
    })

    const stickerResult = buildRoomViewerImageList(messages, {
        url: stickerUrl,
        messageId: 'm5',
        imageIndex: 0,
    })
    assert.deepEqual(stickerResult, {
        targetUrl: `${stickerUrl}&message_id=m5&img_index=0`,
        urlList: [`${stickerUrl}&message_id=m2&img_index=0`, `${stickerUrl}&message_id=m5&img_index=0`],
    })

    const missingResult = buildRoomViewerImageList(messages, {
        url: 'https://example.com/missing.jpg',
        messageId: 'm404',
        imageIndex: 0,
    })
    assert.deepEqual(missingResult, {
        targetUrl: 'https://example.com/missing.jpg&message_id=m404&img_index=0',
        urlList: ['https://example.com/missing.jpg&message_id=m404&img_index=0'],
    })
})

test('buildGalleryViewerImageList separates photos and stickers and keeps duplicate URLs distinguishable', () => {
    const items = [
        { url: 'https://example.com/p1.jpg', isSticker: false, message: { _id: 'g1' }, imgIndex: 0 },
        { url: 'https://example.com/s.png', isSticker: true, message: { _id: 'g2' }, imgIndex: 0 },
        { url: 'https://example.com/p2.jpg', isSticker: false, message: { _id: 'g3' }, imgIndex: 0 },
        { url: 'https://example.com/s.png', isSticker: true, message: { _id: 'g4' }, imgIndex: 0 },
    ]

    assert.deepEqual(buildGalleryViewerImageList(items, items[0]), {
        targetUrl: 'https://example.com/p1.jpg&message_id=g1&img_index=0',
        urlList: [
            'https://example.com/p1.jpg&message_id=g1&img_index=0',
            'https://example.com/p2.jpg&message_id=g3&img_index=0',
        ],
    })

    assert.deepEqual(buildGalleryViewerImageList(items, items[3]), {
        targetUrl: 'https://example.com/s.png&message_id=g4&img_index=0',
        urlList: [
            'https://example.com/s.png&message_id=g2&img_index=0',
            'https://example.com/s.png&message_id=g4&img_index=0',
        ],
    })
})

test('resolveMessagePreviewImageUrl uses thumbnails for QQ photos and skips stickers/GIFs', () => {
    const ntPhoto = {
        type: 'image/jpeg',
        url: 'https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=EhQ123&spec=0',
        isFace: false,
    }
    assert.equal(shouldUseMessageImageThumbnail(ntPhoto, true), true)
    assert.equal(
        resolveMessagePreviewImageUrl(ntPhoto, true),
        'https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=EhQ123&spec=720',
    )
    assert.equal(resolveMessagePreviewImageUrl(ntPhoto, false), ntPhoto.url)

    const legacySticker = {
        type: 'image/jpeg',
        url: 'https://gchat.qpic.cn/gchatpic_new/0/0-0-STICKER/0',
        isFace: true,
    }
    assert.equal(shouldUseMessageImageThumbnail(legacySticker, true), false)
    assert.equal(resolveMessagePreviewImageUrl(legacySticker, true), legacySticker.url)

    const gifPhoto = {
        type: 'image/gif',
        url: 'https://gchat.qpic.cn/gchatpic_new/0/0-0-ANIM/0',
        width: 1280,
        height: 720,
    }
    assert.equal(shouldUseMessageImageThumbnail(gifPhoto, true), false)
    assert.equal(resolveMessagePreviewImageUrl(gifPhoto, true), gifPhoto.url)
})

test('viewer image list builders always normalize QQ thumbnail URLs back to original spec', () => {
    const ntThumb = 'https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=EhQ1&rkey=abc&spec=720'
    const ntOrig = 'https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=EhQ1&rkey=abc&spec=0'
    const legacyThumb = 'https://gchat.qpic.cn/gchatpic_new/0/0-0-PHOTO2/720'
    const legacyOrig = 'https://gchat.qpic.cn/gchatpic_new/0/0-0-PHOTO2/0'

    const messages: Message[] = [
        createMessage('m1', [{ type: 'image/jpeg', url: ntThumb, isFace: false }]),
        createMessage('m2', [{ type: 'image/jpeg', url: legacyThumb, isFace: false }]),
    ]
    assert.deepEqual(
        buildRoomViewerImageList(messages, {
            url: ntThumb,
            messageId: 'm1',
            imageIndex: 0,
        }),
        {
            targetUrl: `${ntOrig}&message_id=m1&img_index=0`,
            urlList: [`${ntOrig}&message_id=m1&img_index=0`, `${legacyOrig}&message_id=m2&img_index=0`],
        },
    )

    const galleryItems = [
        { url: ntThumb, isSticker: false, message: { _id: 'g1' }, imgIndex: 0 },
        { url: legacyThumb, isSticker: false, message: { _id: 'g2' }, imgIndex: 0 },
    ]
    assert.deepEqual(buildGalleryViewerImageList(galleryItems, galleryItems[0]), {
        targetUrl: `${ntOrig}&message_id=g1&img_index=0`,
        urlList: [`${ntOrig}&message_id=g1&img_index=0`, `${legacyOrig}&message_id=g2&img_index=0`],
    })
})
