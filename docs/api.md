# Open Daily English HTTP API 参考手册

本文档定义 Open Daily English **`v0.2.1`** 的公共 HTTP API 契约，与仓库内的 OpenAPI 3.1 规范 [`api/openapi.yaml`](../api/openapi.yaml)（网关同步发布于 `GET /openapi.yaml`，`application/yaml`，`max-age=3600`）一一对应。

## 目录

- [1. 基础约定与通用响应头](#1-基础约定与通用响应头)
- [2. 内容协商与 8 种输出格式](#2-内容协商与-8-种输出格式)
- [3. 响应信封与通用参数](#3-响应信封与通用参数)
- [4. 接口参考](#4-接口参考)
  - [4.1 每日一词与名言](#41-每日一词与名言)
  - [4.2 历史刊期列表](#42-历史刊期列表)
  - [4.3 月度刊期日历](#43-月度刊期日历)
  - [4.4 随机单词抽样](#44-随机单词抽样)
  - [4.5 随机双语名言](#45-随机双语名言)
  - [4.6 词典模糊搜索](#46-词典模糊搜索)
  - [4.7 词典精确查词](#47-词典精确查词)
  - [4.8 服务与词库元数据](#48-服务与词库元数据)
  - [4.9 公开统计与词库年鉴](#49-公开统计与词库年鉴)
  - [4.10 运维探针与指标](#410-运维探针与指标)
- [5. 缓存、条件请求与限流](#5-缓存条件请求与限流)
- [6. 错误处理（RFC 9457）](#6-错误处理rfc-9457)

## 1. 基础约定与通用响应头

- **Base URL**：默认经前置网关 `http://localhost:10620` 访问（直连 Go 进程为 `http://127.0.0.1:10621`）；业务端点统一挂载于 `/api/v1`。
- **零鉴权只读**：无需任何凭据。仅支持 `GET`、`HEAD` 与 `OPTIONS`（`204 No Content`）；其他方法返回 `405 Method Not Allowed`（带 `Allow: GET, HEAD, OPTIONS`）。
- **查询参数白名单**：各业务端点仅接受文档声明的区分大小写参数名；传入未知参数名或无效查询编码（含非法百分号转义与未编码 `;` 分隔符）统一返回 `400 Invalid Query Parameter`。
- **编码与时区基准**：所有文本响应采用 `UTF-8`。自然日切分、未来日期/月份拦截、`next_rollover_in_sec` 与统计窗口边界均以 `server.timezone`（缺省沿用进程时区，容器默认 `Asia/Shanghai`）为准。

Go `api-server` 在所有响应（含 `OPTIONS` 预检、探针与 `4xx`/`5xx` 错误）中下发以下通用头；前置 Nginx 对所有网关响应附加 `Referrer-Policy` 与 `Permissions-Policy`，网关直接拦截生成的 `429` 则携带 `Retry-After: 1`、`X-Request-ID`、`Access-Control-Allow-Origin: *`、`Access-Control-Expose-Headers` 及上述安全头：

| 响应头 | 示例值 | 输出条件与说明 |
| :--- | :--- | :--- |
| `X-Service-Version` | `v0.2.1` | 当前运行的服务版本号（始终返回）。 |
| `X-Dataset-Version` | `42` | 当前活跃内存快照的 `dataset_meta.version`；**仅在内存快照指针尚未初始化时省略**（已初始化的空快照及对应 `503 Dataset Not Ready` 响应均输出 `0`）。 |
| `X-Server-Timezone` | `Asia/Shanghai` | 服务端活跃 IANA 时区名（始终返回）。 |
| `X-Request-ID` | `8f3b2c9a1d4e7f0a` | 请求追踪 ID（仅当直连对端命中 `security.trusted_proxy_cidrs` 且传入单值 1–64 位 `[A-Za-z0-9._-]` 时复用，否则随机生成）。 |
| `X-Content-Type-Options` | `nosniff` | 禁止客户端 MIME 嗅探（始终返回）。 |
| `Access-Control-*` | `*` | 始终返回 `Allow-Origin`、`Allow-Methods: GET, HEAD, OPTIONS`、`Allow-Headers: Accept, Content-Type, If-None-Match`、`Max-Age: 86400` 与 `Expose-Headers`（暴露自定义头、强 `ETag` 及启用应用层限流时的 `RateLimit-*`/`Retry-After`）。 |
| `ETag` / `Vary` | `"9f86d08..."` | 可缓存成功响应输出强 `ETag` 与 `Vary: Accept, Accept-Encoding`（`HEAD` 同步携带 `Content-Length`）；无 `seed` 的 `no-store` 随机接口仅输出 `Vary: Accept`；探针、`/metrics`、`OPTIONS` 与错误响应不输出两者。 |
| `RateLimit-Limit` / `Remaining` / `Reset` | `50` / `49` / `1` | 仅在开启 Go 应用层限流（`security.rate_limit.enabled: true`）且访问非豁免业务路由时输出；`Reset` 为下一个令牌可用前的秒数（向上取整，至少 `1`），超限时额外输出 `Retry-After`。 |

单次请求内的所有同步数据库操作（含连接池等待、查询与当日刊期补建）共享 `database.query_timeout`。省略时默认 `5s`；若 `server.write_timeout ≤ 5s` 则取写超时的一半。显式值须大于 `0` 且小于 `server.write_timeout`。网关对 `/api/*` 默认设 `10s` 代理读超时。超时沿用各端点的数据库错误响应。

## 2. 内容协商与 8 种输出格式

格式按以下优先级从高到低判定：

1. **路径后缀（`.ext`）**：除 `/api/v1/dictionary` 外均支持路径后缀（如 `/api/v1/daily.md`、`/api/v1/stats.yml`）。7 个固定业务端点携带任意 `.ext` 后缀时均**不再回退 `?format=` 或 `Accept`**（未知或不支持的后缀直接返回 `400 Unsupported Format`）；在 `/api/v1/dictionary/{word}` 中，未识别为格式名的后缀（如 `.net`）保留为词头，已识别为格式名但该端点不支持的后缀（`.csv`、`.js`、`.javascript`）同样返回 `400 Unsupported Format`。
2. **非空查询参数（`?format=`）**：无路径后缀且 `?format=` 非空串时生效（大小写不敏感，允许单个无前导空白的 `.` 前缀如 `.yml`；传空串 `?format=` 等同未传，继续走 `Accept`；传纯空白如 `?format=%20`、未知值或当前端点不支持的格式均返回 `400 Unsupported Format`）。
3. **`Accept` 请求头**：按 `q` 权重（`0 < q <= 1`，非法 `q` 或 `q=0` 跳过当前项，同权重取首项）匹配下表媒体类型；不支持 `text/*` 等子类型通配，显式声明类型均不匹配时返回 `406 Not Acceptable`。
4. **默认回退**：未提供上述任一指示，或 `Accept` 为空串/纯空白时默认输出 `json`。

> **模糊搜索路由注意**：`GET /api/v1/dictionary` 仅通过 `Accept` 协商输出 `json`。该路径不剥离格式后缀，访问 `/api/v1/dictionary.json` 会作为未注册路径返回 `404 page not found`（`text/plain`）；传入 `?format=json` 则触发白名单拦截返回 `400 Invalid Query Parameter`。

### 标准格式与媒体类型对照表

| 规范名 | 后缀 / `?format=` 别名 | 响应 `Content-Type` | `Accept` 接受的媒体类型 |
| :--- | :--- | :--- | :--- |
| `json` | `.json`, `json` | `application/json; charset=utf-8` | `application/json`, `text/html`, `application/xhtml+xml`, `*/*` |
| `text` | `.txt`, `text`, `txt`, `plain` | `text/plain; charset=utf-8` | `text/plain` |
| `csv` | `.csv`, `csv` | `text/csv; charset=utf-8` | `text/csv` |
| `xml` | `.xml`, `xml` | `application/xml; charset=utf-8` | `application/xml`, `text/xml` |
| `yaml` | `.yaml`, `.yml`, `yaml`, `yml` | `application/yaml; charset=utf-8` | `application/yaml`, `text/yaml`, `application/x-yaml` |
| `markdown` | `.md`, `markdown`, `md` | `text/markdown; charset=utf-8` | `text/markdown` |
| `svg` | `.svg`, `svg` | `image/svg+xml; charset=utf-8` | `image/svg+xml` |
| `js` | `.js`, `js`, `javascript` | `application/javascript; charset=utf-8` | `application/javascript`, `text/javascript` |

### 端点 × 格式支持矩阵

| 端点 | `json` | `text` | `csv` | `xml` | `yaml` | `markdown` | `svg` | `js` |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `GET /api/v1/daily` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `GET /api/v1/daily/history` | ✅ | — | ✅ | ✅ | ✅ | ✅ | — | — |
| `GET /api/v1/daily/calendar` | ✅ | — | ✅ | — | ✅ | — | — | — |
| `GET /api/v1/words/random` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `GET /api/v1/quotes/random` | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |
| `GET /api/v1/dictionary` | ✅（仅 `Accept`） | — | — | — | — | — | — | — |
| `GET /api/v1/dictionary/{word}` | ✅ | ✅ | — | ✅ | ✅ | ✅ | ✅ | — |
| `GET /api/v1/meta` | ✅ | — | — | — | ✅ | — | — | — |
| `GET /api/v1/stats` | ✅ | — | — | — | ✅ | — | — | — |

### 非 JSON 格式渲染契约

- **CSV 列头与公式注入防护**：所有非空单元格若首字节为 `=`、`+`、`-`、`@`、`\t` 或 `\r`，自动前置单引号 `'`（防范 CWE-1236 表格公式注入）。各端点固定表头如下：
  - `/api/v1/daily.csv`：`date,word,ipa_uk,ipa_us,cefr,pos,zh_def,en_def,quote_en,quote_zh,quote_author,cefr_source`（取首条释义，不含例句列）
  - `/api/v1/daily/history.csv`：`date,word,cefr,pos,zh_def,quote_en,quote_zh,quote_author,cefr_source`
  - `/api/v1/daily/calendar.csv`：`date,word,cefr,zh_def`
  - `/api/v1/words/random.csv`：`word,ipa_uk,ipa_us,cefr,pos,zh_def,en_def,tags,example_en,example_zh,cefr_source`（`tags` 以 `|` 连接，取首条释义与首条例句）
  - `/api/v1/quotes/random.csv`：`id,en,zh,author,category,attribution`
- **Plain Text / JavaScript 与 Markdown**：`text` 输出全部释义但至多附**首条**双语例句，`js` 将该纯文本经 `el.textContent` 安全注入目标 DOM 节点（零 `innerHTML`），两者均移除语料中的 C0/C1 控制字符（保留换行与制表符）；`markdown` 输出全部释义与最多 `3` 条带 `attribution` 的例句，对语料转义 Markdown/HTML 标记、移除 C0/C1 控制字符并将行内换行与制表符转为空格。
- **SVG 矢量卡片（`560×210`）**：`daily.svg` 渲染当日词与名言，底栏为 `quote.zh · quote.license`；`words/random.svg` 与 `quotes/random.svg` 仅渲染返回列表的**首条记录**（`words/random.svg` 有例句时底栏显示首条英文例句，无例句为 `open-daily-english`；`quotes/random.svg` 底栏显示 `attribution`）；`dictionary/{word}.svg` 不渲染例句，底栏固定为 `open-daily-english`。SVG 动态文本均经 XML 转义并将非法控制符替换为 `U+FFFD`。

## 3. 响应信封与通用参数

### JSON / YAML / XML 响应信封

- **`json` / `yaml`**：统一包裹为 `{ "data": ..., "meta": { ... } }`。
- **`xml`**：带 `<?xml version="1.0" encoding="UTF-8"?>` 头，根元素为 `<response><data>...</data><meta>...</meta></response>`。列表端点（`daily/history`、`words/random`、`quotes/random`）在 `<response>` 下重复输出多个同级 `<data>` 节点（空列表不输出 `<data>`）；词条内列表分别嵌套为 `<tags><tag>`、`<senses><sense>`、`<examples><example>`（每条例句含非空可选字段 `audio_url` 时一并输出，空时省略）；**`Word.exchange` 标记了 `xml:"-"`，在 XML 响应中始终省略**。

| `meta` 字段 | 类型 | 出现条件 | 说明 |
| :--- | :--- | :--- | :--- |
| `dataset_version` | `uint64` | 始终返回 | 当前响应依据的内存词库版本号（`dataset_meta.version`）。 |
| `server_date` | `string` | 始终返回 | 服务端时区下的当前本地日期（`YYYY-MM-DD`）。 |
| `server_timezone` / `utc_offset` | `string` | 始终返回 | 服务端 IANA 时区名（如 `"Asia/Shanghai"`）与当前偏移（如 `"+08:00"`）。 |
| `license_notice` | `string` | 始终返回 | 上游开源语料汇总署名声明；单条记录上的 `license` 与 `attribution` 优先。 |
| `count` | `int` | 返回记录数 `> 0` 时 | `data` 条目数（单对象端点为 `1`；空列表及 `meta`、`stats` 省略）。 |
| `next_rollover_in_sec` | `int` | 仅 `/api/v1/daily`（含 `?date=` 历史请求） | 距服务端时区下一个自然日 `00:00:00` 的剩余秒数（`>= 1`）。 |
| `seed` | `string` | 随机接口传入去空白后非空的 `seed` 时 | 回显去首尾空白后的随机种子。 |
| `fallback_from_date` | `string` | `/api/v1/daily` 历史缺口回退时 | 记录客户端原始请求的 `YYYY-MM-DD`。 |

### 词汇字段投影与展示参数

支持词汇裁剪或视觉渲染的端点可组合以下参数（非法值返回 `400 Invalid Projection Parameter`）：

| 参数 | 取值范围 | 默认值 | 行为说明 |
| :--- | :--- | :--- | :--- |
| `include` | 逗号分隔：`ipa,senses,zh,en,examples,exchange,tags` | 全部字段 | 裁剪 `Word` 可选子字段（传 `zh` 或 `en` 时保留 `senses` 并仅保留对应语种释义）。`id`、`word` 始终输出；非空/非零分级属性（`cefr`, `cefr_source`, `ngsl_tier`, `collins` `1–5`, `oxford_3000: true`）不受 `include` 裁剪，但为空、`0` 或 `false` 时按 `omitempty` 省略。 |
| `examples` | `true` \| `false` \| `1` \| `0` | `true` | 是否加载最多 `3` 条双语例句；**显式传入时优先级高于 `include`**。 |
| `ipa_variant` | `both` \| `us` \| `uk` | `both` | 音标变体筛选（过滤后若英美音标皆空则省略 `ipa` 对象）。 |
| `theme` | `light` \| `dark` | `light` | SVG 词卡主题（仅大小写不敏感的 `dark` 启用暗色，其余值均为浅色）。 |
| `select` | CSS 选择器 | `.open-daily-english` | `js` 挂件通过 `document.querySelector(select)` 挂载的目标节点（未命中时静默退出）。 |

## 4. 接口参考

| 方法与路径 | `200 OK` 缓存头（`Cache-Control`） | 摘要 |
| :--- | :--- | :--- |
| `GET /api/v1/daily` | 当日 `public, max-age=<rollover>`；已固化历史日 `public, max-age=86400, immutable`；回退/合成日 `public, max-age=60` | 当日或指定历史日期的每日一词与双语名言。 |
| `GET /api/v1/daily/history` | `public, max-age=300` | 截至 `before` 最近 `1–30` 期已落库完整刊期（倒序）。 |
| `GET /api/v1/daily/calendar` | `public, max-age=300` | 指定月份已落库刊期日历摘要与全库归档首末日期。 |
| `GET /api/v1/words/random` | 无 `seed`：`no-store`；有 `seed`：`public, max-age=86400` | 多维条件无放回随机单词抽样（`1–50` 条）。 |
| `GET /api/v1/quotes/random` | 无 `seed`：`no-store`；有 `seed`：`public, max-age=86400` | 按分类与长度无放回随机名言抽样（`1–20` 条）。 |
| `GET /api/v1/dictionary` | `public, max-age=300` | 词典模糊联想搜索（仅 JSON，省略例句）。 |
| `GET /api/v1/dictionary/{word}` | `public, max-age=86400` | 词头精确查词（旧别名 `/api/v1/words/{word}` 已弃用）。 |
| `GET /api/v1/meta` | `public, max-age=60` | 服务版本、词库快照统计、时钟与开源语料致谢。 |
| `GET /api/v1/stats` | `public, max-age=300` | 公开词库年鉴、刊期概览与 12 个时间窗口匿名调用统计。 |
| `GET /livez` · `/readyz` · `/healthz` | `no-store` | 进程存活探针与数据库 + 词库快照就绪探针。 |
| `GET /metrics` | `no-store` | Prometheus 文本指标（仅 `api-server` 端口内部可访问）。 |

### 4.1 每日一词与名言

`GET /api/v1/daily`（支持 `.ext` 后缀与全部 8 种格式）

- **当日惰性落库与不可变历史**：请求服务端今日且尚未落库时，以 `HMAC-SHA256(daily_secret_salt, "daily:" + date)` 结合近 365 天去重策略从 `is_daily_eligible = 1` 核心池（核心池为空时回退全库）确定性选出一词，并搭配一条名言（`quote`）或谚语（`proverb`）。每日候选池排除成语（`idiom`），仅当库中只有成语时才回退到全库。选中的词条与名言 ID 经 `INSERT IGNORE` 写入 `daily_editions`，后续扩容或更换盐值不会改变已选 ID。
- **历史查询（只读不补写）**：① 命中该日记录 → 原样返回（`immutable`）；② 无该日记录但存在更早刊期 → 回退至 `edition_date <= date` 的最近一期，写入 `meta.fallback_from_date`；③ 早于全库首期记录 → 按该日期纯内存确定性计算返回（不写库，无 `fallback_from_date`）。

| 参数 | 类型 | 默认值 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `date` | `string` | 服务端今日 | `YYYY-MM-DD`；格式非法返回 `400 Invalid Date Format`，晚于服务端今日返回 `400 Future Date Forbidden`。 |
| `format` / `include` / `examples` / `ipa_variant` / `theme` / `select` | 见第 2–3 节 | 见第 2–3 节 | 支持全部 8 种格式、词汇字段投影、SVG 主题与 JS 选择器参数。 |

响应示例（`200 OK`，`application/json`）：

```json
{
  "data": {
    "date": "2026-12-06",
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
      "category": "quote",
      "source": "wikiquote",
      "attribution": "Variant of Louis Pasteur, lecture at the University of Lille (1854) / Wikiquote · CC BY-SA 4.0",
      "license": "CC-BY-SA-4.0"
    }
  },
  "meta": {
    "dataset_version": 1,
    "server_date": "2026-12-06",
    "server_timezone": "Asia/Shanghai",
    "utc_offset": "+08:00",
    "next_rollover_in_sec": 39600,
    "count": 1,
    "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); CC-CEDICT (CC BY-SA 4.0); chinese-poetry (MIT); Legge's Analects via Standard Ebooks (public domain/CC0); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence."
  }
}
```

### 4.2 历史刊期列表

`GET /api/v1/daily/history`（支持 `.ext` 后缀；支持格式：`json`, `csv`, `xml`, `yaml`, `markdown`）

返回 `edition_date <= before` 的已持久化完整刊期列表（按 `date` 降序，含每词最多 `3` 条例句与名言）。`before` 等于服务端今日时会先尝试预热物化今日刊期。

| 参数 | 类型 | 默认值 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `days` | `int` | `7` | 最大返回期数（非自然日跨度），范围 `1–30`；越界或非整数返回 `400 Invalid Days Parameter`。 |
| `before` | `string` | 服务端今日 | 截止日期上界（含当日），`YYYY-MM-DD` 且不得晚于服务端今日；否则返回 `400 Invalid Before Parameter`。 |
| `format` | `string` | `json` | `json` \| `csv` \| `xml` \| `yaml` \| `markdown`（及其别名）。 |

### 4.3 月度刊期日历

`GET /api/v1/daily/calendar`（支持 `.ext` 后缀；支持格式：`json`, `csv`, `yaml`）

返回指定自然月内已持久化的刊期摘要（按日期升序，含词头、可选 `cefr` 与首条非空中文释义 `zh`；无中文释义时省略 `zh`）及截至服务端今日的全库最早/最晚刊期边界（全库尚无已落库刊期时省略 `first_date` 与 `last_date`）。查询当月时会先尝试预热今日刊期。

| 参数 | 类型 | 默认值 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `month` | `string` | 服务端当前月 | `YYYY-MM`；格式非法或晚于服务端当前月返回 `400 Invalid Month Parameter`。 |
| `format` | `string` | `json` | `json` \| `csv` \| `yaml`（及其别名）。 |

响应示例（`200 OK`，`application/json`）：

```json
{
  "data": {
    "month": "2026-12",
    "first_date": "2026-11-20",
    "last_date": "2026-12-06",
    "days": [
      {
        "date": "2026-12-05",
        "word": "ephemeral",
        "cefr": "C2",
        "zh": "短暂的；朝生暮死的；转瞬即逝的"
      },
      {
        "date": "2026-12-06",
        "word": "serendipity",
        "cefr": "C1",
        "zh": "意外发现珍奇事物的本领；机缘巧合"
      }
    ]
  },
  "meta": {
    "dataset_version": 1,
    "server_date": "2026-12-06",
    "server_timezone": "Asia/Shanghai",
    "utc_offset": "+08:00",
    "count": 2,
    "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); CC-CEDICT (CC BY-SA 4.0); chinese-poetry (MIT); Legge's Analects via Standard Ebooks (public domain/CC0); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence."
  }
}
```

### 4.4 随机单词抽样

`GET /api/v1/words/random`（支持 `.ext` 后缀与全部 8 种格式）

在无锁内存快照中完成多维过滤与均匀无放回抽样后，于单个只读事务内按主键批量回表；匹配项少于 `count` 时返回全部匹配项（无匹配返回 `[]` 并省略 `meta.count`）。

| 参数 | 类型 | 默认值 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `pool` | `string` | `core` | `core`（`is_daily_eligible = 1` 核心池，无核心词时回退全库）或 `all`（全词库）；传空串、重复传参或非法值返回 `400 Invalid Pool Parameter`。 |
| `count` | `int` | `1` | 抽样上限 `1–50`（越界返回 `400 Invalid Count Parameter`）。 |
| `seed` | `string` | 空（真随机） | 去首尾空白后非空时以 `SHA-256(seed)` 驱动 `ChaCha8` 确定性抽样（同 `dataset_version`、`pool` 与筛选参数下可复现，开启 `max-age=86400` 与强 `ETag`）。 |
| `cefr` | `string` | 不过滤 | 逗号分隔 `A1,A2,B1,B2,C1,C2`（大小写不敏感；非法值返回 `400 Invalid CEFR Parameter`）。 |
| `pos` | `string` | 不过滤 | 逗号分隔 `n,v,adj,adv,prep,pron,conj,interj,phrase`（任一释义命中即匹配；非法值返回 `400 Invalid POS Parameter`）。 |
| `tag` | `string` | 不过滤 | 逗号分隔考试或 NGSL 分层标签（如 `cet4,ielts,gre,ngsl,nawl,bsl`，OR 匹配）。 |
| `diff` | `int` | `0` | 综合难度 `0–5`（`0` 不过滤；有 CEFR 时映射 `A1=1, A2=2, B1=3, B2=4, C1/C2=5`，无 CEFR 时按柯林斯 `>=4→2`、`3→3`、其余 `4`；越界返回 `400 Invalid Diff Parameter`）。 |
| `min_len` / `max_len` | `int` | `0` / `0` | 词头码点长度上下界 `0–64`（`0` 不限；越界返回 `Invalid Min/Max Length Parameter`，两界均正且 `min_len > max_len` 返回 `400 Invalid Length Range`）。 |
| `format` / `include` / `examples` / `ipa_variant` / `theme` / `select` | 见第 2–3 节 | 见第 2–3 节 | 同第 2–3 节通用格式与词汇投影参数。 |

### 4.5 随机双语名言

`GET /api/v1/quotes/random`（支持 `.ext` 后缀与全部 8 种格式）

> **破坏性变更**：新版语料的 `category` 按类型而非主题分类。原主题值 `wisdom`、`learning`、`perseverance`、`literature`、`curiosity`、`life`、`time`、`courage`、`science` 不再使用。请更新筛选条件；若没有匹配记录，JSON 响应为 `200 OK` 且 `data` 为 `[]`。

| 参数 | 类型 | 默认值 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `count` | `int` | `1` | 抽样上限 `1–20`（越界返回 `400 Invalid Count Parameter`）。 |
| `seed` | `string` | 空（真随机） | 去首尾空白后非空时启用 `ChaCha8` 确定性抽样，返回 `Cache-Control: public, max-age=86400` 与强 `ETag`。 |
| `category` | `string` | 不过滤 | `quote`（名言）、`proverb`（谚语）、`idiom`（成语）。逗号分隔，匹配任一类型，不区分大小写。当前可用类型及数量见 `/api/v1/meta` 的 `data.quote_categories`。 |
| `min_len` / `max_len` | `int` | `0` / `0` | 英文名言字符长度上下界 `0–1000`（`0` 不限；两界均正且 `min_len > max_len` 返回 `400 Invalid Length Range`）。 |
| `format` / `theme` / `select` | 见第 2–3 节 | 见第 2–3 节 | 支持全部 8 种格式、`theme` 与 `select` 参数。 |

随机抽样包含成语。只有内置种子的词库中没有成语；升级后尚未[重新导入](../README.md#数据同步与运维)的词库仍可能返回旧分类。

```http
GET /api/v1/quotes/random?category=idiom
GET /api/v1/quotes/random?category=quote,proverb&count=3
```

### 4.6 词典模糊搜索

`GET /api/v1/dictionary`（**仅支持 JSON**；传 `?format=` 返回 `400 Invalid Query Parameter`，访问 `/api/v1/dictionary.<ext>` 返回 `404`）

将输入剥离非 ASCII 字母数字并转小写为 `sw`，先检索精确与前缀匹配（`sw LIKE 'prefix%'`），不足 `limit` 再以子串匹配（`sw LIKE '%sub%'`）补齐；各阶段内按**精确命中优先 → 柯林斯星级降序 → 词长升序 → 主键升序**排列，固定不加载 `examples`。

| 参数 | 类型 | 默认值 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `q` | `string` | **必填** | 去除首尾空白后最多 **64 个 Unicode 码点**，且须含**至少 3 个 ASCII 字母（`a-z`/`A-Z`）**，否则返回 `400 Invalid Query Parameter`。 |
| `limit` | `int` | `8` | 最大返回条数 `1–20`（越界或非整数返回 `400 Invalid Query Parameter`）。 |
| `ipa_variant` | `string` | `both` | `both` \| `us` \| `uk`（非法值返回 `400 Invalid Projection Parameter`）。 |

### 4.7 词典精确查词

`GET /api/v1/dictionary/{word}`（支持 `json` / `text` / `markdown` / `xml` / `yaml` / `svg` 及其别名路径后缀；已识别但不支持的 `.csv` / `.js` / `.javascript` 后缀返回 `400 Unsupported Format`）

- **匹配优先级**：先按 `words.word` 列的 `utf8mb4_bin` 区分大小写精确匹配（区分 `Polish` 与 `polish`）；未命中时回退至小写字母数字 `sw`（按 `collins DESC, id ASC` 取最优项）；仍未命中返回 `404 Word Not Found`。
- **兼容别名**：`GET /api/v1/words/{word}` 行为一致但已标记 `deprecated: true`。因 `/api/v1/words/random[.<ext>]` 被随机抽词占用，**查询单词 `"random"` 必须使用 `/api/v1/dictionary/random`**。

| 参数 | 位置 | 默认值 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `word` | `path` | **必填** | URL 编码的待查词头，末尾可附受支持的格式后缀。 |
| `format` | `query` | `json` | `json` \| `text` \| `markdown` \| `xml` \| `yaml` \| `svg`（传 `csv` 或 `js` 返回 `400 Unsupported Format`）。 |
| `include` / `examples` / `ipa_variant` / `theme` | `query` | 见第 3 节 | 同第 3 节词汇投影与 SVG 主题参数。 |

### 4.8 服务与词库元数据

`GET /api/v1/meta`（支持 `.json` / `.yaml` 后缀；仅接受可选查询参数 `format`）

直接从内存快照返回服务标识 `service`（`"open-daily-english"`）、版本 `version`、词库版本 `dataset_version`、词条/例句/名言计数、更新时间 `updated_at`（不可用时为空串 `""`）、服务器本地日期与时区偏移、8 种格式列表、12 项开源语料致谢 `attributions` 及四组筛选项分布（零计数项省略：**`cefr_levels` 按等级名 `A1`–`C2` 升序排列**；其余按 `count` 降序、同计数 `name` 升序排列）。已初始化的空快照仍返回 `200 OK`；仅快照指针尚未初始化时返回 `503 Snapshot Not Ready`。

首次启动的后台 `bootstrap` 上游导入完成后会立即触发内存快照热切换；手动执行 `ode-etl` 发布新版本后，API 会在下一个 `lexicon.reload_poll_interval` 周期自动重载（详见 [ETL 行为参考](etl.md#8-启动引导指纹与恢复)）。

### 4.9 公开统计与词库年鉴

`GET /api/v1/stats`（支持 `.json` / `.yaml` 后缀；支持格式：`json`, `yaml`）

组合实时内存词库分布 `corpus`（快照热重载后立即更新）与后台按 `stats.refresh_interval`（默认 `10m`）预计算的刊期摘要 `editions` 及匿名调用统计 `usage`，**请求路径零数据库查询**。首轮后台刊期查询完成前，`data.editions` 暂为 `null`；仅当内存词库快照尚未初始化时返回 `503 Snapshot Not Ready`。

| 参数 | 类型 | 默认值 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `range` | `string` | `7d` | 统计时间窗口，仅影响 `data.usage.summary`；传空串、未知值或重复传参返回 `400 Invalid Range Parameter`。 |
| `format` | `string` | `json` | `json` \| `yaml`（及其别名 `yml`）。 |

#### 12 个 `range` 窗口与同进度环比基线

| `range` | 类型 | `granularity` | `series` 桶数与区间 | 同进度环比基线（`previous_start` – `previous_end`） |
| :--- | :--- | :--- | :--- | :--- |
| `24h` / `3d` | 滚动窗口 | `hour` | 最近 `24` / `72` 个本地整点小时桶（含当前小时） | 前推 `24` / `72` 小时等长区间，末小时按当前小时已过比例线性折算。 |
| `today` | 日历窗口 | `hour` | 今日 `00:00` 至当前整点（常规 `1–24` 个小时桶，夏令时回拨日最多 `25` 个） | 昨日 `00:00` 至昨日同一本地时刻（由天桶 `hour_of_day` 累加完整小时并折算末小时）。 |
| `7d` / `14d` / `30d` / `90d` / `180d` / `1y` | 滚动窗口 | `day` | 最近 `7` / `14` / `30` / `90` / `180` / `365` 个本地自然日（含今日） | 前推相同自然日数的上一周期，末日截断至与今日相同的本地时刻。 |
| `week` | 日历窗口 | `day` | 本周一（ISO）至今日（`1–7` 个天桶） | 上周一至上周同星期几的同一本地时刻。 |
| `month` | 日历窗口 | `day` | 本月 `1` 日至今日（`1–31` 个天桶） | 上月 `1` 日至上月同日同一时刻（上月无该日如 3 月 31 日对比 2 月时取整个上月）。 |
| `year` | 日历窗口 | `day` | 本年 `1` 月 `1` 日至今日（`1–366` 个天桶） | 去年 `1` 月 `1` 日至去年同月同日同一时刻（闰年 2 月 29 日对比平年取至 2 月 28 日全天）。 |

#### 统计口径、持久化状态与防刷阈值

- **采集范围与隐私**：仅统计到达 Go 的 `2xx` `GET` 业务响应，归入 7 个端点名（`daily`, `daily_history`, `daily_calendar`, `random_words`, `random_quotes`, `dictionary_search`, `dictionary_lookup`）。`HEAD`、`304`、`4xx`/`5xx`、探针、`/metrics`、`/api/v1/meta` 与 `/api/v1/stats` 自身均不计入；不存储 IP、User-Agent、请求 ID、原始路径或搜索词 `q`。
- **未覆盖（`null`）与零流量（`0`）**：`usage.since` 为天级有效覆盖起点（首次采集整点与天桶保留下界中的较晚者，默认保留天桶 `400` 天、小时桶 `168` 小时；小时窗口另受小时桶保留下界及非整点偏移时区重启重置起点约束）。仅当**整桶结束时刻不晚于对应粒度的有效覆盖起点**时 `series[].count` 为 `null`，已有覆盖但无请求的桶为 `0`；若 `previous_start` 早于有效覆盖起点，`previous_total_requests`、`previous_start`、`previous_end` 均为 `null`。
- **持久化状态（`usage.persistence`）**：`"file"` 表示 `stats.data_file` 读写正常（启动遇损坏或旧 schema 文件自动重命名隔离）；`"memory"` 表示未配置持久化文件；`"degraded"` 表示文件不可读、隔离失败、高版本 schema 不兼容或刷盘失败而暂存内存运行（后续刷盘成功后恢复 `"file"`）。`stats.enabled: false` 时 `usage.since` 与 `usage.summary` 均为 `null`。
- **热门词容量**：单桶满时按最低淘汰评分替换旧词，新词承接淘汰评分以防单槽抖动，但公开计数从 `1` 次计起且不计已淘汰的历史命中。
- **热门榜门槛与排序**：`hot_words`（仅统计命中真实核心池 `is_daily_eligible = 1` 的查词，全库回退时不采集，刷新时按当前快照核心池二次过滤）与 `hot_filters.{cefr,tags}`（结果非空的 `random_words` 筛选，其中 `tags` 仅统计 14 个内置考试/NGSL 白名单标签，其余计入 `dropped_total`）均须在窗口内**跨 `>= 2` 个时间桶**且累计达到 **`hour` 窗口 `>= 3` 次、`day` 窗口 `>= 5` 次**，最多返回前 `10` 条。本接口所有分布数组（含 `corpus.cefr_levels`，区别于 `/api/v1/meta`）统一按 **`count` 降序、`name` 字典序升序**排列。

响应示例（`200 OK`，`application/json`）：

```json
{
  "data": {
    "corpus": {
      "dataset_version": 42,
      "updated_at": "2026-12-04T09:00:00Z",
      "word_count": 770609,
      "example_count": 27616,
      "quote_count": 6361,
      "daily_pool_word_count": 8056,
      "cefr_levels": [
        { "name": "C2", "count": 18400 },
        { "name": "C1", "count": 12600 }
      ],
      "pos_list": [
        { "name": "n", "count": 412500 },
        { "name": "adj", "count": 168200 }
      ],
      "tags": [
        { "name": "gre", "count": 7490 },
        { "name": "toefl", "count": 6980 }
      ],
      "quote_categories": [
        { "name": "idiom", "count": 4861 },
        { "name": "proverb", "count": 1278 },
        { "name": "quote", "count": 222 }
      ],
      "ngsl_tiers": [
        { "name": "unlisted", "count": 765458 },
        { "name": "NGSL", "count": 2801 }
      ],
      "collins_stars": [
        { "name": "0", "count": 741289 },
        { "name": "1", "count": 13620 }
      ],
      "word_length_buckets": [
        { "name": "9-12", "count": 312400 },
        { "name": "5-8", "count": 289500 }
      ]
    },
    "editions": {
      "total": 186,
      "first_date": "2026-06-04",
      "latest_date": "2026-12-06",
      "recent": [
        { "date": "2026-12-06", "word": "serendipity", "cefr": "C1" }
      ]
    },
    "usage": {
      "enabled": true,
      "generated_at": "2026-12-06T10:30:00+08:00",
      "refresh_interval_seconds": 600,
      "persistence": "file",
      "since": "2026-11-20T15:00:00+08:00",
      "today_requests": 82,
      "summary": {
        "range": "7d",
        "timezone": "Asia/Shanghai",
        "granularity": "day",
        "start": "2026-11-30T00:00:00+08:00",
        "end": "2026-12-06T10:30:00+08:00",
        "total_requests": 1240,
        "previous_total_requests": 1080,
        "previous_start": "2026-11-23T00:00:00+08:00",
        "previous_end": "2026-11-29T10:30:00+08:00",
        "series": [
          { "t": "2026-11-30", "count": 160 },
          { "t": "2026-12-01", "count": 180 },
          { "t": "2026-12-02", "count": 210 },
          { "t": "2026-12-03", "count": 190 },
          { "t": "2026-12-04", "count": 220 },
          { "t": "2026-12-05", "count": 198 },
          { "t": "2026-12-06", "count": 82 }
        ],
        "hour_of_day": [10, 8, 5, 4, 4, 6, 14, 32, 68, 96, 92, 84, 78, 86, 82, 80, 74, 68, 62, 72, 76, 66, 48, 25],
        "by_endpoint": [
          { "name": "random_words", "count": 560 },
          { "name": "daily", "count": 410 },
          { "name": "dictionary_lookup", "count": 170 },
          { "name": "dictionary_search", "count": 100 }
        ],
        "by_format": [
          { "name": "json", "count": 1020 },
          { "name": "markdown", "count": 140 },
          { "name": "svg", "count": 80 }
        ],
        "hot_filters": {
          "cefr": [
            { "name": "B1", "count": 150 },
            { "name": "C1", "count": 85 }
          ],
          "tags": [
            { "name": "cet4", "count": 90 },
            { "name": "ielts", "count": 64 }
          ]
        },
        "hot_words": [
          { "name": "serendipity", "count": 57, "cefr": "C1" },
          { "name": "pragmatic", "count": 28, "cefr": "C1" }
        ]
      }
    }
  },
  "meta": {
    "dataset_version": 42,
    "server_date": "2026-12-06",
    "server_timezone": "Asia/Shanghai",
    "utc_offset": "+08:00",
    "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); CC-CEDICT (CC BY-SA 4.0); chinese-poetry (MIT); Legge's Analects via Standard Ebooks (public domain/CC0); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence."
  }
}
```

### 4.10 运维探针与指标

- **`GET /livez`**：存活探针（忽略查询参数，不连库），固定返回 `200 OK` 与 `{"status":"ok"}`。
- **`GET /readyz` · `GET /healthz`**（等价，忽略查询参数）：先校验内存词库快照（未初始化、版本为 `0`、词条或名言为空均返回 `503 Dataset Not Ready`），再执行 `min(2s, database.query_timeout)` 超时且并发合并（结果复用 `1s`）的数据库探测（失败返回 `503 Database Unavailable`）；就绪返回 `{"status":"ok","version":"v0.2.1","dataset_version":42,"server_timezone":"Asia/Shanghai"}`。
- **`GET /metrics`**：以 Prometheus `text/plain; version=0.0.4` 暴露 11 项指标（忽略查询参数；Nginx 网关固定返回 `404`，请抓取 `127.0.0.1:10621/metrics`）：

| 指标名 | 类型 | 说明 |
| :--- | :--- | :--- |
| `ode_http_requests_total{route,method,status}` | `counter` | 已完成请求数（未匹配或重定向路径收敛为 `route="unmatched"`；9 个 RFC 9110 标准方法外收敛为 `method="OTHER"`）。 |
| `ode_http_request_duration_seconds{route}` | `histogram` | 按路由统计耗时秒数（桶边界：`0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, +Inf`）。 |
| `ode_readiness_probe_failures_total` | `counter` | `/readyz` 与 `/healthz` 返回 `HTTP 503` 的累计次数。 |
| `ode_rate_limited_requests_total` | `counter` | 被 Go 应用层限流器拒绝（`HTTP 429`）的累计请求数（不含前置 Nginx 拦截的请求）。 |
| `ode_dataset_version` | `gauge` | 当前内存词库快照 `dataset_meta.version`（未加载时为 `0`）。 |
| `ode_snapshot_reload_failures_total` | `counter` | 后台轮询或重载内存词库快照失败的累计次数。 |
| `ode_usage_stats_save_failures_total` | `counter` | 公开统计文件原子保存失败的累计次数。 |
| `ode_usage_stats_load_failures_total` | `counter` | 启动加载公开统计文件失败的累计次数。 |
| `ode_usage_stats_dropped_total` | `counter` | 因无效值或保护上限而被拒绝的计数增量（小时桶单词最多 `50` 次，天桶最多 `200` 次）；不计已接受的新词所替换的旧记录。 |
| `go_goroutines` | `gauge` | Go 进程当前活跃 Goroutine 数。 |
| `go_memstats_heap_inuse_bytes` | `gauge` | Go 运行时活跃堆内存跨度（in-use heap spans）占用字节数。 |

## 5. 缓存、条件请求与限流

- **强 `ETag` 与 `304 Not Modified`**：所有非 `no-store` 的成功响应均对 `Content-Type + "\x00" + 渲染字节流` 计算 SHA-256 强 `ETag`（不同格式、投影或 `theme` 各自独立）。`If-None-Match`（支持多标签列表、剥离 `W/` 弱前缀比较及 `*`）命中时返回无消息体的 `304 Not Modified`，保留 `ETag`、`Cache-Control`、`Vary: Accept, Accept-Encoding` 并移除 `Content-Type`，且不计入 `/api/v1/stats`。
- **双层客户端速率限制**：
  1. **前置 Nginx 网关（默认启用，反代前执行，含 `OPTIONS` 与非法方法）**：模糊搜索（精确路径 `/api/v1/dictionary`）单 IP `5 req/s`、突发 `10`；精确查词 `/api/v1/dictionary/{word}` 与其余 `/api/*`、`/livez`、`/readyz`、`/healthz` 共用单 IP `25 req/s`、突发 `50`（均设 `nodelay`）。超限返回 `429`（`Retry-After: 1`，`detail: "rate limit exceeded at gateway; respect Retry-After"`）。
  2. **Go 应用层令牌桶（默认关闭）**：直连暴露 `api-server` 时可设 `security.rate_limit.enabled: true`（默认 `25 req/s`、突发 `50`；探针、`/metrics`、`OPTIONS` 与 `405` 豁免）。IPv4 按单地址、IPv6 按 `/64` 共享令牌桶（上限 8192 个桶，满容时仅驱逐已回满的最久未使用桶）；可信代理 `X-Forwarded-For` 从右往左最多解析 4 KiB、32 个完整跳点。超限返回 `Retry-After` 与 `detail: "rate limit exceeded; respect Retry-After"`。

## 6. 错误处理（RFC 9457）

所有已注册路由的业务错误与网关 `429` 均返回 `application/problem+json`（Go 响应附带 `charset=utf-8` 与 `Cache-Control: no-store`；未注册路径返回普通 `404`）。响应体固定含 `type`（`"about:blank"`）、`title`、`status`、`detail` 四项。为防止内部拓扑泄露，所有 `500` 响应固定 `detail: "An internal error occurred."`（真实原因写入带 `request_id` 的服务端日志）；`503 Database Unavailable` 与 `503 Dataset Not Ready` 固定 `detail: "The service is temporarily unavailable."`，`503 Snapshot Not Ready` 固定 `detail: "lexical snapshot is not initialized"`。

```json
{
  "type": "about:blank",
  "title": "Invalid Range Parameter",
  "status": 400,
  "detail": "range must be one of: 24h, 3d, 7d, 14d, 30d, 90d, 180d, 1y, year, today, week, month"
}
```

### 全部 31 个稳定 `title` 对照表

| HTTP 状态码 | 稳定 `title` 字面量 | 触发条件 |
| :--- | :--- | :--- |
| `400` | `Invalid Query Parameter` | 查询字符串编码不合法（含未编码 `;`），或传入端点白名单外的查询参数名（含 `/api/v1/dictionary` 传 `format`），或 `q`（去除首尾空白后字符数 `> 64` 或 ASCII 字母数 `< 3`）/ `limit`（非 `1–20` 整数）不合法。 |
| `400` | `Unsupported Format` | 路径后缀或非空 `?format=` 无法识别，或不被当前端点支持（如对 `/api/v1/stats` 请求 `csv`）。 |
| `400` | `Invalid Projection Parameter` | `include` 含未知字段名、`ipa_variant` 非 `us\|uk\|both`，或 `examples` 非布尔/`0`/`1`。 |
| `400` | `Invalid Date Format` | `/api/v1/daily` 的 `date` 不符合 `YYYY-MM-DD`。 |
| `400` | `Future Date Forbidden` | `/api/v1/daily` 的 `date` 晚于服务端本地今日日期。 |
| `400` | `Invalid Days Parameter` | `/api/v1/daily/history` 的 `days` 非 `1–30` 整数。 |
| `400` | `Invalid Before Parameter` | `/api/v1/daily/history` 的 `before` 非法或晚于服务端本地今日日期。 |
| `400` | `Invalid Month Parameter` | `/api/v1/daily/calendar` 的 `month` 非 `YYYY-MM` 或晚于服务端当前本地月份。 |
| `400` | `Invalid Pool Parameter` | `/api/v1/words/random` 的 `pool` 重复传参或非 `core` / `all`。 |
| `400` | `Invalid Count Parameter` | 随机单词 `count` 非 `1–50` 整数，或随机名言 `count` 非 `1–20` 整数。 |
| `400` | `Invalid Diff Parameter` | `/api/v1/words/random` 的 `diff` 非 `0–5` 整数。 |
| `400` | `Invalid Min Length Parameter` | `min_len` 越界（单词非 `0–64`，名言非 `0–1000`）。 |
| `400` | `Invalid Max Length Parameter` | `max_len` 越界（单词非 `0–64`，名言非 `0–1000`）。 |
| `400` | `Invalid Length Range` | `min_len` 与 `max_len` 均大于 `0` 且 `min_len > max_len`。 |
| `400` | `Invalid POS Parameter` | `/api/v1/words/random` 的 `pos` 含未知词性标识。 |
| `400` | `Invalid CEFR Parameter` | `/api/v1/words/random` 的 `cefr` 含 `A1`–`C2` 以外的值。 |
| `400` | `Invalid Range Parameter` | `/api/v1/stats` 的 `range` 重复传参或不在 12 个受支持窗口枚举内。 |
| `404` | `Word Not Found` | `/api/v1/dictionary/{word}`（及 `/api/v1/words/{word}`）未匹配到任何词条。 |
| `405` | `Method Not Allowed` | 使用了 `GET`、`HEAD`、`OPTIONS` 以外的 HTTP 方法。 |
| `406` | `Not Acceptable` | 未指定路径后缀与非空 `?format=`，且 `Accept` 请求头与端点支持格式无交集。 |
| `429` | `Too Many Requests` | 触发 Nginx 网关或 Go 应用层客户端速率限制（请按 `Retry-After` 秒数退避重试）。 |
| `500` | `Daily Resolution Error` | `/api/v1/daily` 解析或查询每日刊期失败。 |
| `500` | `History Query Error` | `/api/v1/daily/history` 查询历史刊期失败。 |
| `500` | `Calendar Query Error` | `/api/v1/daily/calendar` 查询月度刊期日历失败。 |
| `500` | `Word Query Error` | `/api/v1/words/random` 批量回表查询词条详情失败。 |
| `500` | `Quote Query Error` | `/api/v1/quotes/random` 批量回表查询名言详情失败。 |
| `500` | `Lookup Error` | `/api/v1/dictionary` 模糊搜索或 `/api/v1/dictionary/{word}` 精确查词数据库查询失败。 |
| `500` | `Response Encoding Error` | 响应序列化渲染失败（适用于全部可编码端点，含 `meta` 与 `stats`）。 |
| `503` | `Database Unavailable` | `/readyz` 或 `/healthz` 探测外部数据库超时或连接失败。 |
| `503` | `Dataset Not Ready` | 快照未加载、版本为 `0`、无词条或无名言（适用于 `/readyz`、`/healthz` 及除 `meta`/`stats` 外的 `/api/v1/*` 端点）。 |
| `503` | `Snapshot Not Ready` | `/api/v1/meta` 或 `/api/v1/stats` 内存快照指针尚未初始化（已加载的空快照仍返回 `200`）。 |
