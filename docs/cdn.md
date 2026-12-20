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

### 1.1 真实客户端 IP 传递链路

本仓库不依赖静态维护 CDN 出口 IP 段，而是通过**按厂商隔离的回源密钥请求头 `X-ODE-Origin-Auth`** 校验流量来源：

```mermaid
flowchart LR
  C["客户端"] --> CDN["Cloudflare / EdgeOne"]
  CDN -->|"X-ODE-Origin-Auth: 厂商密钥<br/>CF-Connecting-IP / EO-Connecting-IP"| N["Nginx :10620"]
  N -->|"密钥匹配: 取该厂商 IP 头<br/>否则: 回退 remote_addr"| K["$ode_client_ip"]
  K --> L["限流键 / 访问日志 (附 peer=)"]
  K -->|"X-Forwarded-For: $ode_client_ip<br/>移除 X-ODE-Origin-Auth"| G["Go :10621<br/>trusted_proxy_cidrs: 127.0.0.1/32"]
```

- 每个 CDN 使用独立随机密钥；密钥决定 Nginx 只读取该厂商对应的客户端 IP 头（Cloudflare 读 `CF-Connecting-IP`，EdgeOne 读 `EO-Connecting-IP`），防止经 A 厂商进入的请求伪造 B 厂商的头。
- 未携带有效密钥或 IP 头格式不合法时，自动回退到 TCP 对端地址 `$remote_addr`。
- Nginx 转发给 Go 时覆盖为单值 `X-Forwarded-For: $ode_client_ip`，并剥离 `X-ODE-Origin-Auth`。

### 1.2 全路由缓存策略总表

下表中 `R` 表示距离服务端本地时区下一个零点的剩余秒数（`>= 1`）。Cloudflare 与 EdgeOne 在“遵循源站”模式下均优先采用 `s-maxage`。

| 路由 / 资源 | 源站 `Cache-Control` | CDN 行为 | 浏览器行为 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `/assets/*` | `public, max-age=2592000, immutable` | 缓存 30 天 | 缓存 30 天 | Vite 内容哈希静态资源 |
| `/favicon.svg` | `public, max-age=86400` | 缓存 24 小时 | 缓存 24 小时 | 站点图标 |
| `/`（首页，Go SSR） | `public, max-age=0, s-maxage=min(600,R)` | 最长 10 分钟且不跨零点 | 每次校验 | Go 注入当日词卡、名言、近 7 期链接与 JSON-LD；旧 `/?view=`/`/?word=`/`/?date=` 返回 `301`（`public, max-age=600`）；发版后需清除 |
| `/daily/{date}`（往期归档页） | 已固化往期 `200` / 畸形日期 `404`：`public, max-age=0, s-maxage=600`；当日 `200` / 未来日期 `404`：`s-maxage=min(600,R)`；无存档 `200 noindex`：`s-maxage=60` | 最长 10 分钟（当日/未来不跨零点；无存档 1 分钟） | 每次校验 | Go 注入该日词卡、上下期链接与 JSON-LD；`/daily` 与 `/daily/` 跳转 `/`；发版后需清除 |
| `/index.html` 与未知路径（`404`） | `no-cache` | **不缓存** | 每次校验 | `/index.html` 供服务端获取页面外壳与 5xx 回退；未知路径返回真实 HTTP `404`（附带 SPA 内容，避免软 404） |
| `/explore`、`/quiz`、`/stats`、`/docs` | `public, max-age=0, s-maxage=600` | 缓存 10 分钟 | 每次校验 | 构建时预生成页面外壳；发版后需清除 |
| `/word/{word}`（`200` / `404`） | `public, max-age=0, s-maxage=600` | 缓存 10 分钟 | 每次校验 | Go 注入单词元信息、面包屑与降级正文；发版后需清除 |
| `/word/{word}` 与 `/daily/{date}/` 规范化跳转（`301`） | `public, max-age=600` | 缓存 10 分钟 | 缓存 10 分钟 | 大小写/空白/尾斜杠归一化跳转 |
| `/api/v1/daily.<ext>`（当天） | `public, max-age=min(60,R), s-maxage=min(600,R)` | 最长 10 分钟且不跨零点 | 最长 60 秒 | JSON/YAML/XML 发弱 `ETag`（排除 `next_rollover_in_sec`）；前端使用 `next_rollover_at` 计算倒计时 |
| `/api/v1/daily.<ext>?date=...`（已固化往期） | `public, max-age=86400, immutable` | 缓存 24 小时 | 缓存 24 小时 | 历史刊期不可变 |
| `/api/v1/daily.<ext>?date=...`（回退/合成日） | `public, max-age=60` | 缓存 1 分钟 | 缓存 1 分钟 | — |
| `/api/v1/daily/history.<ext>`、`/daily/calendar.<ext>` | `public, max-age=min(60,R), s-maxage=min(600,R)` | 最长 10 分钟且不跨零点 | 最长 60 秒 | 跨零点后不返回昨日列表 |
| `/api/v1/dictionary/{word}.<ext>` | `public, max-age=3600, s-maxage=86400` | 缓存 24 小时 | 缓存 1 小时 | 语料更新后最长 24 小时旧内容，可手动清除 |
| `/api/v1/dictionary?q=...` | `public, max-age=300` | 缓存 5 分钟 | 缓存 5 分钟 | 仅返回 JSON，不支持路径后缀 |
| `/api/v1/meta.<ext>` | `public, max-age=60` | 缓存 1 分钟 | 缓存 1 分钟 | — |
| `/api/v1/words/random.<ext>?seed=...`、`/quotes/random.<ext>?seed=...` | `public, max-age=86400` | 缓存 24 小时 | 缓存 24 小时 | 有 `seed` 时确定性输出 |
| `/api/v1/stats.<ext>` | `private, max-age=60` | **不缓存** | 缓存 1 分钟 | 统计数据频繁刷新，仅浏览器短缓存 |
| `/api/v1/quiz`、无 `seed` 的随机接口、探针、错误、`429` | `no-store` | **不缓存** | **不缓存** | 严禁在 CDN 规则中覆盖 |
| `/openapi.yaml` | `public, max-age=300, s-maxage=600` | 缓存 10 分钟 | 缓存 5 分钟 | 发版后建议一并清除 |
| `/robots.txt`、`/sitemap.xml`、`/sitemaps/*` | `public, max-age=3600`（索引降级时 `max-age=60`） | 缓存 1 小时 | 缓存 1 小时 | `/robots.txt` 含 `Disallow: /api/v1/quiz`；配置 `seo.base_url` 后启用站点地图（含 `pages.xml`、`daily.xml`、`words-*.xml` 与 `lastmod`） |

> **为什么前端全部请求显式 `.json` 后缀？**  
> `/api/v1/daily` 等无后缀路径通过 `Accept` 请求头协商 JSON / Markdown / SVG 等 8 种格式，但 Cloudflare 等 CDN 默认不按 `Vary: Accept` 拆分缓存。前端统一请求 `.json` 后缀，CDN 规则也仅缓存显式后缀路径（以及只返回 JSON 的 `/api/v1/dictionary`），彻底避免不同格式串缓存。

## 2. 源站准备

1. **升级 Compose 编排文件**：如果从旧版本升级，请拉取最新 `deployments/docker-compose.yml`，确保 `web-gateway` 包含只读挂载 `./nginx/cdn:/etc/nginx/cdn:ro`。
2. **生成回源密钥**：为每个接入的 CDN 分别生成 32 字节随机十六进制密钥（注意 Nginx `map` 匹配不区分大小写，使用十六进制串即可）：

   ```bash
   openssl rand -hex 32   # Cloudflare 专用密钥
   openssl rand -hex 32   # EdgeOne 专用密钥（若同时使用）
   ```

3. **写入 `deployments/nginx/cdn/origin-auth.map`**：

   ```bash
   cd deployments/nginx/cdn
   cp origin-auth.map.example origin-auth.map
   # 仅取消注释实际使用的 CDN 行，并替换为上面生成的密钥：
   # "<cloudflare 64位十六进制密钥>" cloudflare;
   # "<edgeone 64位十六进制密钥>"    edgeone;
   sudo chown 1000:1000 origin-auth.map
   sudo chmod 600 origin-auth.map
   ```

   该文件已被 `.gitignore` 与 `.dockerignore` 忽略，不会进入 Git 或镜像构建上下文。未放置 `.map` 文件时网关仍可正常启动，行为与未接 CDN 一致。

4. **更新 `deployments/configs/api.yaml`**：

   ```yaml
   security:
     trusted_proxy_cidrs: ["127.0.0.1/32"]

   seo:
     base_url: "https://你的公开域名"   # 用于页面 canonical、og:url、/robots.txt 与 /sitemap.xml
     # og_image_url: "https://你的公开域名/og-image.png"  # 可选社交分享预览图（建议 1200×630 PNG/JPG）
     shell_url: "http://127.0.0.1:10620/index.html"
   ```

5. **重启服务**：

   ```bash
   cd deployments
   docker compose up -d --force-recreate api-server web-gateway
   ```

### 安全与密钥运维建议

- **密钥泄露后果**：掌握密钥的攻击者可以直连源站并伪造 `CF-Connecting-IP` / `EO-Connecting-IP`，绕过按单 IP 生效的限流。建议同时在宿主机防火墙限制 `:10620` 仅接受已知入口或前级反代访问。
- **回源传输加密**：如果 CDN 到源站走明文 HTTP，链路上的中间节点可能窃听 `X-ODE-Origin-Auth`。生产环境建议在宿主机前端加 HTTPS 终止（例如 443 证书反代至 `127.0.0.1:10620`），并在 CDN 中启用 **Full (Strict)** / HTTPS 回源。
- **平滑轮换密钥**：在 `origin-auth.map` 同时保留旧密钥和新密钥两行 → 重载 Nginx → 在 CDN 控制台切换为新密钥 → 观察无旧请求后删除旧密钥行并再次重载。

## 3. Cloudflare 配置

1. **DNS**：为站点域名添加 A/AAAA 记录并开启橙色云朵代理（Proxied）。
2. **回源端口（Origin Rules）**：`:10620` 不在 Cloudflare 默认支持的 HTTP/HTTPS 端口列表中。有两种方式：
   - **推荐**：在宿主机前置 HTTPS 反代（443 → `127.0.0.1:10620`），Cloudflare 使用标准 443 回源；或
   - 在 Cloudflare 控制台 **Rules → Origin Rules** 新增规则，将匹配域名的 **Destination Port** 重写为 `10620`（同时 SSL/TLS 模式设为 Flexible 或对应源站协议）。
3. **注入回源密钥（Transform Rules）**：
   - 进入 **Rules → Transform Rules → Modify Request Header**。
   - 匹配主机名，动作选 **Set static**：
     - Header name：`X-ODE-Origin-Auth`
     - Value：`<Cloudflare 专用密钥>`
4. **缓存规则（Cache Rules）**：Cloudflare 默认不缓存 HTML 和 JSON，需在 **Caching → Cache Rules** 新建一条规则：
   - **When incoming requests match（自定义表达式）**：

     ```text
     (starts_with(http.request.uri.path, "/api/v1/") and not starts_with(http.request.uri.path, "/api/v1/quiz") and (http.request.uri.path.extension in {"json" "txt" "text" "csv" "xml" "yaml" "yml" "md" "markdown" "svg" "js"} or http.request.uri.path eq "/api/v1/dictionary"))
     or http.request.uri.path eq "/"
     or starts_with(http.request.uri.path, "/daily/")
     or starts_with(http.request.uri.path, "/word/")
     or http.request.uri.path in {"/explore" "/quiz" "/stats" "/docs" "/openapi.yaml" "/robots.txt" "/sitemap.xml"}
     or starts_with(http.request.uri.path, "/sitemaps/")
     ```

   - **Cache eligibility**：`Eligible for cache`
   - **Edge TTL**：`Use cache-control header if present, bypass cache if not`（不要强制覆盖源站 `private` / `no-store`）
   - **Browser TTL**：`Respect origin`
   - **Cache Key**：保持默认（包含完整查询字符串）
5. **关闭违反 CSP 的自动注入功能**：本网关对 HTML 下发严格 `script-src 'self'`，以下 Cloudflare 功能会向 HTML 注入内联或外站脚本并被浏览器拦截，请全部关闭：
   - **Speed → Optimization → Content Optimization → Rocket Loader**：关闭
   - **Scrape Shield → Email Address Obfuscation**：关闭
   - **Analytics & Logs → Web Analytics**：关闭自动注入（Automatic setup）
6. **手动清除缓存**：
   - 控制台：**Caching → Configuration → Purge Cache**（按 URL 清除，或 Free 套餐在发版时使用 **Purge Everything**）。
   - API 示例：

     ```bash
     curl -fsS -X POST "https://api.cloudflare.com/client/v4/zones/${CF_ZONE_ID}/purge_cache" \
       -H "Authorization: Bearer ${CF_API_TOKEN}" \
       -H "Content-Type: application/json" \
       --data '{"files":["https://你的域名/","https://你的域名/explore","https://你的域名/quiz","https://你的域名/stats","https://你的域名/docs","https://你的域名/openapi.yaml"]}'
     ```

## 4. 腾讯云 EdgeOne 配置

1. **源站配置**：添加站点与加速域名，源站协议选 HTTP（或宿主机前置 HTTPS 反代的 443）、回源端口填 `10620`（或 `443`）。
2. **注入回源密钥（规则引擎）**：
   - 进入 **站点加速 → 规则引擎**，新建规则（匹配全部请求或当前域名）：
   - 操作选择 **修改回源 HTTP 请求头 → 设置（Set）**：
     - Header 名称：`X-ODE-Origin-Auth`
     - Header 值：`<EdgeOne 专用密钥>`
3. **缓存策略（节点缓存 TTL 与缓存键）**：
   - 针对 `/assets/*`、`/favicon.svg`、显式后缀的 `/api/v1/*`（不含 `/api/v1/quiz`）、`/api/v1/dictionary`、`/`（首页遵循源站 `s-maxage`，最长 10 分钟且不跨零点）、`/daily/*`、`/word/*`、`/explore`、`/quiz`、`/stats`、`/docs`、`/openapi.yaml`、`/robots.txt`、`/sitemap.xml`、`/sitemaps/*`：
     - **节点缓存 TTL**：选择 **遵循源站**，且“源站未返回缓存头时”选择 **不缓存**；
     - **浏览器缓存 TTL**：选择 **遵循源站**；
     - **缓存键（Cache Key）**：**保留全部查询字符串（Query String）**。
   - 确认 `/index.html`（源站返回 `no-cache`）、`/api/v1/stats*`（源站返回 `private`）、`/api/v1/quiz*`（源站返回 `no-store`）均**不被节点缓存**。
4. **手动清除缓存**：
   - 控制台进入 **站点加速 → 缓存刷新（清除缓存）**，支持按 **URL**（精确文件、首页 `/` 或单个词条/刊期页）或按 **目录**（如 `https://你的域名/daily/`、`https://你的域名/word/`、`https://你的域名/api/v1/dictionary/`）清除。

## 5. 发版与语料更新后的缓存清除

### 5.1 发布新版本 Web 镜像后

预生成的静态页面外壳与服务端渲染的首页、往期刊期页、单词页都会引用带内容哈希的 `/assets/index-<hash>.js` 与 `.css`。新镜像替换旧文件后，若 CDN 仍缓存旧版本 HTML，用户打开缓存页时可能因旧资源 404 而短暂白屏（最长 10 分钟）。

发版完成并确认新容器健康后，请清除以下路径的 CDN 缓存：

- `/`
- `/daily/*`（EdgeOne 按目录 `https://你的域名/daily/`；Cloudflare 免费版直接 **Purge Everything**）
- `/word/*`（EdgeOne 按目录 `https://你的域名/word/`；Cloudflare 免费版直接 **Purge Everything**）
- `/explore`
- `/quiz`
- `/stats`
- `/docs`
- `/openapi.yaml`

### 5.2 运行 ETL 更新语料后

- 当天词条、首页、往期页、历史、日历与单词页在 CDN 上最长缓存 10 分钟，通常无需立即干预；
- 精确查词（`/api/v1/dictionary/{word}.*`）在 CDN 上最长缓存 **24 小时**。若希望新语料立即对所有词生效，可按目录清除 `/api/v1/dictionary/` 与 `/word/`（或全站清除）。

## 6. 上线验证命令

将 `<DOMAIN>` 替换为你的生产域名，逐项验证：

```bash
# 1. 格式隔离验证：先以 Accept: image/svg+xml 请求无后缀地址，再检查 .json 与网页正常
curl -fsS -H "Accept: image/svg+xml" "https://<DOMAIN>/api/v1/daily" | head -c 80
curl -fsS "https://<DOMAIN>/api/v1/daily.json" | head -c 120

# 2. 缓存命中验证：连续请求两次，第二次应出现 HIT（Cloudflare: cf-cache-status；EdgeOne: eo-cache-status）
curl -fsSI "https://<DOMAIN>/api/v1/daily.json" | grep -iE "cache-control|etag|cf-cache-status|eo-cache-status"
curl -fsSI "https://<DOMAIN>/api/v1/daily.json" | grep -iE "cache-control|etag|cf-cache-status|eo-cache-status"
curl -fsSI "https://<DOMAIN>/" | grep -iE "cache-control|content-security-policy|cf-cache-status|eo-cache-status"
curl -fsSI "https://<DOMAIN>/word/serendipity" | grep -iE "cache-control|content-security-policy|cf-cache-status|eo-cache-status"

# 3. 禁止缓存的路由：/index.html、测验、统计不应出现 HIT；未知路径应返回真实 HTTP 404
curl -fsSI "https://<DOMAIN>/index.html" | grep -iE "cache-control|cf-cache-status|eo-cache-status"
curl -fsSI "https://<DOMAIN>/api/v1/stats.json?range=7d" | grep -iE "cache-control|cf-cache-status|eo-cache-status"
curl -fsSI "https://<DOMAIN>/api/v1/quiz?seed=0123456789abcdef0123456789abcdef&diff=0&count=1" | grep -iE "cache-control|cf-cache-status|eo-cache-status"
curl -sSI "https://<DOMAIN>/nonexistent-seo-check" | head -n 5

# 4. 真实客户端 IP 与防伪造验证（特别需要在 EdgeOne 上实测确认！）
# 请求不被 CDN 缓存的 /api/v1/stats.json?range=7d 并携带伪造的 EO-Connecting-IP / CF-Connecting-IP，
# 再检查 web-gateway 访问日志：行首应为你本机真实公网 IP（而非 198.51.100.77），行尾 peer= 应为 CDN 回源节点 IP。
curl -fsS -H "EO-Connecting-IP: 198.51.100.77" -H "CF-Connecting-IP: 198.51.100.77" "https://<DOMAIN>/api/v1/stats.json?range=7d" >/dev/null
docker compose logs --tail=10 web-gateway
```

## 7. SEO 配置与搜索引擎收录

服务已为搜索引擎与社交分享内置服务端元信息注入、结构化数据（JSON-LD）与自动站点地图：

1. **必填公开根地址（`seo.base_url`）**：在 `deployments/configs/api.yaml` 中配置不带尾斜杠和路径的公开 Origin（如 `https://ode.example.com`）。启用后：
   - 首页 `/`、往期归档页 `/daily/<YYYY-MM-DD>` 与独立单词页 `/word/<word>` 自动输出绝对 `canonical`、`og:url` 及结构化数据（`WebSite`、`WebPage`、`DefinedTerm`、`BreadcrumbList`、`Quotation`）。
   - `/robots.txt` 自动附加 `Sitemap: https://<你的域名>/sitemap.xml`（并声明 `Disallow: /api/v1/quiz` 避免抓取无状态测验接口）。
   - `/sitemap.xml` 按需索引三类子地图：`/sitemaps/pages.xml`（首页 `/` 带当日 `lastmod`）、`/sitemaps/daily.xml`（已固化往期归档，带各期 `lastmod`，最多 50,000 条）与 `/sitemaps/words-*.xml`（核心词库按 50,000 词分片）。
2. **可选社交分享图（`seo.og_image_url`）**：配置可公开访问的 `http`/`https` 绝对图片地址（建议 `1200×630` PNG 或 JPG）。设置后，首页、往期页与单词页自动输出 `og:image` 并将 `twitter:card` 切换为 `summary_large_image`；未配置时回退为 `summary`。
3. **提交站点地图**：部署并验证 `curl -fsS https://<你的域名>/sitemap.xml` 正常返回 XML 后，将 `https://<你的域名>/sitemap.xml` 提交至：
   - **Google Search Console**（站点地图 → 添加新的站点地图）
   - **百度搜索资源平台**（普通收录 → sitemap 提交；HTML 已包含 `applicable-device: pc,mobile` 适配标识）
   - **Bing Webmaster Tools**（Sitemaps → Submit sitemap）

## 8. 已知影响与注意事项

1. **公开统计口径**：`/api/v1/stats` 仅统计到达 Go `api-server` 的**回源请求**，被 CDN 边缘命中的请求不计入统计，接入 CDN 后公开调用量会显著低于实际终端访问量。服务端渲染页面（`/`、`/daily/*`、`/word/*`）与站点地图不计入 API 调用统计。
2. **EdgeOne `EO-Connecting-IP` 覆写确认**：本方案假设 EdgeOne 回源时会以真实客户端 IP 覆写请求中自带的 `EO-Connecting-IP`。上线前请务必执行第 6 节第 4 条命令，确认伪造头无法进入网关日志。如你的 EdgeOne 站点未自动覆写该头，请在 EdgeOne 规则引擎中启用官方客户端 IP 头并同步调整网关配置。
3. **每日换日与时钟偏差**：`/api/v1/daily.json` 同时返回绝对时间 `meta.next_rollover_at` 与已弃用的相对秒数 `meta.next_rollover_in_sec`。即使 CDN 返回几分钟前的缓存响应，前端仍会按 `next_rollover_at` 在服务端零点准时刷新；JSON/YAML/XML 的弱 `ETag` 不受 `next_rollover_in_sec` 每秒递减影响，条件请求可稳定返回 `304 Not Modified`。
