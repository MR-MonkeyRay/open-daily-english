# CDN 接入与缓存配置指南（Cloudflare / EdgeOne）

本文档说明如何将 Open Daily English（前置 Nginx 网关 `:10620` + Go `api-server` `:10621`）接入 CDN，重点覆盖 **Cloudflare** 与 **腾讯云 EdgeOne** 的源站准备、真实客户端 IP 识别、缓存规则、发版清除与上线验收。

## 目录

- [1. 架构原理与缓存策略](#1-架构原理与缓存策略)
- [2. 源站准备](#2-源站准备)
- [3. Cloudflare 配置](#3-cloudflare-配置)
- [4. 腾讯云 EdgeOne 配置](#4-腾讯云-edgeone-配置)
- [5. 发版与语料更新后的缓存清除](#5-发版与语料更新后的缓存清除)
- [6. 上线验证命令](#6-上线验证命令)
- [7. SEO 配置与搜索引擎收录](#7-seo-配置与搜索引擎收录)
- [8. 已知影响与注意事项](#8-已知影响与注意事项)

## 1. 架构原理与缓存策略

### 1.1 真实客户端 IP 链路与安全边界

请求从 CDN 到 Go 的链路如下（“密钥头”即 `X-ODE-Origin-Auth`）：

```mermaid
flowchart LR
  C["客户端"] --> CDN["Cloudflare / EdgeOne<br/>(覆盖密钥头与厂商 IP 头)"]
  CDN -->|"HTTPS 回源 → 前置反代<br/>X-ODE-Origin-Auth + 厂商 IP 头"| N["Nginx :10620"]
  N -->|"匹配厂商映射并校验外形<br/>否则回退 $remote_addr"| K["$ode_client_ip"]
  K --> L["限流 / 日志 (peer=$remote_addr)"]
  K -->|"单值 X-Forwarded-For<br/>置空 X-ODE-Origin-Auth"| G["Go :10621 (回环)"]
```

**回源密钥只决定是否信任 IP 头，不控制访问。** 缺失或不匹配时，Nginx 使用 TCP 对端地址 `$remote_addr`，不会返回 `403`。

- **Nginx**：按 `/etc/nginx/cdn/*.map` 匹配密钥（不区分大小写）。`cloudflare` 只读 `CF-Connecting-IP`，`edgeone` 只读 `EO-Connecting-IP`。值不符合 `^[0-9A-Fa-f:.]{2,45}$` 时回退到对端地址。
- **Go**：Nginx 移除密钥头并覆写单值 `X-Forwarded-For`。Go 只信任 `security.trusted_proxy_cidrs` 中的对端（示例 `["127.0.0.1/32"]`，默认空），忽略 `X-Real-IP`。IP 解析失败时使用直连对端地址。
- **入口**：使用有效证书，在宿主机将 HTTPS `:443` 反代至 `127.0.0.1:10620`。只允许可信来源，透传密钥和厂商 IP 头。日志 `peer=` 记录直接连接网关的一端：本机反代或直连的 CDN 节点。
- **端口**：Compose 使用宿主机网络。防火墙须单独限制 `:10620`，`:10621` 只监听回环，防止绕过限流、CSP 和 `/metrics` 屏蔽。

Nginx 按 `$ode_client_ip` 限流，两档均为 `nodelay`；Go 限流默认关闭。

| 路由 | 网关限额 |
| :--- | :--- |
| 精确路径 `/api/v1/dictionary` | `5r/s`，`burst=10` |
| 其余 `/api/*`、探针、`/`、`/daily/*`、`/word/*`、`/robots.txt`、`/sitemap.xml`、`/sitemaps/*` | 共用 `25r/s`，`burst=50` |
| 预生成页面外壳、`/openapi.yaml` | 不限流 |

超限返回 `429`（`no-store`、`Retry-After: 1`）。`@rate_limited` 的 `Access-Control-Allow-Origin` 须与 `security.cors_allow_origin` 一致。

### 1.2 全路由缓存策略总表

- **时长**：浏览器取 `max-age`，CDN 优先取 `s-maxage`。两者相等时省略后者。`R` 表示距服务端下一零点的秒数（至少 1 秒）。TTL 是上限，不保证命中。
- **限制**：`max-age=0` 和 `no-cache` 要求再次使用前校验；`private` 禁止共享缓存。
- **错误页**：SSR 路由 `/`、`/daily/*`、`/word/*` 遇 `500/502/503/504` 回退 `/index.html`。无效或未来日期、查无此词的 `404` 和无存档的 `200` 可缓存，正文含 `noindex`。缺失的静态资源返回 `404`，不带 `Cache-Control`。

#### 页面、静态资源与 SEO

| 路由 / 资源 | 源站 `Cache-Control` | 说明 |
| :--- | :--- | :--- |
| `/assets/*` | `200`：`public, max-age=2592000, immutable` | 内容哈希资源 |
| `/favicon.svg` | `200`：`public, max-age=86400` | — |
| `/openapi.yaml` | `200`：`public, max-age=300, s-maxage=600` | CDN 10 分钟，浏览器 5 分钟 |
| `/` | `200`：`public, max-age=0, s-maxage=min(600,R)` | 旧 `/?view=` / `?word=` / `?date=` 返回 `301`（`public, max-age=600`） |
| `/daily/{date}`：往期 `200` / 畸形 `404` | `public, max-age=0, s-maxage=600` | — |
| `/daily/{date}`：当日 `200` / 未来 `404` | `public, max-age=0, s-maxage=min(600,R)` | CDN 不跨零点 |
| `/daily/{date}`：无存档 `200` | `public, max-age=0, s-maxage=60` | — |
| `/word/{word}`（`200` / `404`） | `public, max-age=0, s-maxage=600` | — |
| `/explore`、`/quiz`、`/stats`、`/docs` | `public, max-age=0, s-maxage=600` | 预生成页面外壳 |
| 规范化跳转（`301`） | Go：`public, max-age=600`；Nginx：无 `Cache-Control` | Go 处理 `/?view=` / `?word=` / `?date=`、`/daily/{date}/`、`/word/{word}`；Nginx 处理 `/daily[/]`、`/word[/]`、`/(explore\|quiz\|stats\|docs)(/\|/index.html)` |
| `/index.html` 与未知路径（`404`） | `no-cache` | 未知路径返回真实 HTTP `404` |
| `/robots.txt`、`/sitemap.xml`、`/sitemaps/*` | `public, max-age=3600`（索引降级 `max-age=60`） | 未配置 `seo.base_url` 时站点地图 `404 no-store` |

#### API

| 路由 / 资源 | 源站 `Cache-Control` | 说明 |
| :--- | :--- | :--- |
| `/api/v1/daily.<ext>`（当日） | `public, max-age=min(60,R), s-maxage=min(600,R)` | 含 `meta` 的格式发弱 `ETag`（排除 `next_rollover_in_sec`） |
| `/api/v1/daily.<ext>?date=...`：固化往期 | `public, max-age=86400, immutable` | — |
| `/api/v1/daily.<ext>?date=...`：回退/合成日 | `public, max-age=60` | — |
| `/api/v1/daily/history.<ext>`、`/api/v1/daily/calendar.<ext>` | `public, max-age=min(60,R), s-maxage=min(600,R)` | — |
| `/api/v1/dictionary/{word}.<ext>`（旧别名 `/api/v1/words/{word}.<ext>`） | `200`：`public, max-age=3600, s-maxage=86400` | 不支持 `.csv`/`.js`/`.javascript`（`400 no-store`）；`/api/v1/words/random` 是随机接口，不是查词 `"random"` |
| `/api/v1/dictionary?q=...` | `200`：`public, max-age=300` | CDN 绕过；仅支持 JSON 但仍按 `Accept` 协商（`Accept: image/svg+xml` 返回 `406 no-store`）；`/api/v1/dictionary.json` 为无路由 `404 text/plain`（无 `Cache-Control`） |
| `/api/v1/meta.<ext>` | `public, max-age=60` | 仅支持 `json`/`yaml` |
| `/api/v1/words/random.<ext>?seed=...`、`/api/v1/quotes/random.<ext>?seed=...` | `public, max-age=86400` | 仅去空白后 `seed` 非空时可缓存 |
| `/api/v1/stats.<ext>` | `private, max-age=60` | 禁止共享缓存 |

#### 例外与绕过

- 无后缀 API 默认绕过：CDN 默认不按 `Vary: Accept` 拆分缓存；`?format=` 优先于 `Accept`。13 个显式后缀见 [2.3](#23-cloudflare--edgeone-共同规则)，端点集合见 [`docs/api.md`](api.md)。前端共享缓存接口统一请求 `.json`（`stats.json` 为 `private`）；搜索 `/api/v1/dictionary`、`/api/v1/quiz` 和 `seed` 去空白后为空的随机接口不加后缀。
- 以下响应为 `no-store`，CDN 与浏览器均不得缓存，禁止覆盖：`/api/v1/quiz`（含 `.json`）、无 `seed` 随机接口、探针、Go `:10621` `/metrics`、Problem Details 错误、网关 `429`、`503` 降级文本、未启用/缺失站点地图 `404`。

> 经 Nginx 启用 `gzip` 后，实际响应的 `Vary` 可能附加 `Accept-Encoding`，源站强 `ETag` 也可能被转为弱 `ETag`。

## 2. 源站准备

以下命令均在 **`deployments/` 目录**（与 `docker-compose.yml` 同级）执行。

### 2.1 配置步骤

1. **确认只读目录挂载**：`docker-compose.yml` 中 `web-gateway` 须含 `./nginx/cdn:/etc/nginx/cdn:ro`。
2. **生成独立密钥**：在私密终端执行（不录屏、不记日志）；勿把密钥写进命令行参数或打印密钥文件。

   ```bash
   openssl rand -hex 32   # Cloudflare
   openssl rand -hex 32   # EdgeOne（若启用）
   ```

3. **初始化 `nginx/cdn/origin-auth.map`**：首次创建即为 `0600`，已存在则跳过。

   ```bash
   if [ ! -e nginx/cdn/origin-auth.map ]; then
     install -m 600 nginx/cdn/origin-auth.map.example nginx/cdn/origin-auth.map
   fi
   # 用编辑器取消注释对应厂商行并填入密钥，然后确认属主与权限：
   sudo chown 1000:1000 nginx/cdn/origin-auth.map
   sudo chmod 600 nginx/cdn/origin-auth.map
   ```

   `*.map` 已被 `.gitignore` 与 `.dockerignore` 忽略；不存在 `*.map` 时网关不信任任何厂商头。勿在 `nginx/cdn/` 保留备份或临时文件：`*.map` 会被 Nginx 加载，非 `.map` 临时文件可能被提交或进入镜像构建上下文。
4. **更新 `configs/api.yaml`**：

   ```yaml
   server:
     host: "127.0.0.1"
     port: 10621
   security:
     trusted_proxy_cidrs: ["127.0.0.1/32"]   # 禁止 /0、主机位与 IPv4-mapped IPv6
   seo:
     base_url: "https://你的公开域名"
     # og_image_url: "https://你的公开域名/og-image.png"
     shell_url: "http://127.0.0.1:10620/index.html"
   ```

   保持 `:10621` 仅监听回环。
5. **按既有版本应用配置**：把 `<当前版本>` 换为当前镜像标签，保留单引号，避免重定向解析并防止切到 `latest`。

   ```bash
   ODE_VERSION='<当前版本>' docker compose up -d --force-recreate api-server web-gateway
   ```

### 2.2 重载、轮换与防护

- **仅改 `origin-auth.map`**：无需重建容器，先检查语法再重载；勿在公用终端或日志中用 `nginx -T` 打印配置。

  ```bash
  docker compose exec web-gateway nginx -t && docker compose exec web-gateway nginx -s reload
  ```

- **轮换密钥**：写入“旧密钥 + 新密钥”（保持 `1000:1000` / `0600`）→ 校验并重载 → CDN 切换为新密钥 → 确认无旧密钥流量后删除旧行，再次校验并重载。
- **密钥泄露风险**：泄露后，攻击者直连源站即可伪造对应厂商的来源 IP，绕过限流并污染日志。

### 2.3 Cloudflare / EdgeOne 共同规则

以下规则均**仅匹配本站公开域名/主机名**，避免影响同账号其他站点。

- **回源与端口**：按 1.1 前置反代并限制 `:10620`；禁止明文回源或 TLS `Flexible`，启用源站证书校验（Cloudflare 选 **Full (Strict)**）。
- **请求头**：仅将 `X-ODE-Origin-Auth` 设为厂商专用密钥（覆盖而非追加）。不要静态设置 `CF-Connecting-IP` 或 `EO-Connecting-IP`；按第 6 节第 5 步验证边缘传入的是单个真实客户端 IP。
- **缓存范围**：默认绕过 `/api/*`，再放行第 3 节规则 2 的页面、静态路径和显式后缀 API。排除 `/api/v1/quiz*` 与 `/api/v1/stats*`。
- **允许的后缀**：`json`、`txt`、`text`、`plain`、`csv`、`xml`、`yaml`、`yml`、`md`、`markdown`、`svg`、`js`、`javascript`。
- **缓存键与 TTL**：保留全部查询参数。节点遵循源站，缺少缓存头时绕过缓存；浏览器 TTL 选“遵循源站”，不要强制覆盖。
- **CSP**：HTML 下发 `script-src 'self'`；禁止注入内联或外站脚本。

## 3. Cloudflare 配置

1. **DNS**：为本站域名开启代理（Proxied）。
2. **源站与 TLS**：按 1.1/2.3 节前置 `443` 回源，SSL/TLS 选 **Full (Strict)**。
3. **覆盖请求头（Transform Rules）**：按 2.3 覆盖；操作为 **Rules → Transform Rules → Modify Request Header → Set static**，填 `<Cloudflare 专用密钥>`。
4. **缓存规则（Cache Rules）**：
   - **规则 1（兜底绕过）**：`http.host eq "你的公开域名" and starts_with(http.request.uri.path, "/api/")` → **Bypass cache**。
   - **规则 2（白名单覆盖，置于规则 1 后生效）**：

     ```text
     http.host eq "你的公开域名" and (
       (
         starts_with(http.request.uri.path, "/api/v1/")
         and not starts_with(http.request.uri.path, "/api/v1/quiz")
         and not starts_with(http.request.uri.path, "/api/v1/stats")
         and http.request.uri.path.extension in {"json" "txt" "text" "plain" "csv" "xml" "yaml" "yml" "md" "markdown" "svg" "js" "javascript"}
       )
       or starts_with(http.request.uri.path, "/assets/")
       or http.request.uri.path eq "/"
       or starts_with(http.request.uri.path, "/daily/")
       or starts_with(http.request.uri.path, "/word/")
       or http.request.uri.path in {"/explore" "/quiz" "/stats" "/docs" "/favicon.svg" "/openapi.yaml" "/robots.txt" "/sitemap.xml"}
       or starts_with(http.request.uri.path, "/sitemaps/")
     )
     ```

     设为 `Eligible for cache`、Edge TTL 选 `Use cache-control header if present, bypass cache if not`、Browser TTL 选 `Respect origin`、Cache Key **保留全部查询字符串**。
5. **关闭脚本自动注入**：关闭 Rocket Loader、Email Address Obfuscation、Web Analytics 自动注入。
6. **清除缓存**：控制台 **Caching → Configuration → Purge Cache**，或使用仓库与构建上下文之外的 `0600` 配置文件调用 API。勿用 `-f` 隐藏错误；核对 HTTP 状态码与返回 JSON 的 `"success": true`。`purge_everything` 会清空**整个 zone**，不只本站：

   ```bash
   CF_CONF="$HOME/.config/open-daily-english/cf-purge.conf" # chmod 600，内容：header = "Authorization: Bearer <令牌>"
   CF_ZONE_ID="<Zone ID>"
   DOMAIN="ode.example.com"

   curl -sS -K "$CF_CONF" \
     -X POST "https://api.cloudflare.com/client/v4/zones/${CF_ZONE_ID}/purge_cache" \
     -H "Content-Type: application/json" -w "\nHTTP %{http_code}\n" \
     --data "{\"files\":[\"https://${DOMAIN}/\",\"https://${DOMAIN}/explore\",\"https://${DOMAIN}/quiz\",\"https://${DOMAIN}/stats\",\"https://${DOMAIN}/docs\",\"https://${DOMAIN}/openapi.yaml\"]}"
   # 全量清除（作用于整个 zone）：将 --data 换为 '{"purge_everything":true}'
   ```

## 4. 腾讯云 EdgeOne 配置

1. **源站**：协议选 **HTTPS**、端口 `443`（反代 → `127.0.0.1:10620`），开启源站证书校验。
2. **覆盖请求头**：按 2.3 在规则引擎选 **修改回源 HTTP 请求头 → 设置（Set）**，填 `<EdgeOne 专用密钥>`。
3. **缓存策略**：按 2.3 设置白名单和缓存键。节点 TTL 选“遵循源站”，关闭无缓存头时的默认缓存策略；浏览器 TTL 选“遵循源站”。
4. **清除缓存**：控制台 **站点加速 → 缓存刷新**，按 URL（不含查询参数变体）或目录（如 `/daily/`、`/word/`、`/api/v1/`、`/sitemaps/`）清除。

## 5. 发版与语料更新后的缓存清除

### 5.1 何时清什么

- **发布新 Web 镜像后**：先确认新 `web-gateway` 健康，并确认源站 SSR 页面已引用新 `/assets/` 哈希（`api-server` 会短暂缓存 HTML 外壳 30 秒，拉取失败时可能继续沿用旧外壳）。随后清除：
  - `/`、`/daily/*`、`/word/*`
  - `/explore`、`/quiz`、`/stats`、`/docs`、`/openapi.yaml`
  - 图标变更另清 `/favicon.svg`
  - 无需为此重启 `api-server`。
- **ETL 更新语料后**：确认源站 `X-Dataset-Version` 已切换，再按影响范围清除：目录 `/api/v1/`、`/word/`、`/daily/`、`/sitemaps/`，单页 `/`、`/sitemap.xml`，或按完整 URL（含查询参数）。

### 5.2 清除范围与浏览器局限

- 第 3 节的 Cloudflare 示例只清除列出的 URL，不包含其他路径或查询参数变体。批量清除时用 Cloudflare 的 **Purge by prefix**（如 `ode.example.com/daily/`）或 EdgeOne 的目录刷新；不支持时逐条清除完整 URL。Cloudflare `purge_everything` 影响整个 zone。
- 固化往期 `daily?date=...`、精确查词（`dictionary` 与旧别名 `words`）、带 `seed` 的 `words/random`、`quotes/random` 在 CDN 最长缓存 24 小时。清除只影响 CDN，浏览器仍可能沿用至 `max-age`：`/openapi.yaml` 5 分钟；精确查词 1 小时；`/favicon.svg`、固化往期和带 `seed` 随机接口 24 小时。

## 6. 上线验证命令

在 **`deployments/` 目录**执行；请求不要携带 `X-ODE-Origin-Auth` 密钥。统一用 `GET` 查看状态行、路径与响应头，避免 `curl -I`、`-f` 隐藏错误或 `head` 截断：

```bash
DOMAIN="ode.example.com"
check_get() {
  local path="$1"; shift
  printf '\n=== GET %s %s ===\n' "$path" "$*"
  curl -sS -D - -o /dev/null "$@" "https://${DOMAIN}${path}"
}

# 1. 无后缀协商对照与显式后缀优先级（不同 Accept 不应串缓存；.json 应优先于 Accept）
check_get "/api/v1/daily" -H "Accept: image/svg+xml"
check_get "/api/v1/daily" -H "Accept: text/markdown"
check_get "/api/v1/daily.json" -H "Accept: image/svg+xml"
check_get "/api/v1/dictionary?q=cat"
check_get "/api/v1/dictionary?q=cat" -H "Accept: image/svg+xml"   # 应返回 406 no-store，不能被 JSON 200 遮蔽

# 2. 可缓存路由观察（Cloudflare: cf-cache-status；EdgeOne: eo-cache-status；第二次不保证 HIT）
check_get "/api/v1/daily.json"
check_get "/api/v1/daily.json"
check_get "/"
check_get "/word/serendipity"

# 3. 绕过与禁缓存路由（不应出现 HIT；一次 MISS 不能证明已绕过，结合缓存头与多次状态）
check_get "/index.html"
check_get "/api/v1/stats.json?range=7d"
check_get "/api/v1/quiz?seed=0123456789abcdef0123456789abcdef&diff=0&count=1"
check_get "/api/v1/quiz.svg"
check_get "/api/v1/words/random.json?count=1"
check_get "/api/v1/dictionary/nonexistent-ode-check.json"   # API 404：problem+json + no-store
check_get "/api/v1/dictionary.json"                           # 无路由 404：text/plain，无 Cache-Control
check_get "/nonexistent-seo-check"                            # 未知路径 HTML 404：no-cache + CSP

# 4. 可缓存 SSR HTML 404（与 API 404 区分：响应头为 text/html、s-maxage=600；noindex 在 HTML 正文中，check_get 丢弃正文，可另发 GET 核对）
check_get "/word/nonexistent-ode-check"

# 5. 真实客户端 IP 与防伪造（Cloudflare / EdgeOne 均须实测）
#    日志行首应为本机真实公网 IP（不是 198.51.100.77）；前置本地 HTTPS 反代时 peer= 为反代地址
check_get "/api/v1/stats.json?range=7d" -H "EO-Connecting-IP: 198.51.100.77" -H "CF-Connecting-IP: 198.51.100.77"
docker compose logs --no-log-prefix --tail=10 web-gateway
```

## 7. SEO 配置与搜索引擎收录

1. **`seo.base_url`**（`deployments/configs/api.yaml`）：填写公开 Origin，仅支持 `http`/`https`，不能带路径、查询或片段；尾斜杠会自动去除。启用后：
   - `/`、已固化 `/daily/<YYYY-MM-DD>`、`/word/<word>` 输出绝对 `canonical`、`og:url` 与 JSON-LD；预生成页（`/explore`、`/quiz`、`/stats`、`/docs`）仍使用相对 `canonical`。
   - `/robots.txt` 附加 `Sitemap: https://<你的域名>/sitemap.xml`，并包含 `Disallow: /api/v1/quiz`。
   - `/sitemap.xml` 索引 `/sitemaps/pages.xml`（仅 `/` 带当日 `lastmod`）、`/sitemaps/daily.xml`（固化往期，最多 50,000 条；无存档省略索引且直访 `404 no-store`）、`/sitemaps/words-*.xml`（核心词库按 50,000 词分片，无 `lastmod`）。
2. **`seo.og_image_url`（可选）**：填写绝对 `http`/`https` 图片地址，建议 `1200×630` PNG/JPG。仅已存在的 `200` SSR 页面（首页、已固化往期、已收录单词）输出 `og:image` 与 `twitter:card=summary_large_image`；`404` 和无存档 `200` 页不输出 `og:image`。
3. **验证并提交**：先用 `GET` 确认 `/sitemap.xml` 返回 `200` 与 `application/xml`：

   ```bash
   DOMAIN="ode.example.com"
   curl -sS -D - -o /dev/null "https://${DOMAIN}/sitemap.xml"
   ```

   再提交至 Google Search Console、百度搜索资源平台（`web/index.html` 已含 `applicable-device: pc,mobile`）与 Bing Webmaster Tools。

## 8. 已知影响与注意事项

1. **统计口径**：`/api/v1/stats` 只计入到达 Go 的 7 个业务端点 `2xx` `GET` 回源请求（热门词仅计核心词库）；不含 CDN 命中、`304`、`HEAD`、错误/`429`、`/api/v1/quiz`、`/api/v1/stats`、`/api/v1/meta`、SSR 页面及站点地图。`/api/v1/quiz` 的网关日志会隐去查询串与 `Referer`。
2. **换日与条件请求**：`/api/v1/daily` 的 JSON/YAML/XML 响应包含 `meta.next_rollover_at` 和已弃用的 `meta.next_rollover_in_sec`。前端只由不带 `date` 的 `/api/v1/daily.json`（`cache: 'no-cache'`）驱动倒计时。这三种格式的源站计算 `ETag` 时排除 `next_rollover_in_sec`，下发弱 `ETag`，并支持 `If-None-Match` 返回 `304`。
3. **CSP 与注入**：HTML 页面限制 `script-src 'self'`、`connect-src 'self'` 等同源策略；JSON-LD 不受影响；CDN 自动注入的脚本与第三方采集请求会被浏览器拦截。
