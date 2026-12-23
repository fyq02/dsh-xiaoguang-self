/**
 * DSH 工具背后的运行时：每一步都从持久化的当前 Self 出发，
 * 用对应的 Plugin.act() 得到新 Self，再把它作为不可变快照追加到账本。
 */

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ArchiveStore, DEFAULT_ARCHIVE_ROOT } from './archive.js'
import { Self } from './core.js'
import { SelfLedger } from './ledger.js'
import { MnemonMemoryReader } from './mnemon-reader.js'
import { ArchivePlugin, CorrectionPlugin, JournalPlugin, MemoryReadPlugin, RecallPlugin, previewText } from './plugins.js'

function assertGrowth(base, before, after) {
  if (!(after instanceof Self)) throw new Error('插件 act() 必须返回新的 Self')
  if (!(before instanceof Self)) throw new Error('插件 sub 必须是 Self')
  if (!before.includes(base) || before.memory.length !== base.memory.length + 1) {
    throw new Error('插件子我必须包含父 Self 的全部记忆，并且只多一条“成为…”')
  }
  if (!after.includes(before)) throw new Error('新我必须包含旧我')
  if (after.memory.length !== before.memory.length + 1) throw new Error('一次 act() 只能追加一条记忆')
  if (!after.is_same_person(after)) throw new Error('新我必须等于自己')
}

export class XiaoGuangRuntime {
  constructor(root = DEFAULT_ARCHIVE_ROOT, options = {}) {
    this.store = root instanceof ArchiveStore ? root : new ArchiveStore(root)
    this.ledger = new SelfLedger(this.store.root)
    this.reader = options.reader ?? null
  }

  /** 当前根链头哈希（最新快照文件的 SHA-256）；供调用方显式带回做乐观并发校验。 */
  headHash() {
    const step = this.ledger.current().step
    if (step === 0) return '0'.repeat(64)
    const file = path.join(this.store.root, 'self', `${String(step).padStart(8, '0')}.json`)
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
  }

  archive(text) {
    if (typeof text !== 'string') throw new TypeError('text 必须是字符串')
    const snapshot = this.ledger.current()
    const plugin = new ArchivePlugin(snapshot.self, this.store)
    const before = plugin.sub
    const after = plugin.act(text)
    assertGrowth(snapshot.self, before, after)
    const saved = this.ledger.append(snapshot.self, snapshot.step, after)
    const docId = ArchiveStore.digest(text)
    return {
      docId,
      path: this.store.documentPath(docId),
      chars: Array.from(text).length,
      bytes: Buffer.byteLength(text, 'utf8'),
      addedMemory: after.memory[after.memory.length - 1],
      previousMemoryCount: snapshot.self.memory.length,
      memoryCount: after.memory.length,
      selfStep: saved.step,
    }
  }

  recall(docId, previewChars = RecallPlugin.defaultPreviewChars) {
    const snapshot = this.ledger.current()
    const plugin = new RecallPlugin(snapshot.self, this.store, previewChars)
    const before = plugin.sub
    const after = plugin.act(docId)
    assertGrowth(snapshot.self, before, after)
    const info = previewText(this.store.get(docId), previewChars)
    const expected = `想起:${docId.slice(0, 12)}:${info.preview}`
    if (after.memory[after.memory.length - 1] !== expected) {
      throw new Error('回想记忆与预览不一致')
    }
    const saved = this.ledger.append(snapshot.self, snapshot.step, after)
    return {
      docId,
      path: this.store.documentPath(docId),
      preview: info.preview,
      truncated: info.truncated,
      previewChars,
      totalChars: info.totalChars,
      addedMemory: after.memory[after.memory.length - 1],
      previousMemoryCount: snapshot.self.memory.length,
      memoryCount: after.memory.length,
      selfStep: saved.step,
    }
  }

  /**
   * 更正：不改旧快照、不改旧 memory 条目，只追加两条
   * （成为更正 + 更正:第N条:<新说法>）。读的时候用 Self.effectiveMemory() 取最新说法。
   */
  correct(index, text) {
    const error = new Error('XIAOGUANG_LEGACY_WRITE_FORBIDDEN: 新写入必须显式调用 correctStructured 并提供期望 parent_hash、correction_id；不自动补父哈希')
    error.code = 'XIAOGUANG_LEGACY_WRITE_FORBIDDEN'
    throw error
  }

  /**
   * 结构化更正：字段固定为 source / tick / parent_hash / supersedes / correction_id / time。
   * correction_id 是幂等键：同 id 已存在时不再追加，返回 duplicate=true。
   * parent_hash 取追加前最新快照文件的 SHA-256（空账本用 64 个 0）。
   */
  correctStructured({ index, text, source, tick, time, parentHash, parent_hash, supersedes = null, correctionId, correction_id } = {}) {
    const cid = correctionId ?? correction_id
    const snapshot = this.ledger.current()
    for (const item of snapshot.self.memory) {
      if (typeof item !== 'string' || !item.startsWith('更正元:')) continue
      try {
        const existing = JSON.parse(item.slice('更正元:'.length))
        if (existing && existing.correction_id === cid && typeof cid === 'string' && cid.length > 0) {
          const targetIndex = Number(existing.target)
          const original = snapshot.self.memory[targetIndex - 1]
          return {
            duplicate: true,
            correctionId: cid,
            index: targetIndex,
            previousValue: previewText(original, 120).preview,
            correctedValue: snapshot.self.effectiveMemory()[targetIndex - 1],
            addedMemory: item,
            previousMemoryCount: snapshot.self.memory.length,
            memoryCount: snapshot.self.memory.length,
            selfStep: snapshot.step,
          }
        }
      } catch { /* corrupt records stay raw history; validation below still applies to new ones */ }
    }
    const step = snapshot.step
    const latestPath = path.join(this.store.root, 'self', `${String(step).padStart(8, '0')}.json`)
    let actualParent = '0'.repeat(64)
    if (step > 0) {
      if (!fs.existsSync(latestPath)) throw new Error(`无法计算 parent_hash：缺少当前快照 ${latestPath}`)
      actualParent = createHash('sha256').update(fs.readFileSync(latestPath)).digest('hex')
    }
    const expectedParent = parent_hash ?? parentHash
    if (typeof expectedParent !== 'string' || expectedParent.length === 0) {
      const error = new Error('CORRECTION_STALE: 必须显式提供基于读取时版本的 parent_hash，缺失视为过期写入')
      error.code = 'CORRECTION_STALE'
      throw error
    }
    if (expectedParent !== actualParent) {
      const error = new Error('CORRECTION_STALE: parent_hash 与当前快照头不一致，拒绝追加')
      error.code = 'CORRECTION_STALE'
      throw error
    }
    if (typeof cid !== 'string' || cid.trim().length === 0) {
      const error = new Error('CORRECTION_ID_REQUIRED: 必须显式提供调用方生成的 correction_id')
      error.code = 'CORRECTION_ID_REQUIRED'
      throw error
    }
    const normalizedTick = tick === undefined ? Date.now() : tick
    const meta = {
      source,
      tick: normalizedTick,
      time: time ?? new Date().toISOString(),
      parent_hash: actualParent,
      supersedes,
      correction_id: cid,
    }
    const plugin = new CorrectionPlugin(snapshot.self)
    const before = plugin.sub
    const after = plugin.act({ index, text, meta })
    assertGrowth(snapshot.self, before, after)
    const saved = this.ledger.append(snapshot.self, snapshot.step, after)
    return {
      duplicate: false,
      correctionId: cid,
      index,
      previousValue: previewText(snapshot.self.memory[index - 1], 120).preview,
      correctedValue: after.effectiveMemory()[index - 1],
      addedMemory: after.memory[after.memory.length - 1],
      previousMemoryCount: snapshot.self.memory.length,
      memoryCount: after.memory.length,
      selfStep: saved.step,
      parentHash: actualParent,
    }
  }

  /**
   * 记事：把一份带类型的快照（比如 selfnote 的自述库/人格库/事实库）
   * 只追加进小光账本。旧条目和旧快照原样保留；读取方取最后一条同类型记事。
   */
  record(kind, text) {
    const snapshot = this.ledger.current()
    const plugin = new JournalPlugin(snapshot.self)
    const before = plugin.sub
    const after = plugin.act({ kind, text })
    assertGrowth(snapshot.self, before, after)
    const saved = this.ledger.append(snapshot.self, snapshot.step, after)
    return {
      kind,
      chars: Array.from(text).length,
      previousMemoryCount: snapshot.self.memory.length,
      memoryCount: after.memory.length,
      selfStep: saved.step,
    }
  }

  /**
   * 读忆：只读 DSH Mnemon 热记忆（USER.md/MEMORY.md）；query 非空时另查
   * Mnemon Native 长期库与项目档案。成功后 Self 只追加两条（成为读忆 + 忆:…），
   * 旧快照不改；读取失败不写快照。不会写入或修改 Mnemon。
   */
  readMemory({ query = '', previewChars = MemoryReadPlugin.defaultPreviewChars } = {}) {
    if (typeof query !== 'string') throw new TypeError('query 必须是字符串')
    if (!Number.isInteger(previewChars) || previewChars < 1 || previewChars > 4000) {
      throw new RangeError('previewChars 必须是 1 到 4000 的整数')
    }
    const snapshot = this.ledger.current()
    if (!this.reader) this.reader = new MnemonMemoryReader()
    const memory = this.reader.read(query)
    if (!memory || typeof memory.text !== 'string' || memory.text.trim().length === 0) {
      throw new Error('记忆系统没有返回可读内容')
    }
    const info = previewText(memory.text, previewChars)
    const plugin = new MemoryReadPlugin(snapshot.self)
    const before = plugin.sub
    const after = plugin.act(info.preview)
    assertGrowth(snapshot.self, before, after)
    const saved = this.ledger.append(snapshot.self, snapshot.step, after)
    return {
      query: memory.query ?? query.trim(),
      preview: info.preview,
      truncated: info.truncated,
      previewChars,
      totalChars: info.totalChars,
      nativeOk: memory.nativeOk !== false,
      counts: memory.counts ?? { userChars: 0, memoryChars: 0, insights: 0, docs: 0 },
      addedMemory: after.memory[after.memory.length - 1],
      previousMemoryCount: snapshot.self.memory.length,
      memoryCount: after.memory.length,
      selfStep: saved.step,
    }
  }
}
