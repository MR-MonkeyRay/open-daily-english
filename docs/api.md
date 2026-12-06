# Open Daily English 公共开放 API 接口文档

本文档基于仓库源码与 OpenAPI 3.1 契约（[`api/openapi.yaml`](../api/openapi.yaml)）编写，完整定义 **Open Daily English** 公共开放接口的访问地址、双轨内容协商机制、8 种输出格式、查询参数白名单、缓存与限流策略及错误响应规范。

## 目录

- [服务概览与基础地址](#服务概览与基础地址)
- [双轨内容协商与输出格式](#双轨内容协商与输出格式)
- [公共响应信封、响应头与缓存限流](#公共响应信封响应头与缓存限流)
- [端点详细参考](#端点详细参考)
  - [存活与就绪探针](#存活与就绪探针)
  - [内部指标：`GET /metrics`](#内部指标get-metrics)
  - [服务能力与词库全局统计：`GET /api/v1/meta`](#服务能力与词库全局统计get-apiv1meta)
  - [每日双语一词与名言：`GET /api/v1/daily`](#每日双语一词与名言get-apiv1daily)
  - [近期固化每日刊期列表：`GET /api/v1/daily/history`](#近期固化每日刊期列表get-apiv1dailyhistory)
  - [随机单词抽样：`GET /api/v1/words/random`](#随机单词抽样get-apiv1wordsrandom)
  - [随机双语名言抽样：`GET /api/v1/quotes/random`](#随机双语名言抽样get-apiv1quotesrandom)
  - [精准单词词典查询：`GET /api/v1/dictionary/{word}`](#精准单词词典查询get-apiv1dictionaryword)
- [错误处理与状态码速查](#错误处理与状态码速查)

## 服务概览与基础地址

Open Daily English 提供**完全免鉴权（Zero-Auth）、只读幂等**的 HTTP 接口，所有文本与结构化响应均采用 `UTF-8` 编码，仅接受 `GET`、`HEAD` 与 CORS 预检 `OPTIONS` 请求。

| 访问入口 | 默认基础地址（Base URL） | 说明 |
| :--- | :--- | :--- |
| **Web 网关入口（推荐）** | `http://localhost:10620` | 前置非特权 Nginx（`web-gateway`），托管前端单页应用、公开暴露 `/openapi.yaml`，并对 `/api/` 实施单 IP `25r/s`（突发 `50`）限流与 Gzip 压缩 |
| **API 服务直连入口** | `http://127.0.0.1:10621` | Compose 默认只向宿主机开放；网关通过 Compose 网络连接 `api-server` |

### 端点速查总表

| 端点路径 | 功能说明 | 允许的输出格式 | 支持 `.ext` 路径后缀 |
| :--- | :--- | :--- | :--- |
| `GET /livez` | 进程存活探针，不访问数据库 | 固定 `json`（不包裹信封） | 否 |
| `GET /readyz`（别名 `/healthz`） | 检查 MySQL 连通性和词库快照是否已加载 | 固定 `json`（不包裹信封） | 否 |
| `GET /api/v1/meta` | 服务版本、词库规模、服务端时区与筛选项统计 | `json`, `yaml` | 是（如 `/api/v1/meta.yaml`） |
| `GET /api/v1/daily` | 获取当日（或指定历史日期）的双语一词与名言 | `json`, `text`, `csv`, `xml`, `yaml`, `markdown`, `svg`, `js` | 是（如 `/api/v1/daily.svg`） |
| `GET /api/v1/daily/history` | 获取截止指定日期的近期已固化每日刊期列表 | `json`, `csv`, `xml`, `yaml`, `markdown` | 是（如 `/api/v1/daily/history.csv`） |
| `GET /api/v1/words/random` | 基于内存快照的多维过滤无放回随机抽词，默认使用核心词池 | `json`, `text`, `csv`, `xml`, `yaml`, `markdown`, `svg`, `js` | 是（如 `/api/v1/words/random.md`） |
| `GET /api/v1/quotes/random` | 基于内存快照的无放回随机双语名言与谚语抽样 | `json`, `text`, `csv`, `xml`, `yaml`, `markdown`, `svg`, `js` | 是（如 `/api/v1/quotes/random.txt`） |
| `GET /api/v1/dictionary/{word}` | 按词头或词干（stripword）精准查询双语词卡 | `json`, `text`, `markdown`, `xml`, `yaml`, `svg` | 是（如 `/api/v1/dictionary/resilience.svg`） |
| `GET /api/v1/words/{word}` | 已弃用的词典查询别名，`random` 保留给随机抽样 | 同词典查询 | 是 |

## 双轨内容协商与输出格式

### 内容协商四级优先级

所有 `/api/v1/*` 业务端点均采用统一的双轨内容协商器，优先级从高到低依次为：

1. **URL 路径后缀 `.ext`（最高优先级）**：例如请求 `/api/v1/daily.svg` 时直接锁定 `svg` 格式，忽略同请求中的 `?format=` 与 `Accept` 请求头；若后缀无法识别或不在当前端点允许集合内，直接返回 `400 Bad Request`。
2. **显式查询参数 `?format=`**：例如 `/api/v1/daily?format=markdown`（支持忽略大小写与前导点号，如 `?format=md` 或 `?format=.yml`）；若格式不受当前端点支持，返回 `400 Bad Request`。
3. **HTTP `Accept` 请求头（RFC 9110 `q=` 质量权重）**：按 `,` 解析媒体类型列表并提取 `q` 权重（范围 `0`–`1`，未标注时默认 `1.0`，`q=0` 视为显式拒绝），在当前端点允许的格式中选取最高权重项（同权重按从左到右首次出现优先）；若显式传入的 `Accept` 头没有任何可匹配项，返回 `406 Not Acceptable`。
4. **默认格式 `json`**：未传后缀、未传非空 `?format=` 且未携带 `Accept` 请求头（或携带浏览器标准 `text/html` / `*/*`）时，默认返回格式化缩进的 `json`。

### 8 种输出格式对照表

所有经协商渲染的业务响应均自动附加响应头 `Vary: Accept`。

| 规范格式名 | 支持的后缀 / `?format=` 别名 | 匹配的 `Accept` 媒体类型 | 响应 `Content-Type` | 结构特点与安全防护说明 |
| :--- | :--- | :--- | :--- | :--- |
| `json` | `json` | `application/json`, `text/html`, `application/xhtml+xml`, `*/*` | `application/json; charset=utf-8` | 输出完整 `{data, meta}` 信封，2 空格缩进，不转义原生的音标与符号字符 |
| `text` | `text`, `txt`, `plain` | `text/plain` | `text/plain; charset=utf-8` | 纯文本排版（适合命令行 `curl`、终端欢迎语 MOTD），每个词条展示完整释义与首条例句 |
| `csv` | `csv` | `text/csv` | `text/csv; charset=utf-8` | 含表头的 RFC 4180 CSV；内置电子表格公式注入防护（CWE-1236），对以 `=`、`+`、`-`、`@`、`\t`、`\r` 开头的非空单元格自动前置单引号 `'` |
| `xml` | `xml` | `application/xml`, `text/xml` | `application/xml; charset=utf-8` | 带标准 XML 声明头，根节点为 `<response>`（含 `<data>` 与 `<meta>`）；XML 模式下省略动态键名映射字段 `exchange` |
| `yaml` | `yaml`, `yml` | `application/yaml`, `text/yaml`, `application/x-yaml` | `application/yaml; charset=utf-8` | 完整序列化 `{data, meta}` 信封，字段结构与 JSON 完全一致 |
| `markdown` | `markdown`, `md` | `text/markdown` | `text/markdown; charset=utf-8` | 输出带加粗词头、行内代码等级徽章、多级释义/例句列表及 `>` 引用块的双语笔记片段（适合 Obsidian / Notion 导入） |
| `svg` | `svg` | `image/svg+xml` | `image/svg+xml; charset=utf-8` | 生成 `560×210` 圆角矢量词卡（支持 `?theme=light` 与 `?theme=dark`），列表端点渲染首条记录，所有动态文本均经过 HTML 实体转义 |
| `js` | `js`, `javascript` | `application/javascript`, `text/javascript` | `application/javascript; charset=utf-8` | 输出零依赖自执行脚本，通过 `document.querySelector(select).textContent` 安全注入纯文本内容（不使用 `innerHTML`，杜绝 XSS） |

### 卡片与网页挂件嵌入示例

在 GitHub `README` 或个人主页直接嵌入深色模式今日词卡 SVG：

```markdown
![Open Daily English](http://localhost:10620/api/v1/daily.svg?theme=dark)
```

在静态网页或博客侧边栏通过 `<script>` 嵌入今日双语内容：

```html
<div id="daily-english-box" style="white-space: pre-wrap;"></div>
<script src="http://localhost:10620/api/v1/daily.js?select=%23daily-english-box" defer></script>
```

## 公共响应信封、响应头与缓存限流

### 标准响应信封（`Envelope`）

除探针（`/livez`、`/readyz`、`/healthz`）及非结构化纯视图格式（`text`、`csv`、`markdown`、`svg`、`js`）外，`json`、`yaml` 与 `xml` 格式均采用顶层 `{data, meta}` 信封结构：

```json
{
  "data": { "...": "业务载荷对象或数组" },
  "meta": {
    "dataset_version": 1,
    "server_date": "2026-11-29",
    "server_timezone": "Asia/Shanghai",
    "utc_offset": "+08:00",
    "next_rollover_in_sec": 41205,
    "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence."
  }
}
```

| `meta` 字段名 | 类型 | 出现条件 | 含义说明 |
| :--- | :--- | :--- | :--- |
| `dataset_version` | `uint64` | 始终返回 | 当前内存词库快照的版本号。ETL 完成语料切换和刊期引用修复后递增数据库版本，API 在下一次成功轮询后载入新快照（数据库重建后版本可能回到较小值） |
| `server_date` | `string` | 始终返回 | 服务端本地日期（`YYYY-MM-DD`） |
| `server_timezone` | `string` | 始终返回 | 服务端生效的 IANA 时区名称（默认 `Asia/Shanghai`） |
| `utc_offset` | `string` | 始终返回 | 当前时刻相对于 UTC 的偏移量（如 `+08:00`） |
| `next_rollover_in_sec` | `int64` | 仅当日 `/api/v1/daily` | 距离服务端本地次日 `00:00:00` 刊期自动切换的剩余秒数（`1`–`86400`） |
| `count` | `int` | 随机抽样结果非空时 | 本次实际返回的词条或名言条数 |
| `seed` | `string` | 显式传入非空 `seed` 时 | 回显客户端传入的确定性随机种子 |
| `fallback_from_date` | `string` | 历史日期发生近邻回退时 | 记录客户端原始请求但未单独落库的历史日期（`YYYY-MM-DD`） |
| `license_notice` | `string` | 始终返回 | 上游开源词典与双语语料的署名与许可证摘要 |

### 词条的 CEFR 等级来源

所有返回词条的接口都可在 `cefr` 旁返回 `cefr_source`：`cefrj`（CEFR-J）、`octanove`（Octanove）、`curated`（人工标注）或 `inferred`（推断）。数据库尚未执行迁移 004，或词条未记录来源时，JSON、YAML 和 XML 省略该字段。CSV 在原有列之后追加 `cefr_source`，无来源时该列为空。字段投影不影响等级和来源。

### 公共响应头与跨域（CORS）

| 响应头名称 | 示例值 | 说明 |
| :--- | :--- | :--- |
| `Vary` | `Accept`（经网关压缩时附加 `Accept-Encoding`） | 确保 CDN 与浏览器按协商格式分别缓存响应 |
| `X-Service-Version` | `vX.Y.Z` | 后端二进制编译版本号（发行版与根目录 `VERSION` 一致） |
| `X-Dataset-Version` | `1` | 当前生效的内存词库快照版本号 |
| `X-Server-Timezone` | `Asia/Shanghai` | 服务端时区标识 |
| `X-Content-Type-Options` | `nosniff` | 禁止客户端嗅探篡改响应 MIME 类型 |
| `Access-Control-Allow-Origin` | `*` | 默认允许任意前端跨域调用（可通过 `security.cors_allow_origin` 指定域名） |
| `Access-Control-Allow-Methods` | `GET, HEAD, OPTIONS` | 允许的跨域请求方法（`OPTIONS` 预检直接返回 `204 No Content`） |
| `Access-Control-Expose-Headers` | `X-Dataset-Version, X-Server-Timezone, X-Service-Version` | 允许浏览器脚本读取的自定义元数据头（开启应用层限流时同步暴露 `RateLimit-*` 与 `Retry-After`） |

### 分场景 `Cache-Control` 缓存策略

| 接口场景 | `Cache-Control` 响应头 | 设计说明 |
| :--- | :--- | :--- |
| 存活与就绪探针及所有 `4xx`/`5xx` 错误响应 | `no-store` | 健康状态与异常结果禁止任何中间层缓存 |
| `GET /api/v1/meta` | `public, max-age=60` | 60 秒短缓存，兼顾高频访问性能与热更新感知 |
| `GET /api/v1/daily`（当日刊期） | `public, max-age=<next_rollover_in_sec>` | 动态精确对齐至服务端本地午夜 `00:00:00` 准时失效 |
| `GET /api/v1/daily?date=YYYY-MM-DD`（返回请求日期自身的落库刊期） | `public, max-age=86400, immutable` | 已落库的历史刊期可缓存 24 小时
| `GET /api/v1/daily?date=YYYY-MM-DD`（回退或即时合成） | `public, max-age=60` | 短缓存，便于重新检查历史缺口或数据集更新 |
| `GET /api/v1/daily/history` | `public, max-age=300` | 5 分钟公共缓存 |
| `GET /api/v1/words/random` / `quotes/random`（未传 `seed`） | `no-store` | 真随机探索每次请求均需返回全新抽样结果 |
| `GET /api/v1/words/random` / `quotes/random`（携带 `seed`） | `public, max-age=86400` | 相同种子和筛选条件只在同一数据集版本（`meta.dataset_version`）内可复现，允许缓存 24 小时 |
| `GET /api/v1/dictionary/{word}`（命中词条，含旧别名） | `public, max-age=86400` | 单条词典释义缓存 24 小时 |

每日刊期、历史列表、元数据、词典查询（含旧别名）以及显式传入非空 `seed` 的随机抽样，成功时会附带 `ETag`。API 根据协商后的媒体类型和实际响应内容生成强校验标签；网关使用 Gzip 压缩时可能将其转换为弱标签。把收到的标签原样传给 `If-None-Match`；匹配时返回无响应体的 `304 Not Modified`，仍带有 `ETag`、`Cache-Control` 和 `Vary`。带倒计时的表示会随时间变化，因此标签也可能变化。错误和 `no-store` 响应不提供标签，也不返回 `304`。

### 限流策略说明

- **网关层限流（默认启用）**：`deployments/nginx/nginx.conf` 对 `/api/` 路径及三个探针配置了 `limit_req_zone`（单客户端 IP 平均 `25r/s`，瞬时突发 `burst=50 nodelay`）；超限时返回 HTTP `429`（`application/problem+json`）并附带 `Retry-After: 1`。
- **应用层限流（默认关闭）**：若需对外开放 `10621`，请先在 `configs/api.yaml` 中设置 `security.rate_limit.enabled: true`。若在 `web-gateway` 后启用限流，可用 `docker network inspect` 查看由可信服务独占的 Compose 子网并加入 `security.trusted_proxy_cidrs`；切勿加入公网网段。
- 默认按连接对端 IP 限流。对端可信时，从右向左检查 `X-Forwarded-For`，使用第一个非可信地址；整条链均可信时使用最左侧地址。遇到无效项就停止并保留上一个已确认的地址；超过 4 KiB 或 32 项时使用连接对端。始终忽略 `X-Real-IP`。
- 应用层限流响应包含 `RateLimit-Limit`、`RateLimit-Remaining`、`RateLimit-Reset`；返回 `429` 时还包含 `Retry-After`。最多记录 8192 个 IP；容量已满时，只有最久未使用的桶空闲至少 `burst / requests_per_second` 秒才腾出位置，否则新 IP 收到 `429` 和 `Retry-After: 1`。`/livez`、`/readyz` 和 `/healthz` 不计入应用层限流。

## 端点详细参考

> **严格参数白名单提示**：所有 `/api/v1/*` 端点均对 Query 参数名执行区分大小写的白名单校验，传入未在下表列出的未知参数名（如 `?foo=1`）将直接返回 `400 Invalid Query Parameter`。

### 请求 ID 与访问日志

每个 API 响应包含 `X-Request-ID`，可用它关联写入标准错误的 JSON 访问日志和请求错误日志。只有来自 `security.trusted_proxy_cidrs` 中可信代理的单个请求 ID 才会被采用，且必须为 1–64 个 ASCII 字符，只允许字母、数字、`.`、`_` 和 `-`；否则 API 生成随机 ID。Nginx 转发自己的请求 ID，不转发客户端提交的值。

### 存活与就绪探针

- `GET /livez` 只检查 API 进程是否正在响应请求，不访问数据库，成功时返回 `{"status":"ok"}`。
- `GET /readyz` 检查 MySQL 是否可达且词库快照是否已加载。数据库探测最多等待 2 秒；并发请求共享探测，成功或失败的结果均在进程内复用 1 秒。如果条件未满足，返回 `503 Service Unavailable`，响应不暴露内部错误详情。
- `GET /healthz` 是 `/readyz` 的兼容别名。

三个探针的响应均为 `Cache-Control: no-store`。就绪探针成功时的响应示例（`200 OK`）：

```json
{"status":"ok","version":"vX.Y.Z","dataset_version":1,"server_timezone":"Asia/Shanghai"}
```

### 内部指标：`GET /metrics`

从 Compose 宿主机抓取 `http://127.0.0.1:10621/metrics`。Compose 只把 API 端口发布到宿主机的 `127.0.0.1`；同网络中的监控容器也可直接访问 API。公网网关不代理此路径并返回 `404`。指标不受应用层限流，使用 Prometheus 文本格式 `text/plain; version=0.0.4`。

| 指标 | 类型与含义 |
| :--- | :--- |
| `ode_http_requests_total` | 计数器；按路由模板（`route`）、方法（`method`）和状态码（`status`）统计已完成的 API 请求 |
| `ode_http_request_duration_seconds` | 直方图；按路由模板统计耗时（秒） |
| `ode_dataset_version` | 量表；当前已加载的数据集版本，未加载时为 0 |
| `ode_snapshot_reload_failures_total` | 计数器；数据集版本检查或快照重载失败次数 |
| `ode_readiness_probe_failures_total` | 计数器；`/readyz` 和 `/healthz` 返回 `503` 的次数 |
| `ode_rate_limited_requests_total` | 计数器；应用层限流拒绝的请求数，不含 Nginx 拒绝的请求 |
| `go_goroutines` | 量表；存活 goroutine 数 |
| `go_memstats_heap_inuse_bytes` | 量表；活跃 Go 堆内存跨度占用的字节数 |

未匹配的请求归入 `route="unmatched"`，非标准 HTTP 方法归入 `method="OTHER"`；标签中不含原始 URL。

### 服务能力与词库全局统计：`GET /api/v1/meta`

返回服务运行版本、数据集版本与更新时间、词条/例句/名言库存规模、受支持的输出格式列表、各筛选维度的词条分布统计（`cefr_levels`、`pos_list`、`tags`、`quote_categories`）以及开源语料署名列表。

| 参数名 | 位置 | 类型 | 必填 / 默认值 | 说明 |
| :--- | :--- | :--- | :--- | :--- |
| `format` | Query | `string` | 否（默认协商为 `json`） | 输出格式，仅支持 `json` 或 `yaml`（别名 `yml`） |

请求示例：

```bash
curl -sS "http://localhost:10620/api/v1/meta?format=yaml"
```

### 每日双语一词与名言：`GET /api/v1/daily`

按服务端本地时区（默认 `Asia/Shanghai`）`00:00:00` 切换每日刊期。当日首次请求时使用 `HMAC-SHA256(daily_secret_salt, "daily:" + date)` 确定性抽取一词与一句名言。两者各自优先从近 365 天未展示的候选项中抽取；候选用尽后，选择最近一次展示日期最早的项。同一候选池至少有两项时，不会连续两天展示同一项。结果通过 `INSERT IGNORE` 幂等持久化至 `daily_editions` 表；只有抽中的词条和名言仍存在时才会写入，若旧快照抽到了已在全量导入中下线的记录，服务会重载一次快照后重试。

| 参数名 | 位置 | 类型 | 必填 / 默认值 | 取值范围与行为说明 |
| :--- | :--- | :--- | :--- | :--- |
| `date` | Query | `string` | 否（默认服务端今日） | 历史日期 `YYYY-MM-DD`，不得晚于服务端当前日期；若该历史日未单独落库但存在更早固化记录，则回退至最近一期并在 `meta.fallback_from_date` 标注原请求日期；若早于所有落库记录则按确定性种子即时合成 |
| `include` | Query | `string` | 否（默认返回全部字段） | 逗号分隔的词条投影字段：`ipa`, `senses`, `zh`, `en`, `examples`, `exchange`, `tags`（核心标识 `id`/`word`/`cefr`/`cefr_source`（如有）/`collins`/`oxford_3000`/`ngsl_tier` 始终保留） |
| `examples` | Query | `boolean` | 否（默认 `true`） | 是否加载双语例句（最多 3 条），可选 `true`/`1` 或 `false`/`0`；显式传入时覆盖 `include` 中的 `examples` 开关 |
| `ipa_variant` | Query | `string` | 否（默认 `both`） | 音标变体过滤：`both`（英美双音标）、`uk`（仅英式）、`us`（仅美式） |
| `format` | Query | `string` | 否（默认走 `Accept`） | 支持全部 8 种格式：`json`, `text`, `csv`, `xml`, `yaml`, `markdown`, `svg`, `js` |
| `theme` | Query | `string` | 否（默认 `light`） | 仅 `svg` 格式生效：`light`（浅色卡片）或 `dark`（深色卡片） |
| `select` | Query | `string` | 否（默认 `.open-daily-english`） | 仅 `js` 格式生效：目标挂载 DOM 元素的 CSS 选择器 |

多格式调用示例：

```bash
# 1. 获取今日双语精选 JSON
curl -sS "http://localhost:10620/api/v1/daily"

# 2. 通过路径后缀获取深色 SVG 词卡
curl -sS "http://localhost:10620/api/v1/daily.svg?theme=dark"

# 3. 通过 Accept 请求头获取权重最高的 Markdown 格式
curl -sS -H "Accept: text/csv;q=0.5, text/markdown;q=0.9" "http://localhost:10620/api/v1/daily"
```

JSON 响应示例（`200 OK`）：

```json
{
  "data": {
    "date": "2026-11-29",
    "server_tz": "Asia/Shanghai",
    "word": {
      "id": 1,
      "word": "serendipity",
      "ipa": {
        "uk": "/ˌser.ənˈdɪp.ə.ti/",
        "us": "/ˌser.ənˈdɪp.ə.t̬i/"
      },
      "cefr": "C1",
      "cefr_source": "octanove",
      "ngsl_tier": "NAWL",
      "collins": 3,
      "oxford_3000": true,
      "tags": ["ielts", "toefl", "gre", "nawl"],
      "exchange": {
        "s": "serendipities"
      },
      "senses": [
        {
          "pos": "n",
          "zh": "意外发现珍宝的运气；机缘巧合",
          "en": "the occurrence and development of events by chance in a happy or beneficial way",
          "source": "kaikki+oewn"
        }
      ],
      "examples": [
        {
          "en": "Finding that rare bilingual dictionary in a small bookshop was pure serendipity.",
          "zh": "在一家小书店淘到那本罕见的双语词典纯属机缘巧合。",
          "source": "curated_cc0",
          "attribution": "Open Daily English Curated Bilingual Corpus · CC0 1.0",
          "license": "CC0-1.0"
        }
      ]
    },
    "quote": {
      "id": 2,
      "en": "Chance favors only the prepared mind.",
      "zh": "机遇只偏爱有准备的头脑。",
      "author": "Louis Pasteur",
      "category": "wisdom",
      "source": "wikiquote",
      "attribution": "Wikiquote (Louis Pasteur) · CC BY-SA 4.0",
      "license": "CC-BY-SA-4.0"
    }
  },
  "meta": {
    "dataset_version": 1,
    "server_date": "2026-11-29",
    "server_timezone": "Asia/Shanghai",
    "utc_offset": "+08:00",
    "next_rollover_in_sec": 39600,
    "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence."
  }
}
```

### 近期固化每日刊期列表：`GET /api/v1/daily/history`

按日期倒序（`edition_date DESC`）返回截止 `before`（含当日）的已持久化每日英语列表。

| 参数名 | 位置 | 类型 | 必填 / 默认值 | 取值范围与行为说明 |
| :--- | :--- | :--- | :--- | :--- |
| `days` | Query | `integer` | 否（默认 `7`） | 返回的最大历史期数，取值范围 `1`–`30` |
| `before` | Query | `string` | 否（默认服务端今日） | 截止日期 `YYYY-MM-DD`（闭区间，含该日期，不得晚于服务端今日） |
| `format` | Query | `string` | 否（默认走 `Accept`） | 支持 `json`, `csv`, `xml`, `yaml`, `markdown`（共 5 种集合友好格式） |

请求示例：

```bash
curl -sS "http://localhost:10620/api/v1/daily/history?days=5&format=csv"
```

### 随机单词抽样：`GET /api/v1/words/random`

默认从可入选每日刊期的核心词池中均匀、无放回地抽词。若当前词库没有可入选每日刊期的词条，核心词池使用全词库。客户端若要恢复原来的全词库抽样，请传 `pool=all`。筛选只在选定词池内进行：同一维度内的多个值（逗号分隔）按 **OR** 匹配，跨维度按 **AND** 取交集；没有匹配时返回空数组 `[]`（HTTP `200`），不会换池。

| 参数名 | 位置 | 类型 | 必填 / 默认值 | 取值范围与行为说明 |
| :--- | :--- | :--- | :--- | :--- |
| `pool` | Query | `string` | 否（默认 `core`） | `core`（核心词池）或 `all`（全词库） |
| `count` | Query | `integer` | 否（默认 `1`） | 抽取词条数量，取值范围 `1`–`50`（候选池不足时返回全部匹配项） |
| `seed` | Query | `string` | 否（默认真随机） | 任意非空字符串种子（基于 `ChaCha8` 流密码 PRNG 在同一数据集版本、词池及筛选条件下复现抽样结果） |
| `cefr` | Query | `string` | 否（默认不限） | 逗号分隔的 CEFR 等级过滤：`A1`, `A2`, `B1`, `B2`, `C1`, `C2` |
| `pos` | Query | `string` | 否（默认不限） | 逗号分隔的词性过滤：`n`, `v`, `adj`, `adv`, `prep`, `pron`, `conj`, `interj`, `phrase` |
| `tag` | Query | `string` | 否（默认不限） | 逗号分隔的词书或核心词表标签（如 `cet4`, `cet6`, `ielts`, `toefl`, `gre`, `kaoyan`, `zk`, `gk`, `ngsl`, `nawl`, `bsl`；可通过 `/api/v1/meta` 查询实时列表） |
| `diff` | Query | `integer` | 否（默认 `0` 不限） | 综合难度档位 `0`–`5`（`1`: A1, `2`: A2/Collins≥4, `3`: B1/Collins=3, `4`: B2, `5`: C1–C2） |
| `min_len` | Query | `integer` | 否（默认 `0` 不限） | 词头最小字符长度 `0`–`64` |
| `max_len` | Query | `integer` | 否（默认 `0` 不限） | 词头最大字符长度 `0`–`64`（若同时大于 `0`，`min_len` 不得超过 `max_len`） |
| `include` | Query | `string` | 否（默认全部字段） | 逗号分隔的裁剪字段：`ipa`, `senses`, `zh`, `en`, `examples`, `exchange`, `tags` |
| `examples` | Query | `boolean` | 否（默认 `true`） | 是否返回双语例句（`true`/`1` 或 `false`/`0`） |
| `ipa_variant` | Query | `string` | 否（默认 `both`） | 音标偏好：`both`、`uk` 或 `us` |
| `format` | Query | `string` | 否（默认走 `Accept`） | 支持全部 8 种格式：`json`, `text`, `csv`, `xml`, `yaml`, `markdown`, `svg`, `js` |
| `theme` | Query | `string` | 否（默认 `light`） | 仅 `svg` 格式生效：`light` 或 `dark` |
| `select` | Query | `string` | 否（默认 `.open-daily-english`） | 仅 `js` 格式生效：目标挂载 DOM 选择器 |

请求示例：

```bash
# 抽取 3 个 C1/C2 级别的雅思形容词或名词，仅保留中文释义与美式音标，并通过 seed 固定结果
curl -sS "http://localhost:10620/api/v1/words/random?count=3&cefr=C1,C2&pos=n,adj&tag=ielts&include=ipa,zh&ipa_variant=us&seed=study-session-01"
```

### 随机双语名言抽样：`GET /api/v1/quotes/random`

在内存名言快照池上执行无放回均匀随机抽样，每条记录均携带作者、主题分类及开源署名信息。

| 参数名 | 位置 | 类型 | 必填 / 默认值 | 取值范围与行为说明 |
| :--- | :--- | :--- | :--- | :--- |
| `count` | Query | `integer` | 否（默认 `1`） | 抽取名言数量，取值范围 `1`–`20` |
| `seed` | Query | `string` | 否（默认真随机） | 确定性随机种子字符串 |
| `category` | Query | `string` | 否（默认不限） | 逗号分隔的主题分类过滤（如 `wisdom`, `learning`, `perseverance`；可通过 `/api/v1/meta` 的 `quote_categories` 查询） |
| `min_len` | Query | `integer` | 否（默认 `0` 不限） | 英文原文最小字符长度 `0`–`1000` |
| `max_len` | Query | `integer` | 否（默认 `0` 不限） | 英文原文最大字符长度 `0`–`1000` |
| `format` | Query | `string` | 否（默认走 `Accept`） | 支持全部 8 种格式：`json`, `text`, `csv`, `xml`, `yaml`, `markdown`, `svg`, `js` |
| `theme` | Query | `string` | 否（默认 `light`） | 仅 `svg` 格式生效：`light` 或 `dark` |
| `select` | Query | `string` | 否（默认 `.open-daily-english`） | 仅 `js` 格式生效：目标挂载 DOM 选择器 |

请求示例：

```bash
curl -sS "http://localhost:10620/api/v1/quotes/random?count=2&category=wisdom&format=text"
```

### 精准单词词典查询：`GET /api/v1/dictionary/{word}`

旧路径 `/api/v1/words/{word}` 仍可用，但已弃用。旧路径的 `random`（包括带格式后缀的请求）保留给随机抽样；查询单词 random 请用 `/api/v1/dictionary/random`。

优先按大小写精确匹配词头（如 `Polish` 和 `polish` 可分别命中不同词条）。若未命中，则只保留 ASCII 字母和数字并转为小写，以 `stripword` 回退检索；优先返回柯林斯星级较高的词条，星级相同时选择 ID 较小的词条。带重音和不带重音的拼写不一定匹配同一词条。

当路径末尾带有可识别的格式扩展名（如 `.svg`、`.md`、`.yaml`）时自动剥离后缀并切换输出格式；对于含点号缩写词（如 `e.g.`、`ph.d`），非格式后缀将安全保留为词头本身。

| 参数名 | 位置 | 类型 | 必填 / 默认值 | 取值范围与行为说明 |
| :--- | :--- | :--- | :--- | :--- |
| `word` | Path | `string` | **是** | 待查询的英文单词词头（需进行 URL 编码，如 `/api/v1/dictionary/resilience`） |
| `include` | Query | `string` | 否（默认全部字段） | 逗号分隔的裁剪字段：`ipa`, `senses`, `zh`, `en`, `examples`, `exchange`, `tags` |
| `examples` | Query | `boolean` | 否（默认 `true`） | 是否返回双语例句（`true`/`1` 或 `false`/`0`） |
| `ipa_variant` | Query | `string` | 否（默认 `both`） | 音标偏好：`both`、`uk` 或 `us` |
| `format` | Query | `string` | 否（默认走 `Accept`） | 支持 `json`, `text`, `markdown`, `xml`, `yaml`, `svg`（共 6 种） |
| `theme` | Query | `string` | 否（默认 `light`） | 仅 `svg` 格式生效：`light` 或 `dark` |

请求示例：

```bash
# 查询 resilience 并直接生成 SVG 词卡
curl -sS "http://localhost:10620/api/v1/dictionary/resilience.svg?theme=light"
```

## 错误处理与状态码速查

所有业务异常统一遵循 [RFC 9457 Problem Details for HTTP APIs](https://www.rfc-editor.org/rfc/rfc9457) 规范，响应 `Content-Type` 固定为 `application/problem+json; charset=utf-8` 且 `Cache-Control: no-store`。API 和网关的 `type` 始终为 `about:blank`；`title` 是简短、稳定的错误摘要：

```json
{
  "type": "about:blank",
  "title": "Future Date Forbidden",
  "status": 400,
  "detail": "requested date 2099-01-01 exceeds server local date 2026-11-29 (Asia/Shanghai)"
}
```

| HTTP 状态码 | 典型 `title` | 触发条件 | 客户端处理建议 |
| :--- | :--- | :--- | :--- |
| `400 Bad Request` | `Invalid Query Parameter` / `Unsupported Format` / `Future Date Forbidden` / `Invalid Count Parameter` / `Invalid CEFR Parameter` / `Invalid Pool Parameter` / `Invalid POS Parameter` / `Invalid Projection Parameter` | 传入未知参数名、显式请求的 `?format=` 或 `.ext` 后缀不受支持、日期超前于服务端今日、数值越界或枚举非法 | 根据 `detail` 提示修正查询参数后重试 |
| `404 Not Found` | `Word Not Found` | `/api/v1/dictionary/{word}` 未在词库中匹配到目标单词，或访问了不存在的路由路径 | 检查单词拼写与请求路径 |
| `405 Method Not Allowed` | `Method Not Allowed` | 使用了 `POST`、`PUT`、`DELETE`、`PATCH` 等非只读方法（响应附带 `Allow: GET, HEAD, OPTIONS`） | 改用 `GET` 或 `HEAD` 请求 |
| `406 Not Acceptable` | `Not Acceptable` | 客户端请求头 `Accept` 显式指定了当前端点不支持的媒体类型（如 `Accept: image/png`） | 改用受支持的 `Accept` 类型或移除该请求头 |
| `429 Too Many Requests` | `Too Many Requests` | 触发前置 Nginx 网关限流或应用层单 IP 令牌桶限流 | 读取响应头 `Retry-After`（秒）等待后退避重试 |
| `503 Service Unavailable` | `Database Unavailable` / `Snapshot Not Ready` | 外部 MySQL 连接异常或词库内存快照尚未完成初始化 | 检查外部数据库连通性并确认已执行 `etl-worker` 初始化词库 |
