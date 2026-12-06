import { loadTextResource } from '../fetcher.js'
import { resolveGroupMembers } from '../group-builder.js'
import { attachGroupToRule, formatInlineClashRule, loadRemoteRulesetEntries } from '../ruleset-engine.js'
import { parseYaml, stringifyYaml } from '../yaml.js'

function replaceIniSection(content, sectionName, bodyLines) {
  const escaped = sectionName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const sectionHeaderRe = new RegExp(`^\\[${escaped}\\]\\s*$`, 'im')
  const lines = String(content || '').replace(/\r\n/g, '\n').split('\n')
  const bodyText = bodyLines.join('\n')

  const startIdx = lines.findIndex(line => sectionHeaderRe.test(line.trim()))
  if (startIdx === -1) {
    const trimmed = content.trimEnd()
    return `${trimmed ? `${trimmed}\n\n` : ''}[${sectionName}]\n${bodyText}\n`
  }

  let endIdx = lines.length
  for (let i = startIdx + 1; i < lines.length; i++) {
    if (/^\[[^\]]+\]\s*$/.test(lines[i].trim())) {
      endIdx = i
      break
    }
  }

  const next = [
    ...lines.slice(0, startIdx + 1),
    ...(bodyLines.length > 0 ? bodyLines : []),
    ...lines.slice(endIdx),
  ]
  return `${next.join('\n').trimEnd()}\n`
}

function readIniSection(content, sectionName) {
  const escaped = sectionName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const sectionHeaderRe = new RegExp(`^\\[${escaped}\\]\\s*$`, 'im')
  const lines = String(content || '').replace(/\r\n/g, '\n').split('\n')
  const startIdx = lines.findIndex(line => sectionHeaderRe.test(line.trim()))
  if (startIdx === -1) return []
  const result = []
  for (let i = startIdx + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (/^\[[^\]]+\]$/.test(trimmed)) break
    if (trimmed) result.push(trimmed)
  }
  return result
}

function formatSurgeStyleGroup(groupDef, proxyNames) {
  const members = resolveGroupMembers(groupDef, proxyNames, 'DIRECT')
  if (groupDef.type === 'url-test' || groupDef.type === 'fallback' || groupDef.type === 'load-balance') {
    const parts = [
      `${groupDef.name} = ${groupDef.type}`,
      ...members,
      `url=${groupDef.url || 'http://www.gstatic.com/generate_204'}`,
      `interval=${groupDef.interval || 300}`,
    ]
    if (groupDef.type === 'url-test' && groupDef.tolerance !== undefined) {
      parts.push(`tolerance=${groupDef.tolerance}`)
    }
    return parts.join(', ')
  }
  return `${groupDef.name} = select, ${members.join(', ')}`
}

function formatQxGroup(groupDef, proxyNames) {
  const members = resolveGroupMembers(groupDef, proxyNames, 'direct')
    .map(m => (/^DIRECT$/i.test(m) ? 'direct' : /^REJECT$/i.test(m) ? 'reject' : m))
  if (groupDef.type === 'url-test') {
    return `url-latency-benchmark=${groupDef.name}, ${members.join(', ')}, check-interval=${groupDef.interval || 300}, tolerance=${groupDef.tolerance ?? 50}`
  }
  return `static=${groupDef.name}, ${members.join(', ')}`
}

function formatQxRule(ruleLine, group) {
  const target = /^DIRECT$/i.test(group) ? 'direct' : /^REJECT$/i.test(group) ? 'reject' : group
  const parts = ruleLine.split(',').map(p => p.trim()).filter(Boolean)
  if (parts.length < 2) return null
  let type = parts[0].toUpperCase()
  if (type === 'DOMAIN') type = 'HOST'
  if (type === 'DOMAIN-SUFFIX') type = 'HOST-SUFFIX'
  if (type === 'DOMAIN-KEYWORD') type = 'HOST-KEYWORD'
  if (type === 'IP-CIDR6') type = 'IP6-CIDR'
  if (type === 'MATCH' || type === 'FINAL') return `FINAL,${target}`
  return `${type},${parts[1]},${target}`
}

async function buildExpandedRulesForIni(profileConfig, targetKind, queryOpts, fetchImpl) {
  const rules = []
  if (profileConfig?.enableRuleGenerator === false) return rules

  for (const rs of profileConfig?.rulesets || []) {
    if (rs.kind === 'final') {
      if (targetKind === 'qx') {
        const target = /^DIRECT$/i.test(rs.group) ? 'direct' : /^REJECT$/i.test(rs.group) ? 'reject' : rs.group
        rules.push(`FINAL,${target}`)
      } else {
        rules.push(`FINAL,${rs.group}`)
      }
      continue
    }
    if (rs.kind === 'inline') {
      if (targetKind === 'qx') {
        const line = formatQxRule(rs.rule, rs.group)
        if (line) rules.push(line)
      } else {
        const line = formatInlineClashRule(rs.rule, rs.group)
        if (line) rules.push(line.replace(/^MATCH,/, 'FINAL,'))
      }
      continue
    }
    if (rs.kind === 'remote') {
      const entries = await loadRemoteRulesetEntries(rs, queryOpts, fetchImpl)
      for (const entry of entries) {
        const line = targetKind === 'qx' ? formatQxRule(entry, rs.group) : attachGroupToRule(entry, rs.group)
        if (line) rules.push(targetKind === 'qx' ? line : line.replace(/^MATCH,/, 'FINAL,'))
      }
    }
  }

  for (const raw of profileConfig?.rawRules || []) {
    rules.push(targetKind === 'qx' ? raw : raw.replace(/^MATCH,/, 'FINAL,'))
  }
  return rules
}

export async function assembleIniClientConfig({
  producer,
  proxies,
  targetInfo,
  profileConfig,
  queryOpts,
  produceOutput,
  fetchImpl = fetch,
}) {
  if (targetInfo.kind === 'egern') {
    const baseRef = profileConfig?.bases?.egern
    let baseDoc = {}
    if (baseRef) {
      baseDoc = typeof baseRef === 'object'
        ? structuredClone(baseRef)
        : (parseYaml(await loadTextResource(String(baseRef), { ua: queryOpts.ua }, fetchImpl)) || {})
    }
    const producedProxies = producer.produce(proxies, 'internal')
    const proxyNames = producedProxies.map(entry => Object.values(entry)[0]?.name).filter(Boolean)
    baseDoc.proxies = producedProxies
    if (profileConfig?.groups?.length > 0) {
      baseDoc.policy_groups = profileConfig.groups.map(g => ({
        [g.type === 'url-test' ? 'auto_test' : 'select']: {
          name: g.name,
          policies: resolveGroupMembers(g, proxyNames, 'DIRECT'),
        },
      }))
    }
    return stringifyYaml(baseDoc)
  }

  const proxyText = produceOutput(producer, proxies)
  const proxyLines = proxyText.split('\n').map(l => l.trim()).filter(Boolean)
  const proxyNames = proxies.map(p => p.name)

  const baseRef = profileConfig?.bases?.[targetInfo.target]
  let content = ''
  if (typeof baseRef === 'string' && baseRef.trim()) {
    content = await loadTextResource(baseRef, { ua: queryOpts.ua }, fetchImpl)
  } else {
    content = targetInfo.kind === 'qx'
      ? '[general]\n\n[server_local]\n\n[policy]\n\n[filter_local]\n'
      : '[General]\nloglevel = notify\n\n[Proxy]\nDIRECT = direct\n\n[Proxy Group]\n\n[Rule]\n'
  }

  const proxySection = targetInfo.kind === 'qx' ? 'server_local' : 'Proxy'
  const groupSection = targetInfo.kind === 'qx' ? 'policy' : 'Proxy Group'
  const ruleSection = targetInfo.kind === 'qx' ? 'filter_local' : 'Rule'

  const existingProxies = targetInfo.kind === 'qx'
    ? []
    : readIniSection(content, proxySection).filter(l => /^DIRECT\s*=/i.test(l) || /^REJECT\s*=/i.test(l))
  if (targetInfo.kind !== 'qx' && !existingProxies.some(l => /^DIRECT\s*=/i.test(l))) {
    existingProxies.unshift('DIRECT = direct')
  }
  content = replaceIniSection(content, proxySection, [...existingProxies, ...proxyLines])

  if (profileConfig?.groups?.length > 0) {
    const groupLines = profileConfig.groups.map(g => (
      targetInfo.kind === 'qx'
        ? formatQxGroup(g, proxyNames)
        : formatSurgeStyleGroup(g, proxyNames)
    ))
    content = replaceIniSection(content, groupSection, groupLines)
  }

  const generatedRules = await buildExpandedRulesForIni(profileConfig, targetInfo.kind, queryOpts, fetchImpl)
  if (generatedRules.length > 0) {
    const existingRules = profileConfig?.overwriteOriginalRules === false
      ? readIniSection(content, ruleSection)
      : []
    content = replaceIniSection(content, ruleSection, [...existingRules, ...generatedRules])
  }

  return content
}
