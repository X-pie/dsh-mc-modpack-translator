import { applyGlossary, protect, restore, tokensSurvive } from './text.js'

const PAID_PROVIDERS = new Set(['deepseek-account', 'deepseek-official'])
const PROVIDER_ORDER = ['google', 'bing', 'deepseek-account', 'deepseek-official']
const CAIYUN_URL = 'https://api.interpreter.caiyunai.com/v1/translator'
const BING_URL = 'https://edge.microsoft.com/translate/translatetext'
const MYMEMORY_URL = 'https://api.mymemory.translated.net/get'

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(signal.reason ?? new Error('aborted'))
    }, { once: true })
  })
}

function abortError(signal) {
  return signal?.reason ?? new Error('翻译已取消')
}

function withTimeout(signal, ms) {
  const timeout = AbortSignal.timeout(ms)
  return signal === undefined ? timeout : AbortSignal.any([signal, timeout])
}

function bingLanguage(tag) {
  const lower = String(tag ?? 'zh-CN').toLowerCase()
  if (['zh', 'zh-cn', 'zh-sg', 'zh-hans'].includes(lower)) return 'zh-Hans'
  if (['zh-tw', 'zh-hk', 'zh-mo', 'zh-hant'].includes(lower)) return 'zh-Hant'
  return tag
}

async function chooseProvider(translator, requested, sessionId, signal) {
  if (requested && requested !== 'auto' && requested !== 'caiyun' && requested !== 'bing') {
    if (PAID_PROVIDERS.has(requested) && !sessionId) {
      throw new Error(`provider ${requested} 需要会话 ID；请改用 bing 或 auto`)
    }
    return requested
  }
  let available = []
  try {
    available = [...await translator.availableProviders(signal)]
  } catch {
    available = []
  }
  for (const provider of PROVIDER_ORDER) {
    if (!available.includes(provider)) continue
    if (PAID_PROVIDERS.has(provider) && !sessionId) continue
    return provider
  }
  if (available.length > 0) return available[0]
  throw new Error('DSH translator 没有可用提供方；请改用 provider=bing')
}

async function translateDsh(translator, provider, masked, options, signal) {
  const request = {
    text: masked,
    targetLanguage: options.targetLanguage,
    sourceLanguage: options.sourceLanguage,
  }
  if (provider !== undefined) request.provider = provider
  if (PAID_PROVIDERS.has(provider) && options.sessionId) request.sessionId = options.sessionId
  const spec = translator.resolve(request)
  return translator.translate(spec, withTimeout(signal, options.requestTimeoutMs ?? 45000))
}

async function translateOneDsh(translator, provider, text, options, signal) {
  const { masked, tokens } = protect(text)
  let lastError
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (signal.aborted) throw abortError(signal)
    try {
      const output = await translateDsh(translator, provider, masked, options, signal)
      if (!tokensSurvive(masked, output, tokens)) {
        throw new Error('功能占位符丢失')
      }
      const candidate = applyGlossary(restore(output, tokens).trim(), options.glossary)
      if (candidate.length === 0 || candidate === text.trim()) throw new Error('译文为空或与原文相同')
      return candidate
    } catch (error) {
      lastError = error
      if (signal.aborted) throw abortError(signal)
      const message = String(error?.message ?? error)
      if (message.includes('TEXT_LIMIT')) break
      await sleep(350 * (2 ** attempt), signal)
    }
  }
  throw lastError ?? new Error('翻译失败')
}

async function postCaiyun(tokens, token, signal, timeoutMs) {
  const response = await fetch(CAIYUN_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'Mozilla/5.0 (dsh-mc-modpack-translator)',
      'x-authorization': token.startsWith('token ') ? token : `token ${token}`,
    },
    body: JSON.stringify({
      source: tokens,
      trans_type: 'en2zh',
      request_id: 'dsh-mc-modpack-translator',
      detect: true,
    }),
    signal: withTimeout(signal, timeoutMs ?? 120000),
  })
  if (!response.ok) throw new Error(`彩云接口 HTTP ${response.status}`)
  const payload = await response.json()
  if (!Array.isArray(payload?.target) || payload.target.length !== tokens.length) {
    throw new Error(`彩云接口返回异常: ${JSON.stringify(payload).slice(0, 160)}`)
  }
  return payload.target
}

async function postBing(tokens, options, signal) {
  const url = new URL(BING_URL)
  url.searchParams.set('from', options.sourceLanguage === 'auto' ? 'auto' : 'en')
  url.searchParams.set('to', bingLanguage(options.targetLanguage ?? 'zh-CN'))
  url.searchParams.set('isEnterpriseClient', 'false')
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(tokens),
    signal: withTimeout(signal, options.requestTimeoutMs ?? 45000),
  })
  if (!response.ok) throw new Error(`Bing 翻译接口 HTTP ${response.status}`)
  const payload = await response.json()
  if (!Array.isArray(payload) || payload.length !== tokens.length) {
    throw new Error('Bing 翻译接口返回条数与请求不一致')
  }
  return payload.map((row) => row?.translations?.[0]?.text ?? '')
}

function makeBatches(items, maxItems, maxChars, lengthOf = (item) => item.length) {
  const batches = []
  let current = []
  let chars = 0
  for (const item of items) {
    const length = lengthOf(item)
    if (current.length > 0 && (current.length >= maxItems || chars + length > maxChars)) {
      batches.push(current)
      current = []
      chars = 0
    }
    current.push(item)
    chars += length
  }
  if (current.length > 0) batches.push(current)
  return batches
}

async function translateBatched(texts, options, cache, signal, log, post) {
  const records = texts.map((text) => ({ text, ...protect(text) }))
  const batches = makeBatches(records, options.batchSize ?? 20, options.batchChars ?? 4000, (record) => record.text.length)
  let cursor = 0
  let translated = 0
  const failures = []

  async function worker() {
    while (true) {
      if (signal.aborted) throw abortError(signal)
      const index = cursor
      cursor += 1
      if (index >= batches.length) return
      const batch = batches[index]
      let response
      let lastError
      for (let attempt = 0; attempt < 4; attempt += 1) {
        try {
          response = await post(batch.map((record) => record.masked), signal)
          break
        } catch (error) {
          lastError = error
          if (signal.aborted) throw abortError(signal)
          await sleep(700 * (2 ** attempt), signal)
        }
      }
      if (response === undefined) {
        for (const record of batch) failures.push({ text: record.text, error: String(lastError?.message ?? lastError) })
        continue
      }
      for (let i = 0; i < batch.length; i += 1) {
        const record = batch[i]
        try {
          if (!tokensSurvive(record.masked, response[i], record.tokens)) {
            throw new Error('功能占位符丢失')
          }
          const candidate = applyGlossary(restore(response[i], record.tokens).trim(), options.glossary)
          if (candidate.length === 0 || candidate === record.text.trim()) throw new Error('译文为空或与原文相同')
          cache.put(record.text, candidate)
          translated += 1
        } catch (error) {
          failures.push({ text: record.text, error: String(error?.message ?? error) })
        }
      }
      if (log && translated > 0 && translated % 100 < (options.batchSize ?? 20)) log(`已翻译 ${translated}/${texts.length}`)
    }
  }

  const workers = Array.from({ length: Math.max(1, Math.min(3, options.concurrency ?? 2)) }, () => worker())
  await Promise.all(workers)
  return { translated, failures }
}

async function translateCaiyun(texts, options, cache, signal, log) {
  const token = options.caiyunToken || process.env.CAIYUN_TOKEN
  if (!token) throw new Error('caiyun 需要 caiyunToken 参数或 CAIYUN_TOKEN 环境变量')
  return translateBatched(texts, options, cache, signal, log, (tokens, innerSignal) =>
    postCaiyun(tokens, token, innerSignal, options.requestTimeoutMs))
}

async function translateBing(texts, options, cache, signal, log) {
  return translateBatched(texts, options, cache, signal, log, (tokens, innerSignal) =>
    postBing(tokens, options, innerSignal))
}

async function postMyMemory(text, signal) {
  const url = new URL(MYMEMORY_URL)
  url.searchParams.set('q', text)
  url.searchParams.set('langpair', 'en|zh-CN')
  const response = await fetch(url, { signal: withTimeout(signal, 30000) })
  if (!response.ok) throw new Error(`MyMemory HTTP ${response.status}`)
  const payload = await response.json()
  const translated = payload?.responseData?.translatedText
  if (typeof translated !== 'string' || translated.trim().length === 0) {
    throw new Error(`MyMemory 返回异常: ${JSON.stringify(payload).slice(0, 120)}`)
  }
  if (/MYMEMORY WARNING|QUERY LENGTH LIMIT/i.test(translated)) {
    throw new Error('MyMemory 免费额度已用完')
  }
  return translated
}

async function translateMyMemory(texts, options, cache, signal, log) {
  let cursor = 0
  let translated = 0
  const failures = []
  async function worker() {
    while (true) {
      if (signal.aborted) throw abortError(signal)
      const index = cursor
      cursor += 1
      if (index >= texts.length) return
      const text = texts[index]
      const { masked, tokens } = protect(text)
      let output
      let lastError
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          output = await postMyMemory(masked, signal)
          break
        } catch (error) {
          lastError = error
          if (signal.aborted) throw abortError(signal)
          await sleep(900 * (2 ** attempt), signal)
        }
      }
      try {
        if (output === undefined) throw lastError ?? new Error('MyMemory 翻译失败')
        if (!tokensSurvive(masked, output, tokens)) throw new Error('功能占位符丢失')
        const candidate = applyGlossary(restore(output, tokens).trim(), options.glossary)
        if (candidate.length === 0 || candidate === text.trim()) throw new Error('译文为空或与原文相同')
        cache.put(text, candidate)
        translated += 1
        if (log && translated % 25 === 0) log(`已翻译 ${translated}/${texts.length}`)
      } catch (error) {
        failures.push({ text, error: String(error?.message ?? error) })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(2, options.concurrency ?? 2)) }, () => worker()))
  return { translated, failures }
}

export async function translateMissing(ctx, cache, texts, options = {}) {
  const signal = options.signal ?? new AbortController().signal
  const pending = [...new Set(texts)].filter((text) => typeof text === 'string' && text.length > 0 && !cache.has(text))
  const limit = Math.max(1, Math.min(Number(options.maxStrings) || 250, 2000))
  const slice = pending.slice(0, limit)

  if (options.dryRun) {
    return {
      provider: options.provider ?? 'auto',
      pending: pending.length,
      attempted: 0,
      translated: 0,
      failed: 0,
      remaining: pending.length,
      done: pending.length === 0,
      samples: slice.slice(0, 5),
      errors: [],
    }
  }

  if (slice.length === 0) {
    return {
      provider: options.provider ?? 'auto',
      pending: 0,
      attempted: 0,
      translated: 0,
      failed: 0,
      remaining: 0,
      done: true,
      samples: [],
      errors: [],
    }
  }

  const glossary = options.glossary ?? []
  let provider = options.provider ?? 'auto'
  if (provider === 'auto') provider = 'bing'
  if (!['bing', 'mymemory', 'caiyun', 'google', ...PAID_PROVIDERS].includes(provider)) {
    throw new Error(`未知翻译提供方: ${provider}`)
  }

  let translated = 0
  const failures = []

  try {
    if (provider === 'bing') {
      const result = await translateBing(slice, {
        ...options,
        glossary,
        sessionId: options.sessionId,
      }, cache, signal, options.log)
      translated = result.translated
      failures.push(...result.failures)
    } else if (provider === 'mymemory') {
      const result = await translateMyMemory(slice, {
        ...options,
        glossary,
      }, cache, signal, options.log)
      translated = result.translated
      failures.push(...result.failures)
    } else if (provider === 'caiyun') {
      const result = await translateCaiyun(slice, {
        ...options,
        glossary,
        sessionId: options.sessionId,
      }, cache, signal, options.log)
      translated = result.translated
      failures.push(...result.failures)
    } else {
      const translator = ctx.get('translator')
      if (!translator) throw new Error(`当前 DSH 没有 translator 服务，无法使用 ${provider}；请改用 provider=bing`)
      provider = await chooseProvider(translator, provider, options.sessionId, signal)
      let cursor = 0
      const concurrency = Math.max(1, Math.min(Number(options.concurrency) || 4, 10))
      async function worker() {
        while (true) {
          if (signal.aborted) throw abortError(signal)
          const index = cursor
          cursor += 1
          if (index >= slice.length) return
          const text = slice[index]
          try {
            const target = await translateOneDsh(translator, provider, text, {
              ...options,
              glossary,
              targetLanguage: options.targetLanguage ?? 'zh-CN',
              sourceLanguage: options.sourceLanguage ?? 'en',
              sessionId: options.sessionId,
            }, signal)
            cache.put(text, target)
            translated += 1
            if (options.log && translated % 25 === 0) options.log(`已翻译 ${translated}/${slice.length}`)
          } catch (error) {
            failures.push({ text, error: String(error?.message ?? error) })
          }
        }
      }
      await Promise.all(Array.from({ length: concurrency }, () => worker()))
    }
  } catch (error) {
    if (signal.aborted) {
      cache.flush()
      return {
        provider,
        pending: pending.length,
        attempted: slice.length,
        translated,
        failed: failures.length,
        remaining: pending.length - translated,
        done: false,
        aborted: true,
        samples: slice.slice(0, 5),
        errors: [String(error?.message ?? error)],
      }
    }
    throw error
  } finally {
    cache.flush()
  }

  return {
    provider,
    pending: pending.length,
    attempted: slice.length,
    translated,
    failed: failures.length,
    remaining: pending.length - translated,
    done: pending.length - translated === 0,
    samples: failures.slice(0, 5).map((failure) => failure.text),
    errors: failures.slice(0, 10).map((failure) => `${failure.text.slice(0, 80)} — ${failure.error}`),
  }
}
