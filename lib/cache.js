import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

export class TranslationCache {
  constructor(file) {
    this.file = file
    this.map = new Map()
    this.pending = []
    this.loaded = false
  }

  load() {
    if (this.loaded) return this
    this.loaded = true
    if (!this.file || !existsSync(this.file)) return this
    let text = ''
    try {
      text = readFileSync(this.file, 'utf8')
    } catch {
      return this
    }
    for (const line of text.split(/\r?\n/u)) {
      if (line.trim().length === 0) continue
      try {
        const row = JSON.parse(line)
        if (typeof row?.s === 'string' && typeof row?.t === 'string' && row.s.length > 0) {
          this.map.set(row.s, row.t)
        }
      } catch {
        // A partially written final line is expected after an interrupted run.
      }
    }
    return this
  }

  get(source) {
    this.load()
    return this.map.get(source)
  }

  has(source) {
    this.load()
    return this.map.has(source)
  }

  put(source, target) {
    this.load()
    if (typeof source !== 'string' || typeof target !== 'string') return false
    if (source.length === 0 || target.length === 0 || source === target) return false
    if (this.map.get(source) === target) return false
    this.map.set(source, target)
    this.pending.push(JSON.stringify({ s: source, t: target }))
    if (this.pending.length >= 25) this.flush()
    return true
  }

  flush() {
    if (this.pending.length === 0) return
    mkdirSync(path.dirname(this.file), { recursive: true })
    appendFileSync(this.file, `${this.pending.join('\n')}\n`, 'utf8')
    this.pending = []
  }

  get size() {
    this.load()
    return this.map.size
  }

  stats() {
    this.load()
    return { file: this.file, entries: this.map.size }
  }
}

export function openCache(file) {
  return new TranslationCache(file).load()
}
