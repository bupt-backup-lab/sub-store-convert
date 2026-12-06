import { loadTextResource } from './fetcher.js'
import { parseYaml } from './yaml.js'

const CLASH_SUPPORTED_RULES = new Set([
  'DOMAIN',
  'DOMAIN-SUFFIX',
  'DOMAIN-KEYWORD',
  'DOMAIN-REGEX',
  'GEOSITE',
  'IP-CIDR',
  'IP-CIDR6',
  'IP-ASN',
  'SRC-IP-CIDR',
  'SRC-PORT',
  'DST-PORT',
  'PROCESS-NAME',
  'PROCESS-PATH',
  'GEOIP',
  'RULE-SET',
  'MATCH',
])

export function inferClashProviderBehavior(format, url = '') {
  if (format === 'clash-domain' || format === 'domain-set') return 'domain'
  if (format === 'clash-ipcidr') return 'ipcidr'
  if (format === 'clash-classical') return 'classical'
  const lower = url.toLowerCase()
  if (lower.includes('geoip') || lower.includes('ipcidr')) return 'ipcidr'
  if (lower.includes('geosite') || lower.includes('domain')) return 'domain'
  return 'classical'
}

export function buildProviderName(url, index) {
  const clean = String(url).split('?')[0].split('#')[0]
  const seg = clean.split('/').filter(Boolean).slice(-2).join('_').replace(/[^a-zA-Z0-9_-]/g, '_')
  return `rs_${index}_${seg || 'rules'}`.slice(0, 64)
}

export function parseRulesetPayload(rawText, format = 'auto') {
  const trimmed = String(rawText || '').trim()
  if (!trimmed) return []

  // Clash YAML rule-provider payload format:
  // payload:
  //   - '+.google.com'
  //   - 'DOMAIN-SUFFIX,google.com'
  if (/^\s*payload\s*:/m.test(trimmed)) {
    try {
      const doc = parseYaml(trimmed)
      if (doc && Array.isArray(doc.payload)) {
        return doc.payload
          .map(entry => convertPayloadEntry(String(entry).trim(), format))
          .filter(Boolean)
      }
    } catch {
      // Fallback to line-based parser below
    }
  }

  const lines = trimmed.replace(/\r\n/g, '\n').split('\n')
  const entries = []
  for (let line of lines) {
    line = line.trim()
    if (!line || line.startsWith('#') || line.startsWith(';') || line.startsWith('//')) continue
    if (line === 'payload:') continue
    if (line.startsWith('- ')) line = line.slice(2).trim()
    line = line.replace(/^['"]|['"]$/g, '').trim()
    if (!line) continue

    const converted = convertPayloadEntry(line, format)
    if (converted) entries.push(converted)
  }
  return entries
}

function convertPayloadEntry(entry, format) {
  if (!entry) return null

  // Domain-set / clash-domain style: +.example.com or .example.com or example.com
  if (!entry.includes(',')) {
    if (format === 'clash-ipcidr' || /^\d+\.\d+\.\d+\.\d+\/\d+$/.test(entry) || /^[0-9a-f:]+\/\d+$/i.test(entry)) {
      const isV6 = entry.includes(':')
      return `${isV6 ? 'IP-CIDR6' : 'IP-CIDR'},${entry},no-resolve`
    }
    if (entry.startsWith('+.')) {
      return `DOMAIN-SUFFIX,${entry.slice(2)}`
    }
    if (entry.startsWith('.')) {
      return `DOMAIN-SUFFIX,${entry.slice(1)}`
    }
    return `DOMAIN,${entry}`
  }

  return entry
}

export function attachGroupToRule(ruleLine, group) {
  const parts = ruleLine.split(',').map(p => p.trim()).filter(Boolean)
  if (parts.length < 2) return null

  let type = parts[0].toUpperCase()
  if (type === 'IP6-CIDR') type = 'IP-CIDR6'
  if (type === 'HOST') type = 'DOMAIN'
  if (type === 'HOST-SUFFIX') type = 'DOMAIN-SUFFIX'
  if (type === 'HOST-KEYWORD') type = 'DOMAIN-KEYWORD'

  if (!CLASH_SUPPORTED_RULES.has(type)) return null

  if (type === 'MATCH' || type === 'FINAL') {
    return `MATCH,${group}`
  }

  const value = parts[1]
  const extra = parts.slice(2).filter(p => /^no-resolve$/i.test(p))
  if (extra.length > 0) {
    return `${type},${value},${group},${extra[0].toLowerCase()}`
  }
  return `${type},${value},${group}`
}

export async function loadRemoteRulesetEntries(ruleset, options = {}, fetchImpl = fetch) {
  const ttlMs = (ruleset.interval && ruleset.interval > 0 ? ruleset.interval : 86400) * 1000
  const raw = await loadTextResource(ruleset.url, { ttlMs, ua: options.ua }, fetchImpl)
  return parseRulesetPayload(raw, ruleset.format)
}

export function formatInlineClashRule(rule, group) {
  const normalized = rule.trim()
  if (/^FINAL$/i.test(normalized) || /^MATCH$/i.test(normalized)) {
    return `MATCH,${group}`
  }
  const parts = normalized.split(',').map(s => s.trim())
  if (parts.length >= 2) {
    const type = parts[0].toUpperCase()
    const val = parts[1]
    const rest = parts.slice(2)
    return [type, val, group, ...rest].join(',')
  }
  return null
}
