import { escapeRegExp } from './util.js'

const TAG = /<\/?[a-zA-Z][^<>]{0,160}>/gu
const SECTION = /§[0-9a-fk-orA-FK-OR]/gu
const AMPERSAND = /&[0-9a-fk-orA-FK-OR]/gu
const BRACE = /\{[^{}]{1,120}\}/gu
const PERCENT_INDEXED = /%[0-9]+\$[sd]/gu
const PERCENT_SIMPLE = /%[sd]/gu
const ESCAPED_NEWLINE = /\\n/gu
const DOLLAR_PAREN = /\$\([^)]{1,120}\)/gu

const RULES = [
  TAG,
  SECTION,
  AMPERSAND,
  BRACE,
  PERCENT_INDEXED,
  PERCENT_SIMPLE,
  ESCAPED_NEWLINE,
  DOLLAR_PAREN,
]

const TOKEN = /\[\[\s*(\d+)\s*\]\]|(?<!\[)[〖【\[［]\s*(\d+)\s*[〗】\]］]/gu

const LEGAL_FRAGMENTS = [
  'all rights are reserved',
  'misanthropy',
  'copyright law',
  'questlines are the exclusive property',
]

const RESOURCE_LOCATION = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/u
const FILE_PATH = /^[A-Za-z0-9_./\\-]+\.(?:png|jpe?g|webp|gif|ogg|nbt|json|snbt|txt|toml|js|jar|zip)$/u
const URL = /^(?:https?|ftp):\/\/\S+$/iu
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/u
const SIMPLE_ASCII = /^[A-Za-z0-9_\-.:/ ]+$/u
const COLOR_ONLY = /^[&§0-9a-fk-orA-FK-OR\s]+$/u

export function protect(text) {
  const tokens = []
  let masked = String(text ?? '')
  for (const rule of RULES) {
    rule.lastIndex = 0
    masked = masked.replace(rule, (match) => {
      tokens.push(match)
      return `[[${tokens.length - 1}]]`
    })
  }
  return { masked, tokens }
}

export function restore(text, tokens) {
  let out = String(text ?? '')
  out = out.replace(TOKEN, (match, first, second) => {
    const index = Number(first ?? second)
    const token = tokens[index]
    return token === undefined ? match : token
  })
  // Machine translation sometimes drops one bracket from a masked token. Remove
  // those fragments instead of leaking "[[1]" into the player-facing text.
  out = out.replace(/\[\[\s*\d+\s*\]?/gu, '')
  out = out.replace(/[〖【]\s*\d+\s*[〗】]?/gu, '')
  out = out.replace(/\s+([&§])/gu, '$1')
  out = out.replace(/([&§][0-9a-fk-orA-FK-OR])\s+/giu, '$1')
  return out
}

const FORMAT_TOKEN = /^(?:<\/?[a-zA-Z][^<>]*>|[&§][0-9a-fk-orA-FK-OR])$/u

/**
 * A translation may drop formatting tokens (Bing routinely drops `&n` and
 * `&r`), but every functional token — `%s`, `%1$s`, `{...}`, `\n`, `$(...)` —
 * must survive exactly as many times as it appeared in the source.
 */
export function tokensSurvive(masked, output, tokens) {
  const expected = new Map()
  const actual = new Map()
  for (const match of String(masked).matchAll(TOKEN)) {
    const key = Number(match[1] ?? match[2])
    expected.set(key, (expected.get(key) ?? 0) + 1)
  }
  for (const match of String(output).matchAll(TOKEN)) {
    const key = Number(match[1] ?? match[2])
    actual.set(key, (actual.get(key) ?? 0) + 1)
  }
  for (const [index, count] of expected) {
    if ((actual.get(index) ?? 0) >= count) continue
    const token = tokens[index] ?? ''
    if (FORMAT_TOKEN.test(token)) continue
    return false
  }
  return true
}

export function placeholderSignature(masked) {
  const counts = new Map()
  TOKEN.lastIndex = 0
  for (const match of String(masked).matchAll(TOKEN)) {
    const key = Number(match[1] ?? match[2])
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([key, value]) => `${key}:${value}`)
    .join(',')
}

export function isTranslatable(value, options = {}) {
  const text = String(value ?? '').trim()
  if (text.length < 2) return false
  if (!/[A-Za-z]{2,}/u.test(text)) return false
  const lower = text.toLowerCase()
  if (LEGAL_FRAGMENTS.some((fragment) => lower.includes(fragment))) return false
  if (URL.test(text) || EMAIL.test(text)) return false
  if (RESOURCE_LOCATION.test(text) || FILE_PATH.test(text)) return false
  if (/^[a-z0-9_-]+$/u.test(text)) return false
  if (SIMPLE_ASCII.test(text) && !/[aeiouAEIOU]/u.test(text)) return false
  if (COLOR_ONLY.test(text)) return false
  if (/^(?:true|false|null|-?\d+(?:\.\d+)?)$/u.test(text)) return false
  if (/^\[[a-z][a-z0-9_]*=[^\]]*\]$/iu.test(text)) return false
  if (/^\{[^{}]+\}$/u.test(text) && text.includes(':')) return false
  if (/^<[^>]+>$/u.test(text)) return false
  if (/^%[sd]$/u.test(text)) return false
  // Patchouli/FTB language keys, commands, and annotation tokens are not prose.
  if (/^(?:[a-z0-9_-]+\.){2,}[a-z0-9_.-]+$/u.test(text)) return false
  if (/^%[a-z](?:\s+[A-Z]+)?$/u.test(text)) return false
  if (/^[/@]/u.test(text)) return false
  if (/^\{\s*@/u.test(text)) return false
  if (/\d/u.test(text) && /^[A-Z][a-z]?(?:[A-Z][a-z]?\d*)+$/u.test(text)) return false
  return true
}

export function normalizeGlossary(input) {
  if (input === undefined || input === null) return []
  let source = input
  if (typeof source === 'string') {
    const trimmed = source.trim()
    if (trimmed.startsWith('{')) {
      source = JSON.parse(trimmed)
    } else {
      throw new Error(`glossary 不是 JSON 对象: ${source}`)
    }
  }
  if (Array.isArray(source)) {
    return source
      .filter((row) => Array.isArray(row) && typeof row[0] === 'string' && typeof row[1] === 'string')
      .map(([from, to]) => [from, to])
  }
  if (typeof source !== 'object') return []
  return Object.entries(source)
    .filter(([from, to]) => typeof from === 'string' && from.length > 0 && typeof to === 'string' && to.length > 0)
    .map(([from, to]) => [from, to])
}

export function applyGlossary(text, glossary) {
  if (!glossary || glossary.length === 0) return text
  let out = text
  const ordered = [...glossary].sort((a, b) => b[0].length - a[0].length)
  for (const [from, to] of ordered) {
    const left = /^[A-Za-z0-9]/u.test(from) ? '(?<![A-Za-z0-9])' : ''
    const right = /[A-Za-z0-9]$/u.test(from) ? '(?![A-Za-z0-9])' : ''
    out = out.replace(new RegExp(`${left}${escapeRegExp(from)}${right}`, 'giu'), to)
  }
  return out
}

export function countCjk(text) {
  return (String(text ?? '').match(/[\u3400-\u9fff]/gu) ?? []).length
}

export function looksUntranslated(source, target) {
  if (!target || target.trim().length === 0) return true
  if (target.trim() === source.trim()) return true
  return false
}
