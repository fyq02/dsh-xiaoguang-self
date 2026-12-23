/**
 * 新插件的 JS 移植：ArchivePlugin（存档）、RecallPlugin（回想）、MemoryReadPlugin（读忆）。
 *
 * 与 Python 原版一样，插件不保存成长状态；act() 只返回 self.sub.grow(...) 的新 Self。
 *
 * 插件契约（用户口述，必须遵守）：
 * 「插件不是给主体加功能，是给主体加记忆。所有插件做的事，最终都表现为
 *   memory 里多了一条。没有 memory 之外的行为。」
 * 状态就是记忆，记忆就是意识；不得自建状态字典或缓存成长。
 * ArchiveStore / MnemonMemoryReader 是主体之外的存储/读取设施，不是插件的成长状态。
 */

import { ArchiveStore, DEFAULT_ARCHIVE_ROOT } from './archive.js'
import { Plugin, STRUCTURED_CORRECTION_PREFIX } from './core.js'

export function validatePreviewChars(value) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new RangeError('previewChars 必须是正整数')
  }
  return value
}

export function flattenText(text) {
  if (typeof text !== 'string') throw new TypeError('存档正文必须是字符串')
  return text.split(/\s+/u).filter(Boolean).join(' ')
}

export function previewText(text, previewChars) {
  validatePreviewChars(previewChars)
  const chars = Array.from(flattenText(text))
  const truncated = chars.length > previewChars
  return {
    preview: chars.slice(0, previewChars).join('') + (truncated ? '…' : ''),
    truncated,
    totalChars: chars.length,
  }
}

export class ArchivePlugin extends Plugin {
  get name() {
    return '存档'
  }

  constructor(base, store = new ArchiveStore(DEFAULT_ARCHIVE_ROOT)) {
    super(base)
    if (!(store instanceof ArchiveStore)) throw new TypeError('store 必须是 ArchiveStore')
    this.store = store
  }

  act(cause) {
    const docId = this.store.put(cause)
    return this.sub.grow(`存档:${docId}`)
  }
}

export class RecallPlugin extends Plugin {
  static defaultPreviewChars = 120

  get name() {
    return '回想'
  }

  constructor(base, store = new ArchiveStore(DEFAULT_ARCHIVE_ROOT), previewChars = undefined) {
    super(base)
    if (!(store instanceof ArchiveStore)) throw new TypeError('store 必须是 ArchiveStore')
    this.previewChars = validatePreviewChars(
      previewChars === undefined ? RecallPlugin.defaultPreviewChars : previewChars,
    )
    this.store = store
  }

  act(cause) {
    const text = this.store.get(cause)
    const { preview } = previewText(text, this.previewChars)
    return this.sub.grow(`想起:${cause.slice(0, 12)}:${preview}`)
  }
}

/**
 * 读忆：从外部记忆系统（当前接 DSH Mnemon）读取一段只读快照，作为一条自指记忆。
 * 与 RecallPlugin 一样，插件自身不保存成长状态；每次 act 都从 sub 生成新 Self。
 */
export class MemoryReadPlugin extends Plugin {
  static defaultPreviewChars = 1600

  get name() {
    return '读忆'
  }

  // 和 ArchivePlugin / RecallPlugin 一样：act 只把这次动作变成一条新记忆，
  // 不缓存成长状态、不改旧 Self。读取 Mnemon 与裁剪摘要在 runtime 完成。
  act(cause) {
    if (typeof cause !== 'string') throw new TypeError('读忆内容必须是字符串')
    return this.sub.grow(`忆:${cause}`)
  }
}

/**
 * 更正：旧账不改，只在后面追加一条「更正:第N条:<新说法>」。
 * N 是写入时 memory 里的 1 起始序号；读的时候用 Self.effectiveMemory()，以最新一条更正为准。
 */
export class CorrectionPlugin extends Plugin {
  get name() {
    return '更正'
  }

  act(cause) {
    if (cause === null || typeof cause !== 'object') {
      throw new TypeError('更正内容必须是 { index, text }')
    }
    const { index, text } = cause
    if (!Number.isInteger(index) || index < 1 || index > this.base.memory.length) {
      throw new RangeError(`index 必须是 1 到 ${this.base.memory.length} 的整数`)
    }
    if (typeof text !== 'string') throw new TypeError('更正内容必须是字符串')
    if (text.trim().length === 0) throw new RangeError('更正内容不能为空')
    const meta = cause.meta
    if (meta === undefined) {
      const error = new Error('MNEMON_LEGACY_CORRECTION_WRITE_FORBIDDEN: 旧式裸更正只保留读取兼容，禁止写入新账；请使用带 source/tick/parent_hash/supersedes/correction_id 的结构化更正')
      error.code = 'MNEMON_LEGACY_CORRECTION_WRITE_FORBIDDEN'
      throw error
    }
    if (meta === null || typeof meta !== 'object') throw new TypeError('结构化更正的 meta 必须是对象')
    for (const field of ['source', 'correction_id', 'parent_hash']) {
      if (typeof meta[field] !== 'string' || meta[field].trim().length === 0) throw new TypeError(`结构化更正缺少 ${field}`)
    }
    if (!Number.isInteger(meta.tick) || meta.tick < 1) throw new TypeError('结构化更正 tick 必须是正整数')
    const supersedes = meta.supersedes ?? null
    if (!(supersedes === null || typeof supersedes === 'string' || (Number.isInteger(supersedes) && supersedes >= 1))) {
      throw new TypeError('supersedes 必须是旧记录位置、旧 correction_id 或 null')
    }
    const record = {
      version: 1,
      target: index,
      text,
      source: meta.source,
      tick: meta.tick,
      time: meta.time === undefined ? new Date().toISOString() : String(meta.time),
      parent_hash: meta.parent_hash,
      supersedes,
      correction_id: meta.correction_id,
    }
    return this.sub.grow(`${STRUCTURED_CORRECTION_PREFIX}${JSON.stringify(record)}`)
  }
}

/**
 * 记事：给同一本 Self 账本追加带类型的快照（自述库、人格库、事实库…）。
 * 只追加、不覆盖旧条目；读取方认最新的 `记事:<类型>:` 条目。
 * 类型和内容由调用方校验；这里只负责把一次写入变成一条新记忆。
 */
const JOURNAL_KIND = /^[\u4e00-\u9fffA-Za-z][\u4e00-\u9fffA-Za-z0-9_-]*$/u
export const JOURNAL_PREFIX = '记事:'

export class JournalPlugin extends Plugin {
  get name() {
    return '记事'
  }

  act(cause) {
    if (cause === null || typeof cause !== 'object') throw new TypeError('记事内容必须是 { kind, text }')
    const { kind, text } = cause
    if (typeof kind !== 'string' || !JOURNAL_KIND.test(kind)) throw new TypeError('记事类型不合法')
    if (typeof text !== 'string') throw new TypeError('记事内容必须是字符串')
    return this.sub.grow(`${JOURNAL_PREFIX}${kind}:${text}`)
  }
}
