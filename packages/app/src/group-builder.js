import { compileRegex } from './node-pipeline.js'

export function resolveGroupMembers(groupDef, proxyNames, fallbackMember = 'DIRECT') {
  const members = []
  const seen = new Set()

  const addMember = (name) => {
    if (!name || seen.has(name)) return
    seen.add(name)
    members.push(name)
  }

  for (const ref of groupDef.proxies || []) {
    addMember(ref)
  }

  const filterRegexes = (groupDef.filters || [])
    .map(pattern => compileRegex(pattern))
    .filter(Boolean)

  if (filterRegexes.length > 0) {
    for (const proxyName of proxyNames) {
      if (filterRegexes.some(re => re.test(proxyName))) {
        addMember(proxyName)
      }
    }
  } else if ((groupDef.proxies || []).length === 0) {
    for (const proxyName of proxyNames) {
      addMember(proxyName)
    }
  }

  if (members.length === 0 && fallbackMember) {
    addMember(fallbackMember)
  }

  return members
}
