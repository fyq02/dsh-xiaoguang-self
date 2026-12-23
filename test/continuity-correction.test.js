import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'

import { CorrectionPlugin, Self, XiaoGuangRuntime } from '../index.js'
import { CORRECTION_TOOL_NAME, MAX_CORRECTION_CHARS, createCorrectTool } from '../src/tools.js'

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TEST_ROOT = path.join(PACKAGE_ROOT, '.test-tmp')
fs.mkdirSync(TEST_ROOT, { recursive: true })
after(() => { try { fs.rmdirSync(TEST_ROOT) } catch { /* failed tests may leave inspection files */ } })
function freshRoot(t) {
  const root = path.join(TEST_ROOT, `correction-${randomUUID()}`)
  fs.mkdirSync(root)
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}
const meta = (tick = 1, extra = {}) => ({
  source: 'test', tick, time: '2026-12-22T00:00:00.000Z', parent_hash: 'a'.repeat(64),
  supersedes: null, correction_id: `test-${tick}`, ...extra,
})

test('continuity is prefix inclusion; equality only compares one snapshot', () => {
  const base = new Self()
  const grown = base.grow('今天吃了白饭')
  const fork = base.grow('今天吃了面条')
  assert.ok(grown.is_continuation_of(base))
  assert.ok(grown.includes(base))
  assert.ok(!grown.is_same_person(base))
  assert.ok(!base.is_continuation_of(grown))
  assert.ok(!grown.is_continuation_of(fork))
  assert.ok(!grown.is_continuation_of(null))
})

test('structured CorrectionPlugin only appends; raw old entries stay frozen; legacy raw records remain readable', () => {
  // 历史旧账：裸更正只作为已存在的 raw 数据被解析，不经过任何写入口。
  const legacy = new Self('我', ['我', '今天吃了白饭', '我最讨厌白饭', '成为更正', '更正:第3条:其实我最喜欢吃白饭了'])
  assert.equal(legacy.memory[4], '更正:第3条:其实我最喜欢吃白饭了')
  assert.equal(legacy.effectiveMemory()[2], '其实我最喜欢吃白饭了')
  assert.deepEqual([...legacy.memory], ['我', '今天吃了白饭', '我最讨厌白饭', '成为更正', '更正:第3条:其实我最喜欢吃白饭了'])

  const base = new Self().grow('我最讨厌白饭')
  const rawBefore = [...base.memory]
  const plugin = new CorrectionPlugin(base)
  const before = plugin.sub
  const after = plugin.act({ index: 2, text: '其实我喜欢白饭', meta: meta(7) })
  assert.equal(plugin.name, '更正')
  assert.deepEqual([...before.memory], ['我', '我最讨厌白饭', '成为更正'])
  assert.ok(after.memory[3].startsWith('更正元:{'))
  assert.equal(JSON.parse(after.memory[3].slice('更正元:'.length)).parent_hash, 'a'.repeat(64))
  assert.deepEqual([...base.memory], rawBefore)
  assert.equal(plugin.sub, before)
  assert.ok(Object.isFrozen(base.memory) && Object.isFrozen(after.memory))
  assert.ok(after.is_continuation_of(base) && !after.is_same_person(base))
  const effective = after.effectiveMemory()
  assert.ok(Object.isFrozen(effective))
  assert.equal(effective[1], '其实我喜欢白饭')
  assert.ok(!effective.includes('我最讨厌白饭'))
  assert.ok(effective.some((item) => item.startsWith('已更正记录:')))
  assert.equal(after.memory[1], '我最讨厌白饭')
})

test('legacy bare writes are rejected; invalid structured corrections do not grow', () => {
  const base = new Self().grow('一件事')
  const plugin = new CorrectionPlugin(base)
  assert.throws(() => plugin.act({ index: 2, text: '裸写' }), (error) => error.code === 'MNEMON_LEGACY_CORRECTION_WRITE_FORBIDDEN')
  assert.deepEqual([...plugin.sub.memory], ['我', '一件事', '成为更正'])
  for (const index of [0, -1, 1.5, 3, '2', NaN]) {
    assert.throws(() => new CorrectionPlugin(base).act({ index, text: '更正', meta: meta() }), RangeError)
  }
  for (const text of ['', '   ']) assert.throws(() => new CorrectionPlugin(base).act({ index: 2, text, meta: meta() }), RangeError)
  assert.throws(() => new CorrectionPlugin(base).act({ index: 2, text: '更正', meta: { ...meta(), parent_hash: '' } }), /parent_hash/)
  assert.throws(() => new CorrectionPlugin(base).act(null), TypeError)
})

test('runtime requires explicit parent hash; stale or missing writes append nothing; correction ids are idempotent', (t) => {
  const dir = freshRoot(t)
  const runtime = new XiaoGuangRuntime(dir)
  runtime.record('测试', '旧口径')
  const before = runtime.ledger.current()
  const target = before.self.memory.findIndex((item) => item.includes('旧口径')) + 1
  assert.throws(() => runtime.correct(target, '旧接口不再自动升级写入'), (error) => error.code === 'XIAOGUANG_LEGACY_WRITE_FORBIDDEN')
  const parent = runtime.headHash()
  assert.throws(() => runtime.correctStructured({ index: target, text: '缺父哈希', source: 'test', tick: 1, correctionId: 'missing-parent' }), (error) => error.code === 'CORRECTION_STALE')
  assert.throws(() => runtime.correctStructured({ index: target, text: '错父哈希', source: 'test', tick: 2, parent_hash: '0'.repeat(64), correctionId: 'wrong-parent' }), (error) => error.code === 'CORRECTION_STALE')
  assert.equal(runtime.ledger.current().step, before.step)
  const first = runtime.correctStructured({ index: target, text: '新口径', source: 'test', tick: 3, parent_hash: parent, correctionId: 'cid-1' })
  assert.equal(first.duplicate, false)
  assert.equal(runtime.ledger.current().self.memory[target - 1], before.self.memory[target - 1])
  assert.equal(runtime.ledger.current().self.effectiveMemory()[target - 1], '新口径')
  const afterFirst = runtime.ledger.current()
  const replay = runtime.correctStructured({ index: target, text: '新口径', source: 'test', tick: 3, parent_hash: parent, correctionId: 'cid-1' })
  assert.equal(replay.duplicate, true)
  assert.equal(runtime.ledger.current().step, afterFirst.step)
})

test('legacy bare then structured correction: later wins, overwritten original does not reappear', (t) => {
  const dir = freshRoot(t)
  const runtime = new XiaoGuangRuntime(dir)
  const base = new Self()
  runtime.ledger.append(base, 0, base.grow('旧原文').grow('成为更正').grow('更正:第2条:旧裸更正说法'))
  const historicalRaw = [...runtime.ledger.current().self.memory]
  assert.equal(runtime.ledger.current().self.effectiveMemory()[1], '旧裸更正说法')
  const result = runtime.correctStructured({ index: 2, text: '新的结构化更正说法', source: 'test', tick: 9, parent_hash: runtime.headHash(), supersedes: 'legacy:2', correctionId: 'cid-legacy-next' })
  assert.equal(result.duplicate, false)
  const current = runtime.ledger.current().self
  assert.deepEqual([...current.memory].slice(0, historicalRaw.length), historicalRaw)
  const effective = [...current.effectiveMemory()]
  assert.equal(effective[1], '新的结构化更正说法')
  assert.ok(!effective.includes('旧裸更正说法'))
  assert.ok(!effective.some((item) => item.includes('旧裸更正说法')))
  assert.ok(current.memory.some((item) => item === '更正:第2条:旧裸更正说法'))
})

test('tool uses structured path, validates input and renders new receipt', (t) => {
  const dir = freshRoot(t)
  const runtime = new XiaoGuangRuntime(dir)
  runtime.archive('旧原文')
  const tool = createCorrectTool(runtime)
  assert.equal(tool.name, CORRECTION_TOOL_NAME)
  const value = tool.execute({ index: 3, text: '工具更正后的说法' })
  assert.equal(value.duplicate, false)
  const record = JSON.parse(value.addedMemory.slice('更正元:'.length))
  assert.equal(record.source, 'tool:xiaoguang_correct')
  assert.equal(record.parent_hash, createHashHex(dir, value.selfStep - 1))
  assert.match(JSON.stringify(tool.output.render({}, value)), /更正/)
  // 同一次工具调用的重放/重试：重新进入 execute（甚至基于已变化的新头）仍派生同一 correction_id，命中幂等，不追加快照。
  const stepAfterFirst = runtime.ledger.current().step
  const replay = tool.execute({ index: 3, text: '工具更正后的说法' })
  assert.equal(replay.duplicate, true)
  assert.equal(replay.correctionId, value.correctionId)
  assert.equal(replay.addedMemory, value.addedMemory)
  assert.equal(runtime.ledger.current().step, stepAfterFirst)
  assert.match(JSON.stringify(tool.output.render({}, replay)), /未追加新快照/)
  // 不同更正意图得到不同 ID。
  const another = tool.execute({ index: 3, text: '另一种更正意图' })
  assert.notEqual(another.correctionId, value.correctionId)
  assert.equal(another.duplicate, false)
  assert.throws(() => tool.execute({ index: 1, text: '' }), RangeError)
  assert.throws(() => tool.execute({ index: 1, text: 'x'.repeat(MAX_CORRECTION_CHARS + 1) }), RangeError)
})

function createHashHex(dir, previousStep) {
  return createHash('sha256').update(fs.readFileSync(path.join(dir, 'self', `${String(previousStep).padStart(8, '0')}.json`))).digest('hex')
}
