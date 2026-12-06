import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TtlCache } from './cache.js'
import { HttpError } from './targets.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const DEFAULT_CONFIG_DIR = path.resolve(__dirname, '../configs')

export const resourceCache = new TtlCache(500)

const DEFAULT_FETCH_TIMEOUT_MS = 15000
const DEFAULT_SUB_UA = 'clash-verge/v2.0.0'

export function normalizeGithubProxy(raw) {
  const trimmed = String(raw || '').trim()
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return ''
  return trimmed.endsWith('/') ? trimmed : `${trimmed}/`
}

export function applyGithubProxy(url, ghProxy) {
  const prefix = normalizeGithubProxy(ghProxy)
  const rawUrl = String(url || '').trim()
  if (!prefix || !rawUrl) return rawUrl
  if (rawUrl.startsWith(prefix)) return rawUrl
  if (/^https:\/\/(?:raw\.githubusercontent\.com|github\.com|gist\.githubusercontent\.com|objects\.githubusercontent\.com)\//i.test(rawUrl)) {
    return `${prefix}${rawUrl}`
  }
  return rawUrl
}

export function getConfigDirectories() {
  const dirs = []
  if (process.env.CONFIG_DIR) {
    for (const dir of process.env.CONFIG_DIR.split(path.delimiter)) {
      if (dir.trim()) dirs.push(path.resolve(dir.trim()))
    }
  }
  dirs.push(DEFAULT_CONFIG_DIR)
  return dirs
}

export async function fetchWithTimeout(url, options = {}, fetchImpl = fetch) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error(`Fetch timeout after ${timeoutMs}ms`)), timeoutMs)
  try {
    const response = await fetchImpl(url, {
      redirect: 'follow',
      signal: controller.signal,
      headers: options.headers,
    })
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText} for ${url}`)
    }
    return response
  } finally {
    clearTimeout(timer)
  }
}

export async function fetchSubscriptionSource(sourceUrl, options = {}, fetchImpl = fetch) {
  const trimmed = String(sourceUrl || '').trim()
  if (!trimmed) return { raw: '', headers: {} }

  if (!/^https?:\/\//i.test(trimmed)) {
    return { raw: trimmed, headers: {} }
  }

  const ua = options.ua || DEFAULT_SUB_UA
  const response = await fetchWithTimeout(
    trimmed,
    {
      timeoutMs: options.timeoutMs,
      headers: {
        'User-Agent': ua,
        Accept: '*/*',
      },
    },
    fetchImpl
  )

  const raw = (await response.text()).replace(/^\uFEFF/, '')
  const headers = {}
  for (const key of ['content-type', 'subscription-userinfo', 'profile-update-interval', 'content-disposition', 'profile-web-page-url']) {
    const val = response.headers.get(key)
    if (val) headers[key] = val
  }
  return { raw, headers }
}

async function readLocalConfigFile(refPath) {
  const cleaned = refPath.replace(/^local:\/\//i, '').replace(/^\/+/, '')
  const dirs = getConfigDirectories()

  for (const baseDir of dirs) {
    const resolved = path.resolve(baseDir, cleaned)
    const relative = path.relative(baseDir, resolved)
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      continue
    }
    try {
      return await fs.readFile(resolved, 'utf8')
    } catch (error) {
      if (error && error.code !== 'ENOENT') throw error
    }
  }

  throw new HttpError(404, `Local config not found: ${refPath}`)
}

export async function loadTextResource(ref, options = {}, fetchImpl = fetch) {
  const trimmed = String(ref || '').trim()
  if (!trimmed) {
    throw new HttpError(400, 'Empty resource reference')
  }

  if (trimmed.startsWith('local://') || !/^https?:\/\//i.test(trimmed)) {
    if (path.isAbsolute(trimmed) && process.env.ALLOW_ABSOLUTE_CONFIG_PATH === 'true') {
      return fs.readFile(trimmed, 'utf8')
    }
    if (/^https?:\/\//i.test(trimmed) === false) {
      return readLocalConfigFile(trimmed)
    }
  }

  const ttlMs = options.ttlMs ?? 3600_000
  const cacheKey = `text:${trimmed}`
  return resourceCache.getOrLoad(cacheKey, ttlMs, async () => {
    const response = await fetchWithTimeout(
      trimmed,
      {
        timeoutMs: options.timeoutMs,
        headers: {
          'User-Agent': options.ua || 'sub-store-convert/1.0',
          Accept: '*/*',
        },
      },
      fetchImpl
    )
    return response.text()
  })
}
