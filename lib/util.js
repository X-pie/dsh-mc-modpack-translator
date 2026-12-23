import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'

const DEFAULT_SKIP = new Set([
  '.git',
  '.hg',
  '.svn',
  '.idea',
  '.vscode',
  '__pycache__',
  'node_modules',
  '.dsh-mc-translator',
  'out',
])

export function toPosix(value) {
  return value.replaceAll('\\', '/')
}

export function unique(values) {
  return [...new Set(values)]
}

export function walkFiles(root, filter, options = {}) {
  const found = []
  const skip = new Set([...DEFAULT_SKIP, ...(options.skipNames ?? [])])
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop()
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (!skip.has(entry.name)) stack.push(abs)
      } else if (entry.isFile() && (filter === undefined || filter(abs))) {
        found.push(abs)
      }
    }
  }
  found.sort()
  return found
}

export function walkDirs(root, filter, options = {}) {
  const found = []
  const skip = new Set([...DEFAULT_SKIP, ...(options.skipNames ?? [])])
  const stack = [root]
  while (stack.length > 0) {
    const dir = stack.pop()
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (skip.has(entry.name)) continue
      const abs = path.join(dir, entry.name)
      if (filter === undefined || filter(abs)) found.push(abs)
      stack.push(abs)
    }
  }
  found.sort()
  return found
}

export function readText(file) {
  return readFileSync(file, 'utf8').replace(/^\uFEFF/u, '')
}

export function readJson(file) {
  return JSON.parse(readText(file))
}

export function readJsonSafe(file) {
  try {
    return readJson(file)
  } catch {
    return undefined
  }
}

export function ensureDir(dir) {
  mkdirSync(dir, { recursive: true })
}

export function writeText(file, content) {
  ensureDir(path.dirname(file))
  writeFileSync(file, content, 'utf8')
}

export function writeJson(file, value) {
  writeText(file, `${JSON.stringify(value, null, 2)}\n`)
}

export function copyTree(src, dst, options = {}) {
  const skip = new Set((options.skipPaths ?? []).map((p) => path.resolve(p).toLowerCase()))
  const stack = [[path.resolve(src), path.resolve(dst)]]
  while (stack.length > 0) {
    const [from, to] = stack.pop()
    if (skip.has(from.toLowerCase())) continue
    ensureDir(to)
    let entries
    try {
      entries = readdirSync(from, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const abs = path.join(from, entry.name)
      if (skip.has(abs.toLowerCase())) continue
      const target = path.join(to, entry.name)
      if (entry.isDirectory()) {
        if (DEFAULT_SKIP.has(entry.name)) continue
        stack.push([abs, target])
      } else if (entry.isFile()) {
        ensureDir(path.dirname(target))
        copyFileSync(abs, target)
      }
    }
  }
}

export function isInside(parent, child) {
  const rel = path.relative(path.resolve(parent), path.resolve(child))
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

export function safeName(value, fallback = 'modpack') {
  const name = String(value ?? '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/gu, '-')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 120)
  return name || fallback
}

export function formatInt(value) {
  return new Intl.NumberFormat('zh-CN').format(Number(value) || 0)
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MiB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GiB`
}

export function fileSize(file) {
  try {
    return statSync(file).size
  } catch {
    return 0
  }
}

export function exists(file) {
  return existsSync(file)
}

export function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

export function truncate(value, max = 120) {
  const text = String(value ?? '').replace(/\s+/gu, ' ').trim()
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1))}…`
}

export function nowIso() {
  return new Date().toISOString()
}
