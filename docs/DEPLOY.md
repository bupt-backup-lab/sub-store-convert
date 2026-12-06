# sub-store-convert（`feat/subconverter-compat` 分支）部署与使用文档

`feat/subconverter-compat` 分支在原版 `@sub-store-convert/core`（基于 Sub-Store）的基础上，补齐了 `subconverter` 兼容层，面向 **Podman / Docker** 部署，可直接替代 C++ 版 `subconverter` 与 `sub-web`、`MyUrls` 配合使用。

---

## 一、分支特性与自动更新机制

1. **替代 `subconverter` 的核心能力**
   - 保留 Sub-Store 原生强项（当前核心同步自 Sub-Store `2.44.40`）：支持 VLESS Reality、Hysteria2、TUIC v5、AnyTLS、ShadowTLS、WireGuard、Tailscale、Naive 等现代协议。
   - 支持主流客户端完整配置组装：**Mihomo (Clash.Meta) / Clash / Stash / sing-box（1.14 规范） / Surge / Loon / QuantumultX / Shadowrocket / Surfboard / Egern**，以及纯节点导出（`v2ray` / `uri` / `json` / `list=true`）。
   - **sing-box 1.14 规范对齐**：内置默认模板采用新版类型化 `dns.servers`（`type: "https"` / `type: "udp"`）与 `route.default_domain_resolver`（不使用已废弃的 `outbound: "any"` 与 legacy `address:`）；自动将 `wireguard`/`tailscale` 拆入 `endpoints`，支持 `.srs` 远程 `rule_set`（自动生成 1.14 的顶层 `http_clients` 与 `route.default_http_client`）以及路由动作（`sniff`、`hijack-dns`、`reject`）。
   - **节点层全量复用 Sub-Store**：sing-box 的节点/outbound/endpoint 转换 100% 由 Sub-Store 的 `singbox_Producer` 完成（因 Sub-Store 本身只产出 `{ outbounds, endpoints }` 节点，不包含 `dns`/`inbounds`/`route`/策略组，所以由编排层补齐模板、策略组与路由规则）。
   - **双配置引擎**：同时兼容传统 `subconverter` **`.ini` 远程配置**（如 `ACL4SSR`、`split.ini`）以及更简洁的 **自定义 `.yaml` / `.json` 模板**。
   - 支持节点过滤（`include` / `exclude`，兼容 `` ` `` 分隔与 PCRE `(?i)` 标志）、`rename`、`emoji`、`append_type`、`sort`、`fdn`、重名去重、自动剥离 UTF-8 BOM，以及透传上游 `Subscription-Userinfo`、`Profile-Update-Interval`、`Content-Disposition` 响应头。
   - 内置 `/version`、`HEAD /sub`、`/health` 接口、远端配置/规则集 TTL 内存缓存，以及 `X-Sub-Parsed-Count` / `X-Sub-Filtered-Count` / `X-Sub-Produced-Count` 诊断响应头。
2. **自动化同步与镜像构建**
   - **自动拉取上游 Sub-Store**：[.github/workflows/update-vendor.yaml](../.github/workflows/update-vendor.yaml) 配置了每日 `04:00 UTC`（北京时间 `12:00`）定时检查 `sub-store-org/Sub-Store` 新 Release Tag，更新 submodule 与核心构建包后向 `feat/subconverter-compat` 发起 Pull Request（合并该 PR 即自动触发镜像重新构建）。
   - **重要前提**：GitHub Actions 的 `schedule` 定时任务**只会在仓库默认分支触发**，且 Fork 仓库默认可能禁用定时任务。请在 GitHub 仓库 `Settings → Branches` 将默认分支切换为 **`feat/subconverter-compat`**，并在 `Actions` 页面确认已启用 `Update Sub-Store Vendor` 工作流。
   - **自动构建容器镜像**：[.github/workflows/docker.yaml](../.github/workflows/docker.yaml) 在每次推送 `feat/subconverter-compat` 时跑完单元测试并推送多架构镜像（`linux/amd64`、`linux/arm64`）至：
     `ghcr.io/bupt-backup-lab/sub-store-convert:feat-subconverter-compat`

---

## 二、Podman / Docker 部署方式

### 1. 容器运行示例（配合宿主机 Nginx / Cloudflare Tunnel）

```yaml
services:
  sub-store-convert:
    image: ghcr.io/bupt-backup-lab/sub-store-convert:feat-subconverter-compat
    container_name: sub-store-convert
    restart: always
    environment:
      PORT: "3000"
      CONFIG_DIR: /app/configs
      # 可选：当请求未传 ?config= 且未开启 ?list=true 时默认使用的本地模板
      # DEFAULT_CONFIG: "local://mihomo-universal.yaml"
    ports:
      - "127.0.0.1:3000:3000"
    volumes:
      # 可选：挂载自定义 .ini / .yaml / .json 模板目录，挂载后内置模板仍可回退读取
      - ./configs:/app/configs:ro
    networks:
      - web-net
```

### 2. 本地模板使用说明（`local://`）

1. 在宿主机创建目录 `./configs`，把自定义的 `.yaml` / `.json` / `.ini`（以及 `.ini` 引用的 `base.yml`）放进去。
2. 通过 `- ./configs:/app/configs:ro` 挂载到容器 `/app/configs`（环境变量 `CONFIG_DIR=/app/configs`）。
3. 读取优先级与热更新：按 `CONFIG_DIR` 目录顺序查找（**不进内存 TTL 缓存，改完即生效，无需重启容器**），未命中时回退镜像内置模板目录（`/app/packages/app/configs`）。因此把同名文件（如 `mihomo-universal.yaml`）放到宿主机 `./configs/` 即可无痛覆盖内置模板，且升级容器镜像追更上游时不会丢失宿主机定制文件；现已内置 2 套即开即用通用模板：
   - `local://mihomo-universal.yaml`：**Mihomo 全平台通用模板**（TUN + Fake-IP + `.mrs` 规则集 + `sniffer` + Google Play 代理 + 国内/局域网直连，仅保留 `节点选择` 与 `自动选择` 两个无 Emoji 策略组，默认关闭并清理国旗 Emoji，并对所有 REALITY 节点开启 `support-x25519mlkem768: true`，同时自动剥离 IPv6 节点 `server` 中多余的方括号 `[...]`）。
   - `local://singbox-universal.json`：**sing-box 1.14 通用模板**（TUN + Fake-IP + `.srs` 规则集 + `http_clients` + Google Play 代理 + 国内/局域网直连，仅保留 `节点选择` 与 `自动选择` 两个无 Emoji 策略组，默认关闭并清理国旗 Emoji，`default_http_client` 设为 `proxy-http` 经由 `节点选择` 拉取 `.srs` 规则集以避免直连 GitHub / CDN 启动重置报错，无废弃 `block` outbound）。
4. 引用方式：
   - 在请求参数或 `sub-web` 「远程配置」框直接填 `config=local://mihomo-universal.yaml`（或 `local://singbox-universal.json`）。
   - 若 `.ini` 内需要引用本地基础模板，写 `clash_rule_base=local://base.yml` 即可。

### 3. 环境变量说明

| 变量名 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `PORT` | `3000` | HTTP 监听端口 |
| `CONFIG_DIR` | `/app/packages/app/configs` | 本地模板搜索目录，多个路径可用 `:` 分隔；未命中时回退镜像内置的 `packages/app/configs` |
| `DEFAULT_CONFIG` | 空 | 请求未传 `config` 参数且非 `list=true` 时的默认模板（例如 `local://mihomo-universal.yaml` 或 `https://...`） |
| `GITHUB_PROXY` | 空 | 可选默认 GitHub 代理前缀（例如 `https://gh.example.com/`），会被请求参数 `gh_proxy` 覆盖 |
| `ALLOW_ABSOLUTE_CONFIG_PATH` | `false` | 设为 `true` 时允许通过 `config=/abs/path/...` 读取绝对路径（默认仅限 `CONFIG_DIR` 内的 `local://` 安全路径） |

---

## 三、HTTP 接口与参数说明

### 1. 接口列表

- `GET /sub?...` / `HEAD /sub?...`：订阅转换主接口。
- `GET /version`：返回版本文本（如 `sub-store-convert v2.44.40`），供 `sub-web` 右上角显示。
- `GET /health`：健康检查（返回 JSON `{"status":"ok","version":"..."}`）。

### 2. 支持的 `target` 目标

| 客户端 | `target` 参数值（大小写不敏感） | 说明 |
| :--- | :--- | :--- |
| Mihomo / Clash.Meta | `mihomo`、`clashmeta`、`clash.meta`、`meta` | **推荐**，完整支持 Reality / Hysteria2 / TUIC / AnyTLS |
| Clash（旧版内核） | `clash` | 遵循传统 Clash 节点白名单 |
| Stash | `stash` | 支持规则集与完整 YAML |
| sing-box | `singbox`、`sing-box` | 输出完整 JSON（含 `endpoints`、`selector`/`urltest`、`route`） |
| Surge | `surge`（可带 `&ver=4` / `3`）、`surgemac` | 支持完整配置组装或 `list=true` |
| Loon | `loon` | 支持完整配置组装或 `list=true` |
| Quantumult X | `qx`、`quanx`、`quantumultx` | 支持完整配置组装或 `list=true` |
| Shadowrocket | `shadowrocket` | 输出节点列表 |
| Surfboard | `surfboard` | 支持完整配置组装或 `list=true` |
| Egern | `egern` | 支持 YAML 组装或 `list=true` |
| 通用节点导出 | `v2ray`、`v2`、`uri`、`json` | 输出纯节点列表或 JSON |
| 自动识别 | `auto` | 根据客户端请求头 `User-Agent` 自动匹配目标 |

> 已移除过时目标：`mellow`、`clashr`、`quan`、`ss`、`ssd`、`sssub`、`ssr`、`trojan`。

### 3. 常用查询参数

- `url`：原始订阅地址或节点分享链接，多条用 `|` 分隔。
- `config`：远程配置 URL（`.ini` / `.yaml` / `.json`）或本地挂载文件名（`local://split.yaml`）。
- `gh_proxy`：可选 GitHub 代理前缀（例如 `https://gh.example.com/`），自动为输出的 `rule-providers`、`rule_set` 与 `external_ui_download_url` 中的 GitHub 链接加上前缀；在 sing-box 模板中传入该参数时会自动将规则与面板下载切换为 `direct-http` / `direct` 直连加速。
- `include` / `exclude`：节点名正则过滤（多个规则用 `` ` `` 分隔，支持 `(?i)` 忽略大小写）。
- `rename`：重命名规则 `匹配正则@替换内容`（多个用 `` ` `` 分隔）。
- `emoji`：`true` / `false`，是否自动添加地区国旗 Emoji（内置通用模板默认设为 `false` 且会自动剥离上游节点名中的国旗 Emoji）。
- `append_type`：`true` / `false`，在节点名前附加 `[VLESS]` / `[Hysteria2]` 等协议标签。
- `sort`：`true` / `false`，按节点名称排序。
- `fdn`：`true` / `false`，过滤无效端口/空主机节点。
- `list`：`true` / `false`，只输出节点列表，不组装规则与策略组。
- `expand`：`true` / `false`，Clash/Mihomo 下 `false` 生成 `rule-providers`（推荐），`true` 展开全部规则行。
- `udp` / `tfo` / `scv` / `tls13`：`true` / `false`，覆盖节点传输属性（`scv` 映射为 `skip-cert-verify`）。
- `support-x25519mlkem768`：`true` / `false`，为所有含 `reality-opts` 的 REALITY 节点注入 `reality-opts.support-x25519mlkem768`（也可直接写在 YAML/JSON 模板 `options:` 或 `.ini` 的 `[custom]` 段中）。
- `filename`：设置下载文件名响应头 `Content-Disposition`。
- `interval`：覆盖 `Profile-Update-Interval` 响应头（小时）。
- `ua`：覆盖服务端拉取上游订阅时使用的 `User-Agent`（默认 `clash-verge/v2.0.0`）。
- `groups` / `ruleset`：支持 `subconverter` 风格的 URL-safe Base64 临时策略组与规则覆盖。

---

## 四、协议与订阅转换能力边界（能转什么 / 不能转什么）

### 1. 支持的输入源（可混合多条 `|` 合并）

支持在 `url=` 中传入远程 HTTP/HTTPS 订阅链接、多条订阅拼接（`urlA|urlB`）、或直接粘贴单节点 URI 混合文本：

- **通用订阅编码**：标准 Base64 / URL-safe Base64 / 无 `=` 填充 Base64、`ssd://`
- **单节点分享链接（URI）**：`ss://`、`ssr://`、`vmess://`、`vless://`、`trojan://`、`hysteria://`、`hysteria2://`（`hy2://`）、`tuic://`、`anytls://`、`wireguard://`（`wg://`）、`mieru://`、`socks://`（`socks5://`）、`http://` / `https://`
- **客户端配置文件作为输入（可互相转换）**：
  - **Clash / Mihomo YAML**（包含 `proxies:` 段）
  - **Surge 配置**（包含 `[Proxy]` 段，含 `snell`、`direct`、`external` 等）
  - **Loon 配置**（单行节点定义）
  - **Quantumult X 配置**（包含 `[server_local]` 段）

### 2. 协议互转与输出能力

- **订阅链接转换**：可以把机场下发的任意上述订阅格式（例如 Base64 V2Ray 订阅、Clash YAML 订阅、Surge 订阅等）互相转换成目标客户端订阅（如 Mihomo、sing-box 1.14、Surge、Loon、QX、Stash、Shadowrocket、Surfboard、Egern、V2Ray、URI、JSON），并透传 `Subscription-Userinfo` 流量与到期信息。
- **重要边界（并非所有协议都能 100% 无损互转）**：转换是否保留节点取决于**目标客户端内核支持范围**：
  - **支持最全的目标**：`mihomo`、`singbox`、`Loon`、`Shadowrocket`、`Egern`（覆盖 VLESS Reality、Hysteria2、TUIC v5、AnyTLS、WireGuard 等现代协议）。
  - **传统 `clash` 目标会主动过滤新协议**：选择 `clash`（旧版 Clash 内核）会丢弃 VLESS Reality / Vision `flow`、Hysteria / Hysteria2、TUIC、AnyTLS、Snell v4+ 与 SS-2022 节点；需要这些协议请务必选 `mihomo`。
  - **客户端特有差异会被跳过**：各目标生成器会自动跳过本客户端不支持的组合（例如 `sing-box` 不支持 `trusttunnel` / `masque` 或 ShadowTLS 与 Reality 串联；`Surge` / `Surfboard` / `QX` 各自不支持的协议或传输层会被跳过）。
- **目前不支持的输入格式**：
  - **sing-box 完整 JSON 配置（`{ "outbounds": [...] }`）暂不支持直接作为“源订阅输入”**反向转换成 Clash / Surge（Sub-Store 预处理器当前仅识别 URI / Base64 / Clash YAML / Surge / Loon / QX / SSD）。
  - 上游返回 HTML 验证页（Cloudflare 盾等）或非标准加密私有 JSON 时无法解析（此时 `X-Sub-Parsed-Count` 为 `0`）。

---

## 五、精简自定义 YAML / JSON 模板写法

除继续兼容现有 `.ini`（如 `ACL4SSR`、`split.ini`）外，推荐新规则直接写成更清晰的 YAML 或 JSON 模板。

### 1. Clash / Mihomo 精简 YAML 示例

```yaml
name: 我的精简分流模板
base:
  clash:
    mixed-port: 7890
    allow-lan: true
    mode: rule
    log-level: info
    external-controller: 127.0.0.1:9090
    # 也可以直接填外部 base.yml 地址：
    # clash: https://example.com/base.yml

options:
  emoji: false
  udp: true
  scv: true
  # 可选：为所有 REALITY 节点开启 Mihomo 的 X25519MLKEM768（注入到每个节点的 reality-opts 下）
  # support-x25519mlkem768: true
  exclude:
    - "(?i)官网|剩余流量|过期|重置"
  rename:
    - match: "(?i)Hong\\s?Kong"
      replace: "HK"

groups:
  - name: 节点选择
    type: select
    proxies:
      - 自动选择
      - DIRECT
    filter: ".*"
  - name: 自动选择
    type: url-test
    filter: ".*"
    url: http://www.gstatic.com/generate_204
    interval: 300
    tolerance: 50

rulesets:
  - group: DIRECT
    type: domain
    url: https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/private.yaml
    interval: 86400
  - group: DIRECT
    rule: GEOIP,LAN,no-resolve
  - group: 节点选择
    type: domain
    url: https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/google.yaml
  - group: DIRECT
    type: domain
    url: https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/cn.yaml
  - group: DIRECT
    type: ipcidr
    url: https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geoip/cn.yaml
  - group: 节点选择
    type: final
```

### 2. sing-box 精简 JSON 示例（支持 `.srs` 规则集与 `route` 动作）

```json
{
  "name": "sing-box 精简模板",
  "groups": [
    {
      "name": "PROXY",
      "type": "select",
      "proxies": ["AUTO", "DIRECT"],
      "filter": ".*"
    },
    {
      "name": "AUTO",
      "type": "url-test",
      "filter": ".*",
      "interval": 300,
      "tolerance": 50
    }
  ],
  "rulesets": [
    { "group": "DIRECT", "rule": "GEOIP,LAN,no-resolve" },
    { "group": "REJECT", "rule": "DOMAIN-SUFFIX,doubleclick.net" },
    { "group": "DIRECT", "type": "srs", "url": "https://raw.githubusercontent.com/SagerNet/sing-geosite/rule-set/geosite-cn.srs" },
    { "group": "DIRECT", "type": "srs", "url": "https://raw.githubusercontent.com/SagerNet/sing-geoip/rule-set/geoip-cn.srs" },
    { "group": "PROXY", "type": "final" }
  ]
}
```

---

## 六、常用验证与运维命令

```bash
# 1. 本地查看版本与健康状态
curl http://127.0.0.1:3000/version
curl http://127.0.0.1:3000/health

# 2. 使用镜像内置模板测试 Mihomo 转换，并查看诊断计数响应头
curl -i "http://127.0.0.1:3000/sub?target=mihomo&config=local://mihomo-universal.yaml&url=https%3A%2F%2Fexample.com%2Fsub"

# 3. 排查空节点（查看 X-Sub-Parsed-Count / X-Sub-Filtered-Count / X-Sub-Produced-Count）
curl -sI "http://127.0.0.1:3000/sub?target=mihomo&list=true&url=https%3A%2F%2Fexample.com%2Fsub"

# 4. 更新镜像
podman compose pull sub-store-convert && podman compose up -d sub-store-convert
```
