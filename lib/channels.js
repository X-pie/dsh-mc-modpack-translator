import path from 'node:path'
import {
  exists,
  readJsonSafe,
  readText,
  toPosix,
  unique,
  walkDirs,
  walkFiles,
} from './util.js'
import { decodeLgq, isLgq } from './lgq.js'
import { isTranslatable } from './text.js'
import {
  collectConfigJson,
  collectKubejsTooltipGenerated,
  collectKubejsUi,
  collectMods,
  collectVaultPatcher,
  collectVaultPatcherGenerated,
} from './extra.js'

export const CHANNELS = [
  'quests', 'lang', 'patchouli', 'kubejs', 'fancymenu', 'tips',
  'mods', 'configjson', 'kubejsui', 'vaultpatcher',
  'vphardcoded', 'tooltips',
]

export const CHANNEL_LABELS = {
  quests: 'FTB 任务',
  lang: '语言文件',
  patchouli: 'Patchouli 手册',
  kubejs: 'KubeJS 文本',
  fancymenu: 'FancyMenu 菜单',
  tips: '加载提示',
  mods: '模组 Jar 语言/数据',
  configjson: '配置 JSON 文本',
  kubejsui: 'KubeJS 自定义 UI',
  vaultpatcher: 'VaultPatcher 模块',
  vphardcoded: 'VaultPatcher 自动生成',
  tooltips: 'KubeJS Tooltip 自动生成',
}

const TEXT_KEYS = new Set([
  'name',
  'text',
  'title',
  'subtitle',
  'description',
  'landing_text',
  'intro',
  'header',
  'caption',
  'tooltip',
  'usage',
  'preface',
  'author',
  'display_name',
  'flavour',
  'hint',
])

const QUEST_INLINE = /^(\s*)(title|subtitle):\s*"(.*)"(\s*,?)\s*$/u
const QUEST_WHOLE = /^(\s*)"(.*)"(\s*,?)\s*$/u
const FANCY_LINE = /^(\s*(?:label|description|tooltip|text)\s*=\s*)(.*)$/u

const KUBEJS_RENAME_SINGLE = /event\.renameItem\(\s*'((?:\\.|[^'\\])*)'\s*,\s*'((?:\\.|[^'\\])*)'\s*\)/gu
const KUBEJS_RENAME_DOUBLE = /event\.renameItem\(\s*"((?:\\.|[^"\\])*)"\s*,\s*"((?:\\.|[^"\\])*)"\s*\)/gu
const KUBEJS_ADD_SINGLE = /event\.add\(\s*'((?:\\.|[^'\\])*)'\s*,\s*'((?:\\.|[^'\\])*)'\s*\)/gu
const KUBEJS_ADD_DOUBLE = /event\.add\(\s*"((?:\\.|[^"\\])*)"\s*,\s*"((?:\\.|[^"\\])*)"\s*\)/gu

export function resolveRoot(modpackDir) {
  if (!modpackDir || typeof modpackDir !== 'string') throw new Error('缺少 modpackDir')
  const input = path.resolve(modpackDir)
  if (!exists(input)) throw new Error(`目录不存在: ${input}`)

  const candidates = [
    { root: path.join(input, 'overrides'), metaRoot: input },
    { root: input, metaRoot: input },
    { root: path.join(input, '.minecraft'), metaRoot: input },
  ]
  for (const candidate of candidates) {
    if (!exists(candidate.root)) continue
    if (exists(path.join(candidate.root, 'config')) || exists(path.join(candidate.root, 'kubejs')) || exists(path.join(candidate.root, 'mods'))) {
      const metaRoot = path.basename(candidate.root).toLowerCase() === 'overrides'
        ? path.dirname(candidate.root)
        : candidate.metaRoot
      return { input, root: candidate.root, metaRoot }
    }
  }
  throw new Error(`没有在 ${input} 找到 config/、kubejs/ 或 overrides/，请指向游戏实例或整合包解压根目录`)
}

function replaceSegment(rel, from, to) {
  return rel
    .split('/')
    .map((part) => (part === from ? to : part))
    .join('/')
}

function parseQuestFile(abs, root) {
  const raw = readText(abs)
  const encoded = isLgq(raw)
  let text = raw
  if (encoded) {
    text = decodeLgq(raw)
    if (text === null) return { abs, rel: toPosix(path.relative(root, abs)), encoded, error: 'LGQ1 校验失败' }
  }
  return {
    abs,
    rel: toPosix(path.relative(root, abs)),
    encoded,
    lines: text.split('\n'),
  }
}

function collectQuests(root) {
  const dir = path.join(root, 'config', 'ftbquests', 'quests')
  const files = walkFiles(dir, (file) => file.endsWith('.snbt'))
  const planFiles = []
  const entries = []
  const errors = []
  let encodedFiles = 0

  for (const abs of files) {
    let file
    try {
      file = parseQuestFile(abs, root)
    } catch (error) {
      errors.push(`${toPosix(path.relative(root, abs))}: ${String(error.message)}`)
      continue
    }
    if (file.error) {
      errors.push(`${file.rel}: ${file.error}`)
      continue
    }
    if (file.encoded) encodedFiles += 1
    const fileIdx = planFiles.length
    planFiles.push(file)
    for (let lineNo = 0; lineNo < file.lines.length; lineNo += 1) {
      const line = file.lines[lineNo]
      const inline = QUEST_INLINE.exec(line)
      if (inline !== null) {
        if (isTranslatable(inline[3])) {
          entries.push({
            fileIdx,
            line: lineNo,
            kind: inline[2],
            prefix: `${inline[1]}${inline[2]}: "`,
            suffix: `"${inline[4]}`,
            text: inline[3],
          })
        }
        continue
      }
      const whole = QUEST_WHOLE.exec(line)
      if (whole !== null && isTranslatable(whole[2])) {
        entries.push({
          fileIdx,
          line: lineNo,
          kind: 'desc',
          prefix: `${whole[1]}"`,
          suffix: `"${whole[3]}`,
          text: whole[2],
        })
      }
    }
  }

  return { channel: 'quests', dir, files: planFiles, entries, errors, encodedFiles }
}

function collectLang(root) {
  const files = walkFiles(root, (file) => /(?:^|[\\/])en_us\.json$/iu.test(file))
      .filter((file) => !toPosix(file).toLowerCase().includes('/patchouli_books/'))
  const planFiles = []
  const entries = []
  const errors = []

  for (const abs of files) {
    const data = readJsonSafe(abs)
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      errors.push(`${toPosix(path.relative(root, abs))}: JSON 解析失败或不是对象`)
      continue
    }
    const rel = toPosix(path.relative(root, abs))
    const outRel = rel.replace(/en_us\.json$/iu, 'zh_cn.json')
    const fileEntries = []
    for (const [key, value] of Object.entries(data)) {
      if (typeof value !== 'string' || !isTranslatable(value, { mode: 'lang' })) continue
      fileEntries.push({ key, text: value })
    }
    const fileIdx = planFiles.length
    planFiles.push({ abs, rel, outRel, data, entries: fileEntries })
    for (const entry of fileEntries) entries.push({ ...entry, fileIdx })
  }

  return { channel: 'lang', files: planFiles, entries, errors }
}

function walkPatchStrings(value, pathParts, output, parentKey = '') {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      walkPatchStrings(value[index], [...pathParts, index], output, parentKey)
    }
    return
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      walkPatchStrings(child, [...pathParts, key], output, key)
    }
    return
  }
  if (typeof value === 'string' && TEXT_KEYS.has(parentKey.toLowerCase()) && isTranslatable(value)) {
    output.push({ path: pathParts, text: value })
  }
}

function collectPatchouli(root) {
  const dirs = walkDirs(root, (dir) => {
    const normalized = toPosix(dir).toLowerCase()
    return path.basename(dir).toLowerCase() === 'en_us' && normalized.includes('/patchouli_books/')
  })
  const planFiles = []
  const entries = []
  const errors = []

  for (const dir of dirs) {
    const files = walkFiles(dir, (file) => file.toLowerCase().endsWith('.json'))
    for (const abs of files) {
      const data = readJsonSafe(abs)
      if (data === null || typeof data !== 'object') {
        errors.push(`${toPosix(path.relative(root, abs))}: JSON 解析失败`)
        continue
      }
      const rel = toPosix(path.relative(root, abs))
      const outRel = replaceSegment(rel, 'en_us', 'zh_cn')
      const fileEntries = []
      walkPatchStrings(data, [], fileEntries)
      const fileIdx = planFiles.length
      planFiles.push({ abs, rel, outRel, data, entries: fileEntries })
      for (const entry of fileEntries) entries.push({ ...entry, fileIdx })
    }
  }

  return { channel: 'patchouli', files: planFiles, entries, errors }
}

function unescapeJs(value) {
  return value
    .replace(/\\n/gu, '\n')
    .replace(/\\r/gu, '\r')
    .replace(/\\t/gu, '\t')
    .replace(/\\'/gu, "'")
    .replace(/\\"/gu, '"')
    .replace(/\\\\/gu, '\\')
}

function collectKubejs(root) {
  const dir = path.join(root, 'kubejs', 'client_scripts')
  const files = walkFiles(dir, (file) => file.toLowerCase().endsWith('.js'))
  const planFiles = []
  const entries = []
  const errors = []

  for (const abs of files) {
    let text
    try {
      text = readText(abs)
    } catch {
      continue
    }
    if (!text.includes('ClientEvents.lang') && !text.includes('event.renameItem') && !text.includes('event.add')) continue
    const ops = []
    const seen = new Set()
    const definitions = [
      ['renameItem', KUBEJS_RENAME_SINGLE],
      ['renameItem', KUBEJS_RENAME_DOUBLE],
      ['add', KUBEJS_ADD_SINGLE],
      ['add', KUBEJS_ADD_DOUBLE],
    ]
    for (const [op, rule] of definitions) {
      rule.lastIndex = 0
      for (const match of text.matchAll(rule)) {
        const id = unescapeJs(match[1])
        const display = unescapeJs(match[2])
        const key = `${op}\u0000${id}`
        if (seen.has(key) || !isTranslatable(display)) continue
        seen.add(key)
        ops.push({ op, id, text: display })
      }
    }
    if (ops.length === 0) continue
    const rel = toPosix(path.relative(root, abs))
    const fileIdx = planFiles.length
    planFiles.push({ abs, rel, ops })
    for (const op of ops) entries.push({ ...op, fileIdx })
  }

  if (planFiles.length > 0) {
    for (const file of planFiles) file.outRel = 'kubejs/client_scripts/lang_zh_cn.js'
  }

  return { channel: 'kubejs', files: planFiles, entries, errors }
}

function collectFancymenu(root) {
  const dir = path.join(root, 'config', 'fancymenu')
  const files = walkFiles(dir, (file) => file.toLowerCase().endsWith('.txt'))
  const planFiles = []
  const entries = []
  const errors = []

  for (const abs of files) {
    let text
    try {
      text = readText(abs)
    } catch {
      continue
    }
    const eol = text.includes('\r\n') ? '\r\n' : '\n'
    const lines = text.split(/\r?\n/u)
    const rel = toPosix(path.relative(root, abs))
    const isSplash = path.basename(abs).toLowerCase() === 'splashes.txt'
    const fileEntries = []
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]
      if (isSplash) {
        if (line.trim().length > 0 && isTranslatable(line)) {
          fileEntries.push({ line: index, kind: 'splash', prefix: '', text: line })
        }
        continue
      }
      const match = FANCY_LINE.exec(line)
      if (match !== null && isTranslatable(match[2])) {
        fileEntries.push({ line: index, kind: 'layout', prefix: match[1], text: match[2] })
      }
    }
    if (fileEntries.length === 0) continue
    const fileIdx = planFiles.length
    planFiles.push({ abs, rel, eol, lines, entries: fileEntries })
    for (const entry of fileEntries) entries.push({ ...entry, fileIdx })
  }

  return { channel: 'fancymenu', files: planFiles, entries, errors }
}

function parseTips(text) {
  const keyIndex = text.indexOf('tipsList')
  if (keyIndex === -1) return null
  const start = text.indexOf('[', keyIndex)
  if (start === -1) return null
  const items = []
  let buffer = ''
  let inString = false
  let escaped = false
  let index = start + 1
  for (; index < text.length; index += 1) {
    const char = text[index]
    if (inString) {
      if (escaped) {
        buffer += char
        escaped = false
      } else if (char === '\\') {
        buffer += char
        escaped = true
      } else if (char === '"') {
        items.push(buffer)
        buffer = ''
        inString = false
      } else {
        buffer += char
      }
    } else if (char === '"') {
      inString = true
    } else if (char === ']') {
      break
    }
  }
  if (inString) return null
  return { head: text.slice(0, start), tail: text.slice(index + 1), items }
}

function collectTips(root) {
  const abs = path.join(root, 'config', 'tips_enhancement-client.toml')
  if (!exists(abs)) return { channel: 'tips', files: [], entries: [], errors: [] }
  let text
  try {
    text = readText(abs)
  } catch {
    return { channel: 'tips', files: [], entries: [], errors: [`${abs}: 读取失败`] }
  }
  const parsed = parseTips(text)
  if (parsed === null) return { channel: 'tips', files: [], entries: [], errors: [`${abs}: 无法解析 tipsList`] }
  const entries = []
  parsed.items.forEach((item, index) => {
    if (isTranslatable(item)) entries.push({ line: index, kind: 'tip', prefix: '', text: item })
  })
  const rel = toPosix(path.relative(root, abs))
  return {
    channel: 'tips',
    files: [{ abs, rel, head: parsed.head, tail: parsed.tail, items: parsed.items }],
    entries,
    errors: [],
  }
}

const COLLECTORS = {
  quests: collectQuests,
  lang: collectLang,
  patchouli: collectPatchouli,
  kubejs: collectKubejs,
  fancymenu: collectFancymenu,
  tips: collectTips,
  mods: collectMods,
  configjson: collectConfigJson,
  kubejsui: collectKubejsUi,
  vaultpatcher: collectVaultPatcher,
  vphardcoded: collectVaultPatcherGenerated,
  tooltips: collectKubejsTooltipGenerated,
}

export function readModpackMeta(metaRoot, root, overrides = {}) {
  const candidates = [path.join(metaRoot, 'manifest.json'), path.join(root, 'manifest.json')]
  let manifest
  for (const candidate of candidates) {
    manifest = readJsonSafe(candidate)
    if (manifest !== undefined && manifest !== null && typeof manifest === 'object') break
  }
  const fallbackName = path.basename(metaRoot) || path.basename(root)
  return {
    name: overrides.name || manifest?.name || fallbackName,
    version: overrides.version || manifest?.version || '',
    author: manifest?.author || '',
    manifest,
  }
}

export function collectChannels(modpackDir, selected = CHANNELS, overrides = {}) {
  const { root, metaRoot } = resolveRoot(modpackDir)
  const requested = selected.length > 0 ? selected : CHANNELS
  const invalid = requested.filter((channel) => !CHANNELS.includes(channel))
  if (invalid.length > 0) throw new Error(`未知通道: ${invalid.join(', ')}`)

  const plans = {}
  for (const channel of requested) plans[channel] = COLLECTORS[channel](root)

  const entries = []
  for (const channel of requested) {
    for (const entry of plans[channel].entries) entries.push(entry)
  }
  const meta = readModpackMeta(metaRoot, root, overrides)

  return {
    modpackDir: path.resolve(modpackDir),
    root,
    metaRoot,
    meta,
    plans,
    channels: requested,
    entries,
    strings: unique(entries.map((entry) => entry.text)),
  }
}

export function summarizePlan(plan) {
  const entries = plan?.entries ?? []
  const strings = unique(entries.map((entry) => entry.text))
  return {
    files: plan?.files?.length ?? 0,
    strings: entries.length,
    unique: strings.length,
    encodedFiles: plan?.encodedFiles ?? 0,
    errors: plan?.errors?.length ?? 0,
  }
}

export function allChannelTexts(collection, channel) {
  const plan = collection.plans[channel]
  if (plan === undefined) return []
  return unique(plan.entries.map((entry) => entry.text))
}
