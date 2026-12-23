import { copyFileSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import {
  collectChannels,
  CHANNELS,
  CHANNEL_LABELS,
} from './channels.js'
import { encodeLgq } from './lgq.js'
import { readZip, writeZip } from './zip.js'
import {
  applyConfigJson,
  applyKubejsTooltipGenerated,
  applyKubejsUi,
  applyMods,
  applyVaultPatcher,
  applyVaultPatcherGenerated,
} from './extra.js'
import {
  copyTree,
  ensureDir,
  exists,
  fileSize,
  formatBytes,
  formatInt,
  isInside,
  readJsonSafe,
  readText,
  safeName,
  toPosix,
  truncate,
  walkFiles,
  writeJson,
  writeText,
} from './util.js'

const SKIP_OVERRIDE_DIRS = new Set([
  '.git',
  '.dsh-mc-translator',
  'backups',
  'crash-reports',
  'downloads',
  'logs',
  'mods',
  'out',
  'saves',
  'screenshots',
])

const SKIP_OVERRIDE_FILES = new Set(['manifest.json', 'modlist.html'])

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function deepMerge(base, override) {
  if (!isPlainObject(base) || !isPlainObject(override)) return override
  const result = { ...base }
  for (const [key, value] of Object.entries(override)) {
    result[key] = key in base ? deepMerge(base[key], value) : value
  }
  return result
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
    const part = parts[index]
    if (current[part] === null || typeof current[part] !== 'object') {
      current[part] = typeof parts[index + 1] === 'number' ? [] : {}
    }
    current = current[part]
  }
  current[parts[parts.length - 1]] = next
}

// These writers preserve existing backslash escapes (`\n`) because the
// translation cache stores Minecraft/TOML escape sequences as literal
// backslash + letter. Only quotes and real line breaks need rewriting.
const FUNCTIONAL_TOKEN = /%[0-9]+\$[sd]|%[sd]|\{[^{}]{1,120}\}|\\n|\$\([^)]{1,120}\)/gu

function functionalSignature(value) {
  return [...String(value).replace(/\r?\n/gu, '\\n').matchAll(FUNCTIONAL_TOKEN)]
    .map((match) => match[0])
    .sort()
    .join('\u0000')
}

/**
 * Apply a cached translation only when every functional placeholder — `%s`,
 * `{...}`, `\n`, `$(...)` — survives. Formatting tags and colour codes may be
 * dropped by a machine translator without breaking the quest logic.
 */
function translationFor(cache, source) {
  const target = cache.get(source)
  if (target === undefined) return undefined
  if (functionalSignature(source) !== functionalSignature(target)) return undefined
  return target
}

function escapeSnbt(value) {
  return String(value).replace(/\r?\n/gu, '\\n').replaceAll('"', '\\"')
}

function escapeJs(value) {
  return String(value).replace(/\r?\n/gu, '\\n').replaceAll("'", "\\'")
}

function escapeToml(value) {
  return String(value).replace(/\r?\n/gu, '\\n').replaceAll('"', '\\"')
}

function copyOverrides(root, destination, skipPaths) {
  ensureDir(destination)
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const abs = path.join(root, entry.name)
    if (skipPaths.some((skip) => path.resolve(skip).toLowerCase() === path.resolve(abs).toLowerCase())) continue
    if (entry.isDirectory()) {
      if (SKIP_OVERRIDE_DIRS.has(entry.name)) continue
      copyTree(abs, path.join(destination, entry.name))
    } else if (entry.isFile() && !SKIP_OVERRIDE_FILES.has(entry.name)) {
      copyFileSync(abs, path.join(destination, entry.name))
    }
  }
}

function applyQuests(plan, cache, overridesOut) {
  let applied = 0
  let missing = 0
  for (let fileIndex = 0; fileIndex < plan.files.length; fileIndex += 1) {
    const file = plan.files[fileIndex]
    const lines = [...file.lines]
    for (const entry of plan.entries) {
      if (entry.fileIdx !== fileIndex) continue
      const target = translationFor(cache, entry.text)
      if (target !== undefined) {
        lines[entry.line] = `${entry.prefix}${escapeSnbt(target)}${entry.suffix}`
        applied += 1
      } else {
        missing += 1
      }
    }
    const text = lines.join('\n')
    writeText(path.join(overridesOut, file.rel), file.encoded ? encodeLgq(text) : text)
  }
  return { applied, missing }
}

function applyLang(plan, cache, overridesOut) {
  const overlay = new Map()
  let applied = 0
  let missing = 0
  for (const file of plan.files) {
    const outAbs = path.join(overridesOut, file.outRel)
    const existing = readJsonSafe(outAbs)
    const merged = isPlainObject(existing) ? { ...existing } : {}
    const proseKeys = new Set(file.entries.map((entry) => entry.key))
    for (const [key, value] of Object.entries(file.data)) {
      if (typeof value !== 'string') {
        merged[key] = value
        continue
      }
      const translated = translationFor(cache, value)
      if (translated !== undefined) {
        merged[key] = translated
        applied += 1
      } else if (merged[key] === undefined) {
        merged[key] = value
        if (proseKeys.has(key)) missing += 1
      }
    }
    writeJson(outAbs, merged)
    overlay.set(file.outRel, merged)
  }
  return { applied, missing, overlay }
}

function applyPatchouli(plan, cache, overridesOut) {
  let applied = 0
  let missing = 0
  for (const file of plan.files) {
    const outAbs = path.join(overridesOut, file.outRel)
    const existing = readJsonSafe(outAbs)
    const merged = isPlainObject(existing) ? deepMerge(clone(file.data), existing) : clone(file.data)
    for (const entry of file.entries) {
      const translated = translationFor(cache, entry.text)
      if (translated !== undefined) {
        setAt(merged, entry.path, translated)
        applied += 1
      } else {
        const current = getAt(merged, entry.path)
        if (typeof current !== 'string' || current === entry.text) missing += 1
      }
    }
    writeJson(outAbs, merged)
  }
  return { applied, missing }
}

function applyKubejs(plan, cache, overridesOut) {
  const ops = new Map()
  let applied = 0
  let missing = 0
  for (const file of plan.files) {
    for (const op of file.ops) {
      const key = `${op.op}\u0000${op.id}`
      if (!ops.has(key)) ops.set(key, op)
    }
  }
  if (ops.size === 0) return { applied: 0, missing: 0, ops: 0 }
  const lines = ['ClientEvents.lang("zh_cn", event => {']
  for (const op of ops.values()) {
    const translated = translationFor(cache, op.text)
    if (translated !== undefined) applied += 1
    else missing += 1
    const value = translated ?? op.text
    if (op.op === 'renameItem') {
      lines.push(`  event.renameItem('${escapeJs(op.id)}', '${escapeJs(value)}')`)
    } else {
      lines.push(`  event.add('${escapeJs(op.id)}', '${escapeJs(value)}')`)
    }
  }
  lines.push('})', '')
  writeText(path.join(overridesOut, 'kubejs', 'client_scripts', 'lang_zh_cn.js'), lines.join('\n'))
  return { applied, missing, ops: ops.size }
}

function applyFancymenu(plan, cache, overridesOut) {
  let applied = 0
  let missing = 0
  for (const file of plan.files) {
    const lines = [...file.lines]
    for (const entry of file.entries) {
      const translated = translationFor(cache, entry.text)
      if (translated !== undefined) {
        lines[entry.line] = `${entry.prefix}${translated}`
        applied += 1
      } else {
        missing += 1
      }
    }
    writeText(path.join(overridesOut, file.rel), lines.join(file.eol))
  }
  return { applied, missing }
}

function applyTips(plan, cache, overridesOut) {
  if (plan.files.length === 0) return { applied: 0, missing: 0 }
  const file = plan.files[0]
  let applied = 0
  let missing = 0
  const items = file.items.map((item) => {
    const translated = translationFor(cache, item)
    if (translated !== undefined) {
      applied += 1
      return translated
    }
    missing += 1
    return item
  })
  const body = items.map((item) => `"${escapeToml(item)}"`).join(', ')
  writeText(path.join(overridesOut, file.rel), `${file.head}[${body}]${file.tail}`)
  return { applied, missing }
}

function mergeCfpa(overridesOut, cfpaZip, overlay, outDir) {
  if (!cfpaZip) return { files: 0, namespaces: 0 }
  const entries = readZip(cfpaZip)
  let files = 0
  const namespaces = new Set()
  for (const entry of entries) {
    const normalized = toPosix(entry.name)
    const match = /^assets\/([^/]+)\/lang\/zh_cn\.json$/u.exec(normalized)
    if (match === null) continue
    const namespace = match[1]
    let data
    try {
      data = JSON.parse(entry.data.toString('utf8').replace(/^\uFEFF/u, ''))
    } catch {
      continue
    }
    if (!isPlainObject(data)) continue
    const targetRel = `kubejs/assets/${namespace}/lang/zh_cn.json`
    const outAbs = path.join(overridesOut, targetRel)
    const existing = readJsonSafe(outAbs)
    const ours = overlay.get(targetRel)
    const merged = {
      ...data,
      ...(isPlainObject(existing) ? existing : {}),
      ...(isPlainObject(ours) ? ours : {}),
    }
    writeJson(outAbs, merged)
    files += 1
    namespaces.add(namespace)
  }
  if (files > 0) {
    writeText(path.join(outDir, 'CFPA-LICENSE.txt'), [
      'CFPA Minecraft-Mod-Language-Package',
      '',
      'This pack includes community translations from the CFPA Minecraft-Mod-Language-Package.',
      'Those translations are licensed under CC BY-NC-SA 4.0.',
      'Source: https://github.com/CFPAOrg/Minecraft-Mod-Language-Package',
      '',
    ].join('\n'))
  }
  return { files, namespaces: namespaces.size }
}

function findMetaFile(candidates) {
  for (const candidate of candidates) {
    if (candidate && exists(candidate)) return candidate
  }
  return undefined
}

function makeReadme(meta, counts, cfpa) {
  const lines = [
    `${meta.name}${meta.version ? ` ${meta.version}` : ''} 简体中文汉化`,
    '',
    '本整合包已内置简体中文翻译。安装后首次进入游戏请在以下位置切换语言：',
    '    选项 (Options) -> 语言 (Language) -> 简体中文 (Chinese Simplified)',
    '',
    '翻译内容',
  ]
  for (const channel of CHANNELS) {
    const count = counts[channel]
    if (!count || count.applied === 0) continue
    lines.push(`  * ${CHANNEL_LABELS[channel]}: ${formatInt(count.applied)} 条`)
  }
  if (cfpa.files > 0) lines.push(`  * CFPA 社区汉化: ${formatInt(cfpa.files)} 个命名空间`)
  lines.push(
    '',
    '说明',
    '  * 任务文本若使用整合包自带加密格式，已按原算法重新加密。',
    '  * 若整合包本体更新，本汉化包需要重新制作。',
    '  * 本包由 DSH 我的世界整合包翻译器生成；未翻译的字符串保留英文。',
  )
  if (cfpa.files > 0) {
    lines.push('  * 模组汉化部分来自 CFPA Minecraft-Mod-Language-Package（CC BY-NC-SA 4.0）。')
  }
  return `${lines.join('\n')}\n`
}

export function buildPack(options) {
  const {
    modpackDir,
    workDir,
    outDir,
    channels = CHANNELS,
    includeOriginals = true,
    cfpaZip,
    zip = true,
    manifestPath,
    modlistPath,
    name,
    version,
    signal,
    log = () => {},
  } = options

  if (signal?.aborted) throw signal.reason ?? new Error('构建已取消')
  const collection = collectChannels(modpackDir, channels, { name, version })
  const work = workDir ?? path.join(collection.root, '.dsh-mc-translator')
  const destination = outDir ?? path.join(work, 'out')
  const overridesOut = path.join(destination, 'overrides')
  ensureDir(destination)
  ensureDir(overridesOut)

  const skipPaths = [destination, overridesOut]
  if (isInside(collection.root, work)) skipPaths.push(work)

  if (includeOriginals) {
    log('复制原始 overrides...')
    copyOverrides(collection.root, overridesOut, skipPaths)
  }

  const counts = {}
  let appliedTotal = 0
  let missingTotal = 0
  let overlay = new Map()

  for (const channel of channels) {
    if (signal?.aborted) throw signal.reason ?? new Error('构建已取消')
    const plan = collection.plans[channel]
    let result = { applied: 0, missing: 0 }
    if (channel === 'quests') result = applyQuests(plan, options.cache, overridesOut)
    else if (channel === 'lang') {
      result = applyLang(plan, options.cache, overridesOut)
      overlay = result.overlay
    } else if (channel === 'patchouli') result = applyPatchouli(plan, options.cache, overridesOut)
    else if (channel === 'kubejs') result = applyKubejs(plan, options.cache, overridesOut)
    else if (channel === 'fancymenu') result = applyFancymenu(plan, options.cache, overridesOut)
    else if (channel === 'tips') result = applyTips(plan, options.cache, overridesOut)
    else if (channel === 'mods') result = applyMods(plan, options.cache, overridesOut)
    else if (channel === 'configjson') result = applyConfigJson(plan, options.cache, overridesOut)
    else if (channel === 'kubejsui') result = applyKubejsUi(plan, options.cache, overridesOut)
    else if (channel === 'vaultpatcher') result = applyVaultPatcher(plan, options.cache, overridesOut)
    else if (channel === 'vphardcoded') result = applyVaultPatcherGenerated(plan, options.cache, overridesOut)
    else if (channel === 'tooltips') result = applyKubejsTooltipGenerated(plan, options.cache, overridesOut)
    counts[channel] = { applied: result.applied, missing: result.missing }
    appliedTotal += result.applied
    missingTotal += result.missing
    log(`${CHANNEL_LABELS[channel]}: 应用 ${result.applied}，缺少 ${result.missing}`)
  }

  let cfpa = { files: 0, namespaces: 0 }
  if (cfpaZip) {
    log('合并 CFPA 社区汉化...')
    cfpa = mergeCfpa(overridesOut, cfpaZip, overlay, destination)
  }

  const readme = makeReadme(collection.meta, counts, cfpa)
  writeText(path.join(destination, '汉化说明.txt'), readme)

  let zipResult
  if (zip) {
    const metaRoot = collection.metaRoot
    const manifestFile = findMetaFile([
      manifestPath,
      path.join(metaRoot, 'manifest.json'),
      path.join(collection.root, 'manifest.json'),
      path.join(workDir, 'manifest.json'),
    ])
    const modlistFile = findMetaFile([
      modlistPath,
      path.join(metaRoot, 'modlist.html'),
      path.join(collection.root, 'modlist.html'),
      path.join(workDir, 'modlist.html'),
    ])
    const entries = []
    if (manifestFile !== undefined) entries.push({ name: 'manifest.json', data: readText(manifestFile) })
    if (modlistFile !== undefined) entries.push({ name: 'modlist.html', data: readText(modlistFile) })
    entries.push({ name: '汉化说明.txt', data: readme })
    if (cfpa.files > 0) {
      entries.push({ name: 'CFPA-LICENSE.txt', data: readText(path.join(destination, 'CFPA-LICENSE.txt')) })
    }
    const files = walkFiles(overridesOut)
    log(`打包 ${files.length} 个文件...`)
    for (const abs of files) {
      entries.push({
        name: `overrides/${toPosix(path.relative(overridesOut, abs))}`,
        data: readFileSync(abs),
      })
    }
    const baseName = safeName(`${collection.meta.name}${collection.meta.version ? `-${collection.meta.version}` : ''}`, 'modpack')
    const zipFile = path.join(destination, `${baseName}-zh_cn.zip`)
    zipResult = writeZip(zipFile, entries)
    log(`已写入 ${zipFile} (${formatBytes(zipResult.bytes)})`)
  }

  const result = {
    root: collection.root,
    outDir: destination,
    overridesDir: overridesOut,
    channels: counts,
    appliedTotal,
    missingTotal,
    cfpa,
    zip: zipResult,
    files: walkFiles(overridesOut).length,
    bytes: zipResult?.bytes ?? 0,
  }
  writeJson(path.join(work, 'last-build.json'), {
    at: new Date().toISOString(),
    outDir: destination,
    zip: zipResult,
    channels: counts,
    appliedTotal,
    missingTotal,
  })
  return result
}

export { buildPack as build }
