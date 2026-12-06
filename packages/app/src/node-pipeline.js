const TYPE_LABELS = {
  ss: 'SS',
  ssr: 'SSR',
  vmess: 'VMess',
  vless: 'VLESS',
  trojan: 'Trojan',
  hysteria: 'Hysteria',
  hysteria2: 'Hysteria2',
  tuic: 'TUIC',
  snell: 'Snell',
  socks5: 'Socks5',
  http: 'HTTP',
  https: 'HTTPS',
  wireguard: 'WireGuard',
  anytls: 'AnyTLS',
  ssh: 'SSH',
}

const DEFAULT_EMOJI_RULES = [
  ['(?i)(香港|HK|Hong\\s?Kong|HKG)', '🇭🇰'],
  ['(?i)(台湾|台灣|台北|新北|TW|Taiwan|Taipei|TPE)', '🇹🇼'],
  ['(?i)(日本|东京|東京|大阪|JP|Japan|Tokyo|Osaka|NRT|KIX)', '🇯🇵'],
  ['(?i)(新加坡|狮城|獅城|SG|Singapore|SIN)', '🇸🇬'],
  ['(?i)(美国|美國|洛杉矶|圣何塞|西雅图|硅谷|纽约|芝加哥|达拉斯|迈阿密|US|USA|United\\s?States|America|Los\\s?Angeles|San\\s?Jose|Seattle|Silicon\\s?Valley|LAX|SJC|NYC|DFW|ORD|MIA|IAD|ATL|SEA)', '🇺🇸'],
  ['(?i)(韩国|韓國|首尔|首爾|KR|Korea|Seoul|ICN)', '🇰🇷'],
  ['(?i)(英国|英國|伦敦|倫敦|UK|GB|United\\s?Kingdom|Britain|London|LHR)', '🇬🇧'],
  ['(?i)(德国|德國|法兰克福|法蘭克福|DE|Germany|Frankfurt|FRA)', '🇩🇪'],
  ['(?i)(法国|法國|巴黎|FR|France|Paris|CDG)', '🇫🇷'],
  ['(?i)(荷兰|荷蘭|阿姆斯特丹|NL|Netherlands|Amsterdam|AMS)', '🇳🇱'],
  ['(?i)(加拿大|多伦多|温哥华|CA|Canada|Toronto|Vancouver|YYZ|YVR)', '🇨🇦'],
  ['(?i)(澳大利亚|澳洲|悉尼|墨尔本|AU|Australia|Sydney|Melbourne|SYD|MEL)', '🇦🇺'],
  ['(?i)(俄罗斯|俄羅斯|莫斯科|RU|Russia|Moscow|MOW)', '🇷🇺'],
  ['(?i)(印度|孟买|IN|India|Mumbai|BOM)', '🇮🇳'],
  ['(?i)(土耳其|伊斯坦布尔|TR|Turkey|Istanbul|IST)', '🇹🇷'],
  ['(?i)(阿根廷|AR|Argentina)', '🇦🇷'],
  ['(?i)(巴西|圣保罗|BR|Brazil|Sao\\s?Paulo)', '🇧🇷'],
  ['(?i)(泰国|泰國|曼谷|TH|Thailand|Bangkok)', '🇹🇭'],
  ['(?i)(越南|河内|胡志明|VN|Vietnam)', '🇻🇳'],
  ['(?i)(马来西亚|馬來西亞|吉隆坡|MY|Malaysia|Kuala\\s?Lumpur)', '🇲🇾'],
  ['(?i)(菲律宾|菲律賓|马尼拉|PH|Philippines|Manila)', '🇵🇭'],
  ['(?i)(印度尼西亚|印尼|雅加达|ID|Indonesia|Jakarta)', '🇮🇩'],
  ['(?i)(瑞士|苏黎世|CH|Switzerland|Zurich)', '🇨🇭'],
  ['(?i)(瑞典|斯德哥尔摩|SE|Sweden|Stockholm)', '🇸🇪'],
  ['(?i)(意大利|米兰|罗马|IT|Italy|Milan|Rome)', '🇮🇹'],
  ['(?i)(西班牙|马德里|ES|Spain|Madrid)', '🇪🇸'],
  ['(?i)(波兰|波蘭|华沙|PL|Poland|Warsaw)', '🇵🇱'],
  ['(?i)(乌克兰|烏克蘭|基辅|UA|Ukraine)', '🇺🇦'],
  ['(?i)(阿联酋|迪拜|AE|UAE|Dubai)', '🇦🇪'],
  ['(?i)(南非|约翰内斯堡|ZA|South\\s?Africa)', '🇿🇦'],
]

const FLAG_EMOJI_PREFIX_RE = /^(?:[\u{1F1E6}-\u{1F1FF}]{2}|🏳️‍🌈|🏴‍☠️)\s*/u
const FLAG_EMOJI_ANY_RE = /[\u{1F1E6}-\u{1F1FF}]{2}\s*/gu

/**
 * Compile subconverter/PCRE-flavored regex strings safely into JS RegExp.
 * Supports leading/inline (?i), (?m), (?s), (?-i) flags.
 */
export function compileRegex(pattern, defaultFlags = '') {
  if (!pattern || typeof pattern !== 'string') return null
  let source = pattern.trim()
  if (!source) return null

  const flags = new Set(defaultFlags.split('').filter(Boolean))

  // Handle leading (?i) / (?ims) style flags
  source = source.replace(/^\(\?([ims-]+)\)/, (_, spec) => {
    let neg = false
    for (const ch of spec) {
      if (ch === '-') {
        neg = true
      } else if (neg) {
        flags.delete(ch)
      } else if (ch === 'i' || ch === 'm' || ch === 's') {
        flags.add(ch)
      }
    }
    return ''
  })

  // Handle remaining inline (?i) tokens conservatively
  if (/\(\?[ims-]+\)/.test(source)) {
    source = source.replace(/\(\?([ims-]+)\)/g, (_, spec) => {
      if (!spec.startsWith('-') && spec.includes('i')) flags.add('i')
      return ''
    })
  }

  try {
    return new RegExp(source, [...flags].join(''))
  } catch {
    return null
  }
}

export function normalizeServerHost(host) {
  if (typeof host !== 'string') return host
  const trimmed = host.trim()
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1).trim()
    if (inner.includes(':')) return inner
  }
  return trimmed
}

export function extractNodeOverrides(query = {}) {
  const opts = {}
  if (typeof query.udp === 'boolean') opts.udp = query.udp
  if (typeof query.tfo === 'boolean') opts.tfo = query.tfo
  if (typeof query.scv === 'boolean') opts['skip-cert-verify'] = query.scv
  if (typeof query.tls13 === 'boolean') opts.tls13 = query.tls13
  return opts
}

function splitPatterns(raw) {
  if (!raw) return []
  if (Array.isArray(raw)) return raw.map(v => String(v).trim()).filter(Boolean)
  return String(raw)
    .split('`')
    .map(v => v.trim())
    .filter(Boolean)
}

function parseRenameRules(raw) {
  if (!raw) return []
  if (Array.isArray(raw)) {
    return raw
      .map(item => {
        if (!item) return null
        if (typeof item === 'string') {
          const idx = item.indexOf('@')
          if (idx === -1) return null
          return { match: item.slice(0, idx), replace: item.slice(idx + 1) }
        }
        if (typeof item.match === 'string') {
          return { match: item.match, replace: String(item.replace ?? '') }
        }
        return null
      })
      .filter(Boolean)
  }

  return String(raw)
    .split('`')
    .map(part => {
      const idx = part.indexOf('@')
      if (idx === -1) return null
      return { match: part.slice(0, idx), replace: part.slice(idx + 1) }
    })
    .filter(Boolean)
}

function isValidProxy(proxy) {
  if (!proxy || typeof proxy !== 'object') return false
  if (!proxy.type || !proxy.name) return false
  if (!proxy.server || String(proxy.server).trim() === '') return false
  const port = Number(proxy.port)
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return false
  return true
}

function applyRename(name, renameMatchers) {
  let result = name
  for (const { regex, replace } of renameMatchers) {
    result = result.replace(regex, replace).trim()
  }
  return result || name
}

function applyEmoji(name, { addEmoji, removeOldEmoji, emojiMatchers }) {
  let result = name
  if (removeOldEmoji) {
    result = result.replace(FLAG_EMOJI_ANY_RE, '').trim()
  }
  if (!addEmoji) {
    return result || name
  }
  if (FLAG_EMOJI_PREFIX_RE.test(result)) {
    return result
  }
  for (const { regex, emoji } of emojiMatchers) {
    if (regex.test(result)) {
      return `${emoji} ${result}`.trim()
    }
  }
  return result
}

export function dedupeProxyNames(proxies) {
  const counts = new Map()
  return proxies.map(proxy => {
    const baseName = String(proxy.name || 'Proxy').trim() || 'Proxy'
    const count = counts.get(baseName) || 0
    counts.set(baseName, count + 1)
    if (count === 0) {
      return { ...proxy, name: baseName }
    }
    let suffix = count + 1
    let candidate = `${baseName} ${suffix}`
    while (counts.has(candidate)) {
      suffix++
      candidate = `${baseName} ${suffix}`
    }
    counts.set(candidate, 1)
    return { ...proxy, name: candidate }
  })
}

export function processProxies(proxyList, queryOpts = {}, profileConfig = null) {
  const cfgOpts = profileConfig?.options || {}

  const fdn = queryOpts.fdn ?? cfgOpts.fdn ?? false
  const sort = queryOpts.sort ?? cfgOpts.sort ?? false
  const appendType = queryOpts.append_type ?? cfgOpts.append_type ?? false

  let addEmoji
  let removeOldEmoji
  if (typeof queryOpts.emoji === 'boolean') {
    addEmoji = queryOpts.emoji
    removeOldEmoji = true
  } else {
    addEmoji = queryOpts.add_emoji ?? cfgOpts.add_emoji ?? false
    removeOldEmoji = queryOpts.remove_old_emoji ?? cfgOpts.remove_old_emoji ?? false
  }

  const includePatterns = [
    ...splitPatterns(cfgOpts.include),
    ...splitPatterns(queryOpts.include),
  ]
  const excludePatterns = [
    ...splitPatterns(cfgOpts.exclude),
    ...splitPatterns(queryOpts.exclude),
  ]

  const includeRegexes = includePatterns.map(p => compileRegex(p)).filter(Boolean)
  const excludeRegexes = excludePatterns.map(p => compileRegex(p)).filter(Boolean)

  const rawRenames = [
    ...parseRenameRules(cfgOpts.rename),
    ...parseRenameRules(queryOpts.rename),
  ]
  const renameMatchers = rawRenames
    .map(item => {
      const regex = compileRegex(item.match, 'g')
      return regex ? { regex, replace: item.replace } : null
    })
    .filter(Boolean)

  const rawEmojiRules = Array.isArray(cfgOpts.emojiRules) && cfgOpts.emojiRules.length > 0
    ? cfgOpts.emojiRules
    : DEFAULT_EMOJI_RULES.map(([match, emoji]) => ({ match, emoji }))

  const emojiMatchers = rawEmojiRules
    .map(item => {
      const regex = compileRegex(item.match)
      return regex ? { regex, emoji: item.emoji } : null
    })
    .filter(Boolean)

  const nodeOverrides = extractNodeOverrides({
    udp: queryOpts.udp ?? cfgOpts.udp,
    tfo: queryOpts.tfo ?? cfgOpts.tfo,
    scv: queryOpts.scv ?? cfgOpts.scv,
    tls13: queryOpts.tls13 ?? cfgOpts.tls13,
  })

  const supportMlkem768 =
    queryOpts['support-x25519mlkem768'] ??
    queryOpts.support_x25519mlkem768 ??
    cfgOpts['support-x25519mlkem768'] ??
    cfgOpts.support_x25519mlkem768

  let result = proxyList
    .filter(proxy => (!fdn ? true : isValidProxy(proxy)))
    .filter(proxy => {
      const name = String(proxy.name || '')
      if (includeRegexes.length > 0 && !includeRegexes.some(re => re.test(name))) {
        return false
      }
      if (excludeRegexes.some(re => re.test(name))) {
        return false
      }
      return true
    })
    .map(proxy => {
      let nextName = String(proxy.name || '').trim()
      nextName = applyRename(nextName, renameMatchers)
      nextName = applyEmoji(nextName, { addEmoji, removeOldEmoji, emojiMatchers })
      if (appendType) {
        const label = TYPE_LABELS[String(proxy.type || '').toLowerCase()] || String(proxy.type || '').toUpperCase()
        if (label && !nextName.startsWith(`[${label}]`)) {
          nextName = `[${label}] ${nextName}`
        }
      }
      const nextProxy = {
        ...proxy,
        ...nodeOverrides,
        server: normalizeServerHost(proxy.server),
        name: nextName,
      }
      if (typeof supportMlkem768 === 'boolean' && proxy['reality-opts'] && typeof proxy['reality-opts'] === 'object') {
        nextProxy['reality-opts'] = {
          ...proxy['reality-opts'],
          'support-x25519mlkem768': supportMlkem768,
        }
      }
      return nextProxy
    })

  if (sort) {
    result = [...result].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN', { numeric: true }))
  }

  return dedupeProxyNames(result)
}
