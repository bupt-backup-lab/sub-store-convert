import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assembleClashConfig } from '../src/assemblers/clash.js'
import { assembleIniClientConfig } from '../src/assemblers/ini-clients.js'
import { assembleSingboxConfig } from '../src/assemblers/singbox.js'
import { decodeUrlSafeBase64, parseProfileConfigContent } from '../src/config-loader.js'
import { convertSubscription, parseSubQueryParams } from '../src/converter-service.js'
import { compileRegex, processProxies } from '../src/node-pipeline.js'
import { resolveTarget } from '../src/targets.js'
import { parseYaml } from '../src/yaml.js'

test('resolveTarget supports modern targets, aliases, UA auto-detection, and rejects removed legacy targets', () => {
  assert.equal(resolveTarget('mihomo').coreTarget, 'mihomo')
  assert.equal(resolveTarget('clash.meta').coreTarget, 'mihomo')
  assert.equal(resolveTarget('quanx').coreTarget, 'qx')
  assert.equal(resolveTarget('singbox').coreTarget, 'singbox')
  assert.equal(resolveTarget('surge', '4').surgeVer, 4)

  assert.equal(resolveTarget('auto', '', 'clash-verge/v2.0.0').target, 'mihomo')
  assert.equal(resolveTarget('auto', '', 'sing-box 1.11.0').target, 'singbox')
  assert.equal(resolveTarget('auto', '', 'Quantumult%20X/1.4.0').target, 'qx')
  assert.equal(resolveTarget('auto', '', 'Surge/800').surgeVer, 3)

  for (const legacy of ['mellow', 'clashr', 'quan', 'ssd', 'sssub']) {
    assert.throws(() => resolveTarget(legacy), /no longer supported/)
  }
})

test('compileRegex handles PCRE inline (?i) flags safely', () => {
  const re = compileRegex('(?i)hong\\s?kong|hk')
  assert.ok(re)
  assert.equal(re.test('HK 01'), true)
  assert.equal(re.test('Hong Kong 02'), true)
  assert.equal(re.test('Tokyo 01'), false)
  assert.equal(compileRegex('('), null)
})

test('processProxies handles include, exclude, rename, emoji, append_type, sort, dedupe, and parameter isolation', () => {
  const rawProxies = [
    { name: 'HK 01', type: 'vless', server: '1.1.1.1', port: 443 },
    { name: 'HK 01', type: 'vmess', server: '1.1.1.2', port: 443 },
    { name: '官网地址 example.com', type: 'ss', server: '1.1.1.3', port: 8388 },
    { name: 'Broken Node', type: 'ss', server: '', port: 0 },
    { name: '🇯🇵 Tokyo', type: 'hysteria2', server: '2.2.2.2', port: 443 },
  ]

  const processed = processProxies(rawProxies, {
    fdn: true,
    exclude: '官网',
    rename: '(?i)Tokyo@东京',
    emoji: true,
    append_type: true,
    sort: true,
  })

  assert.equal(processed.length, 3)
  assert.deepEqual(
    processed.map(p => p.name),
    ['[Hysteria2] 🇯🇵 东京', '[VLESS] 🇭🇰 HK 01', '[VMess] 🇭🇰 HK 01']
  )
  // Ensure query params do not leak into proxy objects
  assert.equal(processed[0].fdn, undefined)
  assert.equal(processed[0].exclude, undefined)
})

test('parseProfileConfigContent parses subconverter INI format', () => {
  const ini = `
[custom]
clash_rule_base=https://example.com/base.yml
custom_proxy_group=🚀 节点选择\`select\`[]♻️ 自动选择\`[]DIRECT\`.*
custom_proxy_group=♻️ 自动选择\`url-test\`.*\`http://www.gstatic.com/generate_204\`300,,50
ruleset=DIRECT,clash-domain:https://example.com/private.yaml,86400
ruleset=DIRECT,[]GEOIP,LAN,no-resolve
ruleset=🚀 节点选择,[]FINAL
enable_rule_generator=true
overwrite_original_rules=true
`
  const cfg = parseProfileConfigContent(ini, 'split.ini')
  assert.equal(cfg.format, 'ini')
  assert.equal(cfg.bases.clash, 'https://example.com/base.yml')
  assert.equal(cfg.groups.length, 2)
  assert.deepEqual(cfg.groups[0].proxies, ['♻️ 自动选择', 'DIRECT'])
  assert.deepEqual(cfg.groups[0].filters, ['.*'])
  assert.equal(cfg.groups[1].interval, 300)
  assert.equal(cfg.groups[1].tolerance, 50)
  assert.equal(cfg.rulesets.length, 3)
  assert.equal(cfg.rulesets[0].format, 'clash-domain')
  assert.equal(cfg.rulesets[1].kind, 'inline')
  assert.equal(cfg.rulesets[2].kind, 'final')
  assert.equal(cfg.overwriteOriginalRules, true)
})

test('parseProfileConfigContent parses concise YAML and JSON templates', () => {
  const yamlTpl = `
name: Concise YAML
base:
  clash:
    mixed-port: 7890
    mode: rule
options:
  emoji: true
  udp: true
groups:
  - name: Proxy
    type: select
    proxies: [DIRECT]
    filter: HK
rulesets:
  - group: DIRECT
    rule: GEOIP,LAN,no-resolve
  - group: Proxy
    type: final
`
  const yCfg = parseProfileConfigContent(yamlTpl, 'custom.yaml')
  assert.equal(yCfg.format, 'yaml')
  assert.equal(yCfg.bases.clash['mixed-port'], 7890)
  assert.equal(yCfg.groups[0].name, 'Proxy')
  assert.deepEqual(yCfg.groups[0].filters, ['HK'])
  assert.equal(yCfg.rulesets[1].kind, 'final')

  const jsonTpl = JSON.stringify({
    name: 'Concise JSON',
    groups: [{ name: 'Proxy', type: 'select', filter: '.*' }],
    rules: ['DOMAIN-SUFFIX,openai.com,Proxy', 'MATCH,Proxy'],
  })
  const jCfg = parseProfileConfigContent(jsonTpl, 'custom.json')
  assert.equal(jCfg.format, 'json')
  assert.equal(jCfg.groups[0].name, 'Proxy')
  assert.equal(jCfg.rawRules.length, 2)
})

test('assembleClashConfig supports rule-providers (expand=false) and expanded rules (expand=true)', async () => {
  const producer = {
    produce: (proxies) => proxies.map(p => ({ name: p.name, type: p.type, server: p.server, port: p.port })),
  }
  const proxies = [{ name: '🇭🇰 HK 1', type: 'vless', server: '1.2.3.4', port: 443 }]
  const profileConfig = parseProfileConfigContent(`
[custom]
custom_proxy_group=🚀 节点选择\`select\`[]DIRECT\`.*
ruleset=DIRECT,clash-domain:https://rules.example/cn.yaml,86400
ruleset=🚀 节点选择,[]FINAL
overwrite_original_rules=true
`, 'test.ini')

  const fetchImpl = async (url) => {
    if (url === 'https://rules.example/cn.yaml') {
      return new Response("payload:\n  - '+.baidu.com'\n  - 'qq.com'\n", { status: 200 })
    }
    throw new Error(`Unexpected fetch: ${url}`)
  }

  const providerRes = await assembleClashConfig({
    producer,
    proxies,
    targetInfo: { target: 'mihomo' },
    profileConfig,
    queryOpts: { expand: false },
    fetchImpl,
  })
  const providerDoc = parseYaml(providerRes.content)
  assert.equal(providerRes.producedCount, 1)
  assert.ok(providerDoc['rule-providers'])
  assert.ok(providerDoc.rules.some(r => r.startsWith('RULE-SET,')))
  assert.equal(providerDoc.rules.at(-1), 'MATCH,🚀 节点选择')

  const expandedRes = await assembleClashConfig({
    producer,
    proxies,
    targetInfo: { target: 'mihomo' },
    profileConfig,
    queryOpts: { expand: true },
    fetchImpl,
  })
  const expandedDoc = parseYaml(expandedRes.content)
  assert.equal(expandedDoc['rule-providers'], undefined)
  assert.ok(expandedDoc.rules.includes('DOMAIN-SUFFIX,baidu.com,DIRECT'))
  assert.ok(expandedDoc.rules.includes('DOMAIN,qq.com,DIRECT'))
  assert.equal(expandedDoc.rules.at(-1), 'MATCH,🚀 节点选择')
})

test('assembleSingboxConfig handles outbounds, wireguard endpoints, .srs rule_set, and sing-box 1.14 route/dns/http_clients', async () => {
  const producer = {
    produce: () => [
      { type: 'vless', tag: 'HK 1', server: '1.1.1.1', server_port: 443 },
      { type: 'wireguard', tag: 'WG 1', peers: [] },
    ],
  }
  const profileConfig = parseProfileConfigContent(JSON.stringify({
    groups: [
      { name: 'PROXY', type: 'select', proxies: ['DIRECT'], filter: '.*' },
    ],
    rulesets: [
      { group: 'REJECT', rule: 'DOMAIN-SUFFIX,ads.example' },
      { group: 'DIRECT', type: 'srs', url: 'https://rules.example/cn.srs' },
      { group: 'PROXY', type: 'final' },
    ],
  }), 'sb.json')

  const res = await assembleSingboxConfig({
    producer,
    proxies: [{ name: 'HK 1' }, { name: 'WG 1' }],
    profileConfig,
    queryOpts: {},
  })
  assert.equal(res.producedCount, 2)
  const doc = JSON.parse(res.content)
  assert.equal(doc.dns.servers[0].type, 'https')
  assert.equal(doc.route.default_domain_resolver, 'dns_direct')
  assert.equal(doc.route.default_http_client, 'default_http')
  assert.equal(doc.http_clients[0].tag, 'default_http')
  assert.equal(doc.endpoints.length, 1)
  assert.equal(doc.endpoints[0].tag, 'WG 1')
  assert.ok(doc.outbounds.some(o => o.type === 'selector' && o.tag === 'PROXY' && o.outbounds.includes('WG 1')))
  assert.ok(doc.route.rule_set.some(rs => rs.url === 'https://rules.example/cn.srs'))
  assert.ok(doc.route.rules.some(r => r.domain_suffix?.includes('ads.example') && r.action === 'reject'))
  assert.equal(doc.route.final, 'PROXY')
})

test('assembleIniClientConfig injects Surge sections', async () => {
  const producer = { type: 'SINGLE' }
  const profileConfig = parseProfileConfigContent(`
[custom]
custom_proxy_group=Proxy\`select\`[]DIRECT\`.*
ruleset=DIRECT,[]GEOIP,LAN,no-resolve
ruleset=Proxy,[]FINAL
overwrite_original_rules=true
`, 'surge.ini')

  const text = await assembleIniClientConfig({
    producer,
    proxies: [{ name: 'HK 1', type: 'ss', server: '1.1.1.1', port: 443 }],
    targetInfo: { target: 'surge', kind: 'surge' },
    profileConfig,
    queryOpts: {},
    produceOutput: () => 'HK 1 = ss, 1.1.1.1, 443',
  })
  assert.match(text, /\[Proxy\]\nDIRECT = direct\nHK 1 = ss, 1\.1\.1\.1, 443/)
  assert.match(text, /\[Proxy Group\]\nProxy = select, DIRECT, HK 1/)
  assert.match(text, /\[Rule\]\nGEOIP,LAN,DIRECT,no-resolve\nFINAL,Proxy/)
})

test('convertSubscription end-to-end preserves upstream headers, handles filename, and supports list=true', async () => {
  const mockCore = {
    preprocessors: [
      { test: () => true, parse: (raw) => raw },
    ],
    loadProducer: (target) => {
      if (target !== 'mihomo') return null
      return {
        type: 'ALL',
        produce: (proxies, mode) => mode === 'internal'
          ? proxies.map(p => ({ name: p.name, type: p.type, server: p.server, port: p.port }))
          : `proxies:\n${proxies.map(p => `  - ${JSON.stringify(p)}`).join('\n')}\n`,
      }
    },
    parseProxyLines: (lines) => lines.map(line => {
      const [name, server, port] = line.split(',')
      return { name, type: 'vless', server, port: Number(port) }
    }),
    produceOutput: (producer, list) => producer.produce(list),
  }

  const fetchImpl = async (url) => {
    if (url === 'https://sub.example/a') {
      return new Response('HK 01,1.1.1.1,443\nUS 01,2.2.2.2,443', {
        status: 200,
        headers: {
          'subscription-userinfo': 'upload=1; download=2; total=100; expire=999999',
          'profile-update-interval': '12',
        },
      })
    }
    throw new Error(`Unexpected fetch: ${url}`)
  }

  const res = await convertSubscription(
    {
      target: 'mihomo',
      url: 'https://sub.example/a',
      filename: '我的订阅',
      include: 'HK',
      list: 'true',
      emoji: 'true',
    },
    { core: mockCore, fetchImpl }
  )

  assert.equal(res.headers['Subscription-Userinfo'], 'upload=1; download=2; total=100; expire=999999')
  assert.equal(res.headers['Profile-Update-Interval'], '12')
  assert.equal(res.headers['X-Sub-Parsed-Count'], '2')
  assert.equal(res.headers['X-Sub-Filtered-Count'], '1')
  assert.equal(res.headers['X-Sub-Produced-Count'], '1')
  assert.match(res.headers['Content-Disposition'], /filename\*=UTF-8''%E6%88%91%E7%9A%84%E8%AE%A2%E9%98%85/)
  assert.match(res.content, /🇭🇰 HK 01/)
  assert.doesNotMatch(res.content, /US 01/)
  assert.equal(parseSubQueryParams({ filename: '123', udp: 'true' }).filename, '123')
  assert.equal(decodeUrlSafeBase64('aGVsbG8'), 'hello')
})

test('processProxies injects support-x25519mlkem768 only onto REALITY nodes when enabled', () => {
  const tpl = parseProfileConfigContent(`
options:
  support-x25519mlkem768: true
`, 'mlkem.yaml')

  const result = processProxies(
    [
      { name: 'R1', type: 'vless', server: '1.1.1.1', port: 443, 'reality-opts': { 'public-key': 'abc' } },
      { name: 'S1', type: 'ss', server: '2.2.2.2', port: 8388 },
    ],
    {},
    tpl
  )

  assert.equal(result[0]['reality-opts']['support-x25519mlkem768'], true)
  assert.equal(result[0]['reality-opts']['public-key'], 'abc')
  assert.equal(result[1]['reality-opts'], undefined)
})

test('built-in local://mihomo-universal.yaml and local://singbox-universal.json assemble clean configs', async () => {
  const mockCore = {
    preprocessors: [{ test: () => true, parse: raw => raw }],
    loadProducer: target => {
      if (target === 'mihomo') {
        return {
          type: 'ALL',
          produce: (proxies, mode) => mode === 'internal'
            ? proxies.map(p => ({
                name: p.name,
                type: p.type,
                server: p.server,
                port: p.port,
                _h2: false,
                ...(p['reality-opts'] ? { 'reality-opts': { ...p['reality-opts'], _spider: '/x' } } : {}),
              }))
            : '',
        }
      }
      if (target === 'singbox') {
        return {
          type: 'ALL',
          produce: (proxies, mode) => mode === 'internal'
            ? proxies.map(p => ({ tag: p.name, type: p.type, server: p.server, server_port: p.port }))
            : '',
        }
      }
      return null
    },
    parseProxyLines: lines => lines.map(line => {
      const [name, server, port] = line.split(',')
      return {
        name,
        type: 'vless',
        server,
        port: Number(port),
        'reality-opts': { 'public-key': 'abc', 'short-id': '6b' },
      }
    }),
    produceOutput: () => '',
  }

  const mihomoRes = await convertSubscription(
    { target: 'mihomo', config: 'local://mihomo-universal.yaml', url: '🇭🇰 HK 1,1.1.1.1,443|🇺🇸 V6,[2001:db8::1],15151' },
    { core: mockCore }
  )
  const mihomoDoc = parseYaml(mihomoRes.content)
  assert.equal(mihomoDoc['mixed-port'], 7890)
  assert.equal(mihomoDoc.tun.stack, 'mixed')
  assert.equal(mihomoDoc.dns['enhanced-mode'], 'fake-ip')
  assert.ok(mihomoDoc['rule-providers'].google.url.startsWith('https://raw.githubusercontent.com/'))
  assert.equal(mihomoDoc['proxy-groups'].length, 2)
  assert.equal(mihomoDoc['proxy-groups'][0].name, '节点选择')
  assert.equal(mihomoDoc['proxy-groups'][1].name, '自动选择')
  assert.ok(mihomoDoc.rules.includes('RULE-SET,google,节点选择'))
  assert.ok(mihomoDoc.rules.includes('RULE-SET,cn_domain,DIRECT'))
  assert.ok(mihomoDoc.rules.includes('MATCH,节点选择'))
  assert.equal(mihomoDoc.proxies[0].name, 'HK 1')
  assert.equal(mihomoDoc.proxies[1].name, 'V6')
  assert.equal(mihomoDoc.proxies[1].server, '2001:db8::1')
  assert.equal(mihomoDoc.proxies[0]['reality-opts']['support-x25519mlkem768'], true)
  assert.equal(mihomoDoc.proxies[0]._h2, undefined)
  assert.equal(mihomoDoc.proxies[0]['reality-opts']._spider, undefined)

  const sbRes = await convertSubscription(
    { target: 'singbox', config: 'local://singbox-universal.json', url: '🇭🇰 HK 1,1.1.1.1,443|🇺🇸 V6,[2001:db8::1],15151' },
    { core: mockCore }
  )
  const sbDoc = JSON.parse(sbRes.content)
  assert.equal(sbDoc.route.default_http_client, 'proxy-http')
  assert.equal(sbDoc.route.final, '节点选择')
  assert.ok(sbDoc.http_clients.some(c => c.tag === 'proxy-http' && c.detour === '节点选择'))
  assert.ok(sbDoc.route.rule_set.some(rs => rs.tag === 'google-play' && rs.url.startsWith('https://raw.githubusercontent.com/')))
  assert.ok(sbDoc.outbounds.some(o => o.type === 'selector' && o.tag === '节点选择' && o.outbounds.includes('HK 1') && !o.outbounds.includes('🇭🇰 HK 1')))
  assert.ok(sbDoc.outbounds.some(o => o.type === 'urltest' && o.tag === '自动选择'))
  assert.ok(sbDoc.outbounds.some(o => o.tag === 'V6' && o.server === '2001:db8::1'))
  assert.equal(sbDoc.outbounds.some(o => o.type === 'block'), false)

  const mihomoProxyRes = await convertSubscription(
    { target: 'mihomo', config: 'local://mihomo-universal.yaml', gh_proxy: 'https://gh.example.com/token', url: 'HK 1,1.1.1.1,443' },
    { core: mockCore }
  )
  const mihomoProxyDoc = parseYaml(mihomoProxyRes.content)
  assert.ok(mihomoProxyDoc['rule-providers'].google.url.startsWith('https://gh.example.com/token/https://raw.githubusercontent.com/'))

  const sbProxyRes = await convertSubscription(
    { target: 'singbox', config: 'local://singbox-universal.json', gh_proxy: 'https://gh.example.com/token/', url: 'HK 1,1.1.1.1,443' },
    { core: mockCore }
  )
  const sbProxyDoc = JSON.parse(sbProxyRes.content)
  assert.equal(sbProxyDoc.route.default_http_client, 'direct-http')
  assert.equal(sbProxyDoc.experimental.clash_api.external_ui_download_detour, 'direct')
  assert.ok(sbProxyDoc.experimental.clash_api.external_ui_download_url.startsWith('https://gh.example.com/token/https://github.com/'))
  assert.ok(sbProxyDoc.route.rule_set.every(rs => rs.url.startsWith('https://gh.example.com/token/https://raw.githubusercontent.com/')))
})
