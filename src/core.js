/**
 * XiaoGuang 自指底座的 DSH 侧 JavaScript 移植。
 *
 * Python 的 tuple 在这里用冻结数组表达，保持三条规则：
 * memory 是唯一状态载体、旧 memory 不改、新我包含旧我。
 */

function memoryItems(memory) {
  if (memory === undefined || memory === null) return ['我']
  const items = Array.from(memory)
  return items.length === 0 ? ['我'] : items
}

function equalMemories(left, right) {
  return left.length === right.length && left.every((item, index) => item === right[index])
}

// 只追加的更正记录：`更正:第N条:<新说法>`。N 是写入时 memory 的 1 起始序号。
const CORRECTION_RECORD = /^更正:第([1-9]\d*)条:([\s\S]+)$/u
export const STRUCTURED_CORRECTION_PREFIX = '更正元:'
const MAX_STRUCTURED_CORRECTION_CHARS = 32000

function parseCorrection(entry) {
  if (typeof entry !== 'string') return null
  if (entry.startsWith(STRUCTURED_CORRECTION_PREFIX)) {
    if (entry.length > MAX_STRUCTURED_CORRECTION_CHARS) return null
    try {
      const value = JSON.parse(entry.slice(STRUCTURED_CORRECTION_PREFIX.length))
      if (!value || value.version !== 1 || !Number.isInteger(value.target) || value.target < 1) return null
      if (typeof value.text !== 'string' || value.text.trim().length === 0) return null
      for (const field of ['source', 'correction_id', 'parent_hash']) {
        if (typeof value[field] !== 'string' || value[field].trim().length === 0) return null
      }
      if (!Number.isInteger(value.tick) || value.tick < 1) return null
      const supersedes = value.supersedes
      if (!(supersedes === null || (typeof supersedes === 'string' && supersedes.length > 0) || (Number.isInteger(supersedes) && supersedes >= 1))) return null
      return { index: value.target, text: value.text, structured: value }
    } catch {
      return null
    }
  }
  const match = CORRECTION_RECORD.exec(entry)
  return match ? { index: Number(match[1]), text: match[2], structured: null } : null
}

export class Self {
  constructor(name = '我', memory = [], parent = null) {
    this.name = name
    this.memory = Object.freeze(memoryItems(memory))
    this.consciousness = this.memory
    this.parent = parent
  }

  grow(experience) {
    return new Self(this.name, [...this.memory, experience], this)
  }

  nest(name) {
    return new Self(name, [...this.memory, `成为${name}`], this)
  }

  is_same_person(other) {
    return other != null && Array.isArray(other.memory) && equalMemories(this.memory, other.memory)
  }

  /**
   * 连续：this 是从 earlier 一路追加长出来的（earlier 的 memory 是 this 的前缀）。
   * 长大后的我和上一秒的我不是 is_same_person，但仍然是同一条连续的我。
   */
  is_continuation_of(earlier) {
    return this.includes(earlier)
  }

  includes(earlier) {
    return earlier != null
      && Array.isArray(earlier.memory)
      && earlier.memory.length <= this.memory.length
      && earlier.memory.every((item, index) => item === this.memory[index])
  }

  /**
   * 读的时候以最新为准：返回应用了全部只追加更正记录之后的 memory 视图。
   * 原始 memory 一字不动；同一位置被多次更正时取最后一条，更正也可以再被更正。
   */
  effectiveMemory() {
    const memory = this.memory
    const parsed = new Map()
    const latestCorrection = new Map()
    for (let position = 0; position < memory.length; position += 1) {
      const record = parseCorrection(memory[position])
      if (!record) continue
      parsed.set(position, record)
      const target = record.index - 1
      if (target >= 0 && target < position) {
        const current = latestCorrection.get(target)
        // 旧式裸更正与其后继的结构化更正并存时，以链上更晚出现者为准；
        // 结构化记录自带 supersedes，仅用于审计指向，不改变不可变历史。
        if (current === undefined || position > current) latestCorrection.set(target, position)
      }
    }
    const resolveCorrection = (position) => {
      let cursor = position
      while (latestCorrection.has(cursor)) cursor = latestCorrection.get(cursor)
      return parsed.get(cursor).text
    }
    return Object.freeze(memory.map((entry, position) => {
      if (latestCorrection.has(position)) return resolveCorrection(latestCorrection.get(position))
      // 已被替代的更正记录仍留在 raw memory，但有效视图不再回显其中被作废的旧文字。
      // 若该更正记录本身后来又被更正，上面的 latestCorrection 分支会返回新的有效说法。
      const own = parsed.get(position)
      if (own) {
        const id = own.structured?.correction_id ? `#${own.structured.correction_id}` : '#legacy-bare'
        return `已更正记录:修正第${own.index}条@位置${position + 1}${id}`
      }
      return entry
    }))
  }
}

export class Plugin {
  get name() {
    return 'base'
  }

  constructor(base) {
    this.base = base
    this.sub = base.nest(this.name)
  }

  act(_cause) {
    throw new Error('NotImplementedError: Plugin.act() must be implemented')
  }
}
