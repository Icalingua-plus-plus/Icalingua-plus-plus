import assert from 'node:assert/strict'
import test from 'node:test'
import { roomMenuLabel } from './roomMenuLabel'

test('Windows keeps the room name and number while removing complete emoji sequences', () => {
    assert.equal(
        roomMenuLabel('<$ń>这是一个测试群哼哼啊啊啊🐎🐎', -582258346, 'win32'),
        '<$ń>这是一个测试群哼哼啊啊啊(582258346)',
    )
    assert.equal(roomMenuLabel('小林👋🏽🇨🇳👨‍👩‍👧‍👦🏳️‍🌈❤️1️⃣', 123, 'win32'), '小林(123)')
    assert.equal(roomMenuLabel('🐎🐎', -456, 'win32'), '(456)')
})

test('ordinary numbers, punctuation, text symbols and CJK characters survive', () => {
    const name = '第2组 #123 * © ™ 𠀀'
    assert.equal(roomMenuLabel(name, -42, 'win32'), name + '(42)')
})

test('other platforms keep the original menu label', () => {
    for (const platform of ['darwin', 'linux'] as const) {
        assert.equal(roomMenuLabel('测试🐎', -123, platform), '测试🐎(123)')
    }
})
