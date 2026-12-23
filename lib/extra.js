import path from 'node:path'
import {
  exists,
  readJsonSafe,
  readText,
  toPosix,
  unique,
  walkFiles,
  writeJson,
  writeText,
} from './util.js'
import { listZipEntryNames, readZipFileEntries } from './zip.js'
import { isTranslatable } from './text.js'

const DATA_KEYS = new Set(['title', 'description', 'name', 'flavour_text', 'subtitle', 'text', 'tooltip'])
const CONFIG_KEYS = new Set(['name', 'description', 'title', 'subtitle', 'text', 'tooltip'])
const KEY_LABELS = new Set(['Shift', 'Ctrl', 'Alt', 'Tab', 'Esc', 'Enter', 'Space'])

function hasCjk(value) {
  return /[\u3400-\u9fff]/u.test(String(value ?? ''))
}

function parseJson(data) {
  try {
    return JSON.parse(data.toString('utf8').replace(/^\uFEFF/u, ''))
  } catch {
    return undefined
  }
}

function walkJson(value, parts, output, parentKey = '') {
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      walkJson(value[index], [...parts, index], output, parentKey)
    }
    return
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      walkJson(child, [...parts, key], output, key)
    }
    return
  }
  if (typeof value !== 'string') return
  const lower = String(parentKey).toLowerCase()
  if (parentKey === 'stats' || DATA_KEYS.has(lower) || CONFIG_KEYS.has(lower)) {
    if (isTranslatable(value)) output.push({ path: parts, text: value })
  }
}

function getAt(value, parts) {
  let current = value
  for (const part of parts) {
    if (current === null || current === undefined) return undefined
    current = current[part]
  }
  return current
}

function setAt(value, parts, next) {
  let current = value
  for (let index = 0; index < parts.length - 1; index += 1) {
    if (current[parts[index]] === null || typeof current[parts[index]] !== 'object') current[parts[index]] = {}
    current = current[parts[index]]
  }
  current[parts[parts.length - 1]] = next
}

function collectMods(root) {
  const modsDir = path.join(root, 'mods')
  if (!exists(modsDir)) return { channel: 'mods', files: [], entries: [], errors: [] }

  const langData = new Map()
  const dataPlans = []
  const errors = []
  for (const jar of walkFiles(modsDir, (file) => file.toLowerCase().endsWith('.jar'))) {
    let entries
    try {
      entries = readZipFileEntries(jar, (name) =>
        /^assets\/[^/]+\/lang\/en_us\.json$/iu.test(name)
        || /^data\/[^/]+\/(?:advancements|recipes)\/.*\.json$/iu.test(name))
    } catch (error) {
      errors.push(`${toPosix(path.relative(root, jar))}: ${String(error.message)}`)
      continue
    }
    for (const entry of entries) {
      const data = parseJson(entry.data)
      if (data === undefined || data === null || typeof data !== 'object') continue
      const lang = /^assets\/([^/]+)\/lang\/en_us\.json$/iu.exec(entry.name)
      if (lang !== null) {
        const ns = lang[1]
        if (!langData.has(ns)) langData.set(ns, {})
        Object.assign(langData.get(ns), data)
      } else {
        dataPlans.push({ kind: 'data', rel: `kubejs/${entry.name}`, outRel: `kubejs/${entry.name}`, data, entries: [] })
      }
    }
  }

  const files = []
  for (const [ns, data] of langData) {
    files.push({ kind: 'lang', ns, outRel: `kubejs/assets/${ns}/lang/zh_cn.json`, data, entries: [] })
  }
  files.push(...dataPlans)
  const allEntries = []
  files.forEach((file, fileIdx) => {
    const collected = []
    if (file.kind === 'lang') {
      for (const [key, value] of Object.entries(file.data)) {
        if (typeof value === 'string' && isTranslatable(value, { mode: 'lang' })) collected.push({ key, text: value })
      }
    } else {
      walkJson(file.data, [], collected)
    }
    file.entries = collected
    for (const entry of collected) allEntries.push({ ...entry, fileIdx })
  })
  // Most recipe JSON files contain no display strings at all. Keeping them would
  // make a 400-jar pack produce tens of thousands of useless override files.
  const remap = new Map()
  const kept = []
  files.forEach((file, oldIdx) => {
    if (file.entries.length === 0) return
    remap.set(oldIdx, kept.length)
    kept.push(file)
  })
  const entries = allEntries
    .filter((entry) => remap.has(entry.fileIdx))
    .map((entry) => ({ ...entry, fileIdx: remap.get(entry.fileIdx) }))
  return { channel: 'mods', files: kept, entries, errors }
}

function collectConfigJson(root) {
  const dir = path.join(root, 'config', 'class_enhancement', 'classes')
  const files = walkFiles(dir, (file) => file.toLowerCase().endsWith('.json'))
  const plans = []
  const entries = []
  const errors = []
  for (const abs of files) {
    const data = readJsonSafe(abs)
    if (data === null || typeof data !== 'object') {
      errors.push(`${toPosix(path.relative(root, abs))}: JSON 解析失败`)
      continue
    }
    const collected = []
    walkJson(data, [], collected)
    const fileIdx = plans.length
    const rel = `config/class_enhancement/classes/${path.basename(abs)}`
    plans.push({ abs, rel, outRel: rel, data, entries: collected })
    for (const entry of collected) entries.push({ ...entry, fileIdx })
  }
  return { channel: 'configjson', files: plans, entries, errors }
}

function stripJsComment(line) {
  let quote = null
  let escaped = false
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (quote !== null) {
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === quote) quote = null
    } else if (char === "'" || char === '"') {
      quote = char
    } else if (char === '/' && line[index + 1] === '/') {
      return line.slice(0, index)
    }
  }
  return line
}

const JS_SINGLE = /'((?:\\.|[^'\\])*)'/gu
const JS_DOUBLE = /"((?:\\.|[^"\\])*)"/gu

function isUiText(value) {
  const text = String(value ?? '')
  if (KEY_LABELS.has(text) || !isTranslatable(text)) return false
  // `Java.loadClass("com.example.Foo")`, internal class names and resource
  // locations are code, not prose.
  if (/^[A-Za-z_$][A-Za-z0-9_$.]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)+$/u.test(text)) return false
  if (/^[a-z0-9_.-]+:[a-z0-9_./-]+$/u.test(text)) return false
  if (!/\s/u.test(text) && text.includes('/')) return false
  if (!/\s/u.test(text) && /^[a-z]/u.test(text)) return false
  if (/^[A-Z][A-Za-z0-9_$]*$/u.test(text) && (text.match(/[A-Z]/gu)?.length ?? 0) > 1) return false
  if (/^[A-Za-z0-9_./$+-]+$/u.test(text) && !/\s/u.test(text) && text === text.toLowerCase()) return false
  return true
}

function collectKubejsUi(root) {
  const dir = path.join(root, 'kubejs', 'client_scripts')
  const files = walkFiles(dir, (file) => file.toLowerCase().endsWith('.js'))
      .filter((file) => !/(?:^|[\\/])(?:lang|lang_zh_cn)\.js$/iu.test(file))
  const plans = []
  const entries = []
  const errors = []
  for (const abs of files) {
    let text
    try {
      text = readText(abs)
    } catch {
      continue
    }
    const lines = text.split(/\r?\n/u)
    const collected = []
    let block = false
    lines.forEach((line, lineNo) => {
      let code = line
      if (block) {
        const end = code.indexOf('*/')
        if (end === -1) return
        block = false
        code = code.slice(end + 2)
      }
      const start = code.indexOf('/*')
      if (start !== -1) {
        block = code.indexOf('*/', start + 2) === -1
        code = code.slice(0, start)
      }
      code = stripJsComment(code)
      for (const rule of [JS_SINGLE, JS_DOUBLE]) {
        rule.lastIndex = 0
        for (const match of code.matchAll(rule)) {
          const body = match[1]
          if (!isUiText(body)) continue
          collected.push({ line: lineNo, text: body })
        }
      }
    })
    if (collected.length === 0) continue
    const fileIdx = plans.length
    const rel = toPosix(path.relative(root, abs))
    plans.push({ abs, rel, outRel: rel, lines, entries: collected })
    for (const entry of collected) entries.push({ ...entry, fileIdx })
  }
  return { channel: 'kubejsui', files: plans, entries, errors }
}

function parseClassStrings(buffer) {
  if (buffer.length < 10 || buffer.readUInt32BE(0) !== 0xcafebabe) return []
  const count = buffer.readUInt16BE(8)
  let pos = 10
  let index = 1
  const strings = []
  try {
    while (index < count) {
      const tag = buffer[pos]
      pos += 1
      if (tag === 1) {
        const length = buffer.readUInt16BE(pos)
        pos += 2
        strings.push(buffer.toString('utf8', pos, pos + length))
        pos += length
      } else if (tag === 3 || tag === 4 || tag === 9 || tag === 10 || tag === 11 || tag === 12 || tag === 17 || tag === 18) {
        pos += 4
      } else if (tag === 5 || tag === 6) {
        pos += 8
        index += 1
      } else if (tag === 7 || tag === 8 || tag === 16 || tag === 19 || tag === 20) {
        pos += 2
      } else if (tag === 15) {
        pos += 3
      } else {
        break
      }
      index += 1
    }
  } catch {
    // A malformed optional class should not abort the whole mod scan.
  }
  return strings
}

function isUiClass(name) {
  return /(?:screen|gui|tooltip|button|menu|widget|hud|client|render|toast|title|text|itemdescription)/iu.test(name)
}

function scanModClasses(jar, tooltipOnly) {
  const entries = readZipFileEntries(jar, (name) =>
    name.endsWith('.class')
    && (tooltipOnly ? /tooltip/iu.test(name) : isUiClass(name)))
  const classNames = new Set(listZipEntryNames(jar)
    .filter((name) => name.endsWith('.class'))
    .map((name) => name.replace(/\.class$/u, '').split('/').pop().split('$')[0]))
  const classes = []
  for (const entry of entries) {
    const className = entry.name.replace(/\.class$/u, '').replaceAll('/', '.')
    const simpleName = className.split('.').pop().split('$')[0]
    const strings = unique(parseClassStrings(entry.data).filter((text) => {
      if (typeof text !== 'string' || text.length > 300 || /[\r\n\u0000]/u.test(text)) return false
      if (/[\u3400-\u9fff]/u.test(text)) return false
      if (text === className || text === simpleName || classNames.has(text)) return false
      if (tooltipOnly && !/[\s.!?]/u.test(text)) return false
      return isUiText(text)
    }))
    if (strings.length === 0) continue
    classes.push({ name: className, strings })
  }
  return classes
}

function collectVaultPatcherGenerated(root) {
  const modsDir = path.join(root, 'mods')
  if (!exists(modsDir)) return { channel: 'vphardcoded', files: [], entries: [], errors: [] }
  const plans = []
  const entries = []
  const errors = []
  for (const jar of walkFiles(modsDir, (file) => file.toLowerCase().endsWith('.jar'))) {
    let classes
    try {
      classes = scanModClasses(jar, false)
    } catch (error) {
      errors.push(`${toPosix(path.relative(root, jar))}: ${String(error.message)}`)
      continue
    }
    if (classes.length === 0) continue
    const base = path.basename(jar, '.jar').replace(/[^A-Za-z0-9_.-]/gu, '_')
    const fileIdx = plans.length
    const plan = {
      jar,
      jarName: path.basename(jar),
      moduleName: `auto-${base}`,
      outRel: `vaultpatcher/modules/auto-${base}.json`,
      classes,
      entries: [],
    }
    classes.forEach((classInfo, classIdx) => {
      for (const text of classInfo.strings) {
        const entry = { text, fileIdx, classIdx }
        entries.push(entry)
        plan.entries.push(entry)
      }
    })
    plans.push(plan)
  }
  return { channel: 'vphardcoded', files: plans, entries, errors }
}

function collectKubejsTooltipGenerated(root) {
  const modsDir = path.join(root, 'mods')
  if (!exists(modsDir)) return { channel: 'tooltips', files: [], entries: [], errors: [] }
  const plans = []
  const entries = []
  const errors = []
  for (const jar of walkFiles(modsDir, (file) => file.toLowerCase().endsWith('.jar'))) {
    let classes
    try {
      classes = scanModClasses(jar, true)
    } catch (error) {
      errors.push(`${toPosix(path.relative(root, jar))}: ${String(error.message)}`)
      continue
    }
    const strings = unique(classes.flatMap((classInfo) => classInfo.strings))
    if (strings.length === 0) continue
    const base = path.basename(jar, '.jar').replace(/[^A-Za-z0-9_.-]/gu, '_')
    const fileIdx = plans.length
    const plan = {
      jar,
      jarName: path.basename(jar),
      outRel: `kubejs/client_scripts/auto-${base}-tooltip-zh.js`,
      strings,
      entries: [],
    }
    for (const text of strings) {
      const entry = { text, fileIdx }
      entries.push(entry)
      plan.entries.push(entry)
    }
    plans.push(plan)
  }
  return { channel: 'tooltips', files: plans, entries, errors }
}

function collectVaultPatcher(root) {
  const dir = path.join(root, 'vaultpatcher', 'modules')
  const files = walkFiles(dir, (file) => file.toLowerCase().endsWith('.json'))
  const plans = []
  const entries = []
  const errors = []
  for (const abs of files) {
    const data = readJsonSafe(abs)
    if (!Array.isArray(data)) {
      errors.push(`${toPosix(path.relative(root, abs))}: 不是数组`)
      continue
    }
    const collected = []
    data.forEach((block, blockIdx) => {
      if (block === null || typeof block !== 'object' || !Array.isArray(block.pairs)) return
      block.pairs.forEach((pair, pairIdx) => {
        if (pair === null || typeof pair !== 'object' || typeof pair.key !== 'string') return
        if (!isTranslatable(pair.key)) return
        collected.push({ blockIdx, pairIdx, text: pair.key })
      })
    })
    if (collected.length === 0) continue
    const fileIdx = plans.length
    const rel = `vaultpatcher/modules/${path.basename(abs)}`
    plans.push({ abs, rel, outRel: rel, data, entries: collected })
    for (const entry of collected) entries.push({ ...entry, fileIdx })
  }
  return { channel: 'vaultpatcher', files: plans, entries, errors }
}

function applyMods(plan, cache, overridesOut) {
  let applied = 0
  let missing = 0
  for (const file of plan.files) {
    if (file.kind === 'lang') {
      const outAbs = path.join(overridesOut, file.outRel)
      const existing = readJsonSafe(outAbs)
      const merged = {}
      for (const [key, value] of Object.entries(file.data)) {
        if (typeof value !== 'string') {
          merged[key] = value
          continue
        }
        if (existing && typeof existing[key] === 'string' && hasCjk(existing[key])) {
          merged[key] = existing[key]
          continue
        }
        const translated = cache.get(value)
        if (translated !== undefined) {
          merged[key] = translated
          applied += 1
        } else {
          merged[key] = value
          if (file.entries.some((entry) => entry.key === key)) missing += 1
        }
      }
      // Preserve CFPA values for keys the jar does not contain.
      if (existing && typeof existing === 'object') {
        for (const [key, value] of Object.entries(existing)) {
          if (!(key in merged)) merged[key] = value
        }
      }
      writeJson(outAbs, merged)
    } else {
      const merged = JSON.parse(JSON.stringify(file.data))
      for (const entry of file.entries) {
        const translated = cache.get(entry.text)
        if (translated !== undefined) {
          setAt(merged, entry.path, translated)
          applied += 1
        } else {
          missing += 1
        }
      }
      writeJson(path.join(overridesOut, file.outRel), merged)
    }
  }
  return { applied, missing }
}

function applyConfigJson(plan, cache, overridesOut) {
  let applied = 0
  let missing = 0
  for (const file of plan.files) {
    const merged = JSON.parse(JSON.stringify(file.data))
    for (const entry of file.entries) {
      const translated = cache.get(entry.text)
      if (translated !== undefined && translated !== getAt(merged, entry.path)) {
        setAt(merged, entry.path, translated)
        applied += 1
      } else if (translated === undefined) {
        missing += 1
      }
    }
    writeJson(path.join(overridesOut, file.outRel), merged)
  }
  return { applied, missing }
}

function escapeJs(value, quote) {
  return String(value).replace(/\r?\n/gu, '\\n').replaceAll(quote, `\\${quote}`)
}

function replaceJsLine(line, cache) {
  let out = line
  for (const [rule, quote] of [[JS_SINGLE, "'"], [JS_DOUBLE, '"']]) {
    const regex = new RegExp(rule.source, rule.flags)
    out = out.replace(regex, (match, body) => {
      if (!isUiText(body)) return match
      const translated = cache.get(body)
      return translated === undefined ? match : quote + escapeJs(translated, quote) + quote
    })
  }
  return out
}

function applyKubejsUi(plan, cache, overridesOut) {
  let applied = 0
  let missing = 0
  for (const file of plan.files) {
    const lines = file.lines.map((line) => {
      const prefix = stripJsComment(line)
      if (prefix.length < line.length && prefix.length === 0) return line
      const code = replaceJsLine(prefix, cache)
      const next = code + line.slice(prefix.length)
      if (next !== line) applied += 1
      return next
    })
    const text = lines.join('\n')
    const original = file.lines.join('\n')
    if (text === original) missing += file.entries.length
    writeText(path.join(overridesOut, file.outRel), text)
  }
  return { applied, missing }
}

function mergeVaultModules(overridesOut, modules) {
  if (modules.length === 0) return
  const configFile = path.join(overridesOut, 'config', 'vaultpatcher_asm', 'config.json')
  const existing = readJsonSafe(configFile)
  const config = existing !== null && typeof existing === 'object' && !Array.isArray(existing)
    ? existing
    : {}
  const list = Array.isArray(config.modules) ? [...config.modules] : []
  for (const name of modules) {
    if (!list.includes(name)) list.push(name)
  }
  config.modules = list
  writeJson(configFile, config)
}

function applyVaultPatcherGenerated(plan, cache, overridesOut) {
  let applied = 0
  let missing = 0
  const modules = []
  for (const file of plan.files) {
    const blocks = []
    for (const classInfo of file.classes) {
      const pairs = []
      for (const text of classInfo.strings) {
        const translated = cache.get(text)
        if (translated !== undefined) {
          pairs.push({ key: text, value: translated })
          applied += 1
        } else {
          missing += 1
        }
      }
      if (pairs.length > 0) blocks.push({ target_class: [classInfo.name], pairs })
    }
    if (blocks.length === 0) continue
    const data = [
      {
        name: `${file.moduleName}_zh_cn`,
        desc: `${file.jarName} 硬编码文本汉化（自动生成）`,
        authors: 'DSH mc-modpack-translator',
        mods: file.jarName,
        dynamic: false,
        i18n: false,
      },
      ...blocks,
    ]
    writeJson(path.join(overridesOut, file.outRel), data)
    modules.push(file.moduleName)
  }
  mergeVaultModules(overridesOut, modules)
  return { applied, missing }
}

function applyKubejsTooltipGenerated(plan, cache, overridesOut) {
  let applied = 0
  let missing = 0
  for (const file of plan.files) {
    const pairs = []
    for (const text of file.strings) {
      const translated = cache.get(text)
      if (translated !== undefined) {
        pairs.push({ source: text, target: translated })
        applied += 1
      } else {
        missing += 1
      }
    }
    if (pairs.length === 0) continue
    const lines = [
      '// Auto-generated by DSH mc-modpack-translator.',
      '// 全局 tooltip 兜底：匹配源码中的英文原文并替换为中文。',
      'ItemEvents.tooltip(event => {',
      '  event.addAdvancedToAll((item, advanced, text) => {',
      '    for (let i = 0; i < text.size(); i++) {',
      '      const str = text.get(i).getString();',
    ]
    for (const pair of pairs) {
      lines.push(`      if (str.includes('${escapeJs(pair.source, "'")}')) {`)
      lines.push(`        text.set(i, Text.of('${escapeJs(pair.target, "'")}'));`)
      lines.push('        continue;')
      lines.push('      }')
    }
    lines.push('    }', '  });', '})', '')
    writeText(path.join(overridesOut, file.outRel), lines.join('\n'))
  }
  return { applied, missing }
}

function applyVaultPatcher(plan, cache, overridesOut) {
  let applied = 0
  let missing = 0
  const modules = []
  for (const file of plan.files) {
    const data = JSON.parse(JSON.stringify(file.data))
    data.forEach((block) => {
      if (block === null || typeof block !== 'object' || !Array.isArray(block.pairs)) return
      block.pairs.forEach((pair) => {
        if (pair === null || typeof pair !== 'object' || typeof pair.key !== 'string') return
        const translated = cache.get(pair.key)
        if (translated !== undefined) {
          pair.value = translated
          applied += 1
        } else if (isTranslatable(pair.key)) {
          missing += 1
        }
      })
    })
    writeJson(path.join(overridesOut, file.outRel), data)
    modules.push(path.basename(file.outRel, '.json'))
  }
  if (modules.length > 0) {
    const configFile = path.join(overridesOut, 'config', 'vaultpatcher_asm', 'config.json')
    const existing = readJsonSafe(configFile)
    const config = existing !== null && typeof existing === 'object' && !Array.isArray(existing)
      ? existing
      : {}
    const list = Array.isArray(config.modules) ? [...config.modules] : []
    for (const name of modules) {
      if (!list.includes(name)) list.push(name)
    }
    config.modules = list
    writeJson(configFile, config)
  }
  return { applied, missing }
}

export {
  collectMods,
  collectConfigJson,
  collectKubejsUi,
  collectVaultPatcher,
  collectVaultPatcherGenerated,
  collectKubejsTooltipGenerated,
  applyMods,
  applyConfigJson,
  applyKubejsUi,
  applyVaultPatcher,
  applyVaultPatcherGenerated,
  applyKubejsTooltipGenerated,
}
