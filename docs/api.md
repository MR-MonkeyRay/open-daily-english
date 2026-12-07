# Open Daily English 公共开放 API 接口文档

从端点速查表选择接口，再参考调用示例。查询参数、取值范围和响应结构以 [OpenAPI 契约](../api/openapi.yaml) 为准。

## 目录

- [服务概览与基础地址](#服务概览与基础地址)
- [双轨内容协商与输出格式](#双轨内容协商与输出格式)
- [公共响应信封、响应头与缓存限流](#公共响应信封响应头与缓存限流)
- [端点详细参考](#端点详细参考)
  - [存活与就绪探针](#存活与就绪探针)
  - [内部指标：`GET /metrics`](#内部指标get-metrics)
  - [服务能力与词库全局统计：`GET /api/v1/meta`](#服务能力与词库全局统计get-apiv1meta)
  - [公开用量与语料统计：`GET /api/v1/stats`](#公开用量与语料统计get-apiv1stats)
  - [每日双语一词与名言：`GET /api/v1/daily`](#每日双语一词与名言get-apiv1daily)
  - [近期固化每日刊期列表：`GET /api/v1/daily/history`](#近期固化每日刊期列表get-apiv1dailyhistory)
  - [按月刊期日历：`GET /api/v1/daily/calendar`](#按月刊期日历get-apiv1dailycalendar)
  - [随机单词抽样：`GET /api/v1/words/random`](#随机单词抽样get-apiv1wordsrandom)
  - [随机双语名言抽样：`GET /api/v1/quotes/random`](#随机双语名言抽样get-apiv1quotesrandom)
  - [模糊单词搜索与输入联想：`GET /api/v1/dictionary`](#模糊单词搜索与输入联想get-apiv1dictionary)
  - [精准单词词典查询：`GET /api/v1/dictionary/{word}`](#精准单词词典查询get-apiv1dictionaryword)
- [错误处理与状态码速查](#错误处理与状态码速查)

## 服务概览与基础地址

公共接口无需鉴权。使用 `GET` 获取数据、`HEAD` 只取响应头；Go API 对 `OPTIONS` 预检返回 `204`，对其他方法返回 `405` 并附带 `Allow: GET, HEAD, OPTIONS`。Nginx 网关可能在这些响应之前就返回 `429`。

| 访问入口 | 默认基础地址（Base URL） | 说明 |
| :--- | :--- | :--- |
| **Web 网关入口（推荐）** | `http://localhost:10620` | 托管门户和 `/openapi.yaml`，代理并限制 API 和探针请求 |
| **API 服务直连入口** | `http://127.0.0.1:10621` | Compose 使用宿主机网络，API 默认只监听 `127.0.0.1`；网关经 `127.0.0.1:10621` 转发 |

### 端点速查总表

| 端点路径 | 功能说明 | 允许的输出格式 | 支持 `.ext` 路径后缀 |
| :--- | :--- | :--- | :--- |
| `GET /livez` | 进程存活探针，不访问数据库 | 成功时固定 `json`（不包裹信封） | 否 |
| `GET /readyz`（别名 `/healthz`） | 检查 MySQL 连通性和词库快照是否已加载 | 成功时固定 `json`（不包裹信封） | 否 |
| `GET /api/v1/meta` | 服务版本、词库规模、服务端时区与筛选项统计 | `json`, `yaml` | 是（如 `/api/v1/meta.yaml`） |
| `GET /api/v1/stats` | 查看调用趋势、热门筛选与词条、语料规模和近期刊期 | `json`, `yaml` | 是（如 `/api/v1/stats.yaml`） |
| `GET /api/v1/daily` | 获取当日（或指定历史日期）的双语一词与名言 | `json`, `text`, `csv`, `xml`, `yaml`, `markdown`, `svg`, `js` | 是（如 `/api/v1/daily.svg`） |
| `GET /api/v1/daily/history` | 获取截止指定日期的近期已固化每日刊期列表 | `json`, `csv`, `xml`, `yaml`, `markdown` | 是（如 `/api/v1/daily/history.csv`） |
| `GET /api/v1/daily/calendar` | 按月列出已固化刊期的日期、单词与首条中文释义，供日历视图使用 | `json`, `csv`, `yaml` | 是（如 `/api/v1/daily/calendar.csv`） |
| `GET /api/v1/words/random` | 基于内存快照的多维过滤无放回随机抽词，默认使用核心词池 | `json`, `text`, `csv`, `xml`, `yaml`, `markdown`, `svg`, `js` | 是（如 `/api/v1/words/random.md`） |
| `GET /api/v1/quotes/random` | 基于内存快照的无放回随机双语名言与谚语抽样 | `json`, `text`, `csv`, `xml`, `yaml`, `markdown`, `svg`, `js` | 是（如 `/api/v1/quotes/random.txt`） |
| `GET /api/v1/dictionary` | 按规范化词头模糊搜索与输入联想（前缀优先、子串补足，不含例句） | 仅 `json`（按 `Accept` 协商，不支持 `?format=`） | 否 |
| `GET /api/v1/dictionary/{word}` | 按词头查询双语词卡，支持规范化拼写回退 | `json`, `text`, `markdown`, `xml`, `yaml`, `svg` | 是（如 `/api/v1/dictionary/serendipity.svg`） |
| `GET /api/v1/words/{word}` | 已弃用的词典查询别名，`random` 保留给随机抽样 | 同词典查询 | 是 |

## 双轨内容协商与输出格式

### 内容协商四级优先级

所有 `/api/v1/*` 业务端点均采用统一的双轨内容协商器，优先级从高到低依次为：

1. **URL 路径后缀 `.ext`（最高优先级）**：例如 `/api/v1/daily.svg` 锁定 `svg`，忽略 `?format=` 和 `Accept`。固定路径遇到未知后缀返回 `400 Bad Request`；词典查询保留未知后缀作为词头的一部分。已识别但当前端点不支持的格式后缀一律返回 `400`。
2. **显式查询参数 `?format=`**：空值（如 `?format=`）继续检查 `Accept`；非空值不区分大小写，允许前导点号和别名（如 `?format=.YML`）。若格式不受当前端点支持，返回 `400 Bad Request`。
3. **HTTP `Accept` 请求头（`q=` 质量权重）**：在当前端点接受的媒体类型中选择权重最高的一项；未标注权重时按 `1` 处理，同权重时取最左的一项。`q=0` 只跳过该项，例如 `application/json;q=0, */*;q=1` 仍选 JSON。`text/html`、`application/xhtml+xml` 和 `*/*` 均匹配 JSON。只有协商到达此步、且非空白的 `Accept` 没有可接受项时才返回 `406 Not Acceptable`。
4. **默认格式 `json`**：没有显式格式，且 `Accept` 缺省或仅含空白时返回 JSON。

### 8 种输出格式对照表

| 规范格式名 | 支持的后缀 / `?format=` 别名 | 匹配的 `Accept` 媒体类型 | 响应 `Content-Type` | 结构特点与安全防护说明 |
| :--- | :--- | :--- | :--- | :--- |
| `json` | `json` | `application/json`, `text/html`, `application/xhtml+xml`, `*/*` | `application/json; charset=utf-8` | 输出完整 `{data, meta}` 信封，2 空格缩进，不转义原生的音标与符号字符 |
| `text` | `text`, `txt`, `plain` | `text/plain` | `text/plain; charset=utf-8` | 纯文本排版（适合命令行 `curl`、终端欢迎语 MOTD），每个词条展示完整释义与首条例句 |
| `csv` | `csv` | `text/csv` | `text/csv; charset=utf-8` | 含表头的 CSV（LF 换行）；内置电子表格公式注入防护（CWE-1236），对以 `=`、`+`、`-`、`@`、`\t`、`\r` 开头的非空单元格自动前置单引号 `'` |
| `xml` | `xml` | `application/xml`, `text/xml` | `application/xml; charset=utf-8` | 以 `<?xml version="1.0" encoding="UTF-8"?>` 开头，根节点为 `<response>`；省略动态键名映射字段 `exchange` |
| `yaml` | `yaml`, `yml` | `application/yaml`, `text/yaml`, `application/x-yaml` | `application/yaml; charset=utf-8` | 完整序列化 `{data, meta}` 信封，字段结构与 JSON 完全一致 |
| `markdown` | `markdown`, `md` | `text/markdown` | `text/markdown; charset=utf-8` | 输出带加粗词头、行内代码等级徽章、多级释义/例句列表及 `>` 引用块的双语笔记片段（适合 Obsidian / Notion 导入） |
| `svg` | `svg` | `image/svg+xml` | `image/svg+xml; charset=utf-8` | 生成 `560×210` 圆角矢量词卡（支持 `?theme=light` 与 `?theme=dark`），列表端点渲染首条记录，所有动态文本均经过 HTML 实体转义 |
| `js` | `js`, `javascript` | `application/javascript`, `text/javascript` | `application/javascript; charset=utf-8` | 输出零依赖自执行脚本，通过 `document.querySelector(select).textContent` 安全注入纯文本内容（不解析为 HTML） |

### 卡片与网页挂件嵌入示例

在 GitHub README 或个人主页嵌入今日词卡时，将示例中的本机地址替换为读者可访问的网关地址：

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

`json`、`yaml` 和 `xml` 的业务响应包含 `data` 与 `meta`；XML 列表每项对应一个 `<data>`，列表为空时省略该元素。探针成功时返回不带信封的 JSON 对象。JSON 响应示例见[每日刊期](#每日双语一词与名言get-apiv1daily)；字段类型见 [OpenAPI 契约](../api/openapi.yaml)的 `ResponseMeta`。

- `dataset_version` 是 API 已加载的快照版本。ETL 修复刊期引用后递增数据库版本，API 在成功轮询后载入新快照；数据库重建后版本可能变小。词典查询在快照不可用时仍可查库，此时版本为 `0`。
- `server_date` 是服务端本地日期（`YYYY-MM-DD`）；`utc_offset` 是当前时刻相对于 UTC 的偏移量（如 `+08:00`）。
- `server_timezone` 是当前时区标识；可在 API 配置中指定，容器默认使用 `Asia/Shanghai`。
- `next_rollover_in_sec` 随 `/api/v1/daily` 返回，包括历史请求，表示距离服务端下次本地零点的秒数。
- `count` 是返回条数；每日刊期、历史列表、词典查询及随机抽样均设置此值，为 `0` 时省略。
- `seed` 回显随机端点去除首尾空白后的非空种子；`fallback_from_date` 记录触发历史日期回退的原请求日期。
- `license_notice` 是上游词典和语料的署名与许可证摘要；以各条记录的署名和许可证为准。

### 词条的 CEFR 等级来源

词条的 `cefr_source` 表示难度分级来源，取值见 [OpenAPI 契约](../api/openapi.yaml)的 `Word`。字段投影不影响等级和来源；支持 CSV 的词条接口在最后一列输出 `cefr_source`，无来源时该列为空。

### 公共响应头与跨域（CORS）

| 响应头名称 | 示例值 | 说明 |
| :--- | :--- | :--- |
| `Vary` | `Accept`（可缓存的业务响应另有 `Accept-Encoding`） | 确保 CDN 与浏览器按协商格式分别缓存响应 |
| `X-Service-Version` | `vX.Y.Z` | 后端二进制编译版本号（发行版与根目录 `VERSION` 一致） |
| `X-Dataset-Version` | `1` | 当前内存词库快照版本号；快照不可用时省略 |
| `X-Server-Timezone` | `Asia/Shanghai` | 服务端时区标识 |
| `X-Content-Type-Options` | `nosniff` | 禁止客户端嗅探篡改响应 MIME 类型 |
| `Access-Control-Allow-Origin` | `*` | 默认允许任意前端跨域调用（可通过 `security.cors_allow_origin` 指定域名） |
| `Access-Control-Allow-Methods` | `GET, HEAD, OPTIONS` | Go API 允许的跨域请求方法 |
| `Access-Control-Expose-Headers` | `X-Dataset-Version, X-Server-Timezone, X-Service-Version, ETag, X-Request-ID` | 允许浏览器脚本读取的响应头（开启应用层限流时同步暴露 `RateLimit-*` 与 `Retry-After`） |

### 分场景 `Cache-Control` 缓存策略

| 接口场景 | `Cache-Control` 响应头 | 设计说明 |
| :--- | :--- | :--- |
| 存活与就绪探针、API 的 Problem Details 错误 | `no-store` | 健康状态与异常结果禁止任何中间层缓存 |
| `GET /api/v1/meta` | `public, max-age=60` | 60 秒短缓存，兼顾高频访问性能与热更新感知 |
| `GET /api/v1/stats` | `public, max-age=300` | 后台周期刷新并缓存编码结果；请求不查询数据库 |
| `GET /api/v1/daily`（当日刊期） | `public, max-age=<next_rollover_in_sec>` | 动态精确对齐至服务端本地午夜 `00:00:00` 准时失效 |
| `GET /api/v1/daily?date=YYYY-MM-DD`（返回请求日期自身的落库刊期） | `public, max-age=86400, immutable` | 已落库的历史刊期可缓存 24 小时 |
| `GET /api/v1/daily?date=YYYY-MM-DD`（回退或即时合成） | `public, max-age=60` | 短缓存，便于重新检查历史缺口或数据集更新 |
| `GET /api/v1/daily/history` | `public, max-age=300` | 5 分钟公共缓存 |
| `GET /api/v1/daily/calendar` | `public, max-age=300` | 5 分钟公共缓存；跨越零点后当月会新增一期，客户端可用 `If-None-Match` 重新验证 |
| `GET /api/v1/words/random` / `quotes/random`（`seed` 未传、为空或仅含空白） | `no-store` | 每次重新抽样，结果可能重复 |
| `GET /api/v1/words/random` / `quotes/random`（`seed` 去除首尾空白后非空） | `public, max-age=86400` | 相同种子和筛选条件只在同一数据集版本（`meta.dataset_version`）内可复现，允许缓存 24 小时 |
| `GET /api/v1/dictionary`（模糊搜索） | `public, max-age=300` | 5 分钟公共缓存，兼顾输入联想响应速度与数据更新感知 |
| `GET /api/v1/dictionary/{word}`（命中词条，含旧别名） | `public, max-age=86400` | 单条词典释义缓存 24 小时 |

每日刊期、历史列表、元数据、公开统计、词典查询（含模糊搜索与旧别名）以及传入去除首尾空白后非空的 `seed` 的随机抽样，成功时会附带 `ETag`。API 根据协商后的媒体类型和实际响应内容生成强校验标签；网关使用 Gzip 压缩时可能将其转换为弱标签。把收到的标签原样传给 `If-None-Match`；匹配时返回无响应体的 `304 Not Modified`，仍带有 `ETag`、`Cache-Control` 和 `Vary`。带倒计时的表示会随时间变化，因此标签也可能变化。错误和 `no-store` 响应不提供标签，也不返回 `304`。

### 限流策略说明

- **网关层限流（默认启用）**：`deployments/nginx/nginx.conf` 对 `/api/` 路径及三个探针配置了 `limit_req_zone`（单客户端 IP 平均 `25r/s`，瞬时突发 `burst=50 nodelay`）；超限时返回 HTTP `429`（`application/problem+json`）并附带 `Retry-After: 1` 和 `X-Request-ID`，两者均对跨域脚本暴露。
- **应用层限流（默认关闭）**：若需对外开放 `10621`，请先在 `configs/api.yaml` 中设置 `security.rate_limit.enabled: true`。若在 `web-gateway` 后启用限流，请把网关所在的本机回环地址 `127.0.0.1/32` 加入 `security.trusted_proxy_cidrs`（Compose 使用宿主机网络）；切勿加入公网网段。
- 默认按连接对端 IP 限流。对端可信时，从右向左检查 `X-Forwarded-For`，使用第一个非可信地址；整条链均可信时使用最左侧地址。遇到无效项就停止并保留上一个已确认的地址；超过 4 KiB 或 32 项时使用连接对端。始终忽略 `X-Real-IP`。
- 应用层限流响应包含 `RateLimit-Limit`、`RateLimit-Remaining`、`RateLimit-Reset`；返回 `429` 时还包含 `Retry-After`。最多记录 8192 个 IP；容量已满时，只有最久未使用的桶空闲至少 `burst / requests_per_second` 秒才腾出位置，否则新 IP 收到 `429` 和 `Retry-After: 1`。`/livez`、`/readyz` 和 `/healthz` 不计入应用层限流。

## 端点详细参考

> **严格参数白名单提示**：Go API 在业务端点对查询参数名执行区分大小写的白名单校验。传入 [OpenAPI 契约](../api/openapi.yaml)未列出的参数名（如 `?foo=1`），Go 返回 `400 Invalid Query Parameter`。

### 请求 ID 与访问日志

每个 API 响应包含 `X-Request-ID`，可用它关联写入标准错误的 JSON 访问日志和请求错误日志。只有来自 `security.trusted_proxy_cidrs` 中可信代理的单个请求 ID 才会被采用，且必须为 1–64 个 ASCII 字符，只允许字母、数字、`.`、`_` 和 `-`；否则 API 生成随机 ID。Nginx 转发自己的请求 ID，不转发客户端提交的值。

### 存活与就绪探针

- `GET /livez` 只检查 API 进程是否正在响应请求，不访问数据库，成功时返回 `{"status":"ok"}`。
- `GET /readyz` 检查 MySQL 是否可达且词库快照是否已加载。数据库探测最多等待 2 秒；并发请求共享探测，成功或失败的结果均在进程内复用 1 秒。如果条件未满足，返回 `503 Service Unavailable` 和 Problem Details，不暴露内部错误详情。
- `GET /healthz` 是 `/readyz` 的兼容别名。

Go API 的三个探针均忽略查询参数并返回 `Cache-Control: no-store`；探针上的 `429` 仅由 Nginx 网关返回。就绪探针成功时的响应示例（`200 OK`）：

```json
{"status":"ok","version":"vX.Y.Z","dataset_version":1,"server_timezone":"Asia/Shanghai"}
```

### 内部指标：`GET /metrics`

从 Compose 宿主机抓取 `http://127.0.0.1:10621/metrics`。Compose 使用宿主机网络，API 默认只监听宿主机的 `127.0.0.1`；同样使用宿主机网络的监控容器也可直接访问。公网网关不代理此路径并返回 `404`。指标不受应用层限流，使用 Prometheus 文本格式 `text/plain; version=0.0.4`。

| 指标 | 类型与含义 |
| :--- | :--- |
| `ode_http_requests_total` | 计数器；按路由模板（`route`）、方法（`method`）和状态码（`status`）统计已完成的 API 请求 |
| `ode_http_request_duration_seconds` | 直方图；按路由模板统计耗时（秒） |
| `ode_dataset_version` | 量表；当前已加载的数据集版本，未加载时为 0 |
| `ode_snapshot_reload_failures_total` | 计数器；数据集版本检查或快照重载失败次数 |
| `ode_readiness_probe_failures_total` | 计数器；`/readyz` 和 `/healthz` 返回 `503` 的次数 |
| `ode_rate_limited_requests_total` | 计数器；应用层限流拒绝的请求数，不含 Nginx 拒绝的请求 |
| `ode_usage_stats_save_failures_total` | 计数器；用量统计文件保存失败次数 |
| `ode_usage_stats_load_failures_total` | 计数器；用量统计文件加载失败次数 |
| `ode_usage_stats_dropped_total` | 计数器；因校验或桶上限被舍弃的统计增量数，不是请求数 |
| `go_goroutines` | 量表；存活 goroutine 数 |
| `go_memstats_heap_inuse_bytes` | 量表；活跃 Go 堆内存跨度占用的字节数 |

未匹配的请求归入 `route="unmatched"`，非标准 HTTP 方法归入 `method="OTHER"`；标签中不含原始 URL。

### 服务能力与词库全局统计：`GET /api/v1/meta`

返回服务运行版本、数据集版本与更新时间、词条/例句/名言库存规模、受支持的输出格式列表、筛选项统计（`cefr_levels`、`pos_list`、`tags`、`quote_categories`）以及开源语料署名列表。

请求示例：

```bash
curl -sS "http://localhost:10620/api/v1/meta?format=yaml"
```

### 公开用量与语料统计：`GET /api/v1/stats`

打开统计页或制作监控面板时，调用这个无需鉴权的接口即可取得调用趋势、热门筛选与词条、当前语料规模及最近刊期。`range` 只改变 `data.usage.summary`；省略时使用 `7d`，重复指定返回 `400`。JSON 与 YAML 的响应均可使用强 `ETag` 重新验证。

```bash
curl -sS "http://localhost:10620/api/v1/stats?range=7d"
```

统计只计入到达 Go 服务、返回 `2xx` 的 `GET` 业务请求：每日刊期、历史与日历、随机单词与名言、词典搜索和词典查询（旧别名计入词典查询）。`HEAD`、`304`、错误响应、探针、`/metrics`、`/api/v1/meta` 和统计接口自身均不计数。统计数据只保存聚合桶，不保存 IP、User-Agent、请求 ID、原始路径或搜索文本。

计数是趋势估计：缓存命中可能绕过 Go 服务，后台刷新有延迟，意外停机可能丢失尚未落盘的增量。已覆盖的停机时段显示为 `0`。小时桶默认保留 168 小时，日期桶默认保留 400 天；完全早于采集覆盖范围的桶显示为 `null`。

服务端时区变更后，已有日期桶按原时区归档，不会重新划分，因此跨时区变更的日期级统计为近似值。

| `range` | 窗口（服务端本地时区） | 粒度与点数 |
| :--- | :--- | :--- |
| `24h` | 截至当前小时的滚动 24 小时 | 小时，24 点 |
| `3d` | 截至当前小时的滚动 72 小时 | 小时，72 点 |
| `today` | 今日 `00:00` 至生成时刻 | 小时，含当前小时；夏令时日可能为 23 或 25 点 |
| `7d`, `14d`, `30d`, `90d`, `180d` | 含今天在内的最近 N 个本地日历日 | 日期，N 点 |
| `1y` | 含今天在内的最近 365 个本地日历日 | 日期，365 点 |
| `week` | 本周一 `00:00` 至生成时刻 | 日期，1–7 点 |
| `month` | 本月 1 日 `00:00` 至生成时刻 | 日期，1–31 点 |
| `year` | 本年 1 月 1 日 `00:00` 至生成时刻 | 日期，1–366 点 |

#### 按相同进度比较上一周期

`data.usage.summary` 的 `previous_start` 和 `previous_end` 是带服务端本地偏移量的 RFC 3339 时间，标出用于估算 `previous_total_requests` 的比较窗口（含起点、不含终点）。例如周二 10:30 的本周统计，与上周一零点到上周二 10:30 比较，而不是与完整的上周比较。

| `range` | 比较窗口 |
| :--- | :--- |
| `24h`, `3d` | 当前窗口起止时刻各向前移实际 24 或 72 小时 |
| `7d`, `14d`, `30d`, `90d`, `180d`, `1y` | 起点向前移 N 个本地日历日；终点是 N 天前的同一本地钟点（`1y` 的 N 为 365） |
| `today` | 昨日零点至同一本地钟点 |
| `week` | 上周一零点至上周同一星期几、同一本地钟点 |
| `month` | 上月 1 日零点至上月同一日号、同一本地钟点；若上月没有该日号，则比较整个上月 |
| `year` | 去年 1 月 1 日零点至去年同一月日、同一本地钟点；若今天是 2 月 29 日且去年非闰年，则比较至去年 2 月 28 日结束 |

滚动小时窗口的最后一桶按当前小时桶已过去的时长除以 1 小时折算；若半小时夏令时切换使比较起点落在首桶内，首桶也按窗口内的时长占比折算。日历窗口（含 `today`）的最后一天用日期桶的 `hour_of_day` 估算：累加钟点前的整小时，再按当前钟点内已过去的比例折算该小时；比较整月或至 2 月 28 日结束时不折算。合计取最近整数。日历窗口按本地日期计算；遇到重复的本地钟点，终点取第一次出现的时刻，遇到不存在的钟点，取跳变后的首个时刻。

比较窗口只要有一部分早于首次采集、超出保留期，或早于小时粒度的覆盖下限，这三个字段就都为 `null`；此时不应显示变化幅度。

热门筛选和热门词条每类最多返回 10 项，并要求至少跨两个聚合桶出现。小时粒度窗口还要求合计至少 3 次，日期粒度窗口要求合计至少 5 次。随机词筛选值（CEFR、标签）来自固定白名单，只用于排行，不设每个值的命中次数上限。热门词条仅统计核心每日词池中的词典查询，排名前按刷新时的词库快照剔除已移除或不再符合资格的词条；词库重载后，榜单最多滞后一个统计刷新周期。

没有符合每日抽样资格的词条时，每日抽样回退到全词库，`corpus.daily_pool_word_count` 等于 `corpus.word_count`，热门词条不采集且榜单为空。

每个 API 实例在内存中维护统计，并按 `stats.flush_interval` 原子更新自己的 `stats.data_file` JSON 文件；实例之间不能共享文件。后台按 `stats.refresh_interval`（默认 10 分钟）生成用量视图并刷新刊期摘要，请求路径不访问数据库。刊期摘要在首次成功读取前为 `null`，之后刷新失败时保留上一份结果。`persistence` 为 `file`、未配置文件时的 `memory`（计数在进程重启时丢失），或文件读写失败后继续使用内存统计的 `degraded`。

### 每日双语一词与名言：`GET /api/v1/daily`

按服务端本地时区在 `00:00:00` 切换每日刊期。服务启动和跨越零点时会尝试预生成；未生成时，当日查询会补齐。首次生成时使用 `HMAC-SHA256(daily_secret_salt, "daily:" + date)` 确定性抽取一词与一句名言。两者各自优先从近 365 天未展示的候选项中抽取；候选用尽后，选择最近一次展示日期最早的项。各候选池不变且至少有两项时，相隔不超过 365 天的相邻落库刊期不会重复选中同一项。结果通过 `INSERT IGNORE` 幂等持久化至 `daily_editions` 表；只有抽中的词条和名言仍存在时才会写入，若旧快照抽到了已在全量导入中下线的记录，服务会重载一次快照后重试。

若指定的历史日期没有落库，则返回截至该日期最近的一期，并以 `meta.fallback_from_date` 回显请求日期。同一缺口内的多个日期可能回退到同一期。若没有更早刊期，则按请求日期、`daily_secret_salt` 和当前候选池确定性合成，不参考展示历史，也不写入历史。

返回音标时，`ipa_variant=uk` 选英式，`us` 选美式，`both`（默认）保留两种已有音标。

多格式调用示例：

```bash
# 1. 获取今日双语精选 JSON
curl -sS "http://localhost:10620/api/v1/daily"

# 2. 通过路径后缀获取深色 SVG 词卡
curl -sS "http://localhost:10620/api/v1/daily.svg?theme=dark"

# 3. 通过 Accept 请求头获取权重最高的 Markdown 格式
curl -sS -H "Accept: text/csv;q=0.5, text/markdown;q=0.9" "http://localhost:10620/api/v1/daily"
```

JSON 响应示例（`200 OK`，仅示意结构与字段值）：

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
      "cefr_source": "curated",
      "collins": 2,
      "tags": ["ielts", "toefl", "gre"],
      "exchange": {
        "s": "serendipities"
      },
      "senses": [
        {
          "pos": "n",
          "zh": "意外发现珍奇事物的本领；机缘巧合",
          "en": "the occurrence and development of events by chance in a happy or beneficial way",
          "source": "kaikki+oewn"
        }
      ],
      "examples": [
        {
          "en": "Finding that rare bilingual edition in a tiny bookstore was pure serendipity.",
          "zh": "在一家小书店里淘到那本罕见的双语版纯属机缘巧合。",
          "source": "curated_cc0",
          "attribution": "Open Daily English Curated Bilingual Corpus · CC0 1.0",
          "license": "CC0-1.0"
        }
      ]
    },
    "quote": {
      "id": 1,
      "en": "Fortune favors the prepared mind.",
      "zh": "机遇偏爱有准备的头脑。",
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
    "count": 1,
    "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence."
  }
}
```

### 近期固化每日刊期列表：`GET /api/v1/daily/history`

按日期倒序返回截至 `before`（含该日期）的已落库刊期。`days` 限制返回的期数，不是回溯的天数。查询截至今天的历史时，会先尝试补齐今天的刊期。

请求示例：

```bash
curl -sS "http://localhost:10620/api/v1/daily/history?days=5&format=csv"
```

### 按月刊期日历：`GET /api/v1/daily/calendar`

按日期升序返回 `month`（`YYYY-MM`，默认服务端当月）内已落库的刊期，每期只含日期、词头、CEFR 等级和首条中文释义，完整词卡用 `/api/v1/daily?date=` 获取。没有刊期的日期不出现在列表中，不会回退或即时合成。`first_date` 和 `last_date` 是截至服务端今日最早和最晚的已落库刊期日期，可用于限定可翻阅的月份；尚无刊期时省略。

`month` 晚于服务端当月或格式不符时返回 `400`。查询当月时会先尝试补齐当日刊期。`meta.count` 为本月返回的期数。CSV 列为 `date,word,cefr,zh_def`。

请求示例：

```bash
curl -sS "http://localhost:10620/api/v1/daily/calendar?month=2026-12"
curl -sS "http://localhost:10620/api/v1/daily/calendar.csv?month=2026-11"
```

JSON 响应示例（`200 OK`，仅示意结构与字段值）：

```json
{
  "data": {
    "month": "2026-12",
    "first_date": "2026-11-20",
    "last_date": "2026-12-06",
    "days": [
      { "date": "2026-12-05", "word": "ephemeral", "cefr": "C2", "zh": "短暂的；瞬息的" },
      { "date": "2026-12-06", "word": "serendipity", "cefr": "C1", "zh": "机缘巧合" }
    ]
  },
  "meta": {
    "dataset_version": 1,
    "server_date": "2026-12-06",
    "server_timezone": "Asia/Shanghai",
    "utc_offset": "+08:00",
    "count": 2,
    "license_notice": "..."
  }
}
```

### 随机单词抽样：`GET /api/v1/words/random`

默认从可入选每日刊期的核心词池中均匀、无放回地抽词。若当前词库没有可入选每日刊期的词条，核心词池使用全词库。客户端若要恢复原来的全词库抽样，请传 `pool=all`。筛选只在选定词池内进行：同一维度内的多个值（逗号分隔）按 **OR** 匹配，跨维度按 **AND** 取交集；没有匹配时，JSON 响应的 `data` 为空数组（HTTP `200`），不会换池。可通过 `/api/v1/meta` 获取当前词性、等级和标签统计。

请求示例：

```bash
# 固定种子，抽取最多 3 个 C1/C2 级别的雅思形容词或名词
# 返回中文释义和美式音标，同时保留 ID、词头、已有分级和分类信息，以及释义的词性和已有来源
curl -sS "http://localhost:10620/api/v1/words/random?count=3&cefr=C1,C2&pos=n,adj&tag=ielts&include=ipa,zh&ipa_variant=us&seed=study-session-01"
```

### 随机双语名言抽样：`GET /api/v1/quotes/random`

从符合筛选条件的名言中均匀、无放回地抽样。主题分类可查 `/api/v1/meta` 的 `quote_categories`；JSON、YAML 和 XML 每条记录均包含作者、分类和署名。

请求示例：

```bash
curl -sS "http://localhost:10620/api/v1/quotes/random?count=2&category=wisdom&format=text"
```

### 模糊单词搜索与输入联想：`GET /api/v1/dictionary`

面向实时输入联想的轻量模糊搜索接口，仅支持 `json` 输出（按 `Accept` 请求头协商；不支持 `?format=` 与 `.ext` 路径后缀；当非空白 `Accept` 不接受 JSON 时返回 `406 Not Acceptable`）。查询参数白名单仅允许：

- `q`（必填）：搜索关键词，去除首尾空白后须包含至少 3 个 ASCII 字母（`a-z` / `A-Z`），否则返回 `400 Bad Request`。检索时仅保留 ASCII 字母与数字并转为小写，作为规范化 `stripword`（`sw`）进行匹配。
- `limit`（可选）：最大返回条数，整数 `1–20`，默认 `8`。
- `ipa_variant`（可选）：音标变体筛选，支持 `both`（默认）、`us`、`uk`。

匹配与排序规则（按 `sw` 索引执行两段式查询并去重）：

1. **前缀匹配优先**：先查询 `sw LIKE '<sw>%'`，按「规范化完全匹配（`sw = <sw>`）优先 → 柯林斯星级降序（`collins DESC`）→ 词头字符长度升序（`CHAR_LENGTH(word) ASC`）→ 词条 ID 升序（`id ASC`）」排序。
2. **子串匹配补足**：若前缀结果不足 `limit`，再查询 `sw LIKE '%<sw>%' AND sw NOT LIKE '<sw>%'` 补齐剩余名额，按 `collins DESC`、`CHAR_LENGTH(word) ASC`、`id ASC` 排序后拼接在前缀结果之后。

为控制联想查询延迟，返回词条**不包含例句（`examples`）**；无匹配项时返回空数组（HTTP `200`）。响应附带 `Cache-Control: public, max-age=300` 与强 `ETag`。

请求示例：

```bash
curl -sS "http://localhost:10620/api/v1/dictionary?q=ser&limit=5&ipa_variant=us"
```

JSON 响应示例（`200 OK`）：

```json
{
  "data": [
    {
      "id": 1,
      "word": "serendipity",
      "ipa": {
        "us": "/ˌser.ənˈdɪp.ə.t̬i/"
      },
      "cefr": "C1",
      "cefr_source": "curated",
      "senses": [
        {
          "pos": "n",
          "zh": "意外发现珍奇事物的本领；机缘巧合",
          "en": "the occurrence and development of events by chance in a happy or beneficial way",
          "source": "kaikki+oewn"
        }
      ]
    }
  ],
  "meta": {
    "dataset_version": 1,
    "server_date": "2026-11-29",
    "server_timezone": "Asia/Shanghai",
    "utc_offset": "+08:00",
    "count": 1,
    "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence."
  }
}
```

### 精准单词词典查询：`GET /api/v1/dictionary/{word}`

旧路径 `/api/v1/words/{word}` 仍可用，但已弃用。旧路径的 `random`（包括带格式后缀的请求）保留给随机抽样；查询单词 random 请用 `/api/v1/dictionary/random`。

优先按词头列的排序规则匹配。新库及应用迁移 001 的旧库使用 `utf8mb4_bin`（如 `Polish` 和 `polish` 可分别命中不同词条）。若未命中，则只保留 ASCII 字母和数字并转为小写，以 `stripword` 回退检索；优先返回柯林斯星级较高的词条，星级相同时选择 ID 较小的词条。带重音和不带重音的拼写不一定匹配同一词条。

词典查询剥离已识别且受支持的格式后缀（如 `.svg`、`.md`、`.yaml`）并切换输出格式；已识别但不支持的后缀（如 `.csv`）返回 `400`。无法识别的后缀仍是词头的一部分，例如 `e.g.` 和 `ph.d`。

请求示例：

```bash
# 查询种子词库中的 serendipity 并生成 SVG 词卡
curl -sS "http://localhost:10620/api/v1/dictionary/serendipity.svg?theme=light"
```

## 错误处理与状态码速查

API 的业务错误与网关的限流错误采用 [RFC 9457 Problem Details](https://www.rfc-editor.org/rfc/rfc9457)。API 返回 `application/problem+json; charset=utf-8` 和 `Cache-Control: no-store`，网关限流使用 `application/problem+json`。示例：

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
| `400 Bad Request` | `Invalid Query Parameter` / `Unsupported Format` / `Future Date Forbidden` / `Invalid Count Parameter` / `Invalid CEFR Parameter` / `Invalid Pool Parameter` / `Invalid POS Parameter` / `Invalid Projection Parameter` | 未知参数名、不受支持的显式格式（非空 `?format=`、固定路径后缀或词典已识别的后缀）、日期超前于服务端今日、数值越界或枚举非法 | 根据 `detail` 提示修正请求后重试 |
| `404 Not Found` | `Word Not Found` | 词典未匹配到目标单词；未匹配 API 路由的 404 不使用此错误结构 | 检查单词拼写与请求路径 |
| `405 Method Not Allowed` | `Method Not Allowed` | 使用了 `POST`、`PUT`、`DELETE`、`PATCH` 等非只读方法；响应头 `Allow` 列出可用方法 | 改用 `GET` 或 `HEAD` 请求 |
| `406 Not Acceptable` | `Not Acceptable` | 未指定显式格式，且非空白的 `Accept` 中没有当前端点可接受的项（如只指定 `image/png`） | 改用受支持的 `Accept` 类型或移除该请求头 |
| `429 Too Many Requests` | `Too Many Requests` | 触发 Nginx 网关限流或应用层单 IP 令牌桶限流 | 至少等待 `Retry-After` 指定的秒数再重试 |
| `500 Internal Server Error` | `Daily Resolution Error` / `Lookup Error` / `Response Encoding Error` 等 | 业务数据库查询或刊期生成失败，或缓冲编码失败；`no-store` 响应不会将编码失败转换为 `500` | 查看 API 日志，使用 `X-Request-ID` 定位请求 |
| `503 Service Unavailable` | `Database Unavailable` / `Snapshot Not Ready` | 就绪探针的 MySQL 连通性检查失败，或需要词库快照的端点尚未加载快照 | 按错误检查数据库连通性或词库初始化状态 |
