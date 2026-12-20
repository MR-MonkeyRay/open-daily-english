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

网关通过按厂商隔离的请求头 `X-ODE-Origin-Auth` 决定是否信任对应厂商的客户端 IP 头。**它不是准入控制**：缺失或不匹配时不会拒绝请求（不返回 `403`），而是回退为 TCP 对端地址 `$remote_addr`。

```mermaid
flowchart LR
  C["客户端"] --> CDN["Cloudflare / EdgeOne<br/>(覆盖密钥头与厂商 IP 头)"]
  CDN -->|"HTTPS 回源 → 前置反代<br/>X-ODE-Origin-Auth + 厂商 IP 头"| N["Nginx :10620"]
  N -->|"匹配厂商映射并校验外形<br/>否则回退 $remote_addr"| K["$ode_client_ip"]
  K --> L["限流 / 日志 (peer=$remote_addr)"]
  K -->|"单值 X-Forwarded-For<br/>置空 X-ODE-Origin-Auth"| G["Go :10621 (回环)"]
```

- **厂商映射与外形校验**：Nginx 加载 `/etc/nginx/cdn/*.map`（字符串匹配不区分大小写）。命中 `cloudflare` 仅读 `CF-Connecting-IP`，命中 `edgeone` 仅读 `EO-Connecting-IP`。Nginx 仅用正则 `^[0-9A-Fa-f:.]{2,45}$` 检查外形；缺失或不符合正则时回退 `$remote_addr`。
- **下游信任**：Nginx 覆写单值 `X-Forwarded-For: $ode_client_ip` 并置空 `X-ODE-Origin-Auth`。Go 仅在 TCP 对端命中 `security.trusted_proxy_cidrs`（`api.example.yaml` 为 `["127.0.0.1/32"]`，代码缺省为空）时才解析 `X-Forwarded-For`（忽略 `X-Real-IP`）；若 Nginx 放行了形似 IP 但语义非法的值，Go 会回退到对端地址。
- **限流边界**：默认由 Nginx 按 `$ode_client_ip` 字符串限流：精确路径 `/api/v1/dictionary` 为 `5r/s`、`burst=10`；其余 `/api/*`、探针、`/`、`/daily/*`、`/word/*`、`/robots.txt`、`/sitemap.xml`、`/sitemaps/*` 共用 `25r/s`、`burst=50`（`nodelay`），超限返回 `429`（`no-store`，`Retry-After: 1`；`@rate_limited` 的 `Access-Control-Allow-Origin` 须与 `security.cors_allow_origin` 一致）。Go 限流默认关闭。
- **`peer=` 与端口暴露**：前置本地 HTTPS 反代（`443` → `127.0.0.1:10620`）时，访问日志的 `peer=` 为**反代地址**（如 `127.0.0.1`），仅 CDN 直连 `:10620` 时才是 CDN 回源 IP；无有效密钥的请求会回退为该对端地址。由于容器使用 `network_mode: host`，前置反代**不会**自动关闭 `:10620`，须用防火墙单独限制 `:10620` 仅允许可信入口；`:10621` 保持 `server.host: "127.0.0.1"` 留回环，避免绕过限流、CSP 与 `/metrics` 屏蔽（网关对 `/metrics` 返回 `404`）。

### 1.2 全路由缓存策略总表

`R` 为距服务端时区下一个零点的剩余秒数（`>= 1`）；源站 `max-age` 与 `s-maxage` 相等时（例如临近零点 `R <= 60`）省略 `s-maxage`。源站缓存头仅声明 TTL 上限，不保证 CDN 必然 `HIT`。

| 路由 / 资源 | 源站 `Cache-Control` | 预期 CDN 行为 | 浏览器行为 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `/assets/*` | `200`：`public, max-age=2592000, immutable` | 可缓存 30 天 | 缓存 30 天 | 内容哈希资源；缺失 `404` 无 `Cache-Control` |
| `/favicon.svg` | `200`：`public, max-age=86400` | 可缓存 24 小时 | 缓存 24 小时 | 缺失 `404` 无 `Cache-Control` |
| `/openapi.yaml` | `200`：`public, max-age=300, s-maxage=600` | 可缓存 10 分钟 | 缓存 5 分钟 | 缺失 `404` 无 `Cache-Control` |
| `/`（SSR HTML） | `200`：`public, max-age=0, s-maxage=min(600,R)` | 最长 10 分钟（不跨零点） | 每次校验 | 旧 `/?view=`/`/?word=`/`/?date=` 为 `301`（`public, max-age=600`）；`500/502/503/504` 回退 `/index.html` |
| `/daily/{date}`（SSR HTML） | 往期 `200` / 畸形 `404`：`public, max-age=0, s-maxage=600`；当日 `200` / 未来 `404`：`s-maxage=min(600,R)`；无存档 `200`：`s-maxage=60` | 最长 10 分钟（无存档 1 分钟） | 每次校验 | 畸形/未来 `404` 与无存档 `200` 均为可缓存 HTML（含 `noindex`）；`500/502/503/504` 回退 `/index.html` |
| `/word/{word}`（SSR HTML） | `200` / `404`：`public, max-age=0, s-maxage=600` | 可缓存 10 分钟 | 每次校验 | 查无此词/非法参数为可缓存 HTML `404`（含 `noindex`）；`500/502/503/504` 回退 `/index.html` |
| `/explore`、`/quiz`、`/stats`、`/docs` | `public, max-age=0, s-maxage=600` | 可缓存 10 分钟 | 每次校验 | 预生成页面外壳 |
| 规范化跳转（`301`） | Go：`public, max-age=600`；Nginx：无 `Cache-Control` | Go 10 分钟 / Nginx 不缓存 | Go 10 分钟 / Nginx 默认 | Go 处理 `/?view=`/`/?word=`/`/?date=`、`/daily/{date}/`、`/word/{word}` 归一化；Nginx 处理 `/daily[/]`、`/word[/]`、`/(explore\|quiz\|stats\|docs)(/\|/index.html)` |
| `/index.html` 与未知路径（`404`） | `no-cache` | 须校验 / 不缓存 | 每次校验 | `no-cache` 表示每次使用前须校验（区别于 `no-store`）；未知路径返回真实 HTTP `404` |
| `/api/v1/daily.<ext>`（当日） | `public, max-age=min(60,R), s-maxage=min(600,R)` | 最长 10 分钟（不跨零点） | 最长 60 秒 | 含 `meta` 格式源站发弱 `ETag`（排除 `next_rollover_in_sec`） |
| `/api/v1/daily.<ext>?date=...`（已固化往期） | `public, max-age=86400, immutable` | 可缓存 24 小时 | 缓存 24 小时 | — |
| `/api/v1/daily.<ext>?date=...`（回退/合成日） | `public, max-age=60` | 可缓存 1 分钟 | 缓存 1 分钟 | — |
| `/api/v1/daily/history.<ext>`、`/api/v1/daily/calendar.<ext>` | `public, max-age=min(60,R), s-maxage=min(600,R)` | 最长 10 分钟（不跨零点） | 最长 60 秒 | — |
| `/api/v1/dictionary/{word}.<ext>`（及旧别名 `/api/v1/words/{word}.<ext>`） | `200`：`public, max-age=3600, s-maxage=86400` | 可缓存 24 小时 | 缓存 1 小时 | 不支持 `.csv`/`.js`/`.javascript`（`400 no-store`）；注意 `/api/v1/words/random` 是随机接口，非查词 `"random"` |
| `/api/v1/dictionary?q=...` | `200`：`public, max-age=300` | **绕过（不缓存）** | 缓存 5 分钟 | 仅支持 JSON 但仍做 `Accept` 协商（如仅发 `Accept: image/svg+xml` 返回 `406 no-store`），无后缀默认绕过；`/api/v1/dictionary.json` 为无路由 `404 text/plain`（无 `Cache-Control`） |
| `/api/v1/meta.<ext>` | `public, max-age=60` | 可缓存 1 分钟 | 缓存 1 分钟 | 仅支持 `json`/`yaml` |
| `/api/v1/words/random.<ext>?seed=...`、`/api/v1/quotes/random.<ext>?seed=...` | `public, max-age=86400` | 可缓存 24 小时 | 缓存 24 小时 | 仅去空白后 `seed` 非空时可缓存 |
| `/api/v1/stats.<ext>` | `private, max-age=60` | **不缓存** | 缓存 1 分钟 | 禁止共享缓存 |
| `/api/v1/quiz`（含 `.json`）、无 `seed` 随机接口、探针、Go `:10621` `/metrics`、Problem Details 错误、网关 `429`、`503` 降级文本、未启用/缺失站点地图 `404` | `no-store` | **不缓存** | **不缓存** | 禁止 CDN 覆盖 |
| `/robots.txt`、`/sitemap.xml`、`/sitemaps/*` | `public, max-age=3600`（索引降级 `max-age=60`） | 可缓存 1 小时 | 缓存 1 小时 | 未配置 `seo.base_url` 时站点地图返回 `404 no-store` |

> 经 Nginx 启用 `gzip` 后，实际响应的 `Vary` 可能附加 `Accept-Encoding`，源站强 `ETag` 也可能被转为弱 `ETag`。
>
> **为什么默认绕过所有无后缀 API（含 `/api/v1/dictionary` 搜索）？** Go 支持 13 个格式后缀/别名（`json`、`text`、`txt`、`plain`、`csv`、`xml`、`yaml`、`yml`、`markdown`、`md`、`svg`、`js`、`javascript`，各端点可用集合见 [`docs/api.md`](api.md)）。无后缀 API 在支持 `?format=` 的端点上以 `?format=` 优先于 `Accept`，未传时按 `Accept` 协商（含仅支持 JSON 的搜索接口：如仅发 `Accept: image/svg+xml` 返回 `406 no-store`），而 CDN 默认不按 `Vary: Accept` 拆分缓存。前端对需共享缓存的多格式接口统一请求 `.json` 后缀（`/api/v1/daily.json`、`/api/v1/daily/history.json`、`/api/v1/daily/calendar.json`、`/api/v1/dictionary/{word}.json`、`/api/v1/meta.json`；`/api/v1/stats.json` 也带后缀但为 `private`）；`/api/v1/dictionary`、`/api/v1/quiz` 和无 `seed` 随机接口则不加后缀。

## 2. 源站准备

以下命令均在 **`deployments/` 目录**（与 `docker-compose.yml` 同级）执行：

1. **确认只读目录挂载**：`docker-compose.yml` 中 `web-gateway` 须含 `./nginx/cdn:/etc/nginx/cdn:ro`。
2. **生成独立密钥**（会直接输出随机值，仅在不录屏、不记日志的私密终端运行；勿将密钥写入命令行参数或打印密钥文件）：

   ```bash
   openssl rand -hex 32   # Cloudflare
   openssl rand -hex 32   # EdgeOne（若启用）
   ```

3. **初始化 `nginx/cdn/origin-auth.map`**（首次创建即 `0600`，已存在则跳过）：

   ```bash
   if [ ! -e nginx/cdn/origin-auth.map ]; then
     install -m 600 nginx/cdn/origin-auth.map.example nginx/cdn/origin-auth.map
   fi
   # 用编辑器取消注释对应厂商行并填入密钥，然后确认属主与权限：
   sudo chown 1000:1000 nginx/cdn/origin-auth.map
   sudo chmod 600 nginx/cdn/origin-auth.map
   ```

   `deployments/nginx/cdn/*.map` 已被 `.gitignore` 与 `.dockerignore` 忽略；不存在 `*.map` 时网关不信任任何厂商头。勿在 `nginx/cdn/` 保留备份或临时文件：`*.map` 会被 Nginx 加载，非 `.map` 临时文件可能被提交或进入镜像构建上下文。

4. **更新 `configs/api.yaml`**（保持 `:10621` 仅监听回环）：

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

5. **按既有版本应用配置**（将 `<当前版本>` 替换为当前正在使用的镜像标签，保留单引号避免被 shell 解析为重定向，并防止意外切到 `latest`）：

   ```bash
   ODE_VERSION='<当前版本>' docker compose up -d --force-recreate api-server web-gateway
   ```

- **密钥泄露与端口防护**：密钥泄露会让攻击者在直连源站时伪造对应厂商的来源 IP（绕过限流并污染日志）。在宿主机前置有效证书的 `443` 反代至 `127.0.0.1:10620`，保留经 CDN 覆盖的 `X-ODE-Origin-Auth` 与厂商 IP 头并限制可信来源；防火墙须**单独限制 `:10620`**，防止绕过反代直连。
- **重载与轮换**：仅改 `origin-auth.map` 时无需重建容器，先语法检查再重载，且勿在公用终端/日志中用 `nginx -T` 打印配置：

  ```bash
  docker compose exec web-gateway nginx -t && docker compose exec web-gateway nginx -s reload
  ```

  轮换流程：写入「旧密钥 + 新密钥」并保持 `1000:1000` / `0600` → 上述校验重载 → CDN 切换为新密钥 → 确认无旧密钥流量后删除旧行并再次校验重载。

## 3. Cloudflare 配置

1. **DNS**：为本站域名开启代理（Proxied）。
2. **回源**：宿主机前置有效证书的 `443` HTTPS 反代（→ `127.0.0.1:10620`），SSL/TLS 设为 **Full (Strict)**。勿直接把回源端口改写到明文 `:10620` 配合 TLS 或使用 `Flexible`，避免密钥明文暴露或回源失败。
3. **覆盖请求头（Transform Rules）**：在 **Rules → Transform Rules → Modify Request Header** 中**仅匹配本站主机名**，选 **Set static（覆盖而非 Add 追加）**：`X-ODE-Origin-Auth: <Cloudflare 专用密钥>`。确认边缘覆盖而非追加 `CF-Connecting-IP`，上线前按第 6 节实测。
4. **缓存规则（Cache Rules）**：所有规则**仅匹配本站主机名**，确保未列入白名单的 `/api/`（含 `/api/v1/dictionary` 搜索、无后缀协商 API、`/api/v1/quiz.svg` 等）始终绕过：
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
5. **关闭脚本自动注入**：HTML 下发 `script-src 'self'`，须关闭 Rocket Loader、Email Address Obfuscation、Web Analytics 自动注入。
6. **清除缓存**：控制台 **Caching → Configuration → Purge Cache**，或使用放在仓库与构建上下文之外的 `0600` 配置文件调用 API（勿用 `-f` 隐藏错误响应，并核对 HTTP 状态码与返回 JSON 的 `"success": true`；`purge_everything` 会清空**整个 zone**，非仅本站）：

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

1. **源站**：协议选 **HTTPS**、端口 `443`（前置有效证书反代 → `127.0.0.1:10620`），开启源站证书校验，避免明文 HTTP 回源 `:10620`。
2. **覆盖请求头（规则引擎）**：**仅匹配本站域名**，操作选 **修改回源 HTTP 请求头 → 设置（Set，覆盖而非追加）**：`X-ODE-Origin-Auth: <EdgeOne 专用密钥>`。确认边缘覆盖而非追加 `EO-Connecting-IP`，上线前按第 6 节实测。
3. **缓存策略（规则均限定本站域名，与 Cloudflare 一致）**：
   - 先对本站 `/api/*` 设置**节点不缓存**（防止默认静态后缀策略误缓存 `/api/v1/quiz.svg`、无后缀 API 或搜索接口）；
   - 再用白名单规则覆盖：`/assets/*`、`/favicon.svg`、`/`、`/daily/*`、`/word/*`、`/explore`、`/quiz`、`/stats`、`/docs`、`/openapi.yaml`、`/robots.txt`、`/sitemap.xml`、`/sitemaps/*`，以及带上述 13 个显式后缀的 `/api/v1/*`（不含 `/api/v1/quiz*`、`/api/v1/stats*`）。节点 TTL 选**遵循源站（无缓存头时不缓存）**，浏览器 TTL 选**遵循源站**，Cache Key **保留全部查询字符串**。
4. **CSP 注意**：勿开启向 HTML 注入内联或外站脚本的边缘功能。
5. **清除缓存**：控制台 **站点加速 → 缓存刷新**，按 URL（不含查询参数变体）或按目录（如 `/daily/`、`/word/`、`/api/v1/`、`/sitemaps/`）清除。

## 5. 发版与语料更新后的缓存清除

- **发布新 Web 镜像后**：先确认新 `web-gateway` 健康，并确认源站 SSR 页面已引用新 `/assets/` 哈希（`api-server` 会短暂缓存 HTML 外壳 30 秒，拉取失败时可能继续沿用旧外壳），再清除 `/`、`/daily/*`、`/word/*`、`/explore`、`/quiz`、`/stats`、`/docs`、`/openapi.yaml`（图标变更另清 `/favicon.svg`）。无需为此重启 `api-server`。
- **ETL 更新语料后**：确认源站 `X-Dataset-Version` 已切换后，按需要清除受影响页面与 API（如按目录 `/api/v1/`、`/word/`、`/daily/`、`/sitemaps/` 及 `/`、`/sitemap.xml`，或按完整 URL 含查询参数清除）。其中 `/api/v1/dictionary/{word}.*`、`/api/v1/words/{word}.*`、已固化往期 `/api/v1/daily.<ext>?date=...` 与带 `seed` 的 `/api/v1/words/random.*`、`/api/v1/quotes/random.*` 在 CDN 上最长缓存 24 小时。
- **范围与浏览器局限**：缓存键含完整查询串，按精确 URL 清除不会覆盖带参数的变体；动态路径与带参数键可逐条按精确 URL 清除，或使用目录清除/全量清除（留意 `purge_everything` 影响整个 zone）。CDN 清除不影响终端浏览器缓存：`/openapi.yaml`（5m）、精确查词 `/api/v1/dictionary/{word}.*` 与旧别名 `/api/v1/words/{word}.*`（1h），以及 `/favicon.svg`、已固化往期 `/api/v1/daily.<ext>?date=...` 和带 `seed` 的 `/api/v1/words/random.*`、`/api/v1/quotes/random.*`（24h）在浏览器仍可能沿用至 `max-age` 到期。

## 6. 上线验证命令

在 **`deployments/` 目录**执行（勿携带 `X-ODE-Origin-Auth` 密钥）。统一用 `GET` 查看状态行、路径与响应头，避免 `curl -I`、`-f` 隐藏错误与 `head` 截断：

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

# 2. 可缓存路由观察（Cloudflare: cf-cache-status；EdgeOne: eo-cache-status；不保证第二次必 HIT）
check_get "/api/v1/daily.json"
check_get "/api/v1/daily.json"
check_get "/"
check_get "/word/serendipity"

# 3. 绕过与禁缓存路由（不应出现 HIT；勿仅凭一次 MISS 判定已绕过，结合缓存头与多次状态判断）
check_get "/index.html"
check_get "/api/v1/stats.json?range=7d"
check_get "/api/v1/quiz?seed=0123456789abcdef0123456789abcdef&diff=0&count=1"
check_get "/api/v1/quiz.svg"
check_get "/api/v1/words/random.json?count=1"
check_get "/api/v1/dictionary/nonexistent-ode-check.json"   # API 404：problem+json + no-store
check_get "/api/v1/dictionary.json"                           # 无路由 404：text/plain，无 Cache-Control
check_get "/nonexistent-seo-check"                            # 未知路径 HTML 404：no-cache + CSP

# 4. 可缓存 SSR HTML 404（与 API 404 区分：响应头见 text/html、s-maxage=600；noindex 位于 HTML 正文，check_get 丢弃正文故不显示，可另用 GET 核对）
check_get "/word/nonexistent-ode-check"

# 5. 真实客户端 IP 与防伪造（Cloudflare / EdgeOne 均须实测）
#    访问日志行首应为本机真实公网 IP（非 198.51.100.77）；前置本地 HTTPS 反代时 peer= 为反代地址
check_get "/api/v1/stats.json?range=7d" -H "EO-Connecting-IP: 198.51.100.77" -H "CF-Connecting-IP: 198.51.100.77"
docker compose logs --no-log-prefix --tail=10 web-gateway
```

## 7. SEO 配置与搜索引擎收录

1. **`seo.base_url`**（`deployments/configs/api.yaml`）：填 `http`/`https` 公开 Origin（无路径/查询/片段，尾斜杠自动去除）。启用后：
   - `/`、已固化 `/daily/<YYYY-MM-DD>` 与 `/word/<word>` 输出绝对 `canonical`、`og:url` 及 JSON-LD；预生成页（`/explore`、`/quiz`、`/stats`、`/docs`）仍为相对 `canonical`。
   - `/robots.txt`（含 `Disallow: /api/v1/quiz`）附加 `Sitemap: https://<你的域名>/sitemap.xml`。
   - `/sitemap.xml` 索引 `/sitemaps/pages.xml`（仅 `/` 带当日 `lastmod`）、`/sitemaps/daily.xml`（已固化往期，最多 50,000 条，无存档则省略且直访 `404 no-store`）与 `/sitemaps/words-*.xml`（核心词库按 50,000 词分片，无 `lastmod`）。
2. **`seo.og_image_url`（可选）**：绝对 `http`/`https` 图片地址（建议 `1200×630` PNG/JPG）；仅已存在的 `200` SSR 页面（首页、已固化往期、已收录单词）输出 `og:image` 与 `twitter:card=summary_large_image`，`404` 与无存档 `200` 页不输出 `og:image`。
3. **验证并提交**：先用 `GET` 确认 `/sitemap.xml` 返回 `200` 与 `application/xml`：

   ```bash
   DOMAIN="ode.example.com"
   curl -sS -D - -o /dev/null "https://${DOMAIN}/sitemap.xml"
   ```

   再提交至 Google Search Console、百度搜索资源平台（`web/index.html` 已含 `applicable-device: pc,mobile`）与 Bing Webmaster Tools。

## 8. 已知影响与注意事项

1. **统计口径**：`/api/v1/stats` 仅计入到达 Go 的 7 个业务端点 `2xx` `GET` 回源请求（热门词仅计核心词库），不含 CDN 命中、`304`、`HEAD`、错误/`429`、`/api/v1/quiz`、`/api/v1/stats`、`/api/v1/meta`、SSR 页面及站点地图；`/api/v1/quiz` 网关日志会隐去查询串与 `Referer`。
2. **双厂商 IP 头覆写**：Cloudflare（`CF-Connecting-IP`）与 EdgeOne（`EO-Connecting-IP`）均须覆盖而非追加 IP 头与 `X-ODE-Origin-Auth`，上线前用第 6 节第 5 步实测。
3. **换日与条件请求**：`/api/v1/daily` 的 JSON/YAML/XML 响应返回 `meta.next_rollover_at` 与已弃用的 `meta.next_rollover_in_sec`，前端仅由不带 `date` 的 `/api/v1/daily.json`（`cache: 'no-cache'`）驱动倒计时；这三种格式源站计算 `ETag` 时排除 `next_rollover_in_sec` 并下发弱 `ETag`，支持 `If-None-Match` 返回 `304`。
4. **CSP 与注入**：HTML 页面限制 `script-src 'self'`、`connect-src 'self'` 等同源策略；JSON-LD 不受影响，CDN 自动注入的脚本与第三方采集请求会被浏览器拦截。
