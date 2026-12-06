import { applyGithubProxy, loadTextResource, normalizeGithubProxy } from '../fetcher.js'
import { resolveGroupMembers } from '../group-builder.js'
import { normalizeServerHost } from '../node-pipeline.js'
import {
  attachGroupToRule,
  buildProviderName,
  formatInlineClashRule,
  inferClashProviderBehavior,
  loadRemoteRulesetEntries,
} from '../ruleset-engine.js'
import { parseYaml, stringifyYaml } from '../yaml.js'

const DEFAULT_CLASH_BASE = {
  'mixed-port': 7890,
  'allow-lan': true,
  mode: 'rule',
  'log-level': 'info',
  'external-controller': '127.0.0.1:9090',
}

async function loadClashBase(profileConfig, targetName, queryOpts, fetchImpl) {
  const candidate = profileConfig?.bases?.[targetName] ?? profileConfig?.bases?.clash
  if (!candidate) {
    return structuredClone(DEFAULT_CLASH_BASE)
  }
  if (typeof candidate === 'object' && !Array.isArray(candidate)) {
    return structuredClone(candidate)
  }
  const raw = await loadTextResource(String(candidate), { ua: queryOpts.ua }, fetchImpl)
  const parsed = parseYaml(raw)
  return parsed && typeof parsed === 'object' ? parsed : structuredClone(DEFAULT_CLASH_BASE)
}

function buildClashGroup(groupDef, proxyNames) {
  const proxies = resolveGroupMembers(groupDef, proxyNames, 'DIRECT')
  const group = {
    name: groupDef.name,
    type: groupDef.type,
    proxies,
  }
  if (groupDef.type === 'url-test' || groupDef.type === 'fallback' || groupDef.type === 'load-balance') {
    group.url = groupDef.url || 'http://www.gstatic.com/generate_204'
    group.interval = groupDef.interval || 300
    if (groupDef.type === 'url-test' && groupDef.tolerance !== undefined) {
      group.tolerance = groupDef.tolerance
    }
    if (groupDef.type === 'load-balance' && groupDef.strategy) {
      group.strategy = groupDef.strategy
    }
  }
  return group
}

function stripInternalFields(value) {
  if (Array.isArray(value)) {
    return value.map(stripInternalFields)
  }
  if (value && typeof value === 'object') {
    const cleaned = {}
    for (const [k, v] of Object.entries(value)) {
      if (v == null || /^_/i.test(k)) continue
      cleaned[k] = k === 'server' && typeof v === 'string'
        ? normalizeServerHost(v)
        : stripInternalFields(v)
    }
    return cleaned
  }
  return value
}

export async function assembleClashConfig({
  producer,
  proxies,
  targetInfo,
  profileConfig,
  queryOpts,
  fetchImpl = fetch,
}) {
  const baseDoc = await loadClashBase(profileConfig, targetInfo.target, queryOpts, fetchImpl)
  delete baseDoc.Proxy
  delete baseDoc['Proxy Group']
  delete baseDoc.Rule

  const producedProxies = stripInternalFields(
    producer.produce(proxies, 'internal', { 'delete-underscore-fields': true })
  )
  const proxyNames = producedProxies.map(p => p.name)

  baseDoc.proxies = producedProxies

  if (profileConfig?.groups?.length > 0) {
    baseDoc['proxy-groups'] = profileConfig.groups.map(g => buildClashGroup(g, proxyNames))
  } else if (!Array.isArray(baseDoc['proxy-groups']) || baseDoc['proxy-groups'].length === 0) {
    baseDoc['proxy-groups'] = [
      {
        name: 'PROXY',
        type: 'select',
        proxies: proxyNames.length > 0 ? [...proxyNames, 'DIRECT'] : ['DIRECT'],
      },
    ]
  }

  const expand = queryOpts.expand === true
  const generatedRules = []
  const ruleProviders = { ...(baseDoc['rule-providers'] || {}) }

  if (profileConfig?.enableRuleGenerator !== false) {
    const rulesets = profileConfig?.rulesets || []
    for (let i = 0; i < rulesets.length; i++) {
      const rs = rulesets[i]
      if (rs.kind === 'final') {
        generatedRules.push(`MATCH,${rs.group}`)
        continue
      }
      if (rs.kind === 'inline') {
        const line = formatInlineClashRule(rs.rule, rs.group)
        if (line) generatedRules.push(line)
        continue
      }
      if (rs.kind === 'remote') {
        const isHttp = /^https?:\/\//i.test(rs.url)
        const canUseProvider =
          !expand &&
          isHttp &&
          ['auto', 'clash-domain', 'clash-ipcidr', 'clash-classical'].includes(rs.format)

        if (canUseProvider) {
          const providerName = buildProviderName(rs.url, i)
          const behavior = inferClashProviderBehavior(rs.format, rs.url)
          const isYamlFile = /\.(ya?ml)(\?|#|$)/i.test(rs.url)
          ruleProviders[providerName] = {
            type: 'http',
            behavior,
            format: isYamlFile ? 'yaml' : 'text',
            url: rs.url,
            path: `./ruleset/${providerName}.${isYamlFile ? 'yaml' : 'list'}`,
            interval: rs.interval || 86400,
          }
          generatedRules.push(`RULE-SET,${providerName},${rs.group}`)
        } else {
          const entries = await loadRemoteRulesetEntries(rs, queryOpts, fetchImpl)
          for (const entry of entries) {
            const attached = attachGroupToRule(entry, rs.group)
            if (attached) generatedRules.push(attached)
          }
        }
      }
    }

    if (Array.isArray(profileConfig?.rawRules)) {
      for (const rawRule of profileConfig.rawRules) {
        generatedRules.push(rawRule)
      }
    }
  }

  const ghProxy = normalizeGithubProxy(queryOpts?.gh_proxy ?? queryOpts?.github_proxy ?? process.env.GITHUB_PROXY)
  if (ghProxy) {
    for (const provider of Object.values(ruleProviders)) {
      if (provider && typeof provider.url === 'string') {
        provider.url = applyGithubProxy(provider.url, ghProxy)
      }
    }
  }

  if (Object.keys(ruleProviders).length > 0) {
    baseDoc['rule-providers'] = ruleProviders
  }

  if (generatedRules.length > 0) {
    if (profileConfig?.overwriteOriginalRules !== false || !Array.isArray(baseDoc.rules)) {
      baseDoc.rules = generatedRules
    } else {
      baseDoc.rules = [...baseDoc.rules, ...generatedRules]
    }
  } else if (!Array.isArray(baseDoc.rules) || baseDoc.rules.length === 0) {
    const defaultGroup = baseDoc['proxy-groups'][0]?.name || 'DIRECT'
    baseDoc.rules = [`MATCH,${defaultGroup}`]
  }

  return {
    content: stringifyYaml(baseDoc),
    producedCount: producedProxies.length,
  }
}
