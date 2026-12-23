/** XiaoGuang 自指底座的 DSH Host 插件入口。 */

import { XiaoGuangRuntime } from './src/runtime.js'
import { createArchiveTool, createCorrectTool, createReadMemoryTool, createRecallTool } from './src/tools.js'

export { ArchiveCorrupted, ArchiveError, ArchiveStore, InvalidDocumentId, KeyError } from './src/archive.js'
export { Plugin, Self } from './src/core.js'
export { ArchivePlugin, CorrectionPlugin, JournalPlugin, MemoryReadPlugin, RecallPlugin } from './src/plugins.js'
export { MnemonMemoryReader } from './src/mnemon-reader.js'
export { SelfLedger } from './src/ledger.js'
export { XiaoGuangRuntime } from './src/runtime.js'

export const name = 'xiaoguang-self'
export const inject = ['tools']

export function apply(ctx) {
  ctx.effect(() => {
    let runtime
    const getRuntime = () => (runtime ??= new XiaoGuangRuntime())
    const lazyRuntime = {
      archive(text) { return getRuntime().archive(text) },
      recall(docId, previewChars) { return getRuntime().recall(docId, previewChars) },
      correct(index, text) { return getRuntime().correct(index, text) },
      correctStructured(request) { return getRuntime().correctStructured(request) },
      headHash() { return getRuntime().headHash() },
      readMemory(options) { return getRuntime().readMemory(options) },
    }
    const disposeArchive = ctx.tools.register(createArchiveTool(lazyRuntime))
    const disposeRecall = ctx.tools.register(createRecallTool(lazyRuntime))
    const disposeCorrect = ctx.tools.register(createCorrectTool(lazyRuntime))
    const disposeReadMemory = ctx.tools.register(createReadMemoryTool(lazyRuntime))
    return () => {
      disposeReadMemory()
      disposeCorrect()
      disposeRecall()
      disposeArchive()
    }
  })
}
