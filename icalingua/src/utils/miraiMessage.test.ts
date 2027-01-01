import assert from 'node:assert/strict'
import test from 'node:test'
import { getHikariaMarkdown, getMiraiEqq, HIKARIA_MIRAI_MAX_MARKDOWN_CHARS } from './miraiMessage'

test('getMiraiEqq returns eqq object safely and null for non-eqq payloads', () => {
    assert.equal(getMiraiEqq(null), null)
    assert.equal(getMiraiEqq(undefined), null)
    assert.equal(getMiraiEqq({ hikaria: { v: 1, markdown: '**hi**' } }), null)
    assert.equal(getMiraiEqq({ eqq: null } as any), null)
    assert.deepEqual(getMiraiEqq({ eqq: { type: 'tg', version: 2 } }), { type: 'tg', version: 2 })
})

test('getHikariaMarkdown resolves hikaria/hikari namespaces and truncates oversized markdown', () => {
    assert.equal(getHikariaMarkdown(null), null)
    assert.equal(getHikariaMarkdown({ eqq: { type: 'tg' } }), null)
    assert.equal(getHikariaMarkdown({ hikaria: { v: 1, markdown: '   ' } }), null)
    assert.equal(getHikariaMarkdown({ hikaria: { v: 1, markdown: '# 标题\n**粗体**' } }), '# 标题\n**粗体**')
    assert.equal(getHikariaMarkdown({ hikari: { markdown: '`ok`' } }), '`ok`')
    assert.equal(getHikariaMarkdown({ Hikaria: { markdown: '*italic*' } } as any), '*italic*')
    assert.equal(getHikariaMarkdown({ Hikari: { markdown: 'hi' } } as any), 'hi')

    const long = 'a'.repeat(HIKARIA_MIRAI_MAX_MARKDOWN_CHARS + 50)
    assert.equal(getHikariaMarkdown({ hikaria: { markdown: long } })?.length, HIKARIA_MIRAI_MAX_MARKDOWN_CHARS)
})
