import { loadTextResource } from './fetcher.js'
import { HttpError } from './targets.js'
import { parseJson5, parseYaml } from './yaml.js'

const SUPPORTED_GROUP_TYPES = new Set(['select', 'url-test', 'fallback', 'load-balance', 'ssid'])

export function decodeUrlSafeBase64(input) {
  if (!input) return ''
  let b64 = String(input).trim().replace(/-/g, '+').replace(/_/g, '/')
  while (b64.length % 4 !== 0) b64 += '='
  return Buffer.from(b64, 'base64').toString('utf8')
}

export function parseProxyGroupLine(rawLine) {
  const parts = String(rawLine).split('`')
  if (parts.length < 3) return null

  const name = parts[0].trim()
  const type = parts[1].trim().toLowerCase()
  if (!name || !SUPPORTED_GROUP_TYPES.has(type)) return null

  const proxies = []
  const filters = []
  let url = 'http://www.gstatic.com/generate_204'
  let interval = 300
  let timeout = 5
  let tolerance = 50
  let strategy

  // Format: name`type`rule1`rule2...[`test_url`interval,timeout,tolerance]
  for (let i = 2; i < parts.length; i++) {
    const token = parts[i].trim()
    if (!token) continue

    if (/^https?:\/\//i.test(token)) {
      url = token
      const timing = parts[i + 1]
      if (timing && /^[\d,]+$/.test(timing.trim())) {
        const [iv, to, tol] = timing.trim().split(',').map(v => (v === '' ? undefined : Number(v)))
        if (Number.isFinite(iv) && iv > 0) interval = iv
        if (Number.isFinite(to) && to > 0) timeout = to
        if (Number.isFinite(tol) && tol >= 0) tolerance = tol
        i++
      }
      continue
    }

    if (/^strategy=/i.test(token)) {
      strategy = token.slice('strategy='.length).trim()
      continue
    }

    if (token.startsWith('[]')) {
      proxies.push(token.slice(2).trim())
    } else {
      filters.push(token)
    }
  }

  return {
    name,
    type,
    proxies,
    filters,
    url,
    interval,
    timeout,
    tolerance,
    strategy,
  }
}

export function parseRulesetLine(rawValue) {
  const value = String(rawValue || '').trim()
  if (!value) return null
  const commaIdx = value.indexOf(',')
  if (commaIdx === -1) return null

  const group = value.slice(0, commaIdx).trim()
  const rest = value.slice(commaIdx + 1).trim()
  if (!group || !rest) return null

  if (rest.startsWith('[]')) {
    const inline = rest.slice(2).trim()
    if (/^FINAL$/i.test(inline)) {
      return { group, kind: 'final', rule: 'FINAL' }
    }
    return { group, kind: 'inline', rule: inline }
  }

  // Known prefixes: clash-domain:url,interval | clash-ipcidr:url,interval | clash-classical:url,interval | surge:url | quanx:url
  let format = 'auto'
  let urlPart = rest
  const prefixMatch = rest.match(/^(clash-domain|clash-ipcidr|clash-classical|surge|quanx|domain-set|srs):(.*)$/i)
  if (prefixMatch) {
    format = prefixMatch[1].toLowerCase()
    urlPart = prefixMatch[2].trim()
  }

  let interval = 86400
  const lastComma = urlPart.lastIndexOf(',')
  if (lastComma !== -1) {
    const maybeInterval = urlPart.slice(lastComma + 1).trim()
    if (/^\d+$/.test(maybeInterval)) {
      interval = Number(maybeInterval)
      urlPart = urlPart.slice(0, lastComma).trim()
    }
  }

  if (!urlPart) return null

  return {
    group,
    kind: 'remote',
    format,
    url: urlPart,
    interval,
  }
}

function parseBool(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback
  const normalized = String(value).trim().toLowerCase()
  if (normalized === 'true' || normalized === '1') return true
  if (normalized === 'false' || normalized === '0') return false
  return fallback
}

export function parseIniConfig(text) {
  const config = {
    format: 'ini',
    bases: {},
    groups: [],
    rulesets: [],
    rawRules: [],
    enableRuleGenerator: true,
    overwriteOriginalRules: false,
    options: {
      include: [],
      exclude: [],
      rename: [],
      emojiRules: [],
      add_emoji: undefined,
      remove_old_emoji: undefined,
    },
  }

  let currentSection = ''
  const lines = String(text).replace(/\r\n/g, '\n').split('\n')

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith(';') || line.startsWith('#')) continue

    const sectionMatch = line.match(/^\[([^\]]+)\]$/)
    if (sectionMatch) {
      currentSection = sectionMatch[1].trim().toLowerCase()
      continue
    }

    if (currentSection && currentSection !== 'custom') continue

    const eqIdx = line.indexOf('=')
    if (eqIdx === -1) continue

    const key = line.slice(0, eqIdx).trim().toLowerCase()
    const val = line.slice(eqIdx + 1).trim()
    if (!val) continue

    switch (key) {
      case 'clash_rule_base':
        config.bases.clash = val
        break
      case 'surge_rule_base':
        config.bases.surge = val
        break
      case 'surfboard_rule_base':
        config.bases.surfboard = val
        break
      case 'quanx_rule_base':
        config.bases.qx = val
        break
      case 'loon_rule_base':
        config.bases.loon = val
        break
      case 'stash_rule_base':
        config.bases.stash = val
        break
      case 'singbox_rule_base':
        config.bases.singbox = val
        break
      case 'custom_proxy_group': {
        const group = parseProxyGroupLine(val)
        if (group) config.groups.push(group)
        break
      }
      case 'ruleset':
      case 'surge_ruleset': {
        const rs = parseRulesetLine(val)
        if (rs) config.rulesets.push(rs)
        break
      }
      case 'rename': {
        const idx = val.indexOf('@')
        if (idx !== -1) {
          config.options.rename.push({
            match: val.slice(0, idx),
            replace: val.slice(idx + 1),
          })
        }
        break
      }
      case 'emoji': {
        const idx = val.lastIndexOf(',')
        if (idx !== -1) {
          config.options.emojiRules.push({
            match: val.slice(0, idx).trim(),
            emoji: val.slice(idx + 1).trim(),
          })
        }
        break
      }
      case 'include_remarks':
        config.options.include.push(val)
        break
      case 'exclude_remarks':
        config.options.exclude.push(val)
        break
      case 'enable_rule_generator':
        config.enableRuleGenerator = parseBool(val, true)
        break
      case 'overwrite_original_rules':
        config.overwriteOriginalRules = parseBool(val, false)
        break
      case 'add_emoji':
        config.options.add_emoji = parseBool(val, undefined)
        break
      case 'remove_old_emoji':
        config.options.remove_old_emoji = parseBool(val, undefined)
        break
      case 'support-x25519mlkem768':
      case 'support_x25519mlkem768':
        config.options['support-x25519mlkem768'] = parseBool(val, undefined)
        break
      default:
        break
    }
  }

  return config
}

function normalizeStructuredGroup(item) {
  if (!item || !item.name) return null
  const rawType = String(item.type || 'select').trim().toLowerCase()
  const type = rawType === 'urltest' ? 'url-test' : rawType
  if (!SUPPORTED_GROUP_TYPES.has(type)) return null

  const proxies = Array.isArray(item.proxies)
    ? item.proxies.map(v => String(v).trim()).filter(Boolean)
    : []

  let filters = []
  if (Array.isArray(item.filter)) {
    filters = item.filter.map(v => String(v).trim()).filter(Boolean)
  } else if (Array.isArray(item.filters)) {
    filters = item.filters.map(v => String(v).trim()).filter(Boolean)
  } else if (typeof item.filter === 'string' && item.filter.trim()) {
    filters = [item.filter.trim()]
  }

  return {
    name: String(item.name).trim(),
    type,
    proxies,
    filters,
    url: item.url || 'http://www.gstatic.com/generate_204',
    interval: Number(item.interval) > 0 ? Number(item.interval) : 300,
    timeout: Number(item.timeout) > 0 ? Number(item.timeout) : 5,
    tolerance: Number(item.tolerance) >= 0 ? Number(item.tolerance) : 50,
    strategy: item.strategy,
  }
}

function normalizeStructuredRuleset(item) {
  if (!item) return null
  if (typeof item === 'string') {
    return parseRulesetLine(item)
  }
  const group = String(item.group || '').trim()
  if (!group) return null

  if (item.rule) {
    const rule = String(item.rule).trim()
    if (/^FINAL$/i.test(rule)) {
      return { group, kind: 'final', rule: 'FINAL' }
    }
    return { group, kind: 'inline', rule }
  }

  if (String(item.type || '').toLowerCase() === 'final') {
    return { group, kind: 'final', rule: 'FINAL' }
  }

  if (!item.url) return null
  const type = String(item.type || 'auto').toLowerCase()
  const formatMap = {
    domain: 'clash-domain',
    ipcidr: 'clash-ipcidr',
    classical: 'clash-classical',
    srs: 'srs',
  }
  return {
    group,
    kind: 'remote',
    format: formatMap[type] || type,
    url: String(item.url).trim(),
    interval: Number(item.interval) > 0 ? Number(item.interval) : 86400,
  }
}

export function parseStructuredTemplate(doc, format = 'yaml') {
  if (!doc || typeof doc !== 'object') {
    throw new HttpError(400, `Invalid ${format.toUpperCase()} template config`)
  }

  const bases = {}
  if (doc.base && typeof doc.base === 'object') {
    for (const [k, v] of Object.entries(doc.base)) {
      bases[k.toLowerCase()] = v
    }
  }
  if (doc.clash_rule_base) bases.clash = doc.clash_rule_base
  if (doc.singbox_rule_base) bases.singbox = doc.singbox_rule_base
  if (doc.surge_rule_base) bases.surge = doc.surge_rule_base
  if (doc.loon_rule_base) bases.loon = doc.loon_rule_base
  if (doc.quanx_rule_base) bases.qx = doc.quanx_rule_base

  const opts = doc.options || {}
  const emojiRules = []
  if (Array.isArray(opts.emojiRules)) {
    for (const r of opts.emojiRules) {
      if (r && r.match && r.emoji) emojiRules.push({ match: String(r.match), emoji: String(r.emoji) })
    }
  }

  return {
    format,
    name: doc.name ? String(doc.name) : undefined,
    bases,
    groups: Array.isArray(doc.groups) ? doc.groups.map(normalizeStructuredGroup).filter(Boolean) : [],
    rulesets: Array.isArray(doc.rulesets) ? doc.rulesets.map(normalizeStructuredRuleset).filter(Boolean) : [],
    rawRules: Array.isArray(doc.rules) ? doc.rules.map(v => String(v).trim()).filter(Boolean) : [],
    enableRuleGenerator: doc.enable_rule_generator !== false,
    overwriteOriginalRules: doc.overwrite_original_rules !== false,
    options: {
      include: opts.include || [],
      exclude: opts.exclude || [],
      rename: opts.rename || [],
      emojiRules,
      add_emoji: typeof opts.emoji === 'boolean' ? opts.emoji : opts.add_emoji,
      remove_old_emoji: typeof opts.remove_old_emoji === 'boolean' ? opts.remove_old_emoji : (opts.emoji === false ? true : undefined),
      udp: opts.udp,
      tfo: opts.tfo,
      scv: opts.scv,
      sort: opts.sort,
      fdn: opts.fdn,
      append_type: opts.append_type,
      'support-x25519mlkem768': opts['support-x25519mlkem768'] ?? opts.support_x25519mlkem768,
    },
  }
}

export function detectConfigFormat(ref, content) {
  const lowerRef = String(ref || '').toLowerCase().split('?')[0]
  if (lowerRef.endsWith('.json') || lowerRef.endsWith('.json5')) return 'json'
  if (lowerRef.endsWith('.yaml') || lowerRef.endsWith('.yml')) return 'yaml'
  if (lowerRef.endsWith('.ini')) return 'ini'

  const trimmed = String(content || '').trim()
  if (trimmed.startsWith('{')) return 'json'
  if (/^\s*\[custom\]/im.test(trimmed) || /^\s*(custom_proxy_group|ruleset|clash_rule_base)\s*=/im.test(trimmed)) {
    return 'ini'
  }
  return 'yaml'
}

export function parseProfileConfigContent(content, ref = '') {
  const format = detectConfigFormat(ref, content)
  if (format === 'ini') {
    return parseIniConfig(content)
  }
  if (format === 'json') {
    const parsed = parseJson5(content)
    return parseStructuredTemplate(parsed, 'json')
  }
  const parsed = parseYaml(content)
  return parseStructuredTemplate(parsed, 'yaml')
}

export async function loadProfileConfig(queryOpts = {}, fetchImpl = fetch) {
  let profile = null

  if (queryOpts.config) {
    const raw = await loadTextResource(queryOpts.config, { ua: queryOpts.ua }, fetchImpl)
    profile = parseProfileConfigContent(raw, queryOpts.config)
  }

  // Support subconverter ?groups=...&ruleset=... URL-safe base64 parameters
  if (queryOpts.groups || queryOpts.ruleset) {
    if (!profile) {
      profile = {
        format: 'query',
        bases: {},
        groups: [],
        rulesets: [],
        rawRules: [],
        enableRuleGenerator: true,
        overwriteOriginalRules: false,
        options: { include: [], exclude: [], rename: [], emojiRules: [] },
      }
    }
    if (queryOpts.groups) {
      const decoded = decodeUrlSafeBase64(queryOpts.groups)
      const groups = decoded.split('@').map(parseProxyGroupLine).filter(Boolean)
      if (groups.length > 0) profile.groups = groups
    }
    if (queryOpts.ruleset) {
      const decoded = decodeUrlSafeBase64(queryOpts.ruleset)
      const rulesets = decoded.split('@').map(parseRulesetLine).filter(Boolean)
      if (rulesets.length > 0) profile.rulesets = rulesets
    }
  }

  return profile
}
