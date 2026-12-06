import { createRequire } from 'node:module'

let yamlLib = null
let json5Lib = null

try {
  const coreRequire = createRequire(new URL('../../core/package.json', import.meta.url))
  yamlLib = coreRequire('yaml')
  json5Lib = coreRequire('json5')
} catch {
  // Test environments without installed workspace node_modules fall back below.
}

function stripInlineComment(line) {
  let quote = null
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (quote) {
      if (ch === quote && line[i - 1] !== '\\') quote = null
      continue
    }
    if (ch === '\'' || ch === '"') {
      quote = ch
    } else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).trimEnd()
    }
  }
  return line
}

function parseScalar(raw) {
  const text = raw.trim()
  if (text === '' || text === 'null' || text === '~') return null
  if (text === 'true') return true
  if (text === 'false') return false
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text)
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith('\'') && text.endsWith('\''))) {
    if (text.startsWith('\'')) return text.slice(1, -1).replace(/''/g, '\'')
    try {
      return JSON.parse(text)
    } catch {
      return text.slice(1, -1)
    }
  }
  if (text.startsWith('[') && text.endsWith(']')) {
    const inner = text.slice(1, -1).trim()
    if (!inner) return []
    return splitFlow(inner).map(parseScalar)
  }
  if (text.startsWith('{') && text.endsWith('}')) {
    const inner = text.slice(1, -1).trim()
    if (!inner) return {}
    const obj = {}
    for (const part of splitFlow(inner)) {
      const idx = findKeyColon(part)
      if (idx !== -1) {
        const key = parseScalar(part.slice(0, idx))
        obj[String(key)] = parseScalar(part.slice(idx + 1))
      }
    }
    return obj
  }
  return text
}

function splitFlow(text) {
  const parts = []
  let current = ''
  let quote = null
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      current += ch
      if (ch === quote && text[i - 1] !== '\\') quote = null
      continue
    }
    if (ch === '\'' || ch === '"') {
      quote = ch
      current += ch
    } else if (ch === '[' || ch === '{') {
      depth++
      current += ch
    } else if (ch === ']' || ch === '}') {
      depth--
      current += ch
    } else if (ch === ',' && depth === 0) {
      parts.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  if (current.trim()) parts.push(current.trim())
  return parts
}

function findKeyColon(text) {
  let quote = null
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) {
      if (ch === quote && text[i - 1] !== '\\') quote = null
      continue
    }
    if (ch === '\'' || ch === '"') {
      quote = ch
    } else if (ch === ':' && (i + 1 === text.length || /\s/.test(text[i + 1]))) {
      return i
    }
  }
  return -1
}

function fallbackParseYaml(input) {
  const lines = String(input)
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map(raw => {
      const cleaned = stripInlineComment(raw)
      const indent = cleaned.search(/\S/)
      return { indent, text: cleaned.trim() }
    })
    .filter(item => item.indent !== -1 && item.text.length > 0 && item.text !== '---')

  if (lines.length === 0) return null

  let pos = 0

  function parseBlock(expectedIndent) {
    if (pos >= lines.length) return null
    if (lines[pos].text.startsWith('- ') || lines[pos].text === '-') {
      return parseSeq(lines[pos].indent)
    }
    return parseMap(lines[pos].indent)
  }

  function parseSeq(seqIndent) {
    const arr = []
    while (pos < lines.length && lines[pos].indent === seqIndent && (lines[pos].text.startsWith('- ') || lines[pos].text === '-')) {
      const rest = lines[pos].text.slice(1).trim()
      pos++
      if (!rest) {
        if (pos < lines.length && lines[pos].indent > seqIndent) {
          arr.push(parseBlock(lines[pos].indent))
        } else {
          arr.push(null)
        }
        continue
      }
      const colonIdx = findKeyColon(rest)
      if (colonIdx !== -1 && !rest.startsWith('{') && !rest.startsWith('[')) {
        const key = String(parseScalar(rest.slice(0, colonIdx)))
        const valRaw = rest.slice(colonIdx + 1).trim()
        const item = {}
        if (valRaw) {
          item[key] = parseScalar(valRaw)
        } else if (pos < lines.length && lines[pos].indent > seqIndent) {
          item[key] = parseBlock(lines[pos].indent)
        } else {
          item[key] = null
        }
        if (pos < lines.length && lines[pos].indent > seqIndent) {
          const extra = parseMap(lines[pos].indent)
          Object.assign(item, extra)
        }
        arr.push(item)
      } else {
        arr.push(parseScalar(rest))
      }
    }
    return arr
  }

  function parseMap(mapIndent) {
    const obj = {}
    while (pos < lines.length && lines[pos].indent === mapIndent && !lines[pos].text.startsWith('- ') && lines[pos].text !== '-') {
      const text = lines[pos].text
      const colonIdx = findKeyColon(text)
      if (colonIdx === -1) {
        pos++
        continue
      }
      const key = String(parseScalar(text.slice(0, colonIdx)))
      const valRaw = text.slice(colonIdx + 1).trim()
      pos++
      if (valRaw) {
        obj[key] = parseScalar(valRaw)
      } else if (pos < lines.length && lines[pos].indent > mapIndent) {
        obj[key] = parseBlock(lines[pos].indent)
      } else if (pos < lines.length && lines[pos].indent === mapIndent && (lines[pos].text.startsWith('- ') || lines[pos].text === '-')) {
        obj[key] = parseSeq(mapIndent)
      } else {
        obj[key] = null
      }
    }
    return obj
  }

  return parseBlock(lines[0].indent)
}

function fallbackStringifyScalar(value) {
  if (value === null || value === undefined) return 'null'
  if (typeof value === 'boolean' || typeof value === 'number') return String(value)
  const str = String(value)
  if (
    str === '' ||
    /^(true|false|null|~|-?\d+(\.\d+)?)$/i.test(str) ||
    /[:#\[\]{},&*!|>'"%@`]/.test(str) ||
    /^\s|\s$/.test(str)
  ) {
    return JSON.stringify(str)
  }
  return str
}

function fallbackStringifyYaml(value, indent = 0) {
  const pad = '  '.repeat(indent)
  if (Array.isArray(value)) {
    if (value.length === 0) return `${pad}[]`
    return value.map(item => {
      if (item !== null && typeof item === 'object') {
        const rendered = fallbackStringifyYaml(item, indent + 1)
        const lines = rendered.split('\n')
        const first = lines[0].slice((indent + 1) * 2)
        const rest = lines.slice(1).join('\n')
        return rest ? `${pad}- ${first}\n${rest}` : `${pad}- ${first}`
      }
      return `${pad}- ${fallbackStringifyScalar(item)}`
    }).join('\n')
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined)
    if (entries.length === 0) return `${pad}{}`
    return entries.map(([k, v]) => {
      const key = fallbackStringifyScalar(k)
      if (v !== null && typeof v === 'object') {
        if ((Array.isArray(v) && v.length === 0) || (!Array.isArray(v) && Object.keys(v).length === 0)) {
          return `${pad}${key}: ${Array.isArray(v) ? '[]' : '{}'}`
        }
        return `${pad}${key}:\n${fallbackStringifyYaml(v, indent + 1)}`
      }
      return `${pad}${key}: ${fallbackStringifyScalar(v)}`
    }).join('\n')
  }
  return `${pad}${fallbackStringifyScalar(value)}`
}

export function parseYaml(text) {
  if (yamlLib) {
    return yamlLib.parse(text)
  }
  return fallbackParseYaml(text)
}

export function stringifyYaml(value) {
  if (yamlLib) {
    return yamlLib.stringify(value, {
      lineWidth: 0,
      aliasDuplicateObjects: false,
    })
  }
  return `${fallbackStringifyYaml(value)}\n`
}

export function parseJson5(text) {
  if (json5Lib) {
    return json5Lib.parse(text)
  }
  return JSON.parse(text)
}
