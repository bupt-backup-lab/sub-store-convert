import { applyGithubProxy, loadTextResource, normalizeGithubProxy } from '../fetcher.js'
import { resolveGroupMembers } from '../group-builder.js'
import { normalizeServerHost } from '../node-pipeline.js'
import { buildProviderName, loadRemoteRulesetEntries } from '../ruleset-engine.js'
import { parseJson5, parseYaml } from '../yaml.js'

const DEFAULT_SINGBOX_BASE = {
  log: { level: 'info', timestamp: true },
  dns: {
    servers: [
      { type: 'https', tag: 'dns_proxy', server: '1.1.1.1', detour: 'PROXY' },
      { type: 'udp', tag: 'dns_direct', server: '223.5.5.5' },
    ],
    final: 'dns_proxy',
  },
  inbounds: [
    { type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: 7890 },
  ],
  outbounds: [
    { type: 'direct', tag: 'direct' },
  ],
  route: {
    auto_detect_interface: true,
    default_domain_resolver: 'dns_direct',
    rules: [
      { action: 'sniff' },
      { protocol: 'dns', action: 'hijack-dns' },
    ],
    final: 'PROXY',
  },
}

async function loadSingboxBase(profileConfig, queryOpts, fetchImpl) {
  const candidate = profileConfig?.bases?.singbox
  if (!candidate) {
    return structuredClone(DEFAULT_SINGBOX_BASE)
  }
  if (typeof candidate === 'object' && !Array.isArray(candidate)) {
    return structuredClone(candidate)
  }
  const raw = await loadTextResource(String(candidate), { ua: queryOpts.ua }, fetchImpl)
  if (/^\s*\{/.test(raw)) {
    return parseJson5(raw)
  }
  return parseYaml(raw)
}

function mapGroupRef(name) {
  if (/^DIRECT$/i.test(name)) return 'direct'
  if (/^REJECT$/i.test(name)) return 'block'
  return name
}

function buildSingboxGroup(groupDef, proxyTags) {
  const rawMembers = resolveGroupMembers(groupDef, proxyTags, 'direct')
  const outbounds = rawMembers.map(mapGroupRef)
  if (groupDef.type === 'url-test') {
    return {
      type: 'urltest',
      tag: groupDef.name,
      outbounds,
      url: groupDef.url || 'http://www.gstatic.com/generate_204',
      interval: `${groupDef.interval || 300}s`,
      tolerance: groupDef.tolerance ?? 50,
    }
  }
  return {
    type: 'selector',
    tag: groupDef.name,
    outbounds,
  }
}

function targetActionOrOutbound(groupName) {
  if (/^REJECT$/i.test(groupName)) return { action: 'reject' }
  if (/^DIRECT$/i.test(groupName)) return { outbound: 'direct' }
  return { outbound: groupName }
}

function parseEntryToBucket(line, buckets) {
  const parts = line.split(',').map(p => p.trim()).filter(Boolean)
  if (parts.length < 2) return
  const type = parts[0].toUpperCase()
  const val = parts[1]
  switch (type) {
    case 'DOMAIN':
    case 'HOST':
      buckets.domain.push(val)
      break
    case 'DOMAIN-SUFFIX':
    case 'HOST-SUFFIX':
      buckets.domain_suffix.push(val)
      break
    case 'DOMAIN-KEYWORD':
    case 'HOST-KEYWORD':
      buckets.domain_keyword.push(val)
      break
    case 'DOMAIN-REGEX':
      buckets.domain_regex.push(val)
      break
    case 'IP-CIDR':
    case 'IP-CIDR6':
    case 'IP6-CIDR':
      buckets.ip_cidr.push(val)
      break
    case 'DST-PORT':
      buckets.port.push(Number(val))
      break
    case 'PROCESS-NAME':
      buckets.process_name.push(val)
      break
    case 'GEOIP':
      if (/^LAN$/i.test(val)) {
        buckets.ip_is_private = true
      }
      break
    default:
      break
  }
}

function flushBucketsToRules(buckets, targetProps, outRules) {
  const domainRule = {}
  if (buckets.domain.length > 0) domainRule.domain = [...new Set(buckets.domain)]
  if (buckets.domain_suffix.length > 0) domainRule.domain_suffix = [...new Set(buckets.domain_suffix)]
  if (buckets.domain_keyword.length > 0) domainRule.domain_keyword = [...new Set(buckets.domain_keyword)]
  if (buckets.domain_regex.length > 0) domainRule.domain_regex = [...new Set(buckets.domain_regex)]
  if (buckets.process_name.length > 0) domainRule.process_name = [...new Set(buckets.process_name)]
  if (buckets.port.length > 0) domainRule.port = [...new Set(buckets.port.filter(Number.isFinite))]
  if (Object.keys(domainRule).length > 0) {
    outRules.push({ ...domainRule, ...targetProps })
  }

  const ipRule = {}
  if (buckets.ip_cidr.length > 0) ipRule.ip_cidr = [...new Set(buckets.ip_cidr)]
  if (buckets.ip_is_private) ipRule.ip_is_private = true
  if (Object.keys(ipRule).length > 0) {
    outRules.push({ ...ipRule, ...targetProps })
  }
}

export async function assembleSingboxConfig({
  producer,
  proxies,
  profileConfig,
  queryOpts,
  fetchImpl = fetch,
}) {
  const baseDoc = await loadSingboxBase(profileConfig, queryOpts, fetchImpl)
  const items = producer.produce(proxies, 'internal')

  const proxyOutbounds = []
  const proxyEndpoints = []
  const proxyTags = []

  for (const item of items) {
    if (typeof item.server === 'string') {
      item.server = normalizeServerHost(item.server)
    }
    if (Array.isArray(item.peers)) {
      for (const peer of item.peers) {
        if (peer && typeof peer.address === 'string') {
          peer.address = normalizeServerHost(peer.address)
        }
      }
    }
    if (['wireguard', 'tailscale'].includes(item.type)) {
      proxyEndpoints.push(item)
    } else {
      proxyOutbounds.push(item)
    }
    if (item.tag) proxyTags.push(item.tag)
  }

  const baseOutbounds = Array.isArray(baseDoc.outbounds) ? baseDoc.outbounds : [{ type: 'direct', tag: 'direct' }]
  const preservedOutbounds = baseOutbounds.filter(o => ['direct', 'block', 'dns'].includes(o.type))
  if (!preservedOutbounds.some(o => o.tag === 'direct')) {
    preservedOutbounds.push({ type: 'direct', tag: 'direct' })
  }

  let groupOutbounds = []
  if (profileConfig?.groups?.length > 0) {
    groupOutbounds = profileConfig.groups.map(g => buildSingboxGroup(g, proxyTags))
  } else {
    groupOutbounds = [
      {
        type: 'selector',
        tag: 'PROXY',
        outbounds: proxyTags.length > 0 ? [...proxyTags, 'direct'] : ['direct'],
      },
    ]
  }

  baseDoc.outbounds = [...groupOutbounds, ...proxyOutbounds, ...preservedOutbounds]
  if (proxyEndpoints.length > 0) {
    baseDoc.endpoints = [...(Array.isArray(baseDoc.endpoints) ? baseDoc.endpoints : []), ...proxyEndpoints]
  }

  const route = baseDoc.route && typeof baseDoc.route === 'object' ? { ...baseDoc.route } : {}
  const baseRules = Array.isArray(route.rules) ? [...route.rules] : []
  const generatedRules = []
  const ruleSets = Array.isArray(route.rule_set) ? [...route.rule_set] : []
  const validGroupTags = new Set(groupOutbounds.map(g => g.tag))
  let finalOutbound =
    route.final && (validGroupTags.has(route.final) || route.final === 'direct')
      ? route.final
      : (groupOutbounds[0]?.tag || 'direct')

  if (profileConfig?.enableRuleGenerator !== false) {
    const rulesets = profileConfig?.rulesets || []
    for (let i = 0; i < rulesets.length; i++) {
      const rs = rulesets[i]
      const targetProps = targetActionOrOutbound(rs.group)

      if (rs.kind === 'final') {
        finalOutbound = mapGroupRef(rs.group)
        continue
      }

      if (rs.kind === 'inline') {
        const buckets = {
          domain: [],
          domain_suffix: [],
          domain_keyword: [],
          domain_regex: [],
          ip_cidr: [],
          port: [],
          process_name: [],
          ip_is_private: false,
        }
        parseEntryToBucket(rs.rule, buckets)
        flushBucketsToRules(buckets, targetProps, generatedRules)
        continue
      }

      if (rs.kind === 'remote') {
        const isSrs = rs.format === 'srs' || /\.srs(\?|#|$)/i.test(rs.url)
        if (isSrs) {
          const tag = buildProviderName(rs.url, i)
          ruleSets.push({
            tag,
            type: 'remote',
            format: 'binary',
            url: rs.url,
            update_interval: `${rs.interval || 86400}s`,
          })
          generatedRules.push({ rule_set: tag, ...targetProps })
        } else {
          const entries = await loadRemoteRulesetEntries(rs, queryOpts, fetchImpl)
          const buckets = {
            domain: [],
            domain_suffix: [],
            domain_keyword: [],
            domain_regex: [],
            ip_cidr: [],
            port: [],
            process_name: [],
            ip_is_private: false,
          }
          for (const entry of entries) {
            parseEntryToBucket(entry, buckets)
          }
          flushBucketsToRules(buckets, targetProps, generatedRules)
        }
      }
    }

    if (Array.isArray(profileConfig?.rawRules)) {
      for (const line of profileConfig.rawRules) {
        const parts = line.split(',').map(p => p.trim())
        if (parts.length >= 2 && (/^MATCH$/i.test(parts[0]) || /^FINAL$/i.test(parts[0]))) {
          finalOutbound = mapGroupRef(parts[1])
          continue
        }
        if (parts.length >= 3) {
          const targetProps = targetActionOrOutbound(parts[2])
          const buckets = {
            domain: [],
            domain_suffix: [],
            domain_keyword: [],
            domain_regex: [],
            ip_cidr: [],
            port: [],
            process_name: [],
            ip_is_private: false,
          }
          parseEntryToBucket(`${parts[0]},${parts[1]}`, buckets)
          flushBucketsToRules(buckets, targetProps, generatedRules)
        }
      }
    }
  }

  if (generatedRules.length > 0) {
    if (profileConfig?.overwriteOriginalRules !== false) {
      const protocolRules = baseRules.filter(r => r && (r.action === 'sniff' || r.action === 'hijack-dns' || r.protocol === 'dns'))
      route.rules = [...protocolRules, ...generatedRules]
    } else {
      route.rules = [...baseRules, ...generatedRules]
    }
  } else {
    route.rules = baseRules
  }

  const ghProxy = normalizeGithubProxy(queryOpts?.gh_proxy ?? queryOpts?.github_proxy ?? process.env.GITHUB_PROXY)
  if (ghProxy) {
    for (const rs of ruleSets) {
      if (rs && typeof rs.url === 'string') {
        rs.url = applyGithubProxy(rs.url, ghProxy)
      }
    }
    if (baseDoc.experimental?.clash_api?.external_ui_download_url) {
      baseDoc.experimental.clash_api.external_ui_download_url = applyGithubProxy(
        baseDoc.experimental.clash_api.external_ui_download_url,
        ghProxy
      )
      if (baseDoc.experimental.clash_api.external_ui_download_detour && baseDoc.outbounds?.some(o => o.tag === 'direct')) {
        baseDoc.experimental.clash_api.external_ui_download_detour = 'direct'
      }
    }
  }

  if (ruleSets.length > 0) {
    route.rule_set = ruleSets
    if (!Array.isArray(baseDoc.http_clients) && !route.default_http_client) {
      baseDoc.http_clients = [
        {
          tag: 'default_http',
          detour: finalOutbound !== 'block' ? finalOutbound : 'direct',
        },
      ]
      route.default_http_client = 'default_http'
    }
  }
  route.final = finalOutbound
  if (ghProxy && Array.isArray(baseDoc.http_clients) && baseDoc.http_clients.some(c => c?.tag === 'direct-http')) {
    route.default_http_client = 'direct-http'
  }

  // Ensure default DNS proxy detour points to an existing outbound tag
  if (baseDoc.dns?.servers) {
    const validTags = new Set(baseDoc.outbounds.map(o => o.tag))
    for (const srv of baseDoc.dns.servers) {
      if (srv.detour && !validTags.has(srv.detour)) {
        srv.detour = finalOutbound !== 'block' ? finalOutbound : 'direct'
      }
    }
  }

  baseDoc.route = route
  return {
    content: JSON.stringify(baseDoc, null, 2),
    producedCount: proxyOutbounds.length + proxyEndpoints.length,
  }
}
