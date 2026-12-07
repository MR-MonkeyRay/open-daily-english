<div align="center">

# Open Daily English

零鉴权、多格式、开源合规的每日英语词汇与双语名言自托管服务。

[![License: GPL-3.0-only](https://img.shields.io/badge/License-GPL--3.0--only-blue.svg)](LICENSE)
[![Go 1.27](https://img.shields.io/badge/Go-1.27-00ADD8?logo=go&logoColor=white)](go.mod)
[![Node.js 26](https://img.shields.io/badge/Node.js-26-5FA04E?logo=nodedotjs&logoColor=white)](build/package/Dockerfile.web)
[![Vue 3.5](https://img.shields.io/badge/Vue-3.5-4FC08D?logo=vuedotjs&logoColor=white)](web/package.json)
[![OpenAPI 3.1](https://img.shields.io/badge/OpenAPI-3.1-6BA539?logo=openapiinitiative&logoColor=white)](api/openapi.yaml)

[快速开始](#快速开始docker-compose) · [在线使用](#在线使用与集成示例) · [API 文档](docs/api.md) · [ETL 行为参考](docs/etl.md) · [配置参考](#配置参考) · [许可证](#数据来源与许可证)

</div>

Open Daily English 是一个面向自托管场景的只读双语词典、每日刊期与公共 REST API 服务：随 API 镜像提供的 `ode-etl` 从开源合规语料构建词库，常驻 Go 服务在内存中维护无锁词库快照与匿名调用统计，并通过单页 Web 应用或 8 种标准格式对外输出。

> **设计边界（Non-Goals）**：本项目专注于零鉴权只读词库与公共 API 分发，不提供用户注册登录、个人生词本同步、打卡学习记录或任何写接口。

## 核心特性

- **四视图双语单页应用**：提供 `Today`（今日词卡与月度刊期日历）、`Explore`（多维抽样与 `≥ 3` 字母模糊联想查词）、`Stats`（公开调用统计与词库年鉴）与 `Docs`（内置接口文档）；`Stats` 与 `Docs` 组件及各视图接口数据均按需延迟加载，支持明暗主题、中英双语、URL 深链与浏览器前进后退，零外部字体 CDN 依赖。
- **8 种输出格式协商**：同一接口支持后缀（`.md` / `.svg` / `.yaml` 等）、`?format=` 或 `Accept` 请求头输出 `JSON`、`Plain Text`、`CSV`、`XML`、`YAML`、`Markdown`、`SVG`（明暗双色矢量卡片）与 `JavaScript`（零 `innerHTML` 嵌入组件）。
- **无锁内存抽样与确定性每日一词**：Go 进程通过 `atomic.Pointer` 持有紧凑词库索引，按 CEFR、词性位掩码、考试/词表标签、难度与词长在微秒级过滤后按主键回表；每日刊期由 `HMAC-SHA256(salt, "daily:" + date)` 结合近 365 天去重策略确定性选出，并写入 `daily_editions` 永久固化。
- **隐私优先的公开统计**：`GET /api/v1/stats` 仅按小时桶与天桶聚合到达 Go 的 `2xx` `GET` 业务调用，不记录 IP、User-Agent、请求 ID 或搜索词文本；热门查词严格门控于核心候选词池且须跨多个时间桶达到频次阈值，支持 `0600` 原子 JSON 文件落盘、同进度时段环比与后台预计算（请求路径零数据库查询）。
- **语料溯源与原子发布**：JSON、YAML 和 XML 保留所返回例句与名言的来源、署名和许可证。`ode-etl` 支持 `seed`、`incremental` 和 `full` 三种模式，通过暂存表与 `RENAME TABLE` 原子发布。导入会增加数据库负载，换表时查询可能短暂等待元数据锁。
- **生产级安全基线**：两个容器均以非特权 `UID:GID 1000:1000` 运行，数据库拆分只读/单表追加账号 `ode_api_ro` 与导入专用账号 `ode_etl_rw`，Nginx 网关内置 `25 req/s` 单 IP 限流、Gzip 压缩与严格 CSP 头，并屏蔽外部访问 `/metrics`。

## 架构概览

```mermaid
flowchart LR
  Client["Browser / CLI / Embeds"] -->|":10620 HTTP"| Nginx["web-gateway (Nginx 1.31 :10620)"]
  Nginx -->|"Static SPA & /openapi.yaml"| Client
  Nginx -->|"Proxy /api/* & Probes (127.0.0.1:10621)"| API["api-server (Go 1.27 :10621)"]
  API -->|"SELECT + INSERT IGNORE daily_editions"| DB[("MySQL 8.0+ / MariaDB 10.6+ (:3306)")]
  API <-->|"Atomic 0600 JSON Flush/Load"| Stats["data/api/stats.json"]
  API -->|"First-boot bootstrap"| ETL
  ETL["ode-etl (Go 1.27, inside api-server)"] -->|"Staging + Atomic RENAME TABLE"| DB
  Corpora["Upstream Open Corpora (data/etl)"] --> ETL
```

| 组件 | 技术栈 | 默认端口 / 运行形态 | 核心职责 |
| :--- | :--- | :--- | :--- |
| `web-gateway` | Vue 3.5 + TypeScript 6 + Nginx 1.31 | `:10620`（常驻容器） | 托管 SPA 与 `/openapi.yaml`，反向代理 API/探针，执行 `25 req/s`（突发 `50`）单 IP 限流与 Gzip 压缩，屏蔽外部访问 `/metrics`。 |
| `api-server` | Go 1.27 标准库 `net/http` | `127.0.0.1:10621`（常驻容器） | 提供零鉴权只读 REST API、强 `ETag` 条件缓存、内存快照热重载、匿名统计聚合落盘、JSON 结构化日志与 Prometheus 指标。 |
| `ode-etl`（内置于 `api-server`） | Go 1.27 | API 启动时按配置引导，后续可手动同步 | 拉取并校验上游开源语料，执行幂等建表与增量迁移（`001`–`006`），通过 `RENAME TABLE` 原子更新五张语料表并递增 `dataset_meta.version`。 |
| 外部数据库 | MySQL 8.0+ / MariaDB 10.6+ | `:3306`（外部独立实例） | 持久化词库、释义、例句、名言、历史刊期 `daily_editions` 与单行版本信标 `dataset_meta`。 |

## 快速开始（Docker Compose）

### 前置条件

- Linux 宿主机（`deployments/docker-compose.yml` 默认采用 `network_mode: host` 以直连本机或内网数据库并保留真实客户端 IP）、Docker Engine `24+` 与 Docker Compose `v2.20+`。
- 已运行的外部 **MySQL 8.0+** 或 **MariaDB 10.6+** 实例（字符集 `utf8mb4`）。

### 1. 初始化数据库与最小权限账号

先修改 `scripts/grants.example.sql` 中的两处示例密码，再以数据库管理员身份创建数据库并授权。其余表由首次启动时的 `ode-etl` 创建：

```bash
mysql -h 127.0.0.1 -u root -p < scripts/grants.example.sql
```

### 2. 准备配置文件、数据目录并启动服务

```bash
cd deployments
cp configs/api.example.yaml configs/api.yaml
cp configs/etl.example.yaml configs/etl.yaml
chmod 600 configs/api.yaml configs/etl.yaml

# 容器均以 UID:GID 1000:1000 运行，预先创建统计落盘与语料缓存目录并授权
mkdir -p data/api data/etl
sudo chown -R 1000:1000 data/api data/etl
```

按实际环境编辑 `configs/api.yaml`（数据库地址、`ode_api_ro` 密码、自定义随机 `daily_secret_salt`）与 `configs/etl.yaml`（数据库地址、`ode_etl_rw` 密码）。确保容器内的 UID 1000 能读取这两个文件。

保留 Compose 中的 ETL 配置挂载时，必须在执行 `docker compose up` 前创建 `configs/etl.yaml` 文件。否则 Docker 会在该路径创建目录，导致启动时跳过自动初始化。若要关闭自动初始化，请删除 Compose 中的 ETL 配置挂载行，而不是删除文件。

配置就绪后启动服务：

```bash
docker compose up -d
docker compose logs -f api-server
```

首次连接空库时，API 启动独立的 `ode-etl` 子进程建表，并在几秒内导入内置种子词库，无需下载上游语料。种子词库就绪后即可使用服务；后台再按 `bootstrap.mode`（默认 `full`）导入上游语料，成功后立即热重载词库。真实语料在 MariaDB 12.3 上的 Go 全量导入实测约 `1 分 40 秒–2 分 15 秒`；网络或磁盘较慢时会更久。只需种子词库时，将 `bootstrap.mode` 设为 `seed`。

### 3. 验证部署

```bash
# 就绪探针（查看 dataset_version；后台导入发布后版本号会增加）
curl -fsS http://127.0.0.1:10620/readyz

# 纯文本终端今日一词与公开统计接口
curl -fsS http://127.0.0.1:10620/api/v1/daily.txt
curl -fsS "http://127.0.0.1:10620/api/v1/stats?range=7d"
```

浏览器访问 `http://127.0.0.1:10620` 即可打开 Web 应用，访问 `http://127.0.0.1:10620/openapi.yaml` 可获取 OpenAPI 3.1 契约文件。

### 数据同步（手动）

首次初始化完成后不会定时运行 ETL。在 `deployments/` 下按需执行：

```bash
docker compose exec api-server ode-etl --mode incremental
docker compose exec api-server ode-etl --mode full
docker compose exec api-server ode-etl --verify-only
docker compose exec api-server ode-etl --migrate-only
docker compose exec api-server ode-etl --mode incremental --force
docker compose exec api-server ode-etl --version
```

若 `api-server` 未运行，可启动一次性容器（外部数据库须已运行）：

```bash
docker compose run --rm --no-deps --entrypoint ode-etl api-server --mode incremental
```

| 模式 | 导入内容与清理行为 |
| :--- | :--- |
| `seed` | 写入内置精选种子词库，不下载上游语料，也不清理旧条目。 |
| `incremental` | 导入上游语料，**不清理**本次未写入的条目或词义（上游删改的旧词义会保留，需 `full` 清除）；仍会复制并重写语料表，不是仅导入差量。 |
| `full` | 导入上游语料，重建词义并清理本次未写入的条目，保留已发布刊期引用的数据。配置了 `max_upstream_words` 或 `max_upstream_examples`，或配置的 `kaikki_jsonl_path` 不是现有普通文件时，拒绝运行；将裁掉超过一半的现有词条或例句时拒绝发布，确认上游确实缩减后加 `--allow-shrink` 重试。 |

任一上游源（ECDICT、ManyThings，及已配置的 Kaikki）解析出 0 条记录时，`incremental` 与 `full` 都会在改动数据库前失败。输入未变化时跳过发布（输出 `"skipped": true`，数据版本与更新时间不变）；需要重发时加 `--force`。有其他 ETL 持有数据库锁时退出码为 `75`，可待其结束后重试。真实语料在 MariaDB 12.3 上的增量与完整导入实测均约 `2 分钟`。建议在低峰期执行任何上游导入（`incremental` 或 `full`）：两种模式都会复制并重写语料表，增加数据库负载。若在 API 容器中运行，ETL 与 API 共用内存额度；Go ETL 导入时峰值 RSS 约 `170 MB`（不含 API 和数据库）。

**进程分离与写凭据**：HTTP 服务使用 `ode_api_ro`，`ode-etl` 使用独立的写账号。默认部署中两者在同一容器内以同一 UID 运行，API 进程也能读取挂载的 `etl.yaml`。若必须隔离写凭据，请从 Compose 的 `api-server` 服务移除 `etl.yaml` 及其密码文件（若单独挂载），并重新创建常驻容器。空库先用一次性容器以 `--mode seed` 初始化；后续同步也只在一次性容器中挂载写配置和所需凭据：

```bash
docker compose run --rm --no-deps -v ./configs/etl.yaml:/etc/open-daily-english/etl.yaml:ro \
  --entrypoint ode-etl api-server --mode incremental
```

若只需禁止启动时运行 ETL，可改设 `bootstrap.enabled: false`；此设置不会移除容器中的写配置。

停机时，API 在排空 HTTP 请求的同时向后台 ETL 发送 `SIGINT`，最多给子进程 `15s` 清理暂存表并释放数据库锁。Compose 为 API 容器预留 `30s` 停机宽限期。手动运行的 Linux 容器若未配置停机超时，`docker stop` 默认只等 `10s`；请使用 `docker stop -t 30 <容器名>`。

### 从 v0.1.6 或更早版本升级

更新 `deployments/docker-compose.yml` 与 `nginx/nginx.conf`，按快速开始准备配置文件和数据目录（可对照新模板补充 `stats`），然后在 `deployments/` 下执行：

```bash
docker compose pull && docker compose up -d --remove-orphans
```

启用 bootstrap 并挂载 `etl.yaml` 时，启动会应用尚未执行的迁移（含 `006`），不会自动重导已有完整词库。从旧版 Python ETL 升级后，首次运行 Go 导入会因管线版本变化重新发布一次；后续指纹匹配时仍可跳过。未挂载写配置时，用上面的一次性容器命令，将 `--mode incremental` 换为 `--migrate-only` 来应用迁移。

## 在线使用与集成示例

### Web 单页应用视图与快捷键

| 视图 | 访问路径 / 深链参数 | 功能说明 |
| :--- | :--- | :--- |
| **Today（今日）** | `/` 或 `/?date=2026-12-01` | 展示当日或指定历史日期的双语词卡、英美音标、可折叠词形变化、例句、双语名言、午夜倒计时与月度刊期日历。 |
| **Explore（探索）** | `/?view=explore` | 支持 CEFR `A1`–`C2`、词性、词表标签与音标偏好筛选抽样（内置后台预取队列与回退历史），以及 `≥ 3` 个 ASCII 字母的实时模糊联想查词。 |
| **Stats（统计）** | `/?view=stats&range=30d` 或 `/stats` | 展示 12 个滚动/日历时间窗口的请求趋势、24 小时活跃热力分布、格式与端点构成、热门词汇/筛选偏好及多维词库语料图谱；点击热词或筛选标签可直接跳转至探索视图。 |
| **Docs（文档）** | `/?view=docs` | 内置 9 个业务接口的参数说明、`cURL` / `Fetch` / `Python` 代码示例、格式矩阵、限流规则与 RFC 9457 错误码速查。 |

快捷键：`/` 跨视图跳转并聚焦查词输入框，`←` / `→` 在 `Explore` 视图切换上一词/下一词，`Esc` 关闭日期弹层与搜索建议下拉框。

### 命令行、Markdown 与网页嵌入

```bash
# 1. 终端每日一词（可写入 ~/.bashrc 或 ~/.zshrc）
curl -fsS --max-time 2 http://localhost:10620/api/v1/daily.txt

# 2. 按条件可复现抽样（CEFR C1/C2 + IELTS 标签 + 固定随机种子）
curl -fsS "http://localhost:10620/api/v1/words/random?count=3&cefr=C1,C2&tag=ielts&seed=study-01"

# 3. 模糊联想搜索与词典精确查词（导出 YAML / 明暗 SVG 卡片）
curl -fsS "http://localhost:10620/api/v1/dictionary?q=seren&limit=5"
curl -fsS "http://localhost:10620/api/v1/dictionary/serendipity.yaml?include=ipa,senses,examples"

# 4. 导出月度刊期日历 CSV 与 30 天公开调用统计 YAML
curl -fsS "http://localhost:10620/api/v1/daily/calendar.csv?month=2026-12"
curl -fsS "http://localhost:10620/api/v1/stats.yaml?range=30d"
```

Markdown / GitHub Pages 静态嵌入 SVG 词卡：

```markdown
![Daily English Card](https://your-domain.example.com/api/v1/daily.svg?theme=dark)
```

任意网页零依赖嵌入（脚本使用纯 DOM API 渲染目标容器，不使用 `innerHTML`）：

```html
<div class="open-daily-english"></div>
<script async src="https://your-domain.example.com/api/v1/daily.js?select=.open-daily-english"></script>
```

### API 端点速览

完整参数约束、字段投影、缓存策略、统计口径与全部 31 个 RFC 9457 错误标题请查阅 **[`docs/api.md`](docs/api.md)** 与 **[`api/openapi.yaml`](api/openapi.yaml)**。

| 路径 | 支持格式 | 说明 |
| :--- | :--- | :--- |
| `GET /api/v1/daily` | 全部 8 种 | 获取当日或 `?date=YYYY-MM-DD` 历史刊期（禁止未来日期；历史缺口自动回退最近一期）。 |
| `GET /api/v1/daily/history` | `json` `csv` `xml` `yaml` `markdown` | 分页获取 `before` 日期起最近 `1–30` 期已生成刊期。 |
| `GET /api/v1/daily/calendar` | `json` `csv` `yaml` | 获取指定 `month=YYYY-MM` 月度已归档刊期摘要与归档首末日期边界。 |
| `GET /api/v1/words/random` | 全部 8 种 | 按词池（`core`/`all`）、CEFR、词性、标签、难度、词长及可选 `seed` 抽样 `1–50` 个单词。 |
| `GET /api/v1/quotes/random` | 全部 8 种 | 按分类、长度及可选 `seed` 抽样 `1–20` 条双语名言。 |
| `GET /api/v1/dictionary` | `json`（仅 `Accept`） | 词典模糊搜索（`q` 至少含 3 个 ASCII 字母，`limit` `1–20`，默认 `8`，省略例句）。 |
| `GET /api/v1/dictionary/{word}` | `json` `text` `markdown` `xml` `yaml` `svg` | 按词头精确查词（区分大小写优先，回退归一化 `sw`）；旧别名 `/api/v1/words/{word}` 已弃用。 |
| `GET /api/v1/meta` | `json` `yaml` | 服务版本、数据版本、词库总量、各维度计数分布、服务器时钟与上游开源致谢列表。 |
| `GET /api/v1/stats` | `json` `yaml` | 公开词库年鉴、刊期概览与 12 个时间窗口（`range=24h..1y` / `today..year`）匿名调用统计。 |
| `GET /livez` · `/readyz` · `/healthz` | `json` | 存活探针与数据库 + 内存词库快照就绪探针（`/healthz` 与 `/readyz` 等价）。 |
| `GET /metrics` | Prometheus 文本 | 暴露 11 项指标（9 项 `ode_*` 与 2 项 `go_*`；仅限 `api-server` 监听端口内部抓取，Nginx 网关固定返回 `404`）。 |

## 配置参考

`api-server`（支持 `-config <path>`、`-version`、`-healthcheck`）与 `ode-etl`（支持 `--config <path>`、`--version`）均通过严格 YAML 文件配置；完整中文逐项注释见 [`deployments/configs/api.example.yaml`](deployments/configs/api.example.yaml) 与 [`deployments/configs/etl.example.yaml`](deployments/configs/etl.example.yaml)。**切勿将任何配置项设为 `null`**；不需要启用的可选键请保持 `#` 注释状态。

### `api.yaml` 关键配置项

| 配置键 | 默认值（代码 / 样例） | 校验范围与说明 |
| :--- | :--- | :--- |
| `server.host` / `server.port` | `"0.0.0.0"` / `10621`（样例绑 `"127.0.0.1"`） | 监听地址与端口（`1–65535`）；配合本机 Nginx 反代时请绑定 `127.0.0.1`，若改为 `0.0.0.0` 直连暴露则须开启 `security.rate_limit`。 |
| `server.timezone` | `""`（沿用进程时区，容器默认 `TZ=Asia/Shanghai`） | 显式设置时须为有效 IANA 时区名；决定每日刊期零点切日、`today`/`week`/`month`/`year` 统计边界与未来日期校验。 |
| `server.read_header_timeout` / `read_timeout` / `write_timeout` | `5s` / `10s` / `15s` | 三个请求读写超时均须为正时长（`> 0`）。 |
| `server.idle_timeout` / `shutdown_timeout` | `60s` / `8s` | 空闲长连接超时与优雅停机排空上限；HTTP 排空结束后进程还会执行最长 `3s` 的统计最终刷盘。 |
| `database.*` | `127.0.0.1:3306` / `open_daily_english` | 使用 `ode_api_ro` 账号；支持 `password` 或 `password_file`（互斥）及 `tls.mode`（`disabled` \| `skip-verify` \| `verify-full`），连接池默认 `max_open_conns: 30`、`max_idle_conns: 10`、`conn_max_lifetime: 15m`、建连/读/写超时各 `5s`。 |
| `bootstrap.enabled` | `true` | 启动时调用 `ode-etl` 建表、迁移，数据版本为 0 时导入种子词库；写配置缺失或不是普通文件时跳过。 |
| `bootstrap.mode` | `"full"` | 首次启动种子就绪后执行的模式，取值 `seed`、`incremental` 或 `full`；`seed` 不启动后台导入。 |
| `bootstrap.etl_command` / `bootstrap.etl_config` | `"/usr/local/bin/ode-etl"` / `"/etc/open-daily-english/etl.yaml"` | ETL 可执行文件与写账号配置文件路径。 |
| `bootstrap.lock_timeout` | `10m` | 等待 ETL 锁的非负时长，向上取整为秒；`0s` 表示不等待。同步引导最多等 `30s`，后台导入使用完整配置值。若引导因锁被占用而跳过，API 继续使用现有已发布词库；没有可用词库时启动失败，待导入结束后重启。 |
| `lexicon.daily_secret_salt` | `"open-daily-english-v1"` | 非空字符串；使用公开默认值时启动会输出可预测性提示，生产环境建议改为高熵随机串（已落库刊期不受影响）。 |
| `lexicon.reload_poll_interval` | `60s` | 后台轮询 `dataset_meta.version` 并在版本变更时无锁热切换内存词库快照的间隔（`>= 100ms`）。 |
| `stats.enabled` | `true` | 是否采集公开业务调用统计；设为 `false` 时 `/api/v1/stats` 仍返回词库与刊期概览，`usage.summary` 为 `null`。 |
| `stats.data_file` | `""`（样例 `"/var/lib/open-daily-english/stats.json"`） | 统计 `0600` 原子持久化文件路径；为空时仅保存在内存并在启动时记录告警。**多副本部署时每个 API 实例必须使用独立文件路径，禁止共享同一文件**。 |
| `stats.flush_interval` / `refresh_interval` | `5m` / `10m` | 脏统计落盘周期（`>= 30s`）与 `/api/v1/stats` 使用统计及刊期摘要后台刷新周期（`>= 1m`）。 |
| `stats.retention_days` / `hourly_retention_hours` | `400` / `168` | 天桶保留天数（`366–3660`）与小时桶保留小时数（`144–744`）。 |
| `security.cors_allow_origin` | `"*"` | `Access-Control-Allow-Origin` 响应头；修改时请同步调整 `deployments/nginx/nginx.conf` 中 `@rate_limited` 的同名头。 |
| `security.trusted_proxy_cidrs` | `[]` | 可信反向代理网段（禁止 `/0`、主机位非零或 IPv4-mapped IPv6）；仅直连对端命中该列表时才采信 `X-Forwarded-For` 转发链与单值合法 `X-Request-ID`。 |
| `security.rate_limit.*` | `enabled: false`（`25` rps / 突发 `50`） | 应用层单 IP 令牌桶默认关闭（由前置 Nginx 网关统一限流）；启用时要求 `requests_per_second > 0` 且 `burst >= 1`。 |

### `etl.yaml` 关键配置项

| 配置键 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `database.*` | `127.0.0.1:3306` / `open_daily_english` | 使用具备建表、迁移与 `RENAME TABLE` 权限的 `ode_etl_rw` 账号；密码文件和 TLS 校验见下文。 |
| `etl.mode` | `"seed"` | `"seed"`（内置精选种子词库）、`"incremental"`（导入上游、不清理旧条目）、`"full"`（全量重建并清理未写入条目，自动保留已发布刊期引用）。可通过命令行 `--mode` 覆盖。 |
| `etl.data_dir` | `"/work/data"` | 上游语料下载与 ETag 缓存目录（宿主机开发可设为 `"./data/etl"`）。 |
| `etl.init_schema` / `verify_after_import` | `true` / `true` | 导入前自动应用幂等表结构与 `001`–`006` 迁移（`--migrate-only` 只执行此阶段）；发布后校验版本、非空词库、候选池、刊期外键引用与许可字段（支持 `--verify-only` 单独巡检）。 |
| `etl.max_upstream_words` / `max_upstream_examples` | 未启用（不截断） | 调试用正整数上限，限制读取的原始词典记录数与原始例句行数；`full` 模式禁止设置。 |
| `etl.kaikki_jsonl_path` / `manythings_sha256` / `http_user_agent` | 未启用 | 可选离线 Kaikki `.jsonl`/`.jsonl.gz` 路径（仅 `full` 模式生效）、ManyThings 归档 SHA-256 固定值与自定义抓取 `User-Agent`。 |

- **密码文件**：API 与 ETL 均不允许同时设置非空的 `password` 和 `password_file`。两者只去掉末尾的一组 CRLF 或一个 LF，保留其余空白，结果不得为空。ETL 要求文件为有效 UTF-8；API 直接读取原始字节，不校验编码。
- **TLS**：两者都支持 `disabled`、`skip-verify` 和 `verify-full`。`ca_file` 与 `server_name` 仅可用于 `verify-full`；留空时分别使用系统信任根和数据库主机名。API 的 CA 文件只需含至少一个可解析的标准 `CERTIFICATE` 块，其余无效块可被跳过；ETL 会拒绝畸形 PEM 或无效证书块，即使同一文件含有效证书，也不接受 OpenSSL 专用的 `TRUSTED CERTIFICATE` 块。ETL 在 `skip-verify` 和 `verify-full` 中均显式要求 TLS 1.2 或更高版本；API 仅在 `verify-full` 中显式设定该下限，`skip-verify` 使用驱动及 Go 的默认设置。

手动运行 `ode-etl` 时，`--lock-timeout SECONDS` 指定等锁秒数（非负整数，默认 `0`，即不等待；不适用于只读巡检）。`--verify-only`、`--migrate-only` 与服务启动用的 `--bootstrap` 互斥；`--bootstrap` 的 `--mode` 指定后续上游模式，不改变空库先导入种子词库的行为。

## 本地开发与测试

### 工具链要求

- **Go** `1.27+`
- **Node.js** `26+` 与 `npm`

### 常用命令

以下命令从仓库根目录执行。在本地导入种子前，先按[快速开始](#快速开始docker-compose)创建数据库与账号，再执行 `make deploy-init` 并填写 `deployments/configs/etl.yaml` 中的连接信息。

```bash
# 运行全量测试（Go race 单测、前端 ESLint + Vitest + vue-tsc）
make test

# 格式化、静态检查并完整构建前后端产物
make all

# 本地初始化配置目录并运行 Go ETL 种子导入、专项测试或只读巡检
make etl-seed
make test-etl
go run ./cmd/ode-etl --config deployments/configs/etl.yaml --verify-only

# 本地启动 Go API (:10621) 与 Vite 开发服务器 (:10620 自动代理 /api、健康探针与 /openapi.yaml)
go run ./cmd/api-server -config deployments/configs/api.yaml
cd web && npm ci && npm run dev

# 单独构建 API / ETL 二进制、前端静态包、发行归档包（dist/）或两个容器镜像
make build-api
make build-etl
make build-web
make package
make images
```

`make package` 生成的 Linux `amd64` / `arm64` 发行归档均包含 `bin/api-server` 与 `bin/ode-etl`。Alpine 3.24 API 镜像内置两个静态 Go 二进制，由 `root:root` 持有：`/usr/local/bin/api-server` 和 `/usr/local/libexec/open-daily-english/ode-etl`。容器中的命令 `/usr/local/bin/ode-etl` 通过 `nice -n 10` 执行后者。

若设置 `etl.init_schema: false`，请由数据库管理员在导入前应用所需的表结构和迁移。Linux 发行归档中的 SQL 位于 `sql/schema.sql` 和 `sql/migrations/*.sql`；API 镜像中的相同文件位于 `/usr/local/share/open-daily-english/sql/`，运行用户可读但不可写。

### 参与贡献

提交 Pull Request 前，请确保本地通过以下全部校验：

```bash
./build/check-version.sh
test -z "$(gofmt -l .)"
go vet ./...
make test && make build-web
```

## 目录结构

```text
open-daily-english/
├── VERSION                        # 单一权威语义化版本号（v0.1.6）
├── Makefile                       # 格式化、测试、构建、打包与 Compose 快捷入口
├── api/openapi.yaml               # OpenAPI 3.1.0 接口契约（网关同步发布于 /openapi.yaml）
├── docs/api.md                    # 完整 HTTP API 参考手册
├── build/
│   ├── build.sh                   # Go 二进制、Web 产物、发行归档包与多架构镜像统一构建脚本
│   ├── check-version.sh           # 跨 Go / OpenAPI / Web / 标签版本号一致性校验脚本
│   └── package/                   # Dockerfile.{api,web} 多阶段非特权镜像构建文件
├── cmd/
│   ├── api-server/                # Go API 服务启动、后台协程编排与优雅停机刷盘入口
│   └── ode-etl/                   # Go ETL 命令行入口、参数解析、信号与退出码处理
├── internal/
│   ├── bootstrap/                 # 首次启动与后台导入的 ETL 子进程管理
│   ├── clock/                     # IANA 时区封装、日期格式化与午夜切日秒数计算
│   ├── config/                    # YAML 配置严格解码与默认值/边界校验
│   ├── etl/                       # Go ETL 行为实现
│   │   ├── config/                # etl.yaml 严格解码、默认值与边界校验
│   │   ├── corpus/                # 导入过程使用的内存语料模型
│   │   ├── normalize/             # 词头、释义、例句、CEFR 与 Unicode 归一化
│   │   ├── pystr/                 # 冻结旧版语料语义所需的 Python 字符串兼容层
│   │   ├── seed/                  # 内嵌精选种子语料
│   │   ├── source/                # 上游下载、缓存、校验与各语料解析器
│   │   ├── publish/               # MySQL 暂存、原子换表、校验与恢复
│   │   │   └── sql/               # 内嵌表结构与 001–006 数据库迁移
│   │   └── pipeline/              # 模式编排、bootstrap、指纹与跳过判断
│   ├── formatter/                 # 8 种输出格式渲染器、Accept 协商与 RFC 9457 错误输出
│   ├── handler/                   # HTTP 路由、强 ETag、限流、结构化访问日志与 Prometheus 指标
│   ├── lexicon/                   # 领域模型、响应信封与字段投影
│   ├── sampler/                   # 无锁内存词库快照与 HMAC-SHA256 / ChaCha8 确定性抽样器
│   ├── store/                     # MySQL 连接池、每日刊期幂等落库与快照热重载器
│   ├── usagestats/                # 匿名小时桶/天桶调用采集、0600 原子落盘与窗口汇总计算
│   └── version/                   # 编译期 -ldflags 注入与构建信息回退
├── web/                           # Vue 3.5 + TypeScript 6 单页应用（Today / Explore / Stats / Docs）
├── scripts/grants.example.sql     # ode_etl_rw / ode_api_ro 最小权限双账号授权模板
└── deployments/
    ├── docker-compose.yml         # 生产级非特权双服务编排文件
    ├── configs/                   # api.example.yaml 与 etl.example.yaml 配置模板
    └── nginx/nginx.conf           # Nginx 反向代理、限流、缓存、安全头与 CSP 配置
```

## 数据来源与许可证

### 上游开源语料致谢（TASL）

二次分发语料时，请使用 JSON、YAML 或 XML 获取完整署名：这些格式的业务响应包含 `meta.license_notice`（XML 为 `<meta><license_notice>`），返回的例句和名言均保留 `source`、`attribution`、`license` 字段。

其他格式不含 `meta.license_notice`，只保留以下信息：

| 格式 | 例句与名言的署名和许可信息 |
| :--- | :--- |
| Markdown | 显示例句与名言的 `attribution`，不输出 `source` 或 `license`。 |
| CSV | 仅随机名言导出有 `attribution` 列；每日刊期和历史刊期只有名言文本与作者，词条导出仅含首条例句文本，不含例句的三项溯源字段。 |
| SVG | 每日词卡显示名言的 `license`；随机名言卡显示首条名言的 `attribution`。词条卡不显示例句的溯源字段。 |
| 纯文本 / JavaScript | 名言可显示作者，但不输出例句或名言的 `source`、`attribution` 或 `license`；JavaScript 嵌入的是纯文本。 |

上游语料及其许可证：

| 语料 / 项目 | 用途 | 许可证 | 来源与接入方式 |
| :--- | :--- | :--- | :--- |
| **ECDICT** | 核心英汉词头、释义、音标、词形变化、考试标签与柯林斯星级 | MIT License | [skywind3000/ECDICT](https://github.com/skywind3000/ECDICT)（`incremental` / `full` 自动拉取） |
| **Kaikki.org / Wiktionary** | 英文词义与音标扩充 | CC BY-SA 4.0 | [kaikki.org](https://kaikki.org/dictionary/English/)（`full` 模式可选离线导入，种子词库含精选扩充） |
| **Open English WordNet** | 英文词义交叉校验参考（预标注于内置精选词条） | CC BY 4.0 | [globalwordnet/english-wordnet](https://github.com/globalwordnet/english-wordnet) |
| **CEFR-J Vocabulary Profile v1.5** | `A1`–`B2` 权威欧洲共同语言参考框架分级 | Attribution Required | [Tokyo University of Foreign Studies (Tono Lab)](http://www.cefr-j.org/)（`incremental` / `full` 自动拉取） |
| **Octanove Vocabulary Profile C1/C2** | `C1`–`C2` 高阶词汇分级补充 | CC BY-SA 4.0 | [octanove/vocabulary-profile](https://github.com/octanove/vocabulary-profile)（`incremental` / `full` 自动拉取） |
| **New General Service List 1.2** | 核心高频通用/口语/学术/商务词表分层（预标注于内置种子词库） | CC BY-SA 4.0 | Browne, Culligan & Phillips ([newgeneralservicelist.com](https://www.newgeneralservicelist.com/)) |
| **Tatoeba & ManyThings.org** | 英汉双语例句及词形对齐映射 | CC BY 2.0 FR | [Tatoeba Project](https://tatoeba.org/) · [ManyThings.org](https://www.manythings.org/anki/)（`incremental` / `full` ETag 同步） |
| **English Wikiquote** | 双语名言出处（预收录于内置名言库） | CC BY-SA 4.0 | [en.wikiquote.org](https://en.wikiquote.org/) |
| **Open Daily English Curated** | 内置自编双语例句（`curated_cc0`）、公有领域名言与谚语译文 | CC0 1.0 / Public Domain | `internal/etl/seed/seed_corpus.json`（注：该文件中的词条释义与 Wikiquote 名言仍遵循各自上游许可证） |

> **数据库磁盘容量参考**：`seed` 模式仅占用约 `15 MB`；`incremental` / `full` 模式导入约 `77` 万词条与 `2.8` 万双语例句后稳态占用约 `350–500 MB`，由于原子换表期间需同时保留线上表、`_staging` 暂存表及索引与 Binlog/Undo 日志，请为数据库预留至少 **`1.0–1.5 GB`** 可用空间。

### 许可证

- **源代码**：本项目仓库内的服务端、前端、Go ETL 与部署配置均以 **[GNU General Public License v3.0 only (`GPL-3.0-only`)](LICENSE)** 授权发布。
- **词典与语料内容**：API 输出及数据库导入的词条、例句与名言内容分别遵循各自上游开源许可证（见上表及 JSON、YAML、XML 中例句与名言的 `license` 与 `attribution` 字段），不适用源代码的 GPL-3.0 协议；二次分发语料数据时请保留对应的署名与相同方式共享声明。
