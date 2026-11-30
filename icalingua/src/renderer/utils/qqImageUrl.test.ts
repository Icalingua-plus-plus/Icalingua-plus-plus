import assert from 'node:assert/strict'
import test from 'node:test'
import {
    extractNtPicParams,
    shouldUseQqImageThumbnail,
    supportsQqImageThumbnail,
    toQqImageOriginalUrl,
    toQqImageThumbnailUrl,
} from './qqImageUrl'

test('extractNtPicParams parses NT download links and preserves fallback appid', () => {
    assert.deepEqual(
        extractNtPicParams(
            'https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=EhQ123&rkey=CAQSKAB6%2B%2F%3D&spec=0',
        ),
        {
            fileId: 'EhQ123',
            appid: '1407',
        },
    )
    assert.deepEqual(extractNtPicParams('http://gchat.qpic.cn/download?FILEID=Abc%2B123'), {
        fileId: 'Abc+123',
        appid: '1407',
    })
    assert.equal(extractNtPicParams('https://multimedia.nt.qq.com.cn/download?appid=1407&spec=0'), null)
    assert.equal(extractNtPicParams('https://example.com/download?appid=1407&fileid=EhQ123'), null)
})

test('toQqImageThumbnailUrl and toQqImageOriginalUrl rewrite NT query spec without re-encoding rkey', () => {
    const rawRkey = 'CAQSKAB6+/=abc%2B%2F'
    const ntWithoutSpec = `https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=EhQ123&rkey=${rawRkey}#frag`
    assert.equal(
        toQqImageThumbnailUrl(ntWithoutSpec),
        `https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=EhQ123&rkey=${rawRkey}&spec=720#frag`,
    )
    assert.equal(
        toQqImageOriginalUrl(ntWithoutSpec),
        `https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=EhQ123&rkey=${rawRkey}&spec=0#frag`,
    )

    const ntDuplicateSpec = `https://gchat.qpic.cn/download?appid=1406&SPEC=0&fileid=EhQ456&spec=198&rkey=${rawRkey}`
    assert.equal(
        toQqImageThumbnailUrl(ntDuplicateSpec),
        `https://gchat.qpic.cn/download?appid=1406&spec=720&fileid=EhQ456&rkey=${rawRkey}`,
    )
    assert.equal(
        toQqImageOriginalUrl(toQqImageThumbnailUrl(ntDuplicateSpec)),
        `https://gchat.qpic.cn/download?appid=1406&spec=0&fileid=EhQ456&rkey=${rawRkey}`,
    )
})

test('toQqImageThumbnailUrl and toQqImageOriginalUrl rewrite legacy qpic path spec', () => {
    const legacyGroup = 'https://gchat.qpic.cn/gchatpic_new/0/0-0-ABCDEF/0?term=2#view'
    assert.equal(toQqImageThumbnailUrl(legacyGroup), 'https://gchat.qpic.cn/gchatpic_new/0/0-0-ABCDEF/720?term=2#view')
    assert.equal(toQqImageOriginalUrl('https://gchat.qpic.cn/gchatpic_new/0/0-0-ABCDEF/720?term=2#view'), legacyGroup)

    const legacyC2c = 'http://c2cpicdw.qpic.cn/offpic_new/12345/12345-0-XYZ/198'
    assert.equal(toQqImageThumbnailUrl(legacyC2c), 'http://c2cpicdw.qpic.cn/offpic_new/12345/12345-0-XYZ/720')
    assert.equal(toQqImageOriginalUrl(legacyC2c), 'http://c2cpicdw.qpic.cn/offpic_new/12345/12345-0-XYZ/0')
})

test('unsupported URLs are not rewritten', () => {
    const unsupported = [
        '',
        'file:///tmp/photo.jpg',
        'content://media/external/images/media/1',
        'data:image/png;base64,AAAA',
        'blob:https://localhost/uuid',
        'https://gdynamic.qpic.cn/gdynamic/abc/0',
        'https://example.com/image.png?spec=0',
        'https://multimedia.nt.qq.com.cn/download?appid=1407&spec=0',
    ]
    for (const url of unsupported) {
        assert.equal(supportsQqImageThumbnail(url), false)
        assert.equal(toQqImageThumbnailUrl(url), url)
        assert.equal(toQqImageOriginalUrl(url), url)
    }
})

test('shouldUseQqImageThumbnail skips disabled setting, stickers, and GIFs', () => {
    const photoUrl = 'https://multimedia.nt.qq.com.cn/download?appid=1407&fileid=EhQ123&spec=0'
    assert.equal(shouldUseQqImageThumbnail({ url: photoUrl, type: 'image/jpeg', isSticker: false }, true), true)
    assert.equal(shouldUseQqImageThumbnail({ url: photoUrl, type: 'image/jpeg', isSticker: false }, false), false)
    assert.equal(shouldUseQqImageThumbnail({ url: photoUrl, type: 'image/jpeg', isSticker: true }, true), false)
    assert.equal(shouldUseQqImageThumbnail({ url: photoUrl, type: 'image/gif', isSticker: false }, true), false)
    assert.equal(
        shouldUseQqImageThumbnail({ url: photoUrl, type: 'image/jpeg', name: 'anim.GIF', isSticker: false }, true),
        false,
    )
})
