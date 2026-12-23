/**
 * DSH Mnemon 读取桥：只读 Mnemon 的记忆，不修改它的文件或数据库。
 *
 * 三类可读内容：
 *  - 运行时热记忆：<mnemon data dir>/runtime/USER.md、MEMORY.md
 *  - Mnemon Native 长期记忆：通过官方 mnemon.exe --readonly search <query>
 *  - Mnemon 项目档案：<mnemon data dir>/documents/active/*.md 的只读搜索
 *
 * 默认数据目录是 ~/.mnemon，可用 MNEMON_DATA_DIR 覆盖；原生程序可用 MNEMON_BIN 覆盖。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const MAX_RUNTIME_FILE_BYTES = 256 * 1024
const MAX_DOCUMENT_FILE_BYTES = 2 * 1024 * 1024
const MAX_QUERY_CHARS = 200

export function defaultMnemonDataDir(env = process.env, home = os.homedir()) {
  const configured = String(env.MNEMON_DATA_DIR || '').trim()
  return configured ? path.resolve(configured) : path.join(home, '.mnemon')
}

export function defaultMnemonBinary(env = process.env, platform = process.platform, arch = process.arch, home = os.homedir()) {
  const explicit = String(env.MNEMON_BIN || '').trim()
  if (explicit) return explicit
  if (platform !== 'win32') return ''
  const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming')
  const pkg = arch === 'arm64' ? 'mnemon-win32-arm64' : 'mnemon-win32-x64'
  return path.join(appData, 'npm', 'node_modules', '@mnemon-dev', 'mnemon', 'node_modules', '@mnemon-dev', pkg, 'bin', 'mnemon.exe')
}

function compact(text) {
  return String(text ?? '').split(/\s+/u).filter(Boolean).join(' ')
}

function readBounded(file, maxBytes) {
  try {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size > maxBytes) return null
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

export class MnemonMemoryReader {
  constructor({
    dataDir = defaultMnemonDataDir(),
    nativeBinary = defaultMnemonBinary(),
    nativeSearch = null,
  } = {}) {
    this.dataDir = path.resolve(dataDir)
    this.nativeBinary = nativeBinary
    // 测试/嵌入方可注入一个同步的 (query) => {ok, rows|error}；生产默认调用官方原生 CLI。
    this.nativeSearch = nativeSearch
  }

  _searchNative(query) {
    if (typeof this.nativeSearch === 'function') {
      try {
        const result = this.nativeSearch(query)
        if (!result || typeof result !== 'object' || !Array.isArray(result.rows)) {
          return { ok: false, rows: [], error: '自定义 Native 检索没有返回 rows' }
        }
        return { ok: result.ok !== false, rows: result.rows, error: result.ok === false ? String(result.error || 'Native 检索失败') : '' }
      } catch (error) {
        return { ok: false, rows: [], error: String(error?.message || error) }
      }
    }
    if (!this.nativeBinary || !fs.existsSync(this.nativeBinary)) {
      return { ok: false, rows: [], error: '未找到 Mnemon Native 程序' }
    }
    let result
    try {
      result = spawnSync(this.nativeBinary, [
        '--data-dir', this.dataDir, '--readonly', 'search', query, '--limit', '5',
      ], { encoding: 'utf8', timeout: 8000, windowsHide: true, maxBuffer: 1024 * 1024 })
    } catch (error) {
      return { ok: false, rows: [], error: String(error?.message || error) }
    }
    if (result.error || result.status !== 0) {
      return { ok: false, rows: [], error: String(result.error?.message || compact(result.stderr).slice(0, 160) || `exit ${result.status}`) }
    }
    try {
      const parsed = JSON.parse(String(result.stdout || '').trim() || '[]')
      if (!Array.isArray(parsed)) return { ok: false, rows: [], error: 'Mnemon Native 返回的不是数组' }
      const rows = parsed
        .filter(x => x && typeof x === 'object' && typeof x.content === 'string')
        .slice(0, 5)
        .map(x => ({
          content: compact(x.content).slice(0, 400),
          category: typeof x.category === 'string' ? x.category : 'general',
          importance: Number.isFinite(Number(x.importance)) ? Number(x.importance) : null,
        }))
      return { ok: true, rows, error: '' }
    } catch (error) {
      return { ok: false, rows: [], error: `Mnemon Native 输出无法解析：${error.message}` }
    }
  }

  _searchDocuments(query) {
    const dir = path.join(this.dataDir, 'documents', 'active')
    let names
    try { names = fs.readdirSync(dir).filter(name => name.toLowerCase().endsWith('.md')) } catch { return [] }
    const needle = query.toLocaleLowerCase()
    const rows = []
    for (const name of names) {
      const file = path.join(dir, name)
      const text = readBounded(file, MAX_DOCUMENT_FILE_BYTES)
      if (!text) continue
      const at = text.toLocaleLowerCase().indexOf(needle)
      if (at < 0) continue
      const heading = /^#\s+(.+)$/m.exec(text)?.[1]
      const title = compact(heading || name).slice(0, 100)
      const start = Math.max(0, at - 70)
      const excerpt = compact(text.slice(start, Math.min(text.length, at + needle.length + 180))).slice(0, 240)
      rows.push({ title, file: name, excerpt })
      if (rows.length >= 3) break
    }
    return rows
  }

  /** 同步只读快照；不写 Mnemon。query 为空时只读每轮都在的 USER.md/MEMORY.md。 */
  read(query = '') {
    if (typeof query !== 'string') throw new TypeError('query 必须是字符串')
    const q = query.trim()
    if (q.length > MAX_QUERY_CHARS) throw new RangeError(`query 不能超过 ${MAX_QUERY_CHARS} 个字符`)

    const runtimeDir = path.join(this.dataDir, 'runtime')
    const user = readBounded(path.join(runtimeDir, 'USER.md'), MAX_RUNTIME_FILE_BYTES)?.trim() || ''
    const working = readBounded(path.join(runtimeDir, 'MEMORY.md'), MAX_RUNTIME_FILE_BYTES)?.trim() || ''
    const sections = []
    if (user) sections.push(`USER.md:\n${user}`)
    if (working) sections.push(`MEMORY.md:\n${working}`)

    let nativeOk = true
    let insights = []
    let documents = []
    if (q) {
      const native = this._searchNative(q)
      nativeOk = native.ok
      insights = native.rows
      documents = this._searchDocuments(q)
      if (insights.length) {
        sections.push(`长期记忆·查「${q}」:\n${insights.map((x, i) => `${i + 1}. [${x.category}${x.importance === null ? '' : `·重要度${x.importance}`}] ${x.content}`).join('\n')}`)
      } else if (!nativeOk) {
        sections.push(`长期记忆·查「${q}」: 暂时不可查询（仍读取了热记忆）。`)
      } else {
        sections.push(`长期记忆·查「${q}」: 没有找到相关条目。`)
      }
      if (documents.length) {
        sections.push(`项目档案·查「${q}」:\n${documents.map((x, i) => `${i + 1}. ${x.title}：${x.excerpt}`).join('\n')}`)
      }
    }
    if (!sections.length) throw new Error('Mnemon 运行时记忆为空，无法形成本次读忆')
    return {
      text: sections.join('\n\n'),
      query: q,
      nativeOk,
      counts: {
        userChars: Array.from(user).length,
        memoryChars: Array.from(working).length,
        insights: insights.length,
        docs: documents.length,
      },
    }
  }
}
