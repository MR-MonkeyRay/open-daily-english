# Open Daily English HTTP API 参考手册

本文档定义 Open Daily English **`v0.2.0`** 的公共 HTTP API 契约，与仓库内的 OpenAPI 3.1 规范文件 [`api/openapi.yaml`](../api/openapi.yaml)（网关同步发布于 `GET /openapi.yaml`）完全对应。

## 目录

- [1. 基础约定](#1-基础约定)
- [2. 内容协商与输出格式](#2-内容协商与输出格式)
- [3. 统一响应信封与通用参数](#3-统一响应信封与通用参数)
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

## 1. 基础约定

- **Base URL**：默认通过前置网关 `http://localhost:10620` 访问（直连 Go 进程时为 `http://127.0.0.1:10621`）；所有业务端点统一挂载于 `/api/v1`。
- **零鉴权只读**：无需 API Key、Cookie 或 Bearer Token。仅支持 `GET`、`HEAD` 与 `OPTIONS`；其他 HTTP 方法统一返回 `405 Method Not Allowed`（含 `Allow: GET, HEAD, OPTIONS`）。
- **未知参数白名单校验**：每个端点仅接受文档列出的查询参数；传入任何未声明的参数名均返回 `400 Invalid Query Parameter`。
- **字符编码与时间基准**：所有文本响应统一采用 `UTF-8`。自然日切分、未来日期/月份拦截、`next_rollover_in_sec` 倒计时以及统计窗口边界均以服务端配置的 IANA 时区（`server.timezone`，未显式指定时沿用进程本地时区，容器默认 `Asia/Shanghai`）为准。

### 通用响应头

由 Go `api-server` 返回的响应默认携带以下头部（由前置 Nginx 直接拦截生成的 `429` 仅包含 `Retry-After`、`X-Request-ID` 与对应 CORS 头）：

| 响应头 | 示例值 | 说明 |
| :--- | :--- | :--- |
| `X-Service-Version` | `v0.2.0` | 当前运行的服务语义化版本号。 |
| `X-Dataset-Version` | `42` | 当前活跃内存词库快照对应的 `dataset_meta.version`（快照尚未就绪时省略；`/api/v1/stats` 同样实时读取最新词库快照版本）。 |
| `X-Server-Timezone` | `Asia/Shanghai` | 服务端 IANA 时区名称。 |
| `X-Request-ID` | `8f3b2c9a1d4e7f0a` | 请求追踪 ID（直连对端命中 `security.trusted_proxy_cidrs` 且传入单个 1–64 位 `[A-Za-z0-9._-]` 值时复用，否则由 Go 随机生成）。 |
| `X-Content-Type-Options` | `nosniff` | 禁止浏览器对响应体做 MIME 嗅探。 |
| `ETag` / `Vary` | `"9f86d08..."` / `Accept, Accept-Encoding` | 所有可缓存响应（非 `Cache-Control: no-store`）均生成基于表示层 SHA-256 的强 `ETag`，并携带 `Vary: Accept, Accept-Encoding`；无 `seed` 的随机接口仅输出 `Vary: Accept`。 |
| `Access-Control-Allow-Origin` | `*` | 由 `security.cors_allow_origin` 控制；预检响应允许 `GET, HEAD, OPTIONS` 与 `Accept, Content-Type, If-None-Match`（`Max-Age: 86400`），并通过 `Access-Control-Expose-Headers` 暴露上述自定义头与限流头。 |
| `RateLimit-Limit` / `RateLimit-Remaining` / `RateLimit-Reset` | `50` / `49` / `1` | 仅当启用 Go 应用层限流（`security.rate_limit.enabled: true`）且访问非豁免业务路由时返回；超限时额外附带 `Retry-After`。 |

## 2. 内容协商与输出格式

格式解析按以下优先级从高到低执行：

1. **路径后缀（`.ext`）**：例如 `/api/v1/daily.md`、`/api/v1/dictionary/serendipity.svg`、`/api/v1/stats.yaml`。**当路径已携带可识别格式后缀时，服务端将忽略 `?format=` 与 `Accept`**。在 `/api/v1/dictionary/{word}` 中，无法识别为格式的后缀（如 `.net`）会保留为待查词头的一部分。
2. **查询参数（`?format=`）**：未提供路径后缀时生效（忽略大小写与前导点如 `.yml`）；若值无法识别或当前端点不支持该格式，返回 `400 Unsupported Format`。
3. **`Accept` 请求头**：按 `q` 权重匹配具体媒体类型与全通配 `*/*`（浏览器直访时的 `text/html` 与 `application/xhtml+xml` 回退映射为 `json`；**不支持子类型通配如 `text/*`**）；若客户端显式声明的媒体类型均不被当前端点支持，返回 `406 Not Acceptable`。
4. **默认回退**：未提供上述任一指示或 `Accept: */*` 时，默认输出 `json`。

> **例外**：模糊搜索端点 `GET /api/v1/dictionary` 不支持路径后缀与 `?format=` 参数，仅通过 `Accept` 协商输出 `application/json`。

### 8 种标准格式对照表

| 规范名 | 接受的后缀 / `?format=` 别名 | `Content-Type` | 适用场景 |
| :--- | :--- | :--- | :--- |
| `json` | `.json` | `application/json; charset=utf-8` | Web 前端、移动客户端与结构化集成（带 `data` + `meta` 信封）。 |
| `text` | `.txt`, `txt`, `plain` | `text/plain; charset=utf-8` | 终端 MOTD、Shell 脚本与命令行速览。 |
| `csv` | `.csv` | `text/csv; charset=utf-8` | 电子表格、Anki 制卡与批量归档导入。 |
| `xml` | `.xml` | `application/xml; charset=utf-8` | 传统系统集成与结构化订阅。 |
| `yaml` | `.yaml`, `.yml`, `yml` | `application/yaml; charset=utf-8` | 配置文件、静态站点数据文件与可读性导出（同 JSON 信封结构）。 |
| `markdown` | `.md`, `md` | `text/markdown; charset=utf-8` | Obsidian / Logseq / Notion 每日笔记嵌入。 |
| `svg` | `.svg` | `image/svg+xml; charset=utf-8` | GitHub README、个人博客 `<img>` 矢量词卡（支持 `theme=light\|dark`）。 |
| `js` | `.js`, `javascript` | `application/javascript; charset=utf-8` | 零依赖 `<script async>` 网页挂件（纯 `textContent`/DOM 渲染，无 `innerHTML`）。 |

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

## 3. 统一响应信封与通用参数

### JSON / YAML 响应信封

所有 `/api/v1/*` 业务端点在输出 `json` 或 `yaml` 时均包裹为 `{ "data": ..., "meta": { ... } }`：

| `meta` 字段 | 类型 | 出现条件 | 说明 |
| :--- | :--- | :--- | :--- |
| `dataset_version` | `uint64` | 始终返回 | 当前响应所依据的词库版本号（`dataset_meta.version`）。 |
| `server_date` | `string` | 始终返回 | 服务端配置时区下的当前本地日期（`YYYY-MM-DD`）。 |
| `server_timezone` | `string` | 始终返回 | 服务端 IANA 时区名称（如 `"Asia/Shanghai"`）。 |
| `utc_offset` | `string` | 始终返回 | 服务端当前时区偏移量（如 `"+08:00"`）。 |
| `license_notice` | `string` | 始终返回 | 上游开源语料汇总署名与许可声明；单条记录上的 `license` 与 `attribution` 优先级更高。 |
| `count` | `int` | 返回记录数 `> 0` 时 | 本次 `data` 包含的条目数（单对象端点固定为 `1`；空列表以及 `/api/v1/meta`、`/api/v1/stats` 省略该字段）。 |
| `next_rollover_in_sec` | `int` | 仅 `/api/v1/daily` | 距离服务端配置时区下一个自然日 `00:00:00` 的剩余秒数（`>= 1`）。 |
| `seed` | `string` | 随机接口传入非空 `seed` 时 | 回显客户端传入的去首尾空白随机种子。 |
| `fallback_from_date` | `string` | `/api/v1/daily` 发生历史回退时 | 请求某历史日期但该日无持久化刊期、回退到更早一期时，记录原始请求的 `YYYY-MM-DD`。 |

### 词汇字段投影与展示参数

支持词汇裁剪或视觉渲染的端点可组合使用以下参数（无效取值返回 `400 Invalid Projection Parameter`）：

| 参数 | 取值范围 | 默认值 | 行为说明 |
| :--- | :--- | :--- | :--- |
| `include` | 逗号分隔：`ipa,senses,zh,en,examples,exchange,tags` | 全部字段 | 按需裁剪 `Word` 可选子字段（传 `zh` 或 `en` 时隐式保留 `senses` 并仅输出对应语种释义）。**`id`、`word` 以及已有的分级元数据（`cefr`、`cefr_source`、`ngsl_tier`、`collins`、`oxford_3000`）始终保留**。 |
| `examples` | `true` \| `false` \| `1` \| `0` | `true` | 是否为每个词条加载最多 `3` 条双语例句。**显式传入 `examples` 时优先级高于 `include`**（例如 `?include=senses&examples=true` 仍返回例句；未传 `examples` 时由 `include` 是否含 `examples` 决定）。 |
| `ipa_variant` | `both` \| `us` \| `uk` | `both` | 音标变体过滤：保留英美双音标，或仅保留美式 `us` / 英式 `uk`。 |
| `theme` | `light` \| `dark` | `light` | SVG 词卡配色主题；仅大小写不敏感的 `dark` 启用暗色主题，其余任意值均使用浅色主题。 |
| `select` | CSS 选择器字符串 | `.open-daily-english` | `js` 嵌入脚本通过 `document.querySelector(select)` 查找的目标挂载元素；若页面无匹配节点则静默退出，不修改 DOM。 |

## 4. 接口参考

| 方法与路径 | 缓存策略（`200 OK`） | 摘要 |
| :--- | :--- | :--- |
| `GET /api/v1/daily` | 当日 `max-age=<rollover>`；已固化历史日 `max-age=86400, immutable`；回退日 `max-age=60` | 当日或指定历史日期的每日一词与双语名言。 |
| `GET /api/v1/daily/history` | `public, max-age=300` | 最近 `1–30` 期已生成每日刊期列表。 |
| `GET /api/v1/daily/calendar` | `public, max-age=300` | 指定月份（`YYYY-MM`）已发布刊期日历摘要与首末日期。 |
| `GET /api/v1/words/random` | 无 `seed`：`no-store`；有 `seed`：`public, max-age=86400` | 多维条件过滤随机单词抽样（`1–50` 条）。 |
| `GET /api/v1/quotes/random` | 无 `seed`：`no-store`；有 `seed`：`public, max-age=86400` | 按分类与长度过滤随机双语名言（`1–20` 条）。 |
| `GET /api/v1/dictionary` | `public, max-age=300` | 词典模糊联想搜索（仅 JSON，省略例句）。 |
| `GET /api/v1/dictionary/{word}` | `public, max-age=86400` | 词头精确查词（`/api/v1/words/{word}` 为已弃用兼容别名）。 |
| `GET /api/v1/meta` | `public, max-age=60` | 服务版本、词库快照统计、服务器时钟与开源语料致谢。 |
| `GET /api/v1/stats` | `public, max-age=300` | 公开词库年鉴、刊期概览与 12 个时间窗口匿名调用统计。 |
| `GET /livez` · `/readyz` · `/healthz` | `no-store` | 存活探针与数据库 + 快照就绪探针。 |
| `GET /metrics` | `no-store` | Prometheus 文本格式指标（仅 API 监听端口内部可访问）。 |

### 4.1 每日一词与名言

`GET /api/v1/daily`（支持 `.ext` 后缀与全部 8 种格式）

- **选词、去重与不可变历史**：请求当日刊期时，若 `daily_editions` 尚无记录，服务端以 `HMAC-SHA256(daily_secret_salt, "daily:" + date)` 结合近 365 天已发布记录去重策略（`pickLeastRecent`，优先选择未出现或最久未出现的条目）从 `is_daily_eligible = 1` 核心候选池（核心池为空时回退全词库）确定性选出一词一言并执行 `INSERT IGNORE` 持久化；一旦落库，后续词库扩容或盐值变更均不会改变已发布日期的记录。
- **历史日期与缺口回退**：查询过去日期时仅读取 `daily_editions`，**不会为历史未运行日期补写新记录**：
  1. 命中该日记录 → 原样返回，并下发 `Cache-Control: public, max-age=86400, immutable`。
  2. 该日无记录但存在更早刊期 → 返回 `edition_date <= date` 的最近一期，`data.date` 为实际刊期日期，`meta.fallback_from_date` 标记原始请求日期（`Cache-Control: public, max-age=60`）。
  3. 早于最早一条刊期且当日亦无法物化 → 使用该日期做纯内存确定性计算返回，不写库（`Cache-Control: public, max-age=60`）。

| 参数 | 类型 | 默认值 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `date` | `string` | 服务端今日 | `YYYY-MM-DD`；格式非法返回 `400 Invalid Date Format`，大于服务端当前本地日期返回 `400 Future Date Forbidden`。 |
| `format` / `include` / `examples` / `ipa_variant` / `theme` / `select` | 见第 2–3 节 | 见第 2–3 节 | 支持全部 8 种格式及词汇投影、SVG 主题与 JS 选择器参数。 |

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
      "oxford_3000": false,
      "tags": ["gre", "ielts", "toefl"],
      "exchange": {
        "s": "serendipities"
      },
      "senses": [
        {
          "pos": "n",
          "zh": "机缘巧合；意外发现珍奇事物的本领",
          "en": "the occurrence and development of events by chance in a happy or beneficial way",
          "source": "kaikki+oewn"
        }
      ],
      "examples": [
        {
          "en": "Finding that quiet bookstore in the alley was pure serendipity.",
          "zh": "在小巷里发现那家安静的书店纯属机缘巧合。",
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
      "attribution": "Wikiquote contributors (Louis Pasteur) · CC BY-SA 4.0",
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
    "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence."
  }
}
```

### 4.2 历史刊期列表

`GET /api/v1/daily/history`（支持 `.ext` 后缀；支持格式：`json`, `csv`, `xml`, `yaml`, `markdown`）

返回 `edition_date <= before` 的已持久化完整刊期列表（按 `date` 降序排列，包含每个词条最多 `3` 条双语例句与名言详情）。当 `before` 等于服务端今日时，会先尝试预热物化今日刊期。

| 参数 | 类型 | 默认值 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `days` | `int` | `7` | 最大返回条数，取值范围 `1–30`；越界或非整数返回 `400 Invalid Days Parameter`。 |
| `before` | `string` | 服务端今日 | 截止日期上界（含当日），格式 `YYYY-MM-DD` 且不得晚于服务端今日；非法或超界返回 `400 Invalid Before Parameter`。 |
| `format` | `string` | `json` | `json` \| `csv` \| `xml` \| `yaml` \| `markdown`（及其别名）。 |

### 4.3 月度刊期日历

`GET /api/v1/daily/calendar`（支持 `.ext` 后缀；支持格式：`json`, `csv`, `yaml`）

返回指定自然月内已持久化的刊期摘要（按日期升序排列，含词头、可选 `cefr` 与首条非空中文释义首行 `zh`）以及全库最早/最晚刊期边界（上限截断至服务端今日）。请求服务端当前月份时会自动尝试预热今日刊期；`csv` 格式固定输出表头 `date,word,cefr,zh_def`。

| 参数 | 类型 | 默认值 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `month` | `string` | 服务端当前月 | `YYYY-MM`；格式非法或晚于服务端当前本地月份返回 `400 Invalid Month Parameter`。 |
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
        "zh": "短暂的；瞬息的"
      },
      {
        "date": "2026-12-06",
        "word": "serendipity",
        "cefr": "C1",
        "zh": "机缘巧合；意外发现珍奇事物的本领"
      }
    ]
  },
  "meta": {
    "dataset_version": 1,
    "server_date": "2026-12-06",
    "server_timezone": "Asia/Shanghai",
    "utc_offset": "+08:00",
    "count": 2,
    "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence."
  }
}
```

### 4.4 随机单词抽样

`GET /api/v1/words/random`（支持 `.ext` 后缀与全部 8 种格式）

直接在 Go 进程内无锁内存快照中完成多维条件过滤与无放回抽样（Partial Fisher-Yates Shuffle），再按选中的主键集合单次批量回表查询详情；若满足过滤条件的词条少于 `count`，返回全部匹配项（无匹配时 `data` 为 `[]`，`meta.count` 省略）。

| 参数 | 类型 | 默认值 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `pool` | `string` | `core` | `core`（仅从 `is_daily_eligible = 1` 核心学习池抽样；若快照中无核心词则自动回退全库）或 `all`（全量词典池）；重复传参或非法值返回 `400 Invalid Pool Parameter`。 |
| `count` | `int` | `1` | 抽样上限，范围 `1–50`（越界返回 `400 Invalid Count Parameter`）。 |
| `seed` | `string` | 空（真随机） | 非空字符串以 `SHA-256(seed)` 作为 `ChaCha8` 伪随机发生器种子启用确定性抽样：同一 `dataset_version`、`pool` 与过滤参数下结果可复现，并开启 `Cache-Control: public, max-age=86400` 与强 `ETag`。 |
| `cefr` | `string` | 不过滤 | 逗号分隔 CEFR 等级（`A1,A2,B1,B2,C1,C2`，大小写不敏感；非法值返回 `400 Invalid CEFR Parameter`）。 |
| `pos` | `string` | 不过滤 | 逗号分隔词性（`n,v,adj,adv,prep,pron,conj,interj,phrase`；词条任一释义命中即匹配；非法值返回 `400 Invalid POS Parameter`）。 |
| `tag` | `string` | 不过滤 | 逗号分隔词表或考试标签（如 `zk,gk,cet4,cet6,ky,kaoyan,ielts,toefl,gre` 或 `ngsl,ngsl_spoken,nawl,tsl,bsl`；命中任一即匹配）。 |
| `diff` | `int` | `0` | 综合难度档位 `0–5`（`0` 为不过滤；越界返回 `400 Invalid Diff Parameter`）。有 CEFR 时优先映射 `A1=1, A2=2, B1=3, B2=4, C1/C2=5`；无 CEFR 时按柯林斯星级回退（`>=4` 星为 `2`，`3` 星为 `3`，其余为 `4`）。 |
| `min_len` / `max_len` | `int` | `0` / `0` | 词头字符长度下界/上界，范围 `0–64`（`0` 表示不限制；越界分别返回 `400 Invalid Min Length Parameter` / `Invalid Max Length Parameter`；两者均 `> 0` 且 `min_len > max_len` 时返回 `400 Invalid Length Range`）。 |
| `format` / `include` / `examples` / `ipa_variant` / `theme` / `select` | 见第 2–3 节 | 见第 2–3 节 | 支持全部 8 种格式与字段投影、SVG 主题及 JS 选择器参数。 |

### 4.5 随机双语名言

`GET /api/v1/quotes/random`（支持 `.ext` 后缀与全部 8 种格式）

| 参数 | 类型 | 默认值 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `count` | `int` | `1` | 抽样上限，范围 `1–20`（越界返回 `400 Invalid Count Parameter`）。 |
| `seed` | `string` | 空（真随机） | 非空时以 `SHA-256(seed)` 驱动 `ChaCha8` 确定性抽样，并返回 `Cache-Control: public, max-age=86400` 与强 `ETag`。 |
| `category` | `string` | 不过滤 | 逗号分隔名言分类（可用分类见 `GET /api/v1/meta` 的 `quote_categories`，如 `wisdom,learning,perseverance`）。 |
| `min_len` / `max_len` | `int` | `0` / `0` | 英文名言字符长度下界/上界，范围 `0–1000`（`0` 不限制；两界均正且 `min_len > max_len` 返回 `400 Invalid Length Range`）。 |
| `format` / `theme` / `select` | 见第 2–3 节 | 见第 2–3 节 | 支持全部 8 种格式及 `theme`、`select` 参数。 |

### 4.6 词典模糊搜索

`GET /api/v1/dictionary`（**仅支持 JSON**，不接受路径格式后缀或 `?format=` 参数）

面向搜索框实时自动补全设计：将输入归一化为字母数字小写 `sw`（stripword）后分两阶段检索——优先返回精确与前缀匹配（`sw LIKE 'prefix%'`），不足 `limit` 时再用子串匹配（`sw LIKE '%sub%'`）补齐；各阶段内部按**精确命中优先 → 柯林斯星级降序 → 词长升序 → 主键升序**排序。返回词条固定省略 `examples` 以降低延迟。

| 参数 | 类型 | 默认值 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `q` | `string` | **必填** | 去首尾空白后必须包含**至少 3 个 ASCII 字母（`a-z` / `A-Z`）**，否则返回 `400 Invalid Query Parameter`。 |
| `limit` | `int` | `8` | 最大返回条数，范围 `1–20`（越界或非整数返回 `400 Invalid Query Parameter`）。 |
| `ipa_variant` | `string` | `both` | `both` \| `us` \| `uk`（非法值返回 `400 Invalid Projection Parameter`）。 |

### 4.7 词典精确查词

`GET /api/v1/dictionary/{word}`（支持 `.svg` / `.md` / `.yaml` / `.txt` / `.xml` / `.json` 后缀；不支持 `csv` 与 `js`）

- **匹配顺序**：先按数据库 `words.word` 列的 `utf8mb4_bin` 区分大小写精确匹配（可精确区分 `Polish` 与 `polish`）；未命中时回退至归一化小写字母数字 `sw` 匹配（按 `collins DESC, id ASC` 取最优词条）；仍未命中返回 `404 Word Not Found`。
- **兼容别名**：`GET /api/v1/words/{word}` 仍保留相同查词行为，但已在 OpenAPI 中标记为 `deprecated: true`。由于 `/api/v1/words/random`（含格式后缀如 `/api/v1/words/random.svg`）被随机抽样路由占用，查询单词 `"random"` 必须使用 `/api/v1/dictionary/random`。

| 参数 | 位置 | 默认值 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `word` | `path` | **必填** | URL 编码的待查词头，末尾可附带当前端点支持的格式后缀。 |
| `format` | `query` | `json` | `json` \| `text` \| `markdown` \| `xml` \| `yaml` \| `svg`（及其别名；传 `csv` 或 `js` 返回 `400 Unsupported Format`）。 |
| `include` / `examples` / `ipa_variant` / `theme` | `query` | 见第 3 节 | 同第 3 节通用词汇投影与 SVG 主题参数。 |

### 4.8 服务与词库元数据

`GET /api/v1/meta`（支持 `.json` / `.yaml` 后缀；支持格式：`json`, `yaml`）

仅接受可选参数 `format`（`json` \| `yaml`）。直接从内存快照读取服务版本（`version`）、词库版本（`dataset_version`）、词条/例句/名言总量、最近更新时间（`updated_at`）、服务端日期与时区偏移、支持的 8 种格式列表，以及 `cefr_levels`、`pos_list`、`tags`、`quote_categories` 各维度词条/名言分布计数和 9 项上游开源语料署名列表 `attributions`。空词库已加载时仍可查询；若快照尚未初始化，返回 `503 Snapshot Not Ready`。

词库由独立的 Go `ode-etl` 命令发布。手动同步后，API 在下一次轮询发现新版本时重载内存快照，`dataset_version` 随之更新。启动引导、导入与跳过规则见 [ETL 行为参考](etl.md#8-启动引导指纹与恢复)。

### 4.9 公开统计与词库年鉴

`GET /api/v1/stats`（支持 `.json` / `.yaml` 后缀；支持格式：`json`, `yaml`）

返回实时词库快照分布（`corpus`，在词库热重载后立即失效更新）与后台协程按 `stats.refresh_interval`（默认 `10m`）周期刷新的历史刊期摘要（`editions`）及匿名调用统计（`usage`）；**请求路径不执行任何数据库查询**。响应携带 `Cache-Control: public, max-age=300` 与强 `ETag`（支持 `If-None-Match` -> `304`）。若后台协程尚未完成首轮刊期查询，接口会基于内存构建即时初始视图返回 `200 OK`（此时 `data.editions` 为 `null`）；空词库已加载时仍可查询，仅当内存词库快照尚未初始化时才返回 `503 Snapshot Not Ready`。

| 参数 | 类型 | 默认值 | 约束与说明 |
| :--- | :--- | :--- | :--- |
| `range` | `string` | `7d` | 统计汇总窗口，仅影响 `data.usage.summary`（`corpus`、`editions`、`today_requests` 不随 `range` 变化）。未知取值或重复传入 `?range=7d&range=30d` 返回 `400 Invalid Range Parameter`。 |
| `format` | `string` | `json` | `json` \| `yaml`（及其别名 `yml`）。 |

#### 支持的 12 个 `range` 时间窗口与环比基线

| `range` | 类型 | `granularity` | `series` 桶数量与覆盖区间 | 环比同进度基线（`previous_start` – `previous_end`） |
| :--- | :--- | :--- | :--- | :--- |
| `24h` | 滚动窗口 | `hour` | 最近 `24` 个本地整点小时桶（含当前进行中小时） | 前推 `24` 小时的等长时段，末小时按当前小时已过时长线性折算。 |
| `3d` | 滚动窗口 | `hour` | 最近 `72` 个本地整点小时桶（含当前进行中小时） | 前推 `72` 小时的等长时段，末小时按已过时长线性折算。 |
| `today` | 日历窗口 | `hour` | 服务端今日 `00:00` 至当前整点小时桶（`1–24` 个点） | 昨日 `00:00` 至昨日同一本地时刻（利用天桶 `hour_of_day` 累加完整小时并折算当前小时）。 |
| `7d` / `14d` / `30d` / `90d` / `180d` / `1y` | 滚动窗口 | `day` | 最近 `7` / `14` / `30` / `90` / `180` / `365` 个本地自然日（含今日） | 前推相同自然日数的上一周期，最后一天截断至与今日相同的本地时刻。 |
| `week` | 日历窗口 | `day` | 本周一（ISO 周一）至今日（`1–7` 个点） | 上周一至上周同一星期几的同一本地时刻。 |
| `month` | 日历窗口 | `day` | 本月 `1` 日至今日（`1–31` 个点） | 上月 `1` 日至上月同日同一本地时刻；若今日日期超过上月总天数（如 3 月 31 日对比 2 月），则取整个上月。 |
| `year` | 日历窗口 | `day` | 本年 `1` 月 `1` 日至今日（`1–366` 个点） | 去年 `1` 月 `1` 日至去年同月同日同一本地时刻；闰年 2 月 29 日对比平年整个 `1` 月 `1` 日–`2` 月 `28` 日。 |

#### 统计口径、覆盖边界与防刷阈值

- **采集范围与隐私保护**：仅记录到达 Go 进程的 `2xx` `GET` 业务响应，归入 7 个标准端点名：`daily`、`daily_history`、`daily_calendar`、`random_words`、`random_quotes`、`dictionary_search`、`dictionary_lookup`（含已弃用别名 `/api/v1/words/{word}`）。`HEAD` 请求、`304 Not Modified`、浏览器/CDN 缓存命中、`4xx`/`5xx` 错误、健康探针、`/metrics`、`/api/v1/meta` 与 `/api/v1/stats` 自身均不计入。采集器仅保存聚合计数器，**不存储 IP、User-Agent、请求 ID、原始路径或模糊搜索词 `q`**。
- **未采集（`null`）与零流量（`0`）区分**：在首次采集时间（`usage.since`）或保留窗口下界（`stats.retention_days` 默认 `400` 天、`stats.hourly_retention_hours` 默认 `168` 小时；时区变更导致旧小时桶失效时以新覆盖起点为准）之前的 `series[i].count` 输出 `null`；覆盖起点之后无请求的时段（含停机时段）输出 `0`。当上一对比周期起点早于有效覆盖起点时，`previous_total_requests`、`previous_start`、`previous_end` 统一返回 `null`。
- **持久化状态（`usage.persistence`）**：配置了 `stats.data_file` 且读写正常时为 `"file"`；未配置 `data_file` 时为 `"memory"`。启动加载遇到损坏文件或旧版 schema 时会**立即重命名隔离**为 `<data_file>.corrupt-<UTC时间戳>`（隔离成功仍保持 `"file"`）；仅当启动隔离重命名失败（留待下次刷盘重试）、文件不可读或为高版本不兼容 schema（拒绝覆盖以保护现场）或原子落盘失败时，状态降级为 `"degraded"`，直至后续 `Flush` 恢复成功。当 `stats.enabled: false` 时，`usage.enabled` 为 `false`，`persistence` 仍反映配置模式，`since` 与 `summary` 均为 `null`。
- **热门榜单防刷门槛**：`hot_words`（仅统计真实命中核心学习池 `is_daily_eligible = 1` 的精确查词；核心池为空回退全库时不采集热门词）、`hot_filters.cefr` 与 `hot_filters.tags`（仅统计返回结果非空的 `random_words` 白名单筛选）要求条目在当前窗口内**至少出现在 `2` 个不同时间桶**，且累计命中数满足 **`hour` 粒度窗口 `>= 3` 次、`day` 粒度窗口 `>= 5` 次**；按 `count` 降序、`name` 字典序升序排列，每项最多返回前 `10` 条。所有分布列表（含 `corpus.*`、`by_endpoint`、`by_format`）均遵循相同的降序 + 名称升序确定性排序。

响应示例（`200 OK`，`application/json`）：

```json
{
  "data": {
    "corpus": {
      "dataset_version": 42,
      "updated_at": "2026-12-04T09:00:00Z",
      "word_count": 770609,
      "example_count": 27616,
      "quote_count": 1200,
      "daily_pool_word_count": 8056,
      "cefr_levels": [
        { "name": "C2", "count": 18400 },
        { "name": "C1", "count": 12600 },
        { "name": "B2", "count": 7800 },
        { "name": "B1", "count": 4900 },
        { "name": "A2", "count": 2400 },
        { "name": "A1", "count": 1200 }
      ],
      "pos_list": [
        { "name": "n", "count": 412500 },
        { "name": "adj", "count": 168200 },
        { "name": "v", "count": 124800 },
        { "name": "adv", "count": 38400 }
      ],
      "tags": [
        { "name": "gre", "count": 7490 },
        { "name": "toefl", "count": 6980 },
        { "name": "ielts", "count": 5040 },
        { "name": "cet6", "count": 4520 },
        { "name": "cet4", "count": 3860 }
      ],
      "quote_categories": [
        { "name": "wisdom", "count": 480 },
        { "name": "learning", "count": 390 },
        { "name": "perseverance", "count": 330 }
      ],
      "ngsl_tiers": [
        { "name": "unlisted", "count": 765458 },
        { "name": "NGSL", "count": 2801 },
        { "name": "NAWL", "count": 963 },
        { "name": "TSL", "count": 680 },
        { "name": "BSL", "count": 520 },
        { "name": "NGSL_SPOKEN", "count": 187 }
      ],
      "collins_stars": [
        { "name": "0", "count": 741289 },
        { "name": "1", "count": 13620 },
        { "name": "2", "count": 7240 },
        { "name": "3", "count": 4810 },
        { "name": "4", "count": 2290 },
        { "name": "5", "count": 1360 }
      ],
      "word_length_buckets": [
        { "name": "9-12", "count": 312400 },
        { "name": "5-8", "count": 289500 },
        { "name": "13+", "count": 134209 },
        { "name": "1-4", "count": 34500 }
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
    "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence."
  }
}
```

### 4.10 运维探针与指标

- **`GET /livez`**：进程存活探针，不访问数据库，始终返回 `200 OK` 与 `{"status":"ok"}`（`Cache-Control: no-store`）。
- **`GET /readyz` 与 `GET /healthz`**（两者等价）：先检查内存词库快照，再执行带 `2s` 超时与进程内并发合并的数据库连通性探测（成功与失败结果均缓存复用 `1s`）：
  - 就绪时返回 `200 OK`：`{"status":"ok","version":"v0.2.0","dataset_version":42,"server_timezone":"Asia/Shanghai"}`。
  - 快照未加载、版本为 `0`、无词条或无名言时返回 `503 Dataset Not Ready`。快照就绪但数据库不可达时返回 `503 Database Unavailable`。
- **`GET /metrics`**：以 Prometheus `text/plain; version=0.0.4`（`Cache-Control: no-store`）暴露以下 11 项指标（9 项 `ode_*` 与 2 项 `go_*`；Nginx 网关对 `/metrics` 固定返回 `404`，请直接抓取 `api-server` 监听端口如 `127.0.0.1:10621/metrics`）：

| 指标名 | 类型 | 说明 |
| :--- | :--- | :--- |
| `ode_http_requests_total{route,method,status}` | `counter` | 按路由模式（未匹配路由收敛为 `"unmatched"`，非标准方法收敛为 `"OTHER"`）、HTTP 方法与状态码累计的已完成请求数。 |
| `ode_http_request_duration_seconds{route}` | `histogram` | 按路由统计的请求耗时直方图（秒；桶边界：`0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10` 及 `+Inf`）。 |
| `ode_readiness_probe_failures_total` | `counter` | `/readyz` 与 `/healthz` 返回 `HTTP 503` 的累计次数。 |
| `ode_rate_limited_requests_total` | `counter` | 被 Go 应用层限流器拒绝（返回 `HTTP 429`）的累计请求数。 |
| `ode_dataset_version` | `gauge` | 当前内存词库快照的 `dataset_meta.version`（未加载快照时为 `0`）。 |
| `ode_snapshot_reload_failures_total` | `counter` | 后台轮询检查或重载内存词库快照失败的累计次数。 |
| `ode_usage_stats_save_failures_total` | `counter` | 公开调用统计文件原子写入保存失败的累计次数。 |
| `ode_usage_stats_load_failures_total` | `counter` | 启动加载公开调用统计持久化文件失败的累计次数。 |
| `ode_usage_stats_dropped_total` | `counter` | 因校验不通过或超出单桶词条保护上限（小时桶 `200` 词 / `8 KiB` / 单词 `50` 次；天桶 `800` 词 / `36 KiB` / 单词 `200` 次）而被丢弃的统计计数增量。 |
| `go_goroutines` | `gauge` | Go 进程当前活跃 Goroutine 数量。 |
| `go_memstats_heap_inuse_bytes` | `gauge` | Go 运行时活跃堆内存跨度（in-use heap spans）占用字节数。 |

## 5. 缓存、条件请求与限流

### 强 `ETag` 与条件请求（`304 Not Modified`）

- 除 `Cache-Control: no-store` 的响应（未带 `seed` 的随机接口及探针/指标）外，所有成功响应均对 `Content-Type + "\x00" + 渲染字节流` 计算 SHA-256 强 `ETag`，因此不同输出格式、不同 `include` / `ipa_variant` 投影或不同 `theme` 均拥有各自独立的验证器。
- 客户端携带 `If-None-Match`（支持多标签列表、`W/` 弱前缀剥离比较及 `*`）命中当前表示层 `ETag` 时，Go 服务端直接返回无响应体的 `304 Not Modified`，保留 `ETag`、`Cache-Control` 与 `Vary: Accept, Accept-Encoding`，且不计入 `/api/v1/stats` 业务调用量。

### 双层单 IP 速率限制

1. **前置 Nginx 网关限流（默认生效）**：对 `/api/*` 及 `/livez`、`/readyz`、`/healthz` 执行单 IP 平均 **`25 req/s`、突发容量 `50`（`nodelay`）** 限流。触发限流时直接由网关返回 `429 Too Many Requests`（`Retry-After: 1`、`X-Request-ID`，`detail` 为 `"rate limit exceeded at gateway; respect Retry-After"`）。
2. **Go 应用层令牌桶（默认关闭）**：当 `api-server` 不经过 Nginx 直接对外暴露时，可在 `api.yaml` 中开启 `security.rate_limit.enabled: true`（默认同样为 `25 req/s`、突发 `50`；`/livez`、`/readyz`、`/healthz`、`/metrics` 豁免）。启用后正常响应附带 `RateLimit-Limit`、`RateLimit-Remaining`、`RateLimit-Reset`，超限时返回 `Retry-After` 与 `detail: "rate limit exceeded; respect Retry-After"`。

## 6. 错误处理（RFC 9457）

已注册 API 路由返回的所有业务错误均采用 `Content-Type: application/problem+json; charset=utf-8`（附带 `Cache-Control: no-store`；前置 Nginx 网关触发的 `429` 为 `Content-Type: application/problem+json`，未注册路径则由路由器或网关返回默认 `404`）。Problem Details 响应体包含 `type`（固定为 `"about:blank"`）、`title`、`status` 与 `detail` 四个必填字段：

```json
{
  "type": "about:blank",
  "title": "Invalid Range Parameter",
  "status": 400,
  "detail": "range must be one of: 24h, 3d, 7d, 14d, 30d, 90d, 180d, 1y, year, today, week, month"
}
```

### 完整状态码与 `title` 枚举对照表

| HTTP 状态码 | 稳定 `title` 字面量 | 触发条件 |
| :--- | :--- | :--- |
| `400` | `Invalid Query Parameter` | 传入端点白名单外的查询参数名，或 `/api/v1/dictionary` 的 `q`（ASCII 字母 `< 3`）/ `limit`（非 `1–20` 整数）不合法。 |
| `400` | `Unsupported Format` | 路径后缀或 `?format=` 取值无法识别，或不被当前端点支持（如对 `/api/v1/stats` 请求 `csv`）。 |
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
| `406` | `Not Acceptable` | 未指定路径后缀与 `?format=`，且 `Accept` 请求头与端点支持格式无交集。 |
| `429` | `Too Many Requests` | 触发 Nginx 网关或 Go 应用层单 IP 速率限制（请按 `Retry-After` 秒数退避重试）。 |
| `500` | `Daily Resolution Error` | `/api/v1/daily` 解析或查询每日刊期时发生内部错误（所有 `500` 响应固定 `detail: "An internal error occurred."`，详情记入带 `request_id` 的服务端错误日志）。 |
| `500` | `History Query Error` | `/api/v1/daily/history` 查询历史刊期失败。 |
| `500` | `Calendar Query Error` | `/api/v1/daily/calendar` 查询月度刊期日历失败。 |
| `500` | `Word Query Error` | `/api/v1/words/random` 批量回表查询词条详情失败。 |
| `500` | `Quote Query Error` | `/api/v1/quotes/random` 批量回表查询名言详情失败。 |
| `500` | `Lookup Error` | `/api/v1/dictionary` 模糊搜索或 `/api/v1/dictionary/{word}` 精确查词数据库查询失败。 |
| `500` | `Response Encoding Error` | 响应序列化渲染失败。 |
| `503` | `Database Unavailable` | `/readyz` 或 `/healthz` 探测外部数据库超时或连接失败（`detail: "The service is temporarily unavailable."`）。 |
| `503` | `Dataset Not Ready` | 快照未加载、版本为 `0`、无词条或无名言；适用于 `/readyz`、`/healthz` 和依赖词库的 `/api/v1/` 接口（不含 `meta`、`stats`）。 |
| `503` | `Snapshot Not Ready` | `/api/v1/meta` 或 `/api/v1/stats` 尚无内存快照；已加载的空快照仍可查询。 |
