import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  allChannelTexts,
  CHANNELS,
  CHANNEL_LABELS,
  collectChannels,
  summarizePlan,
} from './lib/channels.js'
import { openCache } from './lib/cache.js'
import { translateMissing } from './lib/translate.js'
import { buildPack } from './lib/build.js'
import { normalizeGlossary } from './lib/text.js'
import {
  exists,
  formatBytes,
  formatInt,
  readJsonSafe,
  truncate,
} from './lib/util.js'

const SKILL_FILE = new URL('./skills/mc-modpack-translator/SKILL.md', import.meta.url)
const SKILL_DIR = fileURLToPath(new URL('./skills/mc-modpack-translator/', import.meta.url))
const SKILL_PROVIDER = 'mc-modpack-translator'
const SKILL_RANK = 550
const SKILL_INVOCATION = { modelInvocable: true, userInvocable: true }
const SKILL_RESOURCE_BASE = { kind: 'directory', path: SKILL_DIR }

function parseSkill(raw) {
  const text = raw.replace(/\r\n/gu, '\n')
  const match = /^---\n([\s\S]*?)\n---\n/u.exec(text)
  if (match === null) throw new Error('mc-modpack-translator: SKILL.md 缺少 frontmatter')
  const field = (key) => {
    const line = new RegExp(`^${key}: (".*")$`, 'mu').exec(match[1])
    if (line === null) throw new Error(`mc-modpack-translator: SKILL.md 缺少 ${key}`)
    return JSON.parse(line[1])
  }
  return {
    description: `${field('description')} Triggers: ${field('when_to_use')}`,
    content: text.slice(match[0].length).trim(),
  }
}

function skillProvider() {
  return {
    name: SKILL_PROVIDER,
    async list() {
      const { description } = parseSkill(readFileSync(SKILL_FILE, 'utf8'))
      return [{
        name: 'mc-modpack-translator',
        description,
        invocation: SKILL_INVOCATION,
        provider: SKILL_PROVIDER,
        source: 'bundled',
        resourceBase: SKILL_RESOURCE_BASE,
        rank: SKILL_RANK,
        locator: SKILL_FILE,
      }]
    },
    async get() {
      const { description, content } = parseSkill(readFileSync(SKILL_FILE, 'utf8'))
      return {
        name: 'mc-modpack-translator',
        description,
        invocation: SKILL_INVOCATION,
        provider: SKILL_PROVIDER,
        source: 'bundled',
        resourceBase: SKILL_RESOURCE_BASE,
        content,
      }
    },
  }
}

function channelsOf(args) {
  if (args.channels === undefined || args.channels === null) return [...CHANNELS]
  if (!Array.isArray(args.channels) || args.channels.length === 0) {
    throw new Error('channels 必须是非空数组')
  }
  const invalid = args.channels.filter((channel) => !CHANNELS.includes(channel))
  if (invalid.length > 0) throw new Error(`未知通道: ${invalid.join(', ')}`)
  return [...new Set(args.channels)]
}

function loadGlossary(value) {
  if (value === undefined || value === null) return []
  if (typeof value === 'string' && !value.trim().startsWith('{')) {
    const data = readJsonSafe(value)
    if (data === undefined) throw new Error(`glossary 文件不存在或不是合法 JSON: ${value}`)
    return normalizeGlossary(data)
  }
  return normalizeGlossary(value)
}

function prepare(args) {
  const collection = collectChannels(args.modpackDir, channelsOf(args), {
    name: args.name,
    version: args.version,
  })
  const workDir = args.workDir
    ? path.resolve(args.workDir)
    : path.join(collection.root, '.dsh-mc-translator')
  const cacheFile = args.cacheFile
    ? path.resolve(args.cacheFile)
    : path.join(workDir, 'cache.jsonl')
  const cache = openCache(cacheFile)
  const glossary = loadGlossary(args.glossary)
  return { collection, workDir, cache, glossary }
}

function scanPayload(collection, cache) {
  const channels = {}
  let strings = 0
  let uniqueStrings = 0
  let cached = 0
  let missing = 0

  for (const channel of collection.channels) {
    const plan = collection.plans[channel]
    const summary = summarizePlan(plan)
    const texts = allChannelTexts(collection, channel)
    const hits = texts.filter((text) => cache.has(text)).length
    const rest = texts.length - hits
    channels[channel] = {
      ...summary,
      cached: hits,
      missing: rest,
    }
    strings += summary.strings
    uniqueStrings += summary.unique
    cached += hits
    missing += rest
  }

  const samples = []
  for (const channel of collection.channels) {
    for (const text of allChannelTexts(collection, channel)) {
      if (samples.length >= 8) break
      if (!cache.has(text)) samples.push({ channel, text: truncate(text, 110) })
    }
    if (samples.length >= 8) break
  }

  return {
    root: collection.root,
    modpack: {
      name: collection.meta.name,
      version: collection.meta.version,
    },
    cache: cache.stats(),
    channels,
    totals: {
      strings,
      unique: uniqueStrings,
      cached,
      missing,
    },
    samples,
  }
}

function renderScan(value) {
  const lines = [
    '## 整合包扫描',
    `- 根目录：\`${value.root}\``,
    `- 整合包：${value.modpack.name}${value.modpack.version ? ` ${value.modpack.version}` : ''}`,
    `- 翻译记忆：${formatInt(value.cache.entries)} 条`,
    `- 合计：${formatInt(value.totals.unique)} 条唯一字符串，已缓存 ${formatInt(value.totals.cached)}，待翻译 ${formatInt(value.totals.missing)}`,
    '',
    '| 通道 | 文件 | 字符串 | 已缓存 | 待翻译 | 备注 |',
    '| --- | ---: | ---: | ---: | ---: | --- |',
  ]
  for (const channel of CHANNELS) {
    const row = value.channels[channel]
    if (row === undefined) continue
    const notes = []
    if (row.encodedFiles > 0) notes.push(`加密任务 ${row.encodedFiles}`)
    if (row.errors > 0) notes.push(`错误 ${row.errors}`)
    lines.push(`| ${CHANNEL_LABELS[channel]} | ${formatInt(row.files)} | ${formatInt(row.strings)} | ${formatInt(row.cached)} | ${formatInt(row.missing)} | ${notes.join('，') || '—'} |`)
  }
  if (value.samples.length > 0) {
    lines.push('', '待翻译示例：')
    for (const sample of value.samples) lines.push(`- [${CHANNEL_LABELS[sample.channel]}] ${sample.text}`)
  }
  if (value.totals.missing > 0) {
    lines.push('', '下一步：调用 `mc_pack_translate`，单次 `maxStrings` 建议 250，重复调用直到 `remaining` 为 0。')
  } else {
    lines.push('', '所有字符串都有译文，可以直接调用 `mc_pack_build` 生成整合包。')
  }
  return lines.join('\n')
}

function renderTranslate(value) {
  const lines = [
    '## 翻译结果',
    `- 提供方：${value.provider}`,
    `- 本次尝试：${formatInt(value.attempted)} 条`,
    `- 新增译文：${formatInt(value.translated)} 条`,
    `- 失败：${formatInt(value.failed)} 条`,
    `- 仍待翻译：${formatInt(value.remaining)} 条`,
    `- 翻译记忆：${formatInt(value.cacheEntries)} 条`,
  ]
  if (value.done) lines.push('', '翻译已全部完成，可以调用 `mc_pack_build`。')
  else lines.push('', `继续调用 \`mc_pack_translate\`（剩余 ${formatInt(value.remaining)} 条）。`)
  if (value.errors?.length > 0) {
    lines.push('', '失败示例：')
    for (const error of value.errors) lines.push(`- ${error}`)
  }
  return lines.join('\n')
}

function findLastBuild(workDir) {
  const file = path.join(workDir, 'last-build.json')
  return exists(file) ? readJsonSafe(file) : undefined
}

function renderBuild(value) {
  const lines = [
    '## 构建完成',
    `- 输出目录：\`${value.outDir}\``,
    `- overrides：\`${value.overridesDir}\``,
    `- 已应用译文：${formatInt(value.appliedTotal)} 条`,
    `- 保留英文：${formatInt(value.missingTotal)} 条`,
  ]
  if (value.cfpa?.files > 0) lines.push(`- CFPA 合并：${formatInt(value.cfpa.files)} 个命名空间`)
  if (value.zip !== undefined) {
    lines.push(`- 整合包：\`${value.zip.file}\`（${formatBytes(value.zip.bytes)}）`)
  }
  lines.push('', '| 通道 | 已应用 | 保留英文 |', '| --- | ---: | ---: |')
  for (const channel of CHANNELS) {
    const row = value.channels[channel]
    if (row === undefined) continue
    lines.push(`| ${CHANNEL_LABELS[channel]} | ${formatInt(row.applied)} | ${formatInt(row.missing)} |`)
  }
  return lines.join('\n')
}

const CHANNEL_SCHEMA = {
  type: 'array',
  items: { type: 'string', enum: [...CHANNELS] },
  description: '要处理的通道；省略表示全部。',
}

const GLOSSARY_SCHEMA = {
  anyOf: [
    { type: 'object', additionalProperties: { type: 'string' } },
    { type: 'string' },
  ],
  description: '术语表：对象 { "英文": "中文" } 或 JSON 文件路径。',
}

function toolScan() {
  return {
    name: 'mc_pack_scan',
    description: '扫描我的世界整合包：统计 FTB 任务、语言文件、Patchouli、KubeJS、FancyMenu、加载提示、模组 jar 语言/数据、配置 JSON、KubeJS 自定义 UI、VaultPatcher 模块的可翻译字符串，并对比翻译记忆报告缺口。只读。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        modpackDir: { type: 'string', description: '游戏实例目录，或包含 overrides/ 的整合包解压目录。' },
        workDir: { type: 'string', description: '工作目录，默认 <overrides>/.dsh-mc-translator。' },
        cacheFile: { type: 'string', description: '翻译记忆 JSONL 路径，默认 <workDir>/cache.jsonl。' },
        channels: CHANNEL_SCHEMA,
        name: { type: 'string', description: '覆盖整合包名称。' },
        version: { type: 'string', description: '覆盖整合包版本。' },
      },
      required: ['modpackDir'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: renderScan(value) }],
    },
    timeoutMs: 600000,
    isConcurrencySafe: () => true,
    async execute(args) {
      const { collection, cache } = prepare(args)
      return scanPayload(collection, cache)
    },
  }
}

function toolTranslate(ctx) {
  return {
    name: 'mc_pack_translate',
    description: '翻译整合包中尚未缓存的字符串。单次最多 maxStrings 条，返回 remaining；重复调用直到 remaining 为 0。支持 DSH translator 与彩云小译。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        modpackDir: { type: 'string', description: '游戏实例目录，或包含 overrides/ 的整合包解压目录。' },
        workDir: { type: 'string', description: '工作目录，默认 <overrides>/.dsh-mc-translator。' },
        cacheFile: { type: 'string', description: '翻译记忆 JSONL 路径，默认 <workDir>/cache.jsonl。' },
        channels: CHANNEL_SCHEMA,
        maxStrings: { type: 'integer', minimum: 1, maximum: 2000, default: 250, description: '本次最多翻译多少条唯一字符串。' },
        dryRun: { type: 'boolean', default: false, description: '只统计缺口，不调用翻译接口。' },
        provider: { type: 'string', enum: ['auto', 'bing', 'mymemory', 'google', 'caiyun', 'deepseek-account', 'deepseek-official'], default: 'auto', description: '翻译提供方；auto 默认用无需密钥的 Bing，mymemory 适合补译短专有名词。' },
        caiyunToken: { type: 'string', description: '彩云小译 token，仅 provider=caiyun 时需要。' },
        concurrency: { type: 'integer', minimum: 1, maximum: 10, description: '并发数，默认 4。' },
        targetLanguage: { type: 'string', default: 'zh-CN' },
        sourceLanguage: { type: 'string', default: 'en' },
        glossary: GLOSSARY_SCHEMA,
        name: { type: 'string' },
        version: { type: 'string' },
      },
      required: ['modpackDir'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: renderTranslate(value) }],
    },
    timeoutMs: 600000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const { collection, workDir, cache, glossary } = prepare(args)
      const texts = []
      for (const channel of collection.channels) texts.push(...allChannelTexts(collection, channel))
      const result = await translateMissing(ctx, cache, texts, {
        maxStrings: args.maxStrings ?? 250,
        dryRun: args.dryRun === true,
        provider: args.provider ?? 'auto',
        caiyunToken: args.caiyunToken,
        concurrency: args.concurrency,
        targetLanguage: args.targetLanguage ?? 'zh-CN',
        sourceLanguage: args.sourceLanguage ?? 'en',
        glossary,
        sessionId: exec.agent?.id,
        signal: exec.signal,
      })
      return {
        root: collection.root,
        workDir,
        ...result,
        cacheEntries: cache.size,
      }
    },
  }
}

function toolBuild() {
  return {
    name: 'mc_pack_build',
    description: '把翻译记忆写回整合包：生成任务 SNBT（保留 LGQ1 加密）、zh_cn 语言文件、Patchouli 手册、KubeJS 语言/UI 脚本、FancyMenu、加载提示、模组 jar 语言/数据、配置 JSON 与 VaultPatcher 模块，复制 overrides 并打包 zip。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        modpackDir: { type: 'string', description: '游戏实例目录，或包含 overrides/ 的整合包解压目录。' },
        workDir: { type: 'string', description: '工作目录，默认 <overrides>/.dsh-mc-translator。' },
        cacheFile: { type: 'string', description: '翻译记忆 JSONL 路径，默认 <workDir>/cache.jsonl。' },
        outDir: { type: 'string', description: '输出目录，默认 <workDir>/out。不要指向源 overrides 内部。' },
        channels: CHANNEL_SCHEMA,
        includeOriginals: { type: 'boolean', default: true, description: '是否把原始 overrides 复制到输出目录。' },
        zip: { type: 'boolean', default: true, description: '是否打包成可安装的 zip。' },
        cfpaZip: { type: 'string', description: '可选：CFPA 社区汉化 zip，合并其中的 assets/*/lang/zh_cn.json。' },
        manifestPath: { type: 'string', description: '可选：CurseForge manifest.json 路径。' },
        modlistPath: { type: 'string', description: '可选：modlist.html 路径。' },
        name: { type: 'string' },
        version: { type: 'string' },
      },
      required: ['modpackDir'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: renderBuild(value) }],
    },
    timeoutMs: 900000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const { collection, workDir, cache } = prepare(args)
      const result = buildPack({
        modpackDir: args.modpackDir,
        workDir,
        outDir: args.outDir,
        channels: channelsOf(args),
        includeOriginals: args.includeOriginals !== false,
        cfpaZip: args.cfpaZip,
        zip: args.zip !== false,
        manifestPath: args.manifestPath,
        modlistPath: args.modlistPath,
        name: args.name,
        version: args.version,
        cache,
        signal: exec.signal,
        log: () => {},
      })
      return {
        ...result,
        meta: collection.meta,
      }
    },
  }
}

function toolStatus() {
  return {
    name: 'mc_pack_status',
    description: '查看整合包翻译进度：翻译记忆条数、各通道缺口、上次构建结果。只读。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        modpackDir: { type: 'string', description: '游戏实例目录，或包含 overrides/ 的整合包解压目录。' },
        workDir: { type: 'string', description: '工作目录，默认 <overrides>/.dsh-mc-translator。' },
        cacheFile: { type: 'string', description: '翻译记忆 JSONL 路径，默认 <workDir>/cache.jsonl。' },
        channels: CHANNEL_SCHEMA,
      },
      required: ['modpackDir'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: renderStatus(value) }],
    },
    timeoutMs: 600000,
    isConcurrencySafe: () => true,
    async execute(args) {
      const { collection, workDir, cache } = prepare(args)
      const payload = scanPayload(collection, cache)
      return {
        ...payload,
        workDir,
        lastBuild: findLastBuild(workDir),
      }
    },
  }
}

function renderStatus(value) {
  const lines = [renderScan(value)]
  if (value.lastBuild !== undefined) {
    lines.push(
      '',
      '## 上次构建',
      `- 时间：${value.lastBuild.at ?? '未知'}`,
      `- 输出：\`${value.lastBuild.outDir ?? ''}\``,
      value.lastBuild.zip !== undefined ? `- zip：\`${value.lastBuild.zip.file}\`（${formatBytes(value.lastBuild.zip.bytes)}）` : '- zip：未打包',
    )
  } else {
    lines.push('', `还没有构建记录（${path.join(value.workDir, 'last-build.json')}）。`)
  }
  return lines.join('\n')
}

function routeJson(response, status, payload) {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(body)
}

async function routeBody(request) {
  let raw = ''
  for await (const chunk of request) {
    raw += chunk
    if (raw.length > 2 * 1024 * 1024) throw new Error('请求体过大')
  }
  if (raw.trim().length === 0) return {}
  const parsed = JSON.parse(raw)
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
}

function sameOrigin(request) {
  const origin = request.headers.origin
  if (origin === undefined) return true
  try {
    return new URL(origin).host === request.headers.host
  } catch {
    return false
  }
}

async function uiOperation(ctx, action, input) {
  const args = {
    ...input,
    modpackDir: String(input.modpackDir ?? '').trim(),
  }
  if (args.modpackDir === '') throw new Error('请先填写整合包实例目录')
  if (action === 'status') {
    const { collection, workDir, cache } = prepare(args)
    return {
      ...scanPayload(collection, cache),
      workDir,
      lastBuild: findLastBuild(workDir),
    }
  }
  if (action === 'translate') {
    const { collection, workDir, cache, glossary } = prepare(args)
    const texts = []
    for (const channel of collection.channels) texts.push(...allChannelTexts(collection, channel))
    const result = await translateMissing(ctx, cache, texts, {
      maxStrings: Math.min(2000, Math.max(1, Number(args.maxStrings) || 250)),
      dryRun: args.dryRun === true,
      provider: args.provider ?? 'auto',
      caiyunToken: args.caiyunToken,
      concurrency: args.concurrency,
      targetLanguage: 'zh-CN',
      sourceLanguage: 'en',
      glossary,
      signal: undefined,
    })
    return { ...result, root: collection.root, workDir, cacheEntries: cache.size }
  }
  if (action === 'build') {
    const { workDir, cache } = prepare(args)
    const result = buildPack({
      modpackDir: args.modpackDir,
      workDir,
      outDir: args.outDir,
      channels: channelsOf(args),
      includeOriginals: args.includeOriginals !== false,
      cfpaZip: args.cfpaZip,
      zip: true,
      manifestPath: args.manifestPath,
      modlistPath: args.modlistPath,
      name: args.name,
      version: args.version,
      cache,
      signal: undefined,
      log: () => {},
    })
    return { ...result, workDir }
  }
  throw new Error(`未知操作: ${action}`)
}

function mountUiRoutes(ctx, disposers) {
  ctx.inject(['webServer'], (webCtx) => {
    const server = webCtx.webServer
    if (!server || typeof server.register !== 'function') return
    for (const action of ['status', 'translate', 'build']) {
      const dispose = server.register({
        kind: 'exact',
        path: `/mc-modpack-translator/${action}`,
        handler: async (request, response) => {
          try {
            if (!sameOrigin(request)) {
              routeJson(response, 403, { ok: false, error: 'untrusted origin' })
              return
            }
            if (action !== 'status' && request.method !== 'POST') {
              routeJson(response, 405, { ok: false, error: 'POST only' })
              return
            }
            const input = action === 'status' && request.method === 'GET'
              ? Object.fromEntries(new URL(request.url ?? '/', 'http://localhost').searchParams)
              : await routeBody(request)
            const result = await uiOperation(ctx, action, input)
            routeJson(response, 200, { ok: true, ...result })
          } catch (error) {
            routeJson(response, 400, { ok: false, error: String(error?.message ?? error) })
          }
        },
      })
      if (typeof dispose === 'function') disposers.push(dispose)
    }
  })
}

export const name = 'mc-modpack-translator'
export const inject = ['tools']

export function apply(ctx) {
  const disposers = [
    ctx.tools.register(toolScan()),
    ctx.tools.register(toolTranslate(ctx)),
    ctx.tools.register(toolBuild()),
    ctx.tools.register(toolStatus()),
  ]

  const skills = ctx.get?.('skills')
  if (skills?.registerProvider !== undefined) {
    const dispose = skills.registerProvider(() => skillProvider())
    if (typeof dispose === 'function') disposers.push(dispose)
  }

  mountUiRoutes(ctx, disposers)

  return () => {
    for (const dispose of disposers.reverse()) {
      try {
        dispose()
      } catch {
        // The host may already have disposed a scoped registration.
      }
    }
  }
}
