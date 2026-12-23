/** 暴露给 DSH 模型的两个 Host 工具。 */

import { createHash } from 'node:crypto'
import { MemoryReadPlugin, RecallPlugin } from './plugins.js'

export const ARCHIVE_TOOL_NAME = 'xiaoguang_archive'
export const RECALL_TOOL_NAME = 'xiaoguang_recall'
export const CORRECTION_TOOL_NAME = 'xiaoguang_correct'
export const READ_MEMORY_TOOL_NAME = 'xiaoguang_read_memory'
export const MAX_RECALL_PREVIEW_CHARS = 2000
export const MAX_MEMORY_PREVIEW_CHARS = 4000
export const MAX_CORRECTION_CHARS = 500

function text(value) {
  return [{ type: 'text', text: value }]
}

export function createArchiveTool(runtime) {
  return {
    name: ARCHIVE_TOOL_NAME,
    description: 'Archive a complete piece of text in XiaoGuang\'s immutable local document store. Writes the document, appends one archive memory to a new Self snapshot, and returns a SHA-256 document id that xiaoguang_recall accepts. The source text stays in the current conversation; archiving does not free context by itself.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        text: {
          type: 'string',
          description: 'The complete UTF-8 text to store verbatim, including whitespace.',
        },
      },
      required: ['text'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          docId: { type: 'string' },
          path: { type: 'string' },
          chars: { type: 'integer' },
          bytes: { type: 'integer' },
          addedMemory: { type: 'string' },
          previousMemoryCount: { type: 'integer' },
          memoryCount: { type: 'integer' },
          selfStep: { type: 'integer' },
        },
        required: [
          'docId', 'path', 'chars', 'bytes', 'addedMemory',
          'previousMemoryCount', 'memoryCount', 'selfStep',
        ],
      },
      render(_args, value) {
        return text([
          `已存档，docId：${value.docId}`,
          `新增记忆：${value.addedMemory}`,
          `Self 第 ${value.selfStep} 次成长：记忆 ${value.previousMemoryCount} → ${value.memoryCount} 条。`,
          `正文 ${value.chars} 字符 / ${value.bytes} 字节，保存在 ${value.path}`,
        ].join('\n'))
      },
    },
    execute(args) {
      if (typeof args.text !== 'string') throw new TypeError('text 必须是字符串')
      return runtime.archive(args.text)
    },
  }
}

export function createRecallTool(runtime) {
  return {
    name: RECALL_TOOL_NAME,
    description: 'Recall a bounded preview of a locally archived XiaoGuang document by its 64-character lowercase SHA-256 id. Appends one recall memory to the persisted Self. Preview whitespace is normalized; the archived full text is never changed. This looks up an id only and does not search.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        docId: {
          type: 'string',
          description: 'The 64-character lowercase SHA-256 document id returned by xiaoguang_archive.',
        },
        previewChars: {
          type: 'integer',
          description: 'Preview length in Unicode code points, from 1 to 2000. Defaults to 120.',
        },
      },
      required: ['docId'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          docId: { type: 'string' },
          path: { type: 'string' },
          preview: { type: 'string' },
          truncated: { type: 'boolean' },
          previewChars: { type: 'integer' },
          totalChars: { type: 'integer' },
          addedMemory: { type: 'string' },
          previousMemoryCount: { type: 'integer' },
          memoryCount: { type: 'integer' },
          selfStep: { type: 'integer' },
        },
        required: [
          'docId', 'path', 'preview', 'truncated', 'previewChars', 'totalChars',
          'addedMemory', 'previousMemoryCount', 'memoryCount', 'selfStep',
        ],
      },
      render(_args, value) {
        const lines = [`回想：${value.preview || '（空白）'}`]
        lines.push(value.truncated
          ? `[预览 ${value.previewChars}/${value.totalChars} 个归一化后码点；全文仍保存在本地存档；可增大 previewChars（最多 2000）重试，只能从头取]`
          : `[预览 ${value.totalChars} 个归一化后码点]`)
        lines.push(`Self 第 ${value.selfStep} 次成长：记忆 ${value.previousMemoryCount} → ${value.memoryCount} 条。`)
        return text(lines.join('\n'))
      },
    },
    execute(args) {
      const previewChars = args.previewChars === undefined
        ? RecallPlugin.defaultPreviewChars
        : args.previewChars
      if (
        typeof previewChars !== 'number'
        || !Number.isInteger(previewChars)
        || previewChars < 1
        || previewChars > MAX_RECALL_PREVIEW_CHARS
      ) {
        throw new RangeError(`previewChars 必须是 1 到 ${MAX_RECALL_PREVIEW_CHARS} 的整数`)
      }
      return runtime.recall(args.docId, previewChars)
    },
  }
}

/**
 * 更正工具：只追加一条更正记忆，旧快照和旧条目不动；
 * 之后读记忆用 effectiveMemory()，同一位置以最后一条更正为准。
 */
export function createCorrectTool(runtime) {
  return {
    name: CORRECTION_TOOL_NAME,
    description: 'Append an append-only correction to XiaoGuang\'s Self without editing any past memory or snapshot. index is the 1-based position of the earlier memory entry to correct. This adds two entries to a new Self snapshot: 成为更正 and 更正:第N条:<text>. Reading through Self.effectiveMemory() applies the latest correction for that position.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        index: {
          type: 'integer',
          minimum: 1,
          description: '1-based position of the earlier memory entry being corrected (count the raw memory entries, starting from 1).',
        },
        text: {
          type: 'string',
          minLength: 1,
          maxLength: MAX_CORRECTION_CHARS,
          description: 'The corrected statement to use when reading that memory position.',
        },
      },
      required: ['index', 'text'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          index: { type: 'integer' },
          previousValue: { type: 'string' },
          correctedValue: { type: 'string' },
          addedMemory: { type: 'string' },
          previousMemoryCount: { type: 'integer' },
          memoryCount: { type: 'integer' },
          selfStep: { type: 'integer' },
          duplicate: { type: 'boolean' },
          correctionId: { type: 'string' },
          parentHash: { type: 'string' },
        },
        required: [
          'index', 'previousValue', 'correctedValue', 'addedMemory',
          'previousMemoryCount', 'memoryCount', 'selfStep',
        ],
      },
      render(_args, value) {
        return text([
          `已记下更正：第 ${value.index} 条`,
          `原记忆（预览）：${value.previousValue || '（空白）'}`,
          `今后读到第 ${value.index} 条：${value.correctedValue}`,
          `新增记忆：${value.addedMemory}`,
          `Self 第 ${value.selfStep} 次成长：记忆 ${value.previousMemoryCount} → ${value.memoryCount} 条。`,
          ...(value.duplicate ? ['重放命中同一 correction_id：幂等返回，未追加新快照。'] : []),
        ].join('\n'))
      },
    },
    execute(args) {
      if (args === null || typeof args !== 'object') throw new TypeError('参数必须是 { index, text }')
      const { index, text } = args
      if (!Number.isInteger(index) || index < 1) throw new RangeError('index 必须是从 1 开始的整数')
      if (typeof text !== 'string') throw new TypeError('更正内容必须是字符串')
      if (text.trim().length === 0) throw new RangeError('更正内容不能为空')
      if (Array.from(text).length > MAX_CORRECTION_CHARS) {
        throw new RangeError(`更正内容最多 ${MAX_CORRECTION_CHARS} 个码点`)
      }
      // 新写入唯一路径：调用方先读取当前头，显式带期望 parent_hash；并发/过期由 runtime 报 CORRECTION_STALE。
      // 同一次更正意图（同 index + 同 text）派生稳定 ID：工具调用/网络重试重新进入 execute 时复用同 ID，runtime 幂等返回；不同意图得到不同 ID。
      const intent = `tool:xiaoguang_correct\u0000${index}\u0000${text}`
      const correctionId = `tool-${createHash('sha256').update(intent).digest('hex').slice(0, 32)}`
      return runtime.correctStructured({
        index,
        text,
        source: 'tool:xiaoguang_correct',
        tick: Date.now(),
        parent_hash: runtime.headHash(),
        correctionId,
      })
    },
  }
}

/**
 * 读忆工具：只读取 DSH Mnemon，不写 Mnemon；把一次记忆快照并入 XiaoGuang 的 Self。
 * query 为空：读每轮热记忆 USER.md/MEMORY.md；有 query：另查长期库与项目档案。
 */
export function createReadMemoryTool(runtime) {
  return {
    name: READ_MEMORY_TOOL_NAME,
    description: 'Let XiaoGuang\'s Self read the shared DSH Mnemon memory system. Always reads the runtime USER.md and MEMORY.md (hot memory). With a keyword query, also searches the native long-term memory store and active Project Documents (read-only). Appends two entries to a new persisted Self snapshot: 成为读忆 and 忆:<budgeted snapshot>. It never edits Mnemon memory. Use this when a memory should become part of who you are, not for every casual lookup.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: {
          type: 'string',
          description: 'Optional keyword or phrase (max 200 characters) for searching Mnemon native long-term memory and Project Documents. Omit to read only USER.md and MEMORY.md.',
          maxLength: 200,
        },
        previewChars: {
          type: 'integer',
          description: 'Maximum Unicode code points of the whitespace-normalized snapshot kept in Self. Defaults to 1600; min 1, max 4000.',
          minimum: 1,
          maximum: MAX_MEMORY_PREVIEW_CHARS,
        },
      },
      required: [],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string' },
          preview: { type: 'string' },
          truncated: { type: 'boolean' },
          previewChars: { type: 'integer' },
          totalChars: { type: 'integer' },
          nativeOk: { type: 'boolean' },
          counts: {
            type: 'object',
            additionalProperties: false,
            properties: {
              userChars: { type: 'integer' },
              memoryChars: { type: 'integer' },
              insights: { type: 'integer' },
              docs: { type: 'integer' },
            },
            required: ['userChars', 'memoryChars', 'insights', 'docs'],
          },
          addedMemory: { type: 'string' },
          previousMemoryCount: { type: 'integer' },
          memoryCount: { type: 'integer' },
          selfStep: { type: 'integer' },
        },
        required: [
          'query', 'preview', 'truncated', 'previewChars', 'totalChars', 'nativeOk', 'counts',
          'addedMemory', 'previousMemoryCount', 'memoryCount', 'selfStep',
        ],
      },
      render(_args, value) {
        const lines = [`读忆（Mnemon）：${value.preview || '（空白）'}`]
        lines.push(value.truncated
          ? `[自指记忆只保留 ${value.previewChars}/${value.totalChars} 个归一化后码点；需要全文请回 Mnemon 查询]`
          : `[本次读忆全部 ${value.totalChars} 个归一化后码点已进入自指记忆]`)
        const c = value.counts
        lines.push(`来源：USER.md ${c.userChars} 字 + MEMORY.md ${c.memoryChars} 字；关键词查询命中长期记忆 ${c.insights} 条${value.nativeOk ? '' : '（Native 此次不可用）'}、项目档案 ${c.docs} 篇。`)
        lines.push(`Self 第 ${value.selfStep} 次成长：记忆 ${value.previousMemoryCount} → ${value.memoryCount} 条。`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    execute(args = {}) {
      if (args.query !== undefined && typeof args.query !== 'string') throw new TypeError('query 必须是字符串')
      const previewChars = args.previewChars === undefined ? MemoryReadPlugin.defaultPreviewChars : args.previewChars
      if (!Number.isInteger(previewChars) || previewChars < 1 || previewChars > MAX_MEMORY_PREVIEW_CHARS) {
        throw new RangeError(`previewChars 必须是 1 到 ${MAX_MEMORY_PREVIEW_CHARS} 的整数`)
      }
      return runtime.readMemory({ query: args.query ?? '', previewChars })
    },
  }
}
