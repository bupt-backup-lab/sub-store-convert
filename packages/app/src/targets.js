export class HttpError extends Error {
  constructor(status, message, options) {
    super(message, options)
    this.name = 'HttpError'
    this.status = status
  }
}

const TARGET_MAP = {
  clash: { target: 'clash', coreTarget: 'clash', kind: 'clash' },
  mihomo: { target: 'mihomo', coreTarget: 'mihomo', kind: 'clash' },
  clashmeta: { target: 'mihomo', coreTarget: 'mihomo', kind: 'clash' },
  'clash.meta': { target: 'mihomo', coreTarget: 'mihomo', kind: 'clash' },
  meta: { target: 'mihomo', coreTarget: 'mihomo', kind: 'clash' },
  stash: { target: 'stash', coreTarget: 'stash', kind: 'clash' },
  surge: { target: 'surge', coreTarget: 'surge', kind: 'surge' },
  surgemac: { target: 'surgemac', coreTarget: 'SurgeMac', kind: 'surge' },
  loon: { target: 'loon', coreTarget: 'Loon', kind: 'loon' },
  qx: { target: 'qx', coreTarget: 'qx', kind: 'qx' },
  quanx: { target: 'qx', coreTarget: 'qx', kind: 'qx' },
  quantumultx: { target: 'qx', coreTarget: 'qx', kind: 'qx' },
  singbox: { target: 'singbox', coreTarget: 'singbox', kind: 'singbox' },
  'sing-box': { target: 'singbox', coreTarget: 'singbox', kind: 'singbox' },
  surfboard: { target: 'surfboard', coreTarget: 'surfboard', kind: 'surfboard' },
  shadowrocket: { target: 'shadowrocket', coreTarget: 'shadowrocket', kind: 'simple' },
  egern: { target: 'egern', coreTarget: 'egern', kind: 'egern' },
  v2ray: { target: 'v2ray', coreTarget: 'v2ray', kind: 'simple' },
  v2: { target: 'v2ray', coreTarget: 'v2ray', kind: 'simple' },
  uri: { target: 'uri', coreTarget: 'uri', kind: 'simple' },
  json: { target: 'json', coreTarget: 'json', kind: 'simple' },
}

const REMOVED_LEGACY_TARGETS = new Set(['mellow', 'clashr', 'quan', 'ss', 'ssd', 'sssub', 'ssr', 'trojan'])

const UA_RULES = [
  { match: /^(mihomo|clash\.meta|clash-verge|flclash|sparkle|nyanpasu)/i, target: 'mihomo' },
  { match: /^stash/i, target: 'stash' },
  { match: /^clash/i, target: 'clash' },
  { match: /^sing-?box|^sf[aim]/i, target: 'singbox' },
  { match: /^surge/i, target: 'surge', surgeVerFromUa: true },
  { match: /^loon/i, target: 'loon' },
  { match: /^quantumult(%20|\s)?x/i, target: 'qx' },
  { match: /^shadowrocket/i, target: 'shadowrocket' },
  { match: /^surfboard/i, target: 'surfboard' },
  { match: /^egern/i, target: 'egern' },
]

export function detectTargetFromUserAgent(userAgent = '') {
  const ua = String(userAgent).trim()
  if (!ua) return { target: 'mihomo', surgeVer: 4 }
  for (const rule of UA_RULES) {
    if (rule.match.test(ua)) {
      let surgeVer = 4
      if (rule.surgeVerFromUa) {
        const m = ua.match(/Surge\/(\d+)/i)
        if (m) {
          const build = Number(m[1])
          if (build > 0 && build < 900) surgeVer = 3
        }
      }
      return { target: rule.target, surgeVer }
    }
  }
  return { target: 'mihomo', surgeVer: 4 }
}

export function resolveTarget(rawTarget, rawVer, userAgent = '') {
  if (!rawTarget || typeof rawTarget !== 'string') {
    throw new HttpError(400, 'Missing target')
  }

  let normalized = rawTarget.trim().toLowerCase()
  let surgeVer = rawVer ? Number(rawVer) : 4
  if (!Number.isFinite(surgeVer) || surgeVer <= 0) surgeVer = 4

  if (normalized === 'auto') {
    const detected = detectTargetFromUserAgent(userAgent)
    normalized = detected.target
    if (!rawVer) surgeVer = detected.surgeVer
  }

  if (REMOVED_LEGACY_TARGETS.has(normalized)) {
    throw new HttpError(400, `Legacy target "${rawTarget}" is no longer supported`)
  }

  const entry = TARGET_MAP[normalized]
  if (!entry) {
    throw new HttpError(400, `Unsupported target: ${rawTarget}`)
  }

  return {
    ...entry,
    surgeVer,
  }
}
