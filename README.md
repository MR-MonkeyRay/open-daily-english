<div align="center">

# Open Daily English

零鉴权、多格式、开源合规的每日英语词汇与双语名言自托管服务。

[![License: GPL-3.0-only](https://img.shields.io/badge/License-GPL--3.0--only-blue.svg)](LICENSE)
[![Go 1.27](https://img.shields.io/badge/Go-1.27-00ADD8?logo=go&logoColor=white)](go.mod)
[![Node.js 26](https://img.shields.io/badge/Node.js-26-5FA04E?logo=nodedotjs&logoColor=white)](build/package/Dockerfile.web)
[![Vue 3.5](https://img.shields.io/badge/Vue-3.5-4FC08D?logo=vuedotjs&logoColor=white)](web/package.json)
[![OpenAPI 3.1](https://img.shields.io/badge/OpenAPI-3.1-6BA539?logo=openapiinitiative&logoColor=white)](api/openapi.yaml)

[快速开始](#快速开始docker-compose) · [在线使用](#在线使用与集成示例) · [API 文档](docs/api.md) · [ETL 行为参考](docs/etl.md) · [CDN 接入](docs/cdn.md) · [配置参考](#配置参考) · [CI 与发布](#ci-与发布流程) · [许可证](#数据来源与许可证)

</div>

Open Daily English 是面向自托管场景的只读双语词典、每日刊期与公共 REST API 服务。镜像内置的 `ode-etl` 从开源合规语料构建词库，常驻 Go 服务在内存中维护无锁词库快照与匿名调用统计，并通过单页 Web 应用（含预生成静态页面外壳与服务端渲染页面）及 8 种标准格式对外输出。

> **设计边界（Non-Goals）**：专注于零鉴权只读词库与公共 API 分发，不提供用户注册登录、个人生词本同步、打卡记录或任何写接口。

## 核心特性

- **五视图双语单页应用**：包含 `Today`（今日词卡与月度日历）、`Explore`（多维抽样、模糊联想与精确查词）、`Quiz`（词汇自测、错题本、成绩历史与浏览器本地 JSON 备份，进度与数据仅存本地，服务端不存储作答或错题）、`Stats`（调用统计与词库年鉴）和 `Docs`（内置接口文档）；支持按需懒加载与分包更新恢复、明暗主题、中英双语及 URL 深链，零外部字体 CDN 依赖。
- **8 种输出格式协商**：支持通过路径后缀（`.md` / `.svg` / `.yaml` 等）、`?format=` 或 `Accept` 头输出 `JSON`、`Plain Text`、`CSV`、`XML`、`YAML`、`Markdown`、`SVG`（明暗双色矢量卡片）与 `JavaScript`（纯 DOM 零 `innerHTML` 挂件）。
- **无锁内存抽样与确定性每日一词**：通过 `atomic.Pointer` 持有紧凑词库索引，微秒级完成多维过滤与主键回表；每日刊期由 `HMAC-SHA256(salt, "daily:" + date)` 结合近 365 天去重策略确定性选出，写入 `daily_editions` 永久固化。
- **双语名言、谚语与成语**：每日刊期从名言和谚语中抽选（仅当全库都是成语时才回退到全库）；随机接口可用 `/api/v1/quotes/random?category=idiom` 单独抽取成语。ETL 只选用已有的人工译文或释义。
- **隐私优先的公开统计**：`GET /api/v1/stats` 仅按小时桶与天桶聚合 `2xx` `GET` 业务调用，不记录 IP、User-Agent、请求 ID 或搜索词；热词严格限定于核心候选池且须跨多个时间桶达标，支持 `0600` 原子落盘、同进度环比与零数据库查询预计算。
- **语料溯源与原子发布**：`JSON`、`YAML`、`XML` 完整保留例句与名言的 `source`、`attribution`、`license`。`ode-etl` 支持 `seed`、`incremental`、`full` 三种模式，通过 `_staging` 暂存表与单条 `RENAME TABLE` 原子切换五张语料表。
- **生产级安全基线**：容器默认以非特权 `1000:1000`、只读根文件系统、`cap_drop: ALL` 与日志轮转运行；数据库拆分只读/追加账号 `ode_api_ro` 与导入账号 `ode_etl_rw`；Nginx 网关内置分路由单 IP 限流、Gzip 压缩与严格 CSP 头，并屏蔽外部访问 `/metrics`。

## 架构概览

```mermaid
flowchart LR
  Client["Browser / CLI / Embeds"] -->|":10620 HTTP"| Nginx["web-gateway (Nginx 1.31 :10620)"]
  Nginx -->|"SPA, page shells & /openapi.yaml"| Client
  Nginx -->|"Proxy /api/*, SSR, sitemaps & probes"| API["api-server (Go 1.27 :10621)"]
  API -->|"Fetch /index.html shell (seo.shell_url)"| Nginx
  API -->|"SELECT + INSERT IGNORE daily_editions"| DB[("MySQL 8.0+ / MariaDB 10.6+ (:3306)")]
  API <-->|"Atomic 0600 JSON Flush/Load"| Stats["data/api/stats.json"]
  API -->|"Startup bootstrap (when etl.yaml mounted)"| ETL
  ETL["ode-etl (Go 1.27 CLI, inside api-server)"] -->|"Staging + Atomic RENAME TABLE"| DB
  Corpora["Upstream Open Corpora (data/etl)"] --> ETL
```

| 组件 | 技术栈 | 默认端口 / 运行形态 | 核心职责 |
| :--- | :--- | :--- | :--- |
| `web-gateway` | Vue 3.5 + TypeScript 6 + Nginx 1.31 | `:10620`（常驻容器） | 托管 SPA、构建时预生成页面外壳（`/explore`、`/quiz`、`/stats`、`/docs`）与 `/openapi.yaml`，反代 API、SSR 页面（`/`、`/daily/{date}`、`/word/{word}`）、`/robots.txt`、站点地图与探针（SSR 返回 `500`/`502`/`503`/`504` 时回退 `/index.html`），执行单 IP 限流（模糊搜索 `5 req/s`、突发 `10`；其余反代路由 `25 req/s`、突发 `50`）与 Gzip 压缩，拦截外部 `/metrics`。 |
| `api-server` | Go 1.27 标准库 `net/http` | `127.0.0.1:10621`（常驻容器） | 提供只读 REST API、`ETag` 条件缓存、首页/往期归档/单词页服务端渲染（经 `seo.shell_url` 拉取外壳）与 `/robots.txt`/站点地图、旧查询参数 301 重定向、内存快照热重载、匿名统计落盘、JSON 访问日志与 Prometheus 指标。 |
| `ode-etl`（内置于 `api-server`） | Go 1.27 | 启用引导且挂载 `etl.yaml` 时随启动调用；平时按需手动执行 | 拉取并校验开源语料，执行幂等建表与增量迁移（`001`–`006`），原子替换五张语料表并递增 `dataset_meta.version`。 |
| 外部数据库 | MySQL 8.0+ / MariaDB 10.6+ | `:3306`（外部独立实例） | 持久化词库、释义、例句、名言、历史刊期 `daily_editions` 与单行版本信标 `dataset_meta`。 |

## 快速开始（Docker Compose）

### 前置条件

- Linux 宿主机（`deployments/docker-compose.yml` 默认使用 `network_mode: host` 直连本机/内网数据库并保留真实客户端 IP）、Docker Engine `24+` 与 Docker Compose `v2.20+`。
- 已运行的外部 **MySQL 8.0+** 或 **MariaDB 10.6+** 实例（字符集 `utf8mb4`）。

### 1. 初始化数据库与最小权限账号

从**仓库根目录**（或发行归档解压目录）创建权限为 `0600` 的私有 SQL 副本并打印路径，避免将密码写入受版本控制的 `scripts/grants.example.sql`。脚本会建库、预建 `daily_editions` 表（用于单表 `INSERT` 授权）并创建最小权限双账号，其余 6 张表由首次启动的 `ode-etl` 自动初始化：

```bash
grants_sql="$(mktemp)" && install -m 600 scripts/grants.example.sql "$grants_sql" && printf '私有副本路径：%s\n' "$grants_sql"
```

用编辑器打开上面打印的路径（`$grants_sql`），将两处 `CHANGE_ME_STRONG_` 占位密码替换为强密码并保存。确认编辑完成后，在**同一终端**执行导入（执行成功后自动删除副本）：

```bash
rc=0
if [ -f "${grants_sql:-}" ] && [ ! -L "$grants_sql" ] && [ -r "$grants_sql" ]; then
  grep -q 'CHANGE_ME_STRONG_' "$grants_sql" || rc=$?
fi
if [ "$rc" -eq 1 ]; then
  mysql -h 127.0.0.1 -u root -p < "$grants_sql" && rm -f -- "$grants_sql" ||
    echo "导入或删除副本失败，含密码副本可能仍保留，请排查或手动删除：$grants_sql" >&2
else
  echo '请检查临时文件，并替换两处示例密码' >&2
fi
```

### 2. 准备配置文件、数据目录并启动

从**仓库根目录**（或发行归档解压目录）进入 `deployments/`（仅切换一次，后续 `docker compose` 命令均在此执行；仅缺失时创建配置文件，避免覆盖已有配置）：

```bash
cd deployments
for name in api etl; do
  file="configs/${name}.yaml"
  if [ ! -e "$file" ]; then
    install -m 600 "configs/${name}.example.yaml" "$file"
  fi
  test -f "$file" || { echo "$file must be a regular file" >&2; exit 1; }
done

# 容器以 UID:GID 1000:1000 运行，预先创建统计落盘与语料缓存目录并授权
mkdir -p data/api data/etl
sudo chown -R 1000:1000 data/api data/etl
```

按实际环境修改 `configs/api.yaml`（数据库地址、`ode_api_ro` 密码、随机 `daily_secret_salt`）与 `configs/etl.yaml`（数据库地址、`ode_etl_rw` 密码），并将配置文件设为容器用户只读：

```bash
sudo chown 1000:1000 configs/api.yaml configs/etl.yaml
sudo chmod 600 configs/api.yaml configs/etl.yaml
```

> **挂载注意**：Compose 不会自动创建缺失的配置文件。启动前请确认两个 YAML 路径都是普通文件。若数据库已初始化且无需挂载写库凭据，可移除 `etl.yaml` 的整个挂载项；仅设置 `bootstrap.enabled: false` 不会取消挂载。

```bash
docker compose up -d          # v0.2.5 发布后可用 ODE_VERSION=v0.2.5 固定镜像版本
docker compose logs --tail 50 api-server
```

> **Makefile 替代路径**（仅源码仓库根提供，发行归档不含）：在仓库根目录运行 `make deploy-init`（仅缺失时创建配置与数据目录，不覆盖已有文件，但**不**执行 `chown 1000:1000`），按上文编辑并授权后运行 `make compose-up` 启动。`make compose-up` 与 `make compose-etl` 不会自动补建配置文件。

首次连接空库时，`api-server` 先同步导入内置种子词库并立即就绪，随后按 `bootstrap.mode`（默认 `full`，仅用种子库可设为 `seed`）在后台拉取上游语料并热切换内存快照。若遇锁竞争或导入失败，后台任务按 `1m → 5m → 15m → 1h` 间隔自动重试，直至导入完成或服务停机。

### 3. 验证部署

```bash
curl -fsS http://127.0.0.1:10620/readyz
curl -fsS http://127.0.0.1:10620/api/v1/daily.txt
curl -fsS "http://127.0.0.1:10620/api/v1/stats?range=7d"
```

浏览器访问 `http://127.0.0.1:10620` 打开 Web 应用，访问 `http://127.0.0.1:10620/openapi.yaml` 获取 OpenAPI 3.1 契约。

### 接入 CDN（可选）

前置 Nginx 网关支持以回源密钥头（`X-ODE-Origin-Auth`）安全识别 Cloudflare 与腾讯云 EdgeOne 的真实客户端 IP，并已分层设置浏览器与 CDN 缓存时长（`s-maxage`）及可缓存页面路由。完整配置与发版清缓存步骤见 [`docs/cdn.md`](docs/cdn.md)。

### 数据同步与运维

> **升级名言库（破坏性变更）**：已完成上游导入的部署不会因重启自动重导。更新所有 API 实例后，在仓库根目录执行一次 `ETL_MODE=incremental make compose-etl`；离线或仅使用种子语料的部署可改为执行一次 `ETL_MODE=seed make compose-etl`，修正 12 条内置记录。名言分类由主题改为类型，请将旧的 `category=wisdom` 等筛选改为 `quote`（名言）、`proverb`（谚语）或 `idiom`（成语）。可在 `/api/v1/meta` 的 `data.quote_categories` 查看导入结果。
>
> `incremental` 与 `full` 除现有的 `raw.githubusercontent.com` 和 `www.manythings.org` 外，还会访问 `www.mdbg.net`、`downloads.tatoeba.org` 和 `kaikki.org`；限制出站访问的环境须放行这五个主机。

首次引导完成后不会定时运行 ETL。如需 `full` 导入，请先更新所有 API 实例，以免旧版 API 在换表时并发写入刊期。可在 `deployments/` 下按需手动执行（或在仓库根目录使用 `ETL_MODE=full make compose-etl`）：

```bash
# 常驻容器内执行增量/全量同步、只读校验或仅执行迁移
docker compose exec api-server ode-etl --mode incremental
docker compose exec api-server ode-etl --mode full
docker compose exec api-server ode-etl --verify-only
docker compose exec api-server ode-etl --migrate-only

# api-server 未运行时启动一次性容器执行
docker compose run --rm --no-deps --entrypoint ode-etl api-server --mode incremental
```

| 模式 | 导入内容与清理策略 |
| :--- | :--- |
| `seed` | 仅写入内置种子语料（含 12 条双语记录：9 条名言和 3 条谚语），不联网下载上游语料，不清理既有数据。与首次自动引导（写 `bootstrap:seed`）不同，手动执行成功写入 `mode:seed` 后，API 重启不会自动拉取上游。 |
| `incremental` | 导入上游语料，**不清理**本次未写入的旧词条、释义、例句或名言；仍会复制并重写五张语料暂存表（非仅写差量）。需裁剪旧记录时须先升级所有 API 再执行 `full`。 |
| `full` | 仅复制四张表并从空表重建 `word_senses`，清理未写入条目（保留已落库刊期引用的词条与名言，并为本轮未写入的受保护词回填旧释义；例句无此豁免）；禁止配置调试行数上限，`kaikki_jsonl_path` 若配置须为现有普通文件。 |

- **安全防呆与跳过规则**：任一启用的词条、例句或名言上游产出 `0` 条有效记录，或任一名言上游下载失败、解析报错，都会中止整个导入（四个名言上游分别在合并去重前计数）；词条、例句和名言均不发布，API 继续提供上一版数据。修复网络访问或等待上游恢复后重新运行。`full` 模式若将删减超 `50%` 的现有词条、例句或名言则拒绝换表（确认上游缩减后加 `--allow-shrink`）；输入指纹未变时自动跳过（输出 `"skipped": true`，`--force` 可强制重发）；数据库 ETL 锁被占用时返回退出码 `75`。
- **资源与低峰建议**：`incremental` 会复制五张语料表，`full` 只复制四张并从空表重建 `word_senses`（MariaDB 12.3 实测约 `2 分钟`，`ode-etl` 峰值 RSS 约 `170 MB`），换表瞬间可能短暂等待元数据锁，建议在低峰期运行。
- **写凭据物理隔离（可选）**：默认同容器共享挂载；若需彻底隔离写库凭据，可从 `docker-compose.yml` 的 `api-server` 移除 `etl.yaml`（及其密码文件）挂载，仅在初始化与手动同步时在 `deployments/` 下通过一次性容器挂载：
  ```bash
  docker compose run --rm --no-deps -v ./configs/etl.yaml:/etc/open-daily-english/etl.yaml:ro \
    --entrypoint ode-etl api-server --mode incremental
  ```
- **优雅停机**：停机时 API 并行排空 HTTP 请求（默认 `8s`）与中断清理后台 ETL（最多 `15s`），随后执行最长 `3s` 的统计刷盘。Compose 已配置 `stop_grace_period: 30s`；裸 `docker stop` 请加 `-t 30`。

## 在线使用与集成示例

### Web 单页应用视图与快捷键

| 视图 | 访问路径 / 深链参数 | 功能说明 |
| :--- | :--- | :--- |
| **Today（今日）** | `/` 或 `/daily/2026-12-01` | 当日或指定历史日期的双语词卡、英美音标朗读、词形变化、例句、名言、午夜倒计时与月度刊期日历；首页与往期归档页均由服务端注入元信息、JSON-LD 与降级正文（旧 `/?date=` 链接自动 301 跳转并改写）。 |
| **Explore（探索）** | `/explore` 或 `/word/<headword>` | 按 CEFR `A1`–`C2`、词性、标签与音标偏好随机抽样（含后台预取与回退历史），支持 `≥ 3` 个 ASCII 字母（`≤ 64` 码点）实时联想与回车精确查词；独立单词页由服务端注入标题、描述、canonical、JSON-LD 与降级正文（旧 `?view=explore&word=` 链接自动 301 跳转并改写）。 |
| **Quiz（测验）** | `/quiz` 及 `?tab=start\|wrongbook\|history` | 支持难度（混合 / `A1`–`C2`）、考试词表（全部 / 中考 / 高考 / 四级 / 六级 / 考研 / IELTS / TOEFL / GRE）、题型（英→中 / 中→英 / 听音选义 / 混合；听音选义为主动开启且不混入「混合」，依赖浏览器语音合成并提供「显示单词」回退）、`10`/`20`/`30` 题配置及默认开启的本地「跳过已掌握错词」（仅在浏览器过滤，绝不向服务端发送词头）；揭晓后可展开每个选项的全部释义并跳转完整词条；内置错题本（含掌握进度）与错题专练、成绩历史及近 90 天趋势，以及纯浏览器内完成的 JSON 备份导出与覆盖导入（不含未完成测验）。服务端不存储作答、正确率、错题本或历史，测验请求不计入公开统计。 |
| **Stats（统计）** | `/stats` 及 `?range=30d` | 12 个时间窗口的请求趋势、24 小时活跃热力图、格式/端点构成、热门词/筛选榜单与多维词库语料图谱（支持点击联动跳转 `Explore`）。 |
| **Docs（文档）** | `/docs` | 内置 10 个业务端点的参数说明、`cURL` / `Fetch` / `Python` / `Go` 示例、限流说明与 RFC 9457 错误码速查。 |

快捷键：`/` 聚焦查词输入框，`←` / `→` 在 `Explore` 切换上/下一词，`Esc` 关闭往期弹层、搜索下拉框与统计浮层。

### 命令行、Markdown 与网页嵌入

```bash
# 1. 终端每日一词（可写入 ~/.bashrc 或 ~/.zshrc）
curl -fsS --max-time 2 http://localhost:10620/api/v1/daily.txt

# 2. 按条件可复现抽样（CEFR C1/C2 + IELTS 标签 + 固定随机种子）
curl -fsS "http://localhost:10620/api/v1/words/random?count=3&cefr=C1,C2&tag=ielts&seed=study-01"

# 3. 模糊联想搜索与词典精确查词（导出 YAML）
curl -fsS "http://localhost:10620/api/v1/dictionary?q=seren&limit=5"
curl -fsS "http://localhost:10620/api/v1/dictionary/serendipity.yaml?include=ipa,senses,examples"

# 4. 导出月度刊期日历 CSV 与 30 天公开调用统计 YAML
curl -fsS "http://localhost:10620/api/v1/daily/calendar.csv?month=2026-12"
curl -fsS "http://localhost:10620/api/v1/stats.yaml?range=30d"
```

Markdown / GitHub README 静态嵌入 SVG 词卡：

```markdown
![Daily English Card](https://your-domain.example.com/api/v1/daily.svg?theme=dark)
```

网页零依赖嵌入（纯 DOM `textContent` 渲染，无 `innerHTML`）：

```html
<div class="open-daily-english"></div>
<script async src="https://your-domain.example.com/api/v1/daily.js?select=.open-daily-english"></script>
```

### API 端点速览

完整参数约束、字段投影、缓存策略、统计口径与全部 32 个 RFC 9457 错误标题见 **[`docs/api.md`](docs/api.md)** 与 **[`api/openapi.yaml`](api/openapi.yaml)**。

| 路径 | 支持格式 | 说明 |
| :--- | :--- | :--- |
| `GET /api/v1/daily` | 全部 8 种 | 当日或 `?date=YYYY-MM-DD` 历史刊期（禁止未来日期；历史缺档取不晚于目标日的最近一期，无更早刊期则确定性临时生成且不落库；对照网页 `/daily/{date}` 历史缺档仅返回带 `noindex` 的无存档提示页，HTTP `200`）。 |
| `GET /api/v1/daily/history` | `json` `csv` `xml` `yaml` `markdown` | 获取截至 `before`（含）最近 `1–30` 期已落库完整刊期（按日期倒序）。 |
| `GET /api/v1/daily/calendar` | `json` `csv` `yaml` | 指定 `month=YYYY-MM` 月度已落库刊期摘要及全库归档首末日期边界。 |
| `GET /api/v1/words/random` | 全部 8 种 | 按词池（`core`/`all`）、CEFR、词性、标签、难度、词长及可选 `seed` 无放回抽样 `1–50` 词。 |
| `GET /api/v1/quiz` | `json` | 从核心词池按难度与可选考试词表（`tag`）随机出四选一题并续页，或按原样词头复习；不缓存、不计入公开统计。 |
| `GET /api/v1/quotes/random` | 全部 8 种 | 按类型（`quote` / `proverb` / `idiom`）、英文长度及可选 `seed` 无放回抽样 `1–20` 条。 |
| `GET /api/v1/dictionary` | `json`（仅 `Accept`） | 词典模糊搜索（`q` 去除首尾空白后最多 64 个 Unicode 码点且至少含 3 个 ASCII 字母，`limit` `1–20`，默认 `8`，省略例句）。 |
| `GET /api/v1/dictionary/{word}` | `json` `text` `markdown` `xml` `yaml` `svg` | 按词头精确查词（区分大小写优先，回退归一化 `sw`；查单词 `"random"` 须走此路径；旧别名 `/api/v1/words/{word}` 已弃用）。 |
| `GET /api/v1/meta` | `json` `yaml` | 服务版本、词库版本与规模、各维度计数分布、服务器时钟与开源语料致谢列表。 |
| `GET /api/v1/stats` | `json` `yaml` | 公开词库年鉴、刊期概览与 12 个时间窗口（`range=24h..1y` / `today..year`）匿名调用统计。 |
| `GET /livez` · `/readyz` · `/healthz` | `json`（固定，无协商） | 存活探针与数据库 + 内存快照就绪探针（`/healthz` 与 `/readyz` 等价）。 |
| `GET /metrics` | Prometheus 文本 | 暴露 11 项指标（9 项 `ode_*` 与 2 项 `go_*`；仅限 `api-server` 端口内部抓取，Nginx 网关固定返回 `404`）。 |

## 配置参考

- **`api-server` 命令行标志**：`-config <path>`、`-version`、`-healthcheck`、`-h`。
- **`ode-etl` 命令行标志**：`--config <path>`、`--mode {seed,incremental,full}`、`--bootstrap` \| `--verify-only` \| `--migrate-only` \| `--pending-only`（四者互斥）、`--force`、`--allow-shrink`、`--lock-timeout <seconds>`（默认 `0`）、`--version`、`-h`/`--help`。

两者均采用严格 YAML 校验（完整逐项注释见 [`deployments/configs/api.example.yaml`](deployments/configs/api.example.yaml) 与 [`deployments/configs/etl.example.yaml`](deployments/configs/etl.example.yaml)）。**切勿将任何配置项设为 `null`**；未启用的可选键请保持 `#` 注释状态。

### `api.yaml` 关键配置项

| 配置键 | 默认值（代码 / 样例） | 校验范围与说明 |
| :--- | :--- | :--- |
| `server.host` / `server.port` | `"127.0.0.1"` / `10621` | 监听地址与端口（`1–65535`）；本机 Nginx 反代时请绑定 `127.0.0.1`，若改为 `0.0.0.0` 直连暴露则须开启 `security.rate_limit`。 |
| `server.timezone` | `""`（沿用进程时区，容器 `TZ=Asia/Shanghai`） | 显式设置时须为有效 IANA 时区名；决定零点切日、`today`/`week`/`month`/`year` 统计边界与未来日期校验。 |
| `server.read_header_timeout` / `read_timeout` / `write_timeout` | `5s` / `10s` / `15s` | 三个 HTTP 读写超时均须为正时长（`> 0`）。 |
| `server.idle_timeout` / `shutdown_timeout` | `60s` / `8s` | 空闲连接超时（`0` 沿用 `read_timeout`）与停机 HTTP 排空上限（`shutdown_timeout > 0`；排空后另有最长 `3s` 统计刷盘）。 |
| `database.*` | `127.0.0.1:3306` / `open_daily_english` | 使用 `ode_api_ro` 账号；连接池默认 `max_open_conns: 30`（`>=1`）、`max_idle_conns: 10`（`>=0`）、`conn_max_lifetime: 15m`（`<=0` 时重置为 `15m`）、建连/读/写超时各 `5s`（`0` 不限驱动层单次 I/O）。 |
| `database.query_timeout` | `5s`；若 `server.write_timeout ≤ 5s` 则取其一半 | 单次 HTTP 请求的数据库总预算（含连接池等待），显式设置时须为正且小于 `server.write_timeout`。旧版镜像不识别此键，请保持注释。 |
| `bootstrap.enabled` / `mode` | `true` / `"full"` | 启动时调用 `ode-etl` 建表、迁移、恢复未完成换表，并在 `version == 0` 时导入种子；随后按 `mode`（`seed` \| `incremental` \| `full`）后台同步上游（写配置缺失或命令不可执行时跳过整段引导；`seed` 或已完成上游导入时跳过后台同步）。 |
| `bootstrap.etl_command` / `etl_config` | `"/usr/local/bin/ode-etl"` / `"/etc/open-daily-english/etl.yaml"` | ETL 可执行文件与写库配置文件路径（非普通文件或不可执行时自动跳过引导）。 |
| `bootstrap.lock_timeout` | `10m` | 等锁时长（`>= 0`，向上取整为整秒）；同步引导阶段封顶 `30s`，后台导入使用完整配置值。锁占用且已有可用词库时继续启动，否则启动失败。 |
| `lexicon.daily_secret_salt` | `"open-daily-english-v1"` | 非空哈希盐值；使用公开默认值时启动打印提示，生产环境请替换为随机高熵密钥（已落库刊期不受影响）。 |
| `lexicon.reload_poll_interval` | `60s` | 后台轮询 `dataset_meta.version` 无锁热切换内存词库快照的间隔（`>= 100ms`）。 |
| `stats.enabled` / `data_file` | `true` / `""`（样例 `"/var/lib/open-daily-english/stats.json"`） | 匿名统计开关与 `0600` 原子持久化路径（留空仅存内存）；**多副本部署时各实例必须使用独立文件路径**。 |
| `stats.flush_interval` / `refresh_interval` | `5m` / `10m` | 脏数据刷盘周期（`>= 30s`）与 `/api/v1/stats` 视图及刊期摘要后台刷新周期（`>= 1m`）。 |
| `stats.retention_days` / `hourly_retention_hours` | `400` / `168` | 天桶保留天数（`366–3660`）与小时桶保留小时数（`144–744`）。 |
| `security.cors_allow_origin` | `"*"` | `Access-Control-Allow-Origin` 响应头；修改时须同步调整 `deployments/nginx/nginx.conf` `@rate_limited` 中的同名头。 |
| `security.trusted_proxy_cidrs` | `[]`（样例 `["127.0.0.1/32"]`） | 可信反代 CIDR（禁止 `/0`、主机位非零或 IPv4-mapped IPv6）；仅直连对端命中时才采信 `X-Forwarded-For` 与合法单值 `X-Request-ID`。接入前置本机 Nginx 时建议填 `["127.0.0.1/32"]`。 |
| `security.rate_limit.*` | `enabled: false`（`25` rps / 突发 `50`） | 应用层令牌桶（IPv4 按地址，IPv6 按 `/64`；最多 8192 个桶，活动桶不驱逐；默认交由前置 Nginx 限流）；启用时要求 `requests_per_second > 0` 且 `burst >= 1`。 |
| `seo.base_url` | `""` | 站点公开访问根地址（如 `"https://ode.example.com"`，不得含路径、查询串或片段）；用于页面绝对 `canonical`、`og:url`、`/robots.txt` 与 `/sitemap.xml`（含 `pages.xml`、`daily.xml` 与 `words-*.xml`；留空时站点地图返回 `404`）。 |
| `seo.og_image_url` | `""` | 社交分享预览图绝对地址（可选 `http`/`https` URL，不得含空白或片段，建议 `1200×630` PNG/JPG）；设置后自动输出 `og:image` 并将 `twitter:card` 切换为 `summary_large_image`。 |
| `seo.shell_url` | `"http://127.0.0.1:10620/index.html"` | 前置网关 HTML 外壳地址，供首页 `/`、`/daily/{date}` 与 `/word/{word}` 注入元信息与降级正文（缓存 30 秒，失败回退旧缓存）；留空则关闭服务端注入。 |

### `etl.yaml` 关键配置项

| 配置键 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `database.*` | `127.0.0.1:3306` / `open_daily_english` | 使用具备建表、迁移与 `RENAME TABLE` 权限的 `ode_etl_rw` 账号。 |
| `etl.mode` | `"seed"` | `"seed"` \| `"incremental"` \| `"full"`（可被命令行 `--mode` 覆盖）。 |
| `etl.data_dir` | `"/work/data"` | 上游语料下载与 `.etag.json` 缓存目录（从仓库根目录运行时可改为 `"./deployments/data/etl"`）。 |
| `etl.init_schema` / `verify_after_import` | `true` / `true` | 导入前自动建表并应用 `001`–`006` 迁移；发布后执行数据完整性校验。 |
| `etl.max_upstream_words` / `max_upstream_examples` | 未启用 | 调试用正整数上限，限制读取的 ECDICT 原始记录数与 ManyThings 原始行数（`full` 模式禁止设置）。 |
| `etl.kaikki_jsonl_path` / `http_user_agent` | 未启用 | 离线 Kaikki 英文词条 `.jsonl[.gz]` 路径（仅 `full` 模式生效，不影响中文谚语下载）与自定义抓取 `User-Agent`。 |
| `etl.upstream_sha256` | 未启用 | 按[上游清单键](docs/etl.md#32-上游固定清单)为滚动更新的文件指定 SHA-256（64 位小写十六进制字符串），摘要不符时中止导入。 |
| `etl.manythings_sha256` | 未启用 | `etl.upstream_sha256.manythings_cmn` 的兼容别名；同时配置时两者必须相同。 |

- **密码文件与数据库连接加密**：API 与 ETL 的 `password` 和 `password_file` 均互斥；密码文件仅剥除末尾一组 `CRLF` 或单个 `LF` 且不得为空（ETL 额外要求有效 UTF-8）。`database.tls.mode` 支持 `disabled`、`skip-verify`、`verify-full`；`ca_file`（须使用标准 `CERTIFICATE` PEM 块）与 `server_name` 仅限 `verify-full` 使用，细则见 [`docs/etl.md`](docs/etl.md#23-database-与-tls-配置)。

## 本地开发与测试

需要 **Go `1.27+`**、**Node.js `26+`** 与 `npm`（`make lint` 另需 `golangci-lint`）。以下命令均在**仓库根目录**执行。

**本地启动（必需步骤）**：先按[快速开始](#快速开始docker-compose)初始化数据库账号，运行 `make deploy-init` 生成配置文件（不覆盖已有文件），填写 `ode_api_ro` / `ode_etl_rw` 密码，并将 `api.yaml` 的 `stats.data_file` 改为 `"./deployments/data/api/stats.json"`（或 `""`）、`etl.yaml` 的 `etl.data_dir` 改为 `"./deployments/data/etl"`（宿主机通常不存在 `/etc/open-daily-english/etl.yaml`，API 会跳过引导，需先执行 `make etl-seed`）：

```bash
# 安装前端依赖（子 shell 执行，保持当前目录在仓库根目录）并导入种子词库
(cd web && npm ci --no-audit --no-fund)
make etl-seed
```

在**两个终端**（均位于仓库根目录）分别启动前台进程：

```bash
# 终端 1：Go API (:10621)
go run ./cmd/api-server -config deployments/configs/api.yaml

# 终端 2：Vite 开发服务器 (:10620；代理 /api 与探针至 :10621，并直接提供 /openapi.yaml，不含网关侧 SSR、站点地图与限流)
(cd web && npm run dev)
```

**测试、校验与构建（可选）**：运行前端测试或构建前需已完成上述 `npm ci`；设置 `TEST_MYSQL_PORT` 时 Go 包串行运行，`TEST_MYSQL_DB` 只能指向可清空的测试库：

```bash
make test                                                                   # 全量测试
make test-etl                                                               # ETL 专项测试（-p 1 串行）
go run ./cmd/ode-etl --config deployments/configs/etl.yaml --verify-only    # 只读巡检
make build-api build-etl build-web                                          # 单独构建二进制与前端包
make package                                                                # Linux 发行归档包（dist/）
make images                                                                 # 容器镜像
```

本地构建会复用 `web/node_modules`；更新依赖锁文件后可用 `CLEAN_NPM=true make build-web` 按锁文件重装。

API 容器镜像内置 `/usr/local/bin/api-server` 与 `/usr/local/bin/ode-etl`（通过 `nice -n 10` 调用 `/usr/local/libexec/open-daily-english/ode-etl`）。若将 `etl.init_schema` 设为 `false`，需提前由 DBA 手动执行发行包 `sql/`（或 API 镜像 `/usr/local/share/open-daily-english/sql/`）下的 `schema.sql` 与 `migrations/*.sql`。

提交 Pull Request 前请确保通过与 CI 一致的本地校验（仓库根目录，且已安装 `web/node_modules`）：

```bash
test -z "$(gofmt -l .)" && go vet ./...
make check-version lint test build-web
bash build/check-version.test.sh && bash build/release-image.test.sh && bash build/release-notes.test.sh
```

### CI 与发布流程

- **触发与路径（[`.github/workflows/ci.yml`](.github/workflows/ci.yml)）**：`push` / `pull_request`（`main`、`develop`）与手动触发 `workflow_dispatch` 都会运行全部验证作业（含本地镜像 Compose 冒烟）；但发布作业仅在全部验证通过，且 `push` 或 `workflow_dispatch` 运行于 `main` 时执行。PR（含指向 `main` 的 PR）、`develop` 推送及非 `main` 分支手动运行不会发布；将目标 `VERSION` 合并到 `main` 后才会触发正式发布。
- **跳过与恢复**：发布作业核对 `VERSION`（带 `-` 后缀为预发布）对应的 Git 标签、GitHub Release 及两个 GHCR 版本镜像；四项齐全时不重复构建和发布（稳定版且标签指向当前 `HEAD` 时仍会核对 `:latest`，该步骤仍可能失败）。**请勿提前手动打标签**——若发布中途失败，标签指向其他提交而制品缺失须重跑原提交或先递增 `VERSION`；已有 Release 或镜像但缺标签时，须核对来源提交并恢复标签后再重试。
- **制品与顺序**：缺失 Release 时先构建 `dist/` 归档（`linux-amd64`、`linux-arm64`、`web` 三个 `.tar.gz` 与 `SHA256SUMS.txt`）；缺失标签时自动创建并推送附注标签；再仅构建并推送缺失的双架构版本镜像（`linux/amd64,linux/arm64`）`api-server:<ver>`、`web-gateway:<ver>`。稳定版且当前为最新版本时提升双镜像 `:latest`（不降级更新的 `:latest`）；最后调用 [`build/release-notes.sh`](build/release-notes.sh) 按提交标题分组生成说明并创建 Release（预发布加 `--prerelease`，历史稳定版加 `--latest=false`）。

## 目录结构

```text
open-daily-english/
├── VERSION                        # 单一权威语义化版本号
├── Makefile                       # 格式化、测试、构建、打包与 Compose 快捷入口
├── api/openapi.yaml               # OpenAPI 3.1.0 接口契约（网关同步发布于 /openapi.yaml）
├── docs/
│   ├── api.md                     # 完整 HTTP API 参考手册
│   ├── cdn.md                     # Cloudflare / EdgeOne CDN 接入、缓存规则与清缓存指南
│   └── etl.md                     # Go ETL 行为、Schema、解析归一化与原子发布参考
├── build/
│   ├── build.sh                   # Go 二进制、Web 产物、发行归档包与多架构镜像统一构建脚本
│   ├── check-version.sh           # 校验 VERSION、OpenAPI、Web 清单、API 文档与 Compose 镜像标签（含 *.test.sh 自测）
│   ├── release-image.sh           # GHCR 镜像清单摘要查询与稳定版 latest 提升辅助函数（含 *.test.sh 自测）
│   ├── release-notes.sh           # 按提交标题分组生成 GitHub Release 说明（含 *.test.sh 自测）
│   └── package/                   # Dockerfile.{api,web} 与容器内 ode-etl 低优先级包装脚本
├── cmd/
│   ├── api-server/                # Go API 服务启动、后台协程编排与优雅停机刷盘入口
│   └── ode-etl/                   # Go ETL 命令行入口、参数解析、信号与退出码处理
├── internal/
│   ├── bootstrap/                 # 首次启动与后台导入的 ETL 子进程监督管理
│   ├── clock/                     # IANA 时区封装、日期格式化与午夜切日秒数计算
│   ├── config/                    # api.yaml 严格解码与校验（含 dbcommon 数据库连接与 TLS 原语）
│   ├── etl/                       # Go ETL 核心实现
│   │   ├── config/                # etl.yaml 严格解码与校验
│   │   ├── corpus/                # 流式导入内存语料模型
│   │   ├── normalize/             # 词头、释义、例句、CEFR 与 Unicode 归一化
│   │   ├── pystr/                 # 冻结语料语义的 Unicode 字符串与数值解析层
│   │   ├── seed/                  # go:embed 内嵌精选种子语料
│   │   ├── source/                # 上游下载、ETag 缓存、SHA-256 校验与各语料解析器
│   │   ├── quotemerge/            # 双语名言、谚语与成语按来源优先级合并去重
│   │   ├── publish/               # MySQL 暂存、001–006 内嵌 SQL/迁移、原子换表与恢复
│   │   ├── pipeline/              # 模式编排、bootstrap、管线指纹与跳过判定
│   │   └── testdata/              # 合成上游夹具与回归测试黄金快照说明
│   ├── formatter/                 # 8 种输出格式渲染器、Accept 协商与 RFC 9457 错误编码
│   ├── handler/                   # HTTP 路由、ETag、SSR 页面/站点地图、限流、JSON 访问日志与 Prometheus 指标
│   ├── lexicon/                   # 领域模型、词性位掩码、响应信封与字段投影
│   ├── sampler/                   # 无锁内存词库快照与 HMAC-SHA256 / ChaCha8 确定性抽样器
│   ├── store/                     # MySQL 连接池、REPEATABLE READ 语料读隔离、刊期落库与快照热重载
│   ├── usagestats/                # 匿名小时桶/天桶统计采集、0600 原子落盘与窗口汇总
│   └── version/                   # 编译期 -ldflags 注入与构建信息回退
├── web/                           # Vue 3.5 + TypeScript 6 单页应用（src/{components,composables,styles}）
├── scripts/grants.example.sql     # 建库、daily_editions 预建表与双账号最小权限授权模板
└── deployments/
    ├── docker-compose.yml         # 生产级非特权只读双容器编排文件
    ├── configs/                   # api.example.yaml 与 etl.example.yaml 配置模板
    └── nginx/                     # nginx.conf（反代、双档限流、缓存、安全头与 CSP）与 cdn/origin-auth.map.example
```

## 数据来源与许可证

### 上游开源语料致谢（TASL）

二次分发语料时，请使用 `JSON`、`YAML` 或 `XML` 获取完整署名：这三种格式均包含 `meta.license_notice`（XML 为 `<meta><license_notice>`，且 XML 不输出 `Word.exchange`），并为每条例句和名言保留 `source`、`attribution`、`license`。其余精简展示格式的署名保留范围如下：

| 格式 | 例句与名言的署名及许可输出范围 |
| :--- | :--- |
| `markdown` | 输出全部例句与名言的 `attribution`，不含 `source` 与 `license`。 |
| `csv` | `quotes/random` 含 `attribution` 列（无 `source`/`license`）；`daily` 与 `daily/history` 含名言文本、`quote_author` 及 `cefr_source`（不含例句）；`daily/calendar` 仅含 `date,word,cefr,zh_def`；`words/random` 含 `cefr_source` 与首条例句文本，不含例句溯源字段。 |
| `svg` | `daily` 底栏显示名言 `license`；`quotes/random` 底栏显示首条名言 `attribution`；`words/random` 底栏显示首词的首条英文例句（无溯源字段）；`dictionary/{word}` 底栏固定显示 `open-daily-english`（不渲染例句）。 |
| `text` / `js` | 名言显示 `author`（词条至多附首条例句文本），均不输出 `source`、`attribution` 或 `license`。 |

| 语料 / 项目 | 用途 | 许可证 | 来源与接入方式 |
| :--- | :--- | :--- | :--- |
| **ECDICT** | 核心英汉词头、释义、音标、词形变化、考试标签与柯林斯星级 | MIT License | [skywind3000/ECDICT](https://github.com/skywind3000/ECDICT)（`incremental` / `full` 自动拉取） |
| **Kaikki.org / Wiktionary** | 普通话谚语及英文释义；英文词义与音标扩充 | CC BY-SA 4.0 | [中文谚语](https://kaikki.org/dictionary/Chinese/pos-proverb/)（`incremental` / `full` 自动拉取）；[英文词条](https://kaikki.org/dictionary/English/)（`full` 可选离线导入，种子含精选扩充） |
| **Open English WordNet** | 英文词义交叉校验参考（预标注于内置精选词条） | CC BY 4.0 | [globalwordnet/english-wordnet](https://github.com/globalwordnet/english-wordnet) |
| **CEFR-J Vocabulary Profile v1.5** | `A1`–`B2` 欧洲共同语言参考框架分级 | Attribution Required | [Tokyo University of Foreign Studies (Tono Lab)](http://www.cefr-j.org/)（`incremental` / `full` 自动拉取） |
| **Octanove Vocabulary Profile C1/C2** | `C1`–`C2` 高阶词汇分级补充 | CC BY-SA 4.0 | [octanove/vocabulary-profile](https://github.com/octanove/vocabulary-profile)（`incremental` / `full` 自动拉取） |
| **New General Service List 1.2** | 核心高频通用/口语/学术/商务词表分层（预标注于内置种子） | CC BY-SA 4.0 | Browne, Culligan & Phillips ([newgeneralservicelist.com](https://www.newgeneralservicelist.com/)) |
| **Tatoeba & ManyThings.org** | 带谚语标签的英文句子及人工中文译文；英汉双语例句 | CC BY 2.0 FR | 谚语取自 [Tatoeba 分语言导出](https://downloads.tatoeba.org/exports/per_language/)，例句取自 [ManyThings.org](https://www.manythings.org/anki/)（`incremental` / `full` 自动拉取） |
| **CC-CEDICT** | 中文成语、谚语及英文释义；繁简字映射 | CC BY-SA 4.0 | [MDBG 导出](https://www.mdbg.net/chinese/export/cedict/cedict_1_0_ts_utf-8_mdbg.txt.gz)（`incremental` / `full` 自动拉取） |
| **chinese-poetry** | 《论语》中文原文 | MIT License | [chinese-poetry/chinese-poetry](https://github.com/chinese-poetry/chinese-poetry/tree/b8594f81a89752241442f2ce267d6f66f96704ee)（固定版本；双语记录标记为 `MIT`） |
| **James Legge / Standard Ebooks** | 《论语》英译 | 译文为公有领域作品；版本贡献采用 CC0 1.0 | [Standard Ebooks 英译本](https://github.com/standardebooks/confucius_analects_james-legge/tree/236b8cad1d7688a3d67507a3dfa044a8b9f54fc3)（固定版本） |
| **English Wikiquote** | 内置 5 条名言（`wikiquote`），含异文与转述 | CC BY-SA 4.0 | [en.wikiquote.org](https://en.wikiquote.org/)（原作、出处与转述关系见逐条署名） |
| **Open Daily English Curated** | 内置 23 条自编双语例句（`curated_cc0`），以及 4 条公有领域作品或谚语（`public_domain`）和 3 条出处未定的格言或谚语（`curated`）的中译 | 例句与中译为 CC0 1.0 | [种子语料](internal/etl/seed/seed_corpus.json)（英文出处见各条 `attribution`） |

> **数据库磁盘容量**：`seed` 模式约占 `15 MB`；导入上游约 `77` 万词条与 `2.8` 万例句后稳态约占 `350–500 MB`。原子换表期间需同时容纳线上表、`_staging` 暂存表及 Binlog/Undo 日志，请预留至少 **`1.0–1.5 GB`** 可用空间。
>
> **下载缓存**：`incremental` 与 `full` 还需在 `etl.data_dir` 为新增名言语料留出约 `48 MB`（其中 Tatoeba 的 `eng_sentences_detailed.tsv.bz2` 约 `35 MB`）。更新时还需容纳正在下载的临时文件。

### 许可证

- **源代码**：服务端、前端、Go ETL 与部署配置均以 **[GNU General Public License v3.0 only (`GPL-3.0-only`)](LICENSE)** 授权发布。
- **词典与语料内容**：API 输出及导入数据库的词条、例句与名言分别遵循各自上游开源许可证（见上表及响应中的 `license` / `attribution` 字段），不适用源代码的 GPL-3.0 协议；二次分发时请保留对应署名与相同方式共享声明。
