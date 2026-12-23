/**
 * Self 的持久化：每一步成长写一个独立、只增不改的快照文件。
 *
 * self/00000001.json 是第一次成长后的完整 memory；下一次成长读取上一步，
 * 写 00000002.json。旧文件永不修改，因此磁盘上保存的也是不可变历史。
 */

import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { Self } from './core.js'

const SNAPSHOT_NAME = /^(\d{8})\.json$/

export class SelfLedger {
  constructor(root) {
    if (typeof root !== 'string' || root.length === 0) {
      throw new TypeError('SelfLedger root 必须是非空字符串')
    }
    this.dir = path.join(path.resolve(root), 'self')
    fs.mkdirSync(this.dir, { recursive: true })
  }

  _snapshots() {
    return fs.readdirSync(this.dir)
      .map(name => {
        const match = SNAPSHOT_NAME.exec(name)
        return match ? { name, step: Number(match[1]) } : undefined
      })
      .filter(Boolean)
      .sort((left, right) => left.step - right.step)
  }

  current() {
    const snapshots = this._snapshots()
    if (snapshots.length === 0) return { self: new Self(), step: 0 }
    const last = snapshots[snapshots.length - 1]
    const file = path.join(this.dir, last.name)
    let record
    try {
      record = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (error) {
      throw new Error(`Self 快照损坏 ${file}: ${error.message}`)
    }
    if (
      record === null
      || typeof record !== 'object'
      || typeof record.name !== 'string'
      || !Array.isArray(record.memory)
      || record.memory.length === 0
      || record.memory.some(item => typeof item !== 'string')
    ) {
      throw new Error(`Self 快照损坏: ${file}`)
    }
    return { self: new Self(record.name, record.memory), step: last.step }
  }

  append(previous, previousStep, next) {
    if (!(previous instanceof Self) || !(next instanceof Self)) {
      throw new TypeError('SelfLedger.append 只接受 Self')
    }
    if (!Number.isInteger(previousStep) || previousStep < 0) {
      throw new TypeError('previousStep 必须是非负整数')
    }
    const latest = this.current()
    if (latest.step !== previousStep || !latest.self.is_same_person(previous)) {
      throw new Error('Self 已在别处成长，本次快照未写入，请重试')
    }
    if (!next.includes(previous)) throw new Error('新 Self 必须包含旧 Self')
    if (next.memory.length <= previous.memory.length) throw new Error('新 Self 必须追加记忆')

    const step = previousStep + 1
    const target = path.join(this.dir, `${String(step).padStart(8, '0')}.json`)
    if (fs.existsSync(target)) throw new Error(`Self 快照已存在: ${target}`)
    const temp = path.join(this.dir, `.tmp-${process.pid}-${randomBytes(8).toString('hex')}`)
    const record = {
      version: 1,
      step,
      name: next.name,
      memory: [...next.memory],
      createdAt: new Date().toISOString(),
    }
    const serialized = `${JSON.stringify(record, null, 2)}\n`
    let fd
    try {
      fd = fs.openSync(temp, 'wx')
      fs.writeFileSync(fd, serialized, 'utf8')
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
    return { step, path: target }
  }
}
