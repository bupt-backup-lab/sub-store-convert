import { assembleClashConfig } from './assemblers/clash.js'
import { assembleIniClientConfig } from './assemblers/ini-clients.js'
import { assembleSingboxConfig } from './assemblers/singbox.js'
import { loadProfileConfig } from './config-loader.js'
import { fetchSubscriptionSource } from './fetcher.js'
import { processProxies } from './node-pipeline.js'
import { HttpError, resolveTarget } from './targets.js'

let cachedCorePkg = null
async function getCorePkg() {
  if (!cachedCorePkg) {
    cachedCorePkg = await import('@sub-store-convert/core')
  }
  return cachedCorePkg
}

const BOOLEAN_QUERY_KEYS = new Set([
  'emoji',
  'add_emoji',
  'remove_old_emoji',
  'list',
  'tfo',
  'scv',
  'fdn',
  'expand',
  'sort',
  'udp',
  'append_type',
  'tls13',
  'new_name',
  'support-x25519mlkem768',
  'support_x25519mlkem768',
  'prettyYaml',
  'pretty-yaml',
])

const NUMBER_QUERY_KEYS = new Set(['ver', 'interval'])

export function parseSubQueryParams(rawQuery = {}) {
  const opts = {}
  for (const [key, val] of Object.entries(rawQuery)) {
    if (typeof val !== 'string') {
      opts[key] = val
      continue
    }
    if (BOOLEAN_QUERY_KEYS.has(key)) {
      if (val === 'true' || val === '1') opts[key] = true
      else if (val === 'false' || val === '0') opts[key] = false
      continue
    }
    if (NUMBER_QUERY_KEYS.has(key)) {
      const n = Number(val)
      if (val.trim() !== '' && Number.isFinite(n)) opts[key] = n
      continue
    }
    opts[key] = val
  }
  return opts
}

function preprocessRawSubscription(raw, preprocessors) {
  if (!raw || !String(raw).trim()) return []
  for (const preprocessor of preprocessors) {
    try {
      if (preprocessor.test(raw)) {
        return preprocessor
          .parse(raw)
          .split('\n')
          .map(line => line.trim())
          .filter(line => line.length > 0)
      }
    } catch {
      // try next preprocessor
    }
  }
  return String(raw)
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
}

function resolveContentType(targetInfo, isNodeList) {
  if (targetInfo.target === 'singbox' || targetInfo.target === 'json') {
    return 'application/json; charset=utf-8'
  }
  if (targetInfo.kind === 'clash' || targetInfo.kind === 'egern') {
    return isNodeList ? 'text/yaml; charset=utf-8' : 'text/yaml; charset=utf-8'
  }
  return 'text/plain; charset=utf-8'
}

export function buildContentDisposition(filename) {
  const clean = String(filename || '').replace(/[\r\n"]/g, '').trim()
  if (!clean) return undefined
  const asciiFallback = clean.replace(/[^\x20-\x7E]/g, '_') || 'subscription'
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(clean)}`
}

export async function convertSubscription(rawQuery, context = {}) {
  const core = context.core || (await getCorePkg())
  const fetchImpl = context.fetchImpl || fetch
  const userAgent = context.userAgent || ''

  const queryOpts = parseSubQueryParams(rawQuery)
  const rawUrl = queryOpts.url
  if (!rawUrl || typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new HttpError(400, 'Missing url')
  }

  const targetInfo = resolveTarget(queryOpts.target, queryOpts.ver, userAgent)
  const producer = core.loadProducer(targetInfo.coreTarget)
  if (!producer) {
    throw new HttpError(400, `Unsupported producer target: ${targetInfo.coreTarget}`)
  }

  const sourceUrls = rawUrl
    .split('|')
    .map(s => s.trim())
    .filter(Boolean)
  if (sourceUrls.length === 0) {
    throw new HttpError(400, 'Missing url')
  }

  const fetchedSources = await Promise.all(
    sourceUrls.map(src => fetchSubscriptionSource(src, { ua: queryOpts.ua }, fetchImpl))
  )

  const lines = fetchedSources.flatMap(src => preprocessRawSubscription(src.raw, core.preprocessors))
  const parsedProxies = core.parseProxyLines(lines, {})

  // Load config if specified, or fallback to DEFAULT_CONFIG env for full-config clients
  const effectiveQuery = { ...queryOpts }
  if (!effectiveQuery.config && !effectiveQuery.list && process.env.DEFAULT_CONFIG) {
    effectiveQuery.config = process.env.DEFAULT_CONFIG
  }

  const profileConfig =
    effectiveQuery.list === true || targetInfo.kind === 'simple'
      ? null
      : await loadProfileConfig(effectiveQuery, fetchImpl)

  const processedProxies = processProxies(parsedProxies, effectiveQuery, profileConfig)

  const isNodeList =
    effectiveQuery.list === true ||
    targetInfo.kind === 'simple' ||
    (!profileConfig && ['surge', 'loon', 'surfboard', 'qx', 'egern'].includes(targetInfo.kind))

  let content
  let producedCount = processedProxies.length
  if (isNodeList) {
    if (producer.type === 'ALL') {
      const internalList = producer.produce(processedProxies, 'internal')
      if (Array.isArray(internalList)) producedCount = internalList.length
    }
    content = core.produceOutput(producer, processedProxies)
  } else if (targetInfo.kind === 'clash') {
    const assembled = await assembleClashConfig({
      producer,
      proxies: processedProxies,
      targetInfo,
      profileConfig,
      queryOpts: effectiveQuery,
      fetchImpl,
    })
    content = assembled.content
    producedCount = assembled.producedCount
  } else if (targetInfo.kind === 'singbox') {
    const assembled = await assembleSingboxConfig({
      producer,
      proxies: processedProxies,
      profileConfig,
      queryOpts: effectiveQuery,
      fetchImpl,
    })
    content = assembled.content
    producedCount = assembled.producedCount
  } else {
    content = await assembleIniClientConfig({
      producer,
      proxies: processedProxies,
      targetInfo,
      profileConfig,
      queryOpts: effectiveQuery,
      produceOutput: core.produceOutput,
      fetchImpl,
    })
  }

  if (producedCount === 0) {
    const htmlHit = fetchedSources.some(s => /^\s*<!doctype\s+html/i.test(s.raw) || /<html/i.test(s.raw.slice(0, 200)))
    console.warn(
      `[sub-store-convert] Empty proxies output: target=${targetInfo.target}, parsed=${parsedProxies.length}, filtered=${processedProxies.length}, produced=${producedCount}, htmlUpstream=${htmlHit}`
    )
  }

  const headers = {
    'X-Sub-Parsed-Count': String(parsedProxies.length),
    'X-Sub-Filtered-Count': String(processedProxies.length),
    'X-Sub-Produced-Count': String(producedCount),
  }
  const userinfo = fetchedSources.map(s => s.headers['subscription-userinfo']).find(Boolean)
  if (userinfo) headers['Subscription-Userinfo'] = userinfo

  const upstreamInterval = fetchedSources.map(s => s.headers['profile-update-interval']).find(Boolean)
  if (queryOpts.interval) {
    headers['Profile-Update-Interval'] = String(queryOpts.interval)
  } else if (upstreamInterval) {
    headers['Profile-Update-Interval'] = upstreamInterval
  }

  const webPageUrl = fetchedSources.map(s => s.headers['profile-web-page-url']).find(Boolean)
  if (webPageUrl) headers['Profile-Web-Page-Url'] = webPageUrl

  const disposition = buildContentDisposition(queryOpts.filename)
  if (disposition) headers['Content-Disposition'] = disposition

  return {
    content,
    contentType: resolveContentType(targetInfo, isNodeList),
    headers,
    target: targetInfo,
    proxyCount: producedCount,
  }
}
