import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
    buildRoomActivityMap,
    compareContactsByActivity,
    matchesContactQuery,
    removeForwardTarget,
    toggleForwardTarget,
} from './forwardTarget'

test('buildRoomActivityMap 与 compareContactsByActivity 按置顶、活跃时间、中文名排序', () => {
    const activityMap = buildRoomActivityMap([
        { roomId: -101, index: 0, utime: 1000 },
        { roomId: -102, index: 1, utime: 500 },
        { roomId: -103, index: 0, utime: 3000 },
        { roomId: -104, index: 1, utime: 2000 },
    ])

    const items = [
        { id: -202, label: '设计组' },
        { id: -101, label: '老群' },
        { id: -201, label: '产品组' },
        { id: -102, label: '置顶较早' },
        { id: -103, label: '活跃群' },
        { id: -104, label: '置顶较新' },
        { id: -203, label: 'Alpha' },
    ]

    items.sort((a, b) => compareContactsByActivity(a, b, activityMap))

    assert.deepEqual(
        items.map((item) => item.id),
        [-104, -102, -103, -101, -201, -202, -203],
    )
})

test('compareContactsByActivity 在同名且无活跃记录时按 id 升序兜底', () => {
    const activityMap = buildRoomActivityMap([])
    const items = [
        { id: 300, label: '张三' },
        { id: 100, label: '张三' },
        { id: 200, label: '张三' },
    ]
    items.sort((a, b) => compareContactsByActivity(a, b, activityMap))
    assert.deepEqual(
        items.map((item) => item.id),
        [100, 200, 300],
    )
})

test('matchesContactQuery 支持空查询、子串、大小写不敏感、拼音与数字 ID', () => {
    assert.equal(matchesContactQuery('', ['张三']), true)
    assert.equal(matchesContactQuery('   ', ['张三']), true)
    assert.equal(matchesContactQuery('zhangsan', ['张三', '123456']), true)
    assert.equal(matchesContactQuery('ZS', ['张三', '123456']), true)
    assert.equal(matchesContactQuery('前端', ['前端交流群', '987654']), true)
    assert.equal(matchesContactQuery('9876', ['前端交流群', '987654']), true)
    assert.equal(matchesContactQuery('alice', ['Alice Smith']), true)
    assert.equal(matchesContactQuery('nomatch', ['张三', '123456']), false)
})

test('toggleForwardTarget 与 removeForwardTarget 按 id 不可变增删且不重复', () => {
    const initial = [{ id: 1, name: 'Alice' }]
    const added = toggleForwardTarget(initial, { id: -2, name: '产品群' })
    assert.deepEqual(added, [
        { id: 1, name: 'Alice' },
        { id: -2, name: '产品群' },
    ])
    assert.equal(initial.length, 1)

    const removedByToggle = toggleForwardTarget(added, { id: 1, name: 'Alice Renamed' })
    assert.deepEqual(removedByToggle, [{ id: -2, name: '产品群' }])

    const removedById = removeForwardTarget(added, -2)
    assert.deepEqual(removedById, [{ id: 1, name: 'Alice' }])
})
