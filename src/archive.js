/**
 * 底座之外的本地不可变文档存档（Python archive.py 的 JS 移植）。
 *
 * 文件按正文的 SHA-256 命名；同一正文永远指向同一文件。
 * 写入落临时文件并 fsync，再原子改名；读取时重算哈希。
 */

import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const DEFAULT_ARCHIVE_ROOT = process.env.XIAOGUANG_ARCHIVE_DIR || path.join(os.homedir(), '.dsh', 'xiaoguang_archive')

const HEX64 = /^[0-9a-f]{64}$/

export class ArchiveError extends Error {}

function summarizeDocumentId(docId) {
  if (typeof docId !== 'string') return `类型 ${docId === null ? 'null' : typeof docId}`
  let head = docId.slice(0, 80)
  if (docId.length > 80 && /[\uD800-\uDBFF]$/.test(head)) head = head.slice(0, -1)
  return `${JSON.stringify(head)}${docId.length > 80 ? `…（共 ${docId.length} 个 UTF-16 单元）` : ''}`
}

export class InvalidDocumentId extends ArchiveError {
  constructor(docId) {
    super(`不是合法的文档 id（需要 64 位小写十六进制 SHA-256）: ${summarizeDocumentId(docId)}`)
    this.name = 'InvalidDocumentId'
    this.docId = docId
  }
}

export class ArchiveCorrupted extends ArchiveError {
  constructor(docId) {
    super(`存档 ${docId} 的正文与哈希不一致`)
    this.name = 'ArchiveCorrupted'
    this.docId = docId
  }
}

export class KeyError extends ArchiveError {
  constructor(docId) {
    super(`存档不存在: ${docId}`)
    this.name = 'KeyError'
    this.key = docId
  }
}

function temporaryName(directory) {
  return path.join(directory, `.tmp-${process.pid}-${randomBytes(8).toString('hex')}`)
}

export class ArchiveStore {
  constructor(root) {
    if (typeof root !== 'string' || root.length === 0) {
      throw new TypeError('存档目录必须是非空字符串')
    }
    this.root = path.resolve(root)
    this.docsDir = path.join(this.root, 'docs')
    fs.mkdirSync(this.docsDir, { recursive: true })
  }

  static digest(text) {
    if (typeof text !== 'string') throw new TypeError('存档正文必须是字符串')
    return createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex')
  }

  _pathFor(docId) {
    if (typeof docId !== 'string' || !HEX64.test(docId)) {
      throw new InvalidDocumentId(docId)
    }
    return path.join(this.docsDir, `${docId}.md`)
  }

  documentPath(docId) {
    return this._pathFor(docId)
  }

  put(text) {
    if (typeof text !== 'string') throw new TypeError('存档正文必须是字符串')
    const data = Buffer.from(text, 'utf8')
    const docId = ArchiveStore.digest(text)
    const target = this._pathFor(docId)

    if (!fs.existsSync(target)) {
      const temp = temporaryName(this.docsDir)
      let fd
      try {
        fd = fs.openSync(temp, 'wx')
        fs.writeFileSync(fd, data)
        fs.fsyncSync(fd)
        fs.closeSync(fd)
        fd = undefined
        fs.renameSync(temp, target)
      } finally {
        if (fd !== undefined) {
          try { fs.closeSync(fd) } catch { /* best-effort cleanup */ }
        }
        fs.rmSync(temp, { force: true })
      }
    }

    if (!fs.readFileSync(target).equals(data)) throw new ArchiveCorrupted(docId)
    return docId
  }

  get(docId) {
    const target = this._pathFor(docId)
    let data
    try {
      data = fs.readFileSync(target)
    } catch (error) {
      if (error && error.code === 'ENOENT') throw new KeyError(docId)
      throw error
    }
    if (createHash('sha256').update(data).digest('hex') !== docId) {
      throw new ArchiveCorrupted(docId)
    }
    const text = data.toString('utf8')
    // Node 解码会悄悄替换坏字节；坏掉的存档必须报错而不是返回假文本。
    if (!Buffer.from(text, 'utf8').equals(data)) throw new ArchiveCorrupted(docId)
    return text
  }
}
