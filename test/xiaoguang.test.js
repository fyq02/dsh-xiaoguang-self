import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'

import { apply, inject, name } from '../index.js'
import {
  ArchiveCorrupted,
  ArchivePlugin,
  ArchiveStore,
  InvalidDocumentId,
  KeyError,
  RecallPlugin,
  Self,
  SelfLedger,
  XiaoGuangRuntime,
} from '../index.js'
import {
  ARCHIVE_TOOL_NAME,
  CORRECTION_TOOL_NAME,
  MAX_MEMORY_PREVIEW_CHARS,
  MAX_RECALL_PREVIEW_CHARS,
  READ_MEMORY_TOOL_NAME,
  RECALL_TOOL_NAME,
  createArchiveTool,
  createRecallTool,
} from '../src/tools.js'

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TEST_ROOT = path.join(PACKAGE_ROOT, '.test-tmp')
fs.mkdirSync(TEST_ROOT, { recursive: true })

after(() => {
  try { fs.rmdirSync(TEST_ROOT) } catch { /* a failed test may leave files for inspection */ }
})

function freshRoot(t) {
  const root = path.join(TEST_ROOT, `case-${randomUUID()}`)
  fs.mkdirSync(root)
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}

function snapshotFiles(root) {
  return fs.readdirSync(path.join(root, 'self')).filter(item => item.endsWith('.json')).sort()
}

test('ArchivePlugin passes the four assertions of section 8', t => {
  const root = freshRoot(t)
  const store = new ArchiveStore(root)
  const base = new Self()
  const plugin = new ArchivePlugin(base, store)
  const before = plugin.sub

  const after = plugin.act('某事件')

  assert.deepEqual(before.memory, plugin.sub.memory)
  assert.ok(after.includes(before))
  assert.equal(after.memory.length, before.memory.length + 1)
  assert.ok(after.is_same_person(after))

  assert.deepEqual([...base.memory], ['我'])
  assert.deepEqual([...before.memory], ['我', '成为存档'])
  assert.ok(Object.isFrozen(base.memory))
  assert.ok(Object.isFrozen(before.memory))
  assert.ok(Object.isFrozen(after.memory))
  assert.equal(after.name, '存档')
  assert.equal(after.parent, before)
  assert.notEqual(after, before)
  const docId = ArchiveStore.digest('某事件')
  assert.deepEqual([...after.memory], ['我', '成为存档', `存档:${docId}`])
  assert.equal(store.get(docId), '某事件')
})

test('RecallPlugin passes the four assertions of section 8', t => {
  const store = new ArchiveStore(freshRoot(t))
  const text = '🐋'.repeat(50) + '\n\n结尾'
  const docId = store.put(text)
  const base = new Self()
  const plugin = new RecallPlugin(base, store, 5)
  const before = plugin.sub

  const after = plugin.act(docId)

  assert.deepEqual(before.memory, plugin.sub.memory)
  assert.ok(after.includes(before))
  assert.equal(after.memory.length, before.memory.length + 1)
  assert.ok(after.is_same_person(after))
  assert.deepEqual([...before.memory], ['我', '成为回想'])
  assert.equal(after.memory.at(-1), `想起:${docId.slice(0, 12)}:🐋🐋🐋🐋🐋…`)
  assert.ok(!after.memory.at(-1).includes('\uFFFD'))
  assert.equal(after.name, '回想')
  assert.equal(after.parent, before)
})

test('old Selves stay frozen and repeated acts branch from the same sub', t => {
  const store = new ArchiveStore(freshRoot(t))
  const base = new Self()
  const plugin = new ArchivePlugin(base, store)
  const before = plugin.sub
  const first = plugin.act('第一件事')
  const second = plugin.act('第二件事')

  assert.deepEqual([...base.memory], ['我'])
  assert.deepEqual([...before.memory], ['我', '成为存档'])
  assert.deepEqual([...plugin.sub.memory], [...before.memory])
  assert.deepEqual([...first.memory], ['我', '成为存档', `存档:${ArchiveStore.digest('第一件事')}`])
  assert.deepEqual([...second.memory], ['我', '成为存档', `存档:${ArchiveStore.digest('第二件事')}`])
  assert.equal(first.parent, before)
  assert.equal(second.parent, before)
  assert.throws(() => before.memory.push('篡改'), TypeError)
  assert.deepEqual([...before.memory], ['我', '成为存档'])
})

test('identity is memory equality and inclusion is prefix equality', () => {
  const base = new Self()
  const after = base.grow('一件事')
  const sameMemoryOtherName = new Self('别的名字', after.memory)

  assert.ok(after.is_same_person(sameMemoryOtherName))
  assert.ok(sameMemoryOtherName.is_same_person(after))
  assert.ok(after.includes(base))
  assert.ok(!after.is_same_person(base))
  assert.ok(!base.includes(after))
  assert.ok(!after.is_same_person(null))
})

test('ArchiveStore deduplicates, round-trips exactly and detects tampering', t => {
  const root = freshRoot(t)
  const store = new ArchiveStore(root)
  const texts = ['第一行\n第二行', 'emoji 🐋 与标点，原样返回', '  前后空白也保留  ']

  const ids = texts.map(text => store.put(text))
  assert.equal(new Set(ids).size, texts.length)
  assert.equal(store.put(texts[0]), ids[0])
  assert.equal(fs.readdirSync(store.docsDir).filter(item => item.endsWith('.md')).length, texts.length)
  texts.forEach((text, index) => assert.equal(store.get(ids[index]), text))

  const target = store.documentPath(ids[0])
  const original = fs.readFileSync(target)
  fs.writeFileSync(target, Buffer.from('被改过的正文', 'utf8'))
  assert.throws(() => store.get(ids[0]), ArchiveCorrupted)
  fs.writeFileSync(target, original)
  assert.equal(store.get(ids[0]), texts[0])
})

test('ArchiveStore rejects missing and invalid ids and non-string input without writing', t => {
  const root = freshRoot(t)
  const store = new ArchiveStore(root)

  assert.throws(() => store.get(ArchiveStore.digest('从未存过')), KeyError)
  for (const bad of ['', '..', 'not-a-hash', 'A'.repeat(64)]) {
    assert.throws(() => store.get(bad), InvalidDocumentId)
  }
  const hugeBadId = 'x'.repeat(100_000)
  const bounded = (() => {
    try { store.get(hugeBadId) } catch (error) { return error }
    assert.fail('expected InvalidDocumentId')
  })()
  assert.ok(bounded instanceof InvalidDocumentId)
  assert.ok(bounded.message.length < 300)
  assert.ok(!bounded.message.includes(hugeBadId))
  assert.match(bounded.message, /共 100000 个 UTF-16 单元/)
  assert.throws(() => store.put({ not: 'text' }), TypeError)
  assert.throws(() => ArchiveStore.digest(null), TypeError)
  assert.deepEqual(fs.readdirSync(store.docsDir), [])
})

test('RecallPlugin normalizes preview whitespace, keeps text intact and validates size', t => {
  const store = new ArchiveStore(freshRoot(t))
  const docId = store.put('短\t\n文本')

  const short = new RecallPlugin(new Self(), store, 20).act(docId)
  assert.ok(short.memory.at(-1).endsWith(':短 文本'))
  assert.ok(!short.memory.at(-1).endsWith('…'))
  assert.equal(store.get(docId), '短\t\n文本')

  for (const bad of [0, -1, 1.5, '10', true, NaN]) {
    assert.throws(() => new RecallPlugin(new Self(), store, bad), RangeError)
  }
  assert.throws(() => store.put(123), TypeError)
})

test('XiaoGuangRuntime persists a growing Self across instances and snapshots stay immutable', t => {
  const root = freshRoot(t)
  const runtime = new XiaoGuangRuntime(root)

  const first = runtime.archive('第一件事很重要')
  assert.equal(first.selfStep, 1)
  assert.equal(first.previousMemoryCount, 1)
  assert.equal(first.memoryCount, 3)
  assert.equal(first.addedMemory, `存档:${first.docId}`)
  assert.equal(first.chars, 7)
  assert.ok(fs.existsSync(first.path))
  assert.deepEqual(snapshotFiles(root), ['00000001.json'])

  const snapshotOnePath = path.join(root, 'self', '00000001.json')
  const snapshotOne = fs.readFileSync(snapshotOnePath, 'utf8')
  const one = JSON.parse(snapshotOne)
  assert.equal(one.step, 1)
  assert.deepEqual(one.memory, ['我', '成为存档', `存档:${first.docId}`])

  const second = runtime.archive('第二件事')
  assert.equal(second.selfStep, 2)
  assert.equal(second.previousMemoryCount, 3)
  assert.equal(second.memoryCount, 5)
  assert.equal(fs.readFileSync(snapshotOnePath, 'utf8'), snapshotOne)
  assert.deepEqual(snapshotFiles(root), ['00000001.json', '00000002.json'])
  const two = JSON.parse(fs.readFileSync(path.join(root, 'self', '00000002.json'), 'utf8'))
  assert.deepEqual(two.memory, [
    '我', '成为存档', `存档:${first.docId}`,
    '成为存档', `存档:${second.docId}`,
  ])

  const third = runtime.recall(first.docId, 4)
  assert.equal(third.selfStep, 3)
  assert.equal(third.previousMemoryCount, 5)
  assert.equal(third.memoryCount, 7)
  assert.equal(third.preview, '第一件事…')
  assert.equal(third.truncated, true)
  assert.equal(third.totalChars, 7)
  assert.equal(third.addedMemory, `想起:${first.docId.slice(0, 12)}:第一件事…`)

  const three = JSON.parse(fs.readFileSync(path.join(root, 'self', '00000003.json'), 'utf8'))
  assert.deepEqual(three.memory.slice(5), ['成为回想', third.addedMemory])
  assert.ok(three.memory.slice(0, 5).every((item, index) => item === two.memory[index]))

  // 新实例只从磁盘恢复，继续同一个 Self 的下一快照。
  const resumed = new XiaoGuangRuntime(root)
  const fourth = resumed.archive('第三件事')
  assert.equal(fourth.selfStep, 4)
  assert.equal(fourth.previousMemoryCount, 7)
  assert.equal(fourth.memoryCount, 9)
  assert.equal(snapshotFiles(root).length, 4)
  assert.equal(fs.readFileSync(snapshotOnePath, 'utf8'), snapshotOne)
})

test('failed recall does not append a Self snapshot', t => {
  const root = freshRoot(t)
  const runtime = new XiaoGuangRuntime(root)
  const first = runtime.archive('已有的事')
  const before = snapshotFiles(root)
  const beforeText = fs.readFileSync(path.join(root, 'self', before[0]), 'utf8')

  assert.throws(() => runtime.recall('0'.repeat(64)), KeyError)
  assert.throws(() => runtime.recall('not-a-hash'), InvalidDocumentId)
  assert.deepEqual(snapshotFiles(root), before)
  assert.equal(fs.readFileSync(path.join(root, 'self', before[0]), 'utf8'), beforeText)
  assert.equal(first.selfStep, 1)
})

test('SelfLedger refuses stale or non-growing writes', t => {
  const root = freshRoot(t)
  const ledger = new SelfLedger(root)
  const base = ledger.current()
  assert.equal(base.step, 0)
  const saved = ledger.append(base.self, base.step, base.self.grow('第一步'))
  assert.equal(saved.step, 1)
  // 旧 base 已过期；从旧分支再写必须失败，不能覆盖已成的新我。
  assert.throws(
    () => ledger.append(base.self, base.step, base.self.grow('另一条路')),
    /已在别处成长/,
  )
  const current = ledger.current()
  assert.deepEqual([...current.self.memory], ['我', '第一步'])
  assert.throws(() => ledger.append(current.self, current.step, current.self), /必须追加记忆/)
  assert.equal(ledger.current().step, 1)
})

test('tool definitions validate bounded inputs and render model-facing text', () => {
  const calls = []
  const fakeRuntime = {
    archive(text) {
      calls.push({ op: 'archive', text })
      return {
        docId: 'a'.repeat(64),
        path: 'D:/tmp/a.md',
        chars: 3,
        bytes: 3,
        addedMemory: `存档:${'a'.repeat(64)}`,
        previousMemoryCount: 1,
        memoryCount: 3,
        selfStep: 1,
      }
    },
    recall(docId, previewChars) {
      calls.push({ op: 'recall', docId, previewChars })
      return {
        docId,
        path: `D:/tmp/${docId}.md`,
        preview: '一段预览…',
        truncated: true,
        previewChars,
        totalChars: 300,
        addedMemory: `想起:${docId.slice(0, 12)}:一段预览…`,
        previousMemoryCount: 3,
        memoryCount: 5,
        selfStep: 2,
      }
    },
  }
  const archive = createArchiveTool(fakeRuntime)
  const recall = createRecallTool(fakeRuntime)
  assert.equal(archive.name, ARCHIVE_TOOL_NAME)
  assert.equal(recall.name, RECALL_TOOL_NAME)

  const archived = archive.execute({ text: 'abc' })
  const archiveView = archive.output.render({ text: 'abc' }, archived)
  assert.equal(archiveView[0].type, 'text')
  assert.match(archiveView[0].text, /已存档/)
  assert.match(archiveView[0].text, /记忆 1 → 3 条/)
  assert.match(archiveView[0].text, /docId：a{64}/)

  const docId = 'b'.repeat(64)
  recall.execute({ docId })
  recall.execute({ docId, previewChars: MAX_RECALL_PREVIEW_CHARS })
  assert.equal(calls.at(-2).previewChars, 120)
  assert.equal(calls.at(-1).previewChars, 2000)
  const recallView = recall.output.render({ docId }, fakeRuntime.recall(docId, 120))
  assert.match(recallView[0].text, /回想：一段预览…/)
  assert.match(recallView[0].text, /预览 120\/300 个归一化后码点/)
  assert.match(recallView[0].text, /可增大 previewChars（最多 2000）重试/)
  assert.match(recallView[0].text, /记忆 3 → 5 条/)

  for (const bad of [0, -1, 2001, 1.5, '10']) {
    assert.throws(() => recall.execute({ docId, previewChars: bad }), RangeError)
  }
  assert.throws(() => archive.execute({ text: 123 }), TypeError)
})

test('Host entry exports injection metadata, registers all four tools and disposes them', () => {
  assert.equal(name, 'xiaoguang-self')
  assert.deepEqual(inject, ['tools'])
  const registered = []
  let disposeEffect
  let disposed = 0
  const ctx = {
    tools: {
      register(tool) {
        registered.push(tool)
        return () => { disposed++ }
      },
    },
    effect(callback) {
      disposeEffect = callback()
    },
  }

  apply(ctx)

  assert.deepEqual(
    registered.map(tool => tool.name).sort(),
    [ARCHIVE_TOOL_NAME, CORRECTION_TOOL_NAME, READ_MEMORY_TOOL_NAME, RECALL_TOOL_NAME].sort(),
  )
  assert.equal(typeof disposeEffect, 'function')
  // apply 本身不应提前创建真实存档目录；首次工具调用才需要运行时。
  assert.equal(typeof registered[0].execute, 'function')
  disposeEffect()
  assert.equal(disposed, 4)
})
