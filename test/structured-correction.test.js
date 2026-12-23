import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'

import { XiaoGuangRuntime } from '../index.js'

const ROOT = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), '.test-tmp')
fs.mkdirSync(ROOT, { recursive: true })
after(() => { try { fs.rmdirSync(ROOT) } catch { /* temp may remain */ } })

test('structured correction carries fixed fields, keeps raw history, and is idempotent by correction_id', (t) => {
  const dir = path.join(ROOT, `structured-${randomUUID()}`)
  fs.mkdirSync(dir)
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const runtime = new XiaoGuangRuntime(dir)
  runtime.record('测试', '旧口径：三本账并列')
  const before = runtime.ledger.current()
  const target = before.self.memory.findIndex((item) => item.includes('旧口径'))
  assert.ok(target >= 0)
  const parentFile = path.join(dir, 'self', `${String(before.step).padStart(8, '0')}.json`)
  const parentBytes = fs.readFileSync(parentFile)
  const parentHash = createHash('sha256').update(parentBytes).digest('hex')

  const first = runtime.correctStructured({
    index: target + 1,
    text: '新口径：只听小光唯一根',
    source: 'dsh-selfnote',
    tick: 10,
    parent_hash: parentHash,
    supersedes: null,
    correction_id: 'cid-001',
  })
  assert.equal(first.duplicate, false)
  assert.equal(first.parentHash, parentHash)
  const rawRecord = JSON.parse(first.addedMemory.slice('更正元:'.length))
  assert.deepEqual(
    Object.keys(rawRecord).sort(),
    ['correction_id', 'parent_hash', 'source', 'supersedes', 'target', 'text', 'tick', 'time', 'version'].sort(),
  )
  assert.equal(rawRecord.correction_id, 'cid-001')
  assert.equal(rawRecord.parent_hash, parentHash)
  const afterFirst = runtime.ledger.current()
  assert.equal(afterFirst.self.memory.length, before.self.memory.length + 2)
  assert.equal(afterFirst.self.memory[target], before.self.memory[target])
  assert.equal(afterFirst.self.effectiveMemory()[target], '新口径：只听小光唯一根')
  assert.deepEqual(fs.readFileSync(parentFile), parentBytes)

  const replay = runtime.correctStructured({
    index: target + 1,
    text: '新口径：只听小光唯一根',
    source: 'dsh-selfnote',
    tick: 10,
    parent_hash: parentHash,
    supersedes: null,
    correction_id: 'cid-001',
  })
  assert.equal(replay.duplicate, true)
  assert.equal(runtime.ledger.current().self.memory.length, afterFirst.self.memory.length)
  assert.equal(fs.readdirSync(path.join(dir, 'self')).filter((name) => /^\d{8}\.json$/.test(name)).length, afterFirst.step)

  assert.throws(() => runtime.correctStructured({
    index: target + 1,
    text: '伪造父链',
    source: 'dsh-selfnote',
    tick: 11,
    parent_hash: '0'.repeat(64),
    correction_id: 'cid-bad-parent',
  }), /parent_hash/)
  assert.equal(runtime.ledger.current().self.memory.length, afterFirst.self.memory.length)
})
