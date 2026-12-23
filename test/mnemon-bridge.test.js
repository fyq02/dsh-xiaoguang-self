import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test, { after } from 'node:test'
import { fileURLToPath } from 'node:url'

import { MemoryReadPlugin, MnemonMemoryReader, Self, XiaoGuangRuntime } from '../index.js'
import {
  MAX_MEMORY_PREVIEW_CHARS,
  READ_MEMORY_TOOL_NAME,
  createReadMemoryTool,
} from '../src/tools.js'

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const TEST_ROOT = path.join(PACKAGE_ROOT, '.test-tmp')
fs.mkdirSync(TEST_ROOT, { recursive: true })
after(() => {
  try { fs.rmdirSync(TEST_ROOT) } catch { /* leave failed cases for inspection */ }
})

function freshDir(t, label) {
  const dir = path.join(TEST_ROOT, `${label}-${randomUUID()}`)
  fs.mkdirSync(dir, { recursive: true })
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function memoryFixture(t) {
  const dataDir = freshDir(t, 'mnemon-data')
  fs.mkdirSync(path.join(dataDir, 'runtime'), { recursive: true })
  fs.mkdirSync(path.join(dataDir, 'documents', 'active'), { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'runtime', 'USER.md'), '不要叫他主人或爸爸，默认用你或老大。\n', 'utf8')
  fs.writeFileSync(path.join(dataDir, 'runtime', 'MEMORY.md'), '大肥鱼自指种子：docId=abc。\n', 'utf8')
  fs.writeFileSync(path.join(dataDir, 'documents', 'active', 'one.md'), '# 大肥鱼档案\n\n这里记录称呼约定与更多内容。\n', 'utf8')
  return dataDir
}

test('读忆 reads Mnemon hot memory and grows Self by exactly two appended memories', t => {
  const archiveRoot = freshDir(t, 'archive')
  const dataDir = memoryFixture(t)
  const reader = new MnemonMemoryReader({ dataDir, nativeBinary: '', nativeSearch: () => [] })
  const runtime = new XiaoGuangRuntime(archiveRoot, { reader })
  const result = runtime.readMemory()

  assert.equal(result.query, '')
  assert.equal(result.truncated, false)
  assert.equal(result.counts.userChars > 0, true)
  assert.equal(result.counts.memoryChars > 0, true)
  assert.equal(result.counts.insights, 0)
  assert.equal(result.counts.docs, 0)
  assert.equal(result.previousMemoryCount, 1)
  assert.equal(result.memoryCount, 3)
  assert.equal(result.selfStep, 1)
  assert.match(result.addedMemory, /^忆:/)
  assert.match(result.preview, /不要叫他主人或爸爸/)
  assert.match(result.preview, /大肥鱼自指种子/)

  const snapshot = JSON.parse(fs.readFileSync(path.join(archiveRoot, 'self', '00000001.json'), 'utf8'))
  assert.deepEqual(snapshot.memory.slice(0, 2), ['我', '成为读忆'])
  assert.equal(snapshot.name, '读忆')
  assert.match(snapshot.memory[2], /^忆:USER\.md:/)
  // 读 Mnemon 绝不能写入它的目录。
  assert.deepEqual(fs.readdirSync(path.join(dataDir, 'runtime')).sort(), ['MEMORY.md', 'USER.md'])
})

test('读忆 with query searches Native + Project Documents and preserves old snapshots', t => {
  const archiveRoot = freshDir(t, 'archive')
  const dataDir = memoryFixture(t)
  const queries = []
  const reader = new MnemonMemoryReader({
    dataDir,
    nativeBinary: '',
    nativeSearch: (q) => {
      queries.push(q)
      return { ok: true, rows: [{ content: '用户偏好：称呼用你或老大。', category: 'preference', importance: 4 }] }
    },
  })
  const runtime = new XiaoGuangRuntime(archiveRoot, { reader })
  runtime.readMemory()
  const first = fs.readFileSync(path.join(archiveRoot, 'self', '00000001.json'))
  const result = runtime.readMemory({ query: '称呼', previewChars: 4000 })

  assert.deepEqual(queries, ['称呼'])
  assert.equal(result.nativeOk, true)
  assert.equal(result.counts.insights, 1)
  assert.equal(result.counts.docs, 1)
  assert.equal(result.truncated, false)
  assert.match(result.preview, /长期记忆·查「称呼」/)
  assert.match(result.preview, /用户偏好：称呼用你或老大/)
  assert.match(result.preview, /项目档案·查「称呼」/)
  assert.match(result.preview, /大肥鱼档案/)
  assert.equal(result.previousMemoryCount, 3)
  assert.equal(result.memoryCount, 5)
  assert.equal(result.selfStep, 2)
  assert.deepEqual(fs.readFileSync(path.join(archiveRoot, 'self', '00000001.json')), first)
  const second = JSON.parse(fs.readFileSync(path.join(archiveRoot, 'self', '00000002.json'), 'utf8'))
  assert.equal(second.memory.length, 5)
  assert.equal(second.memory[1], '成为读忆')
  assert.equal(second.memory[3], '成为读忆')
})

test('读忆 bounds preview, rejects bad query, and does not grow Self on failed read', t => {
  const archiveRoot = freshDir(t, 'archive')
  const dataDir = memoryFixture(t)
  const reader = new MnemonMemoryReader({ dataDir, nativeBinary: '', nativeSearch: () => [] })
  const runtime = new XiaoGuangRuntime(archiveRoot, { reader })
  const result = runtime.readMemory({ previewChars: 12 })
  assert.equal(result.truncated, true)
  assert.equal(result.previewChars, 12)
  assert.equal(Array.from(result.preview.replace(/…$/, '')).length <= 12, true)
  const before = fs.readdirSync(path.join(archiveRoot, 'self'))
  assert.throws(() => runtime.readMemory({ query: 'x'.repeat(201) }), RangeError)
  assert.throws(() => runtime.readMemory({ previewChars: 4001 }), RangeError)
  assert.throws(() => runtime.readMemory({ query: 3 }), TypeError)
  assert.deepEqual(fs.readdirSync(path.join(archiveRoot, 'self')), before)

  const emptyArchive = freshDir(t, 'empty-archive')
  const emptyData = freshDir(t, 'empty-mnemon')
  const empty = new XiaoGuangRuntime(emptyArchive, { reader: new MnemonMemoryReader({ dataDir: emptyData, nativeBinary: '', nativeSearch: () => [] }) })
  assert.throws(() => empty.readMemory(), /运行时记忆为空/)
  assert.deepEqual(fs.readdirSync(path.join(emptyArchive, 'self')), [])
})

test('读忆 still records runtime memory when native search is unavailable', t => {
  const archiveRoot = freshDir(t, 'archive')
  const dataDir = memoryFixture(t)
  const reader = new MnemonMemoryReader({ dataDir, nativeBinary: '', nativeSearch: () => ({ ok: false, error: 'offline' }) })
  const runtime = new XiaoGuangRuntime(archiveRoot, { reader })
  const result = runtime.readMemory({ query: '存在' })
  assert.equal(result.nativeOk, false)
  assert.match(result.preview, /暂时不可查询/)
  assert.match(result.preview, /不要叫他主人或爸爸/)
  assert.equal(result.selfStep, 1)
})

test('read_memory tool validates inputs, renders counts, and calls runtime.readMemory', () => {
  const calls = []
  const fakeRuntime = {
    readMemory(options) {
      calls.push(options)
      return {
        query: options.query ?? '', preview: 'USER.md 内容…', truncated: false, previewChars: options.previewChars ?? 1600, totalChars: 20,
        nativeOk: true, counts: { userChars: 5, memoryChars: 7, insights: 1, docs: 2 },
        addedMemory: '忆:USER.md 内容…', previousMemoryCount: 11, memoryCount: 13, selfStep: 6,
      }
    },
  }
  const tool = createReadMemoryTool(fakeRuntime)
  assert.equal(tool.name, READ_MEMORY_TOOL_NAME)
  const value = tool.execute({})
  assert.deepEqual(calls[0], { query: '', previewChars: 1600 })
  const rendered = tool.output.render({}, value)[0].text
  assert.match(rendered, /读忆（Mnemon）/)
  assert.match(rendered, /命中长期记忆 1 条/)
  assert.match(rendered, /项目档案 2 篇/)
  assert.match(rendered, /Self 第 6 次成长：记忆 11 → 13 条/)
  tool.execute({ query: '称呼', previewChars: MAX_MEMORY_PREVIEW_CHARS })
  assert.deepEqual(calls[1], { query: '称呼', previewChars: 4000 })
  for (const bad of [0, -1, 4001, 1.5, '10']) assert.throws(() => tool.execute({ previewChars: bad }), RangeError)
  assert.throws(() => tool.execute({ query: 12 }), TypeError)
})

test('读忆 follows the XiaoGuang Plugin template: name + act returns exactly one grown memory', () => {
  const base = new Self()
  const plugin = new MemoryReadPlugin(base)
  const before = plugin.sub
  const after = plugin.act('USER.md 里记着称呼偏好')
  assert.equal(plugin.name, '读忆')
  assert.deepEqual(before.memory, ['我', '成为读忆'])
  assert.deepEqual(after.memory, ['我', '成为读忆', '忆:USER.md 里记着称呼偏好'])
  assert.deepEqual(base.memory, ['我'])
  assert.equal(after.name, '读忆')
  assert.equal(after.parent, before)
  assert.notEqual(after, before)
  assert.equal(plugin.sub, before) // act 不改插件自带的子我，不保存成长状态
  assert.equal('lastRead' in plugin, false) // 不在实例上缓存外部记忆
  assert.throws(() => plugin.act(123), TypeError)
})
