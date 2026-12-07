# Open Daily English

[![License: GPL-3.0-only](https://img.shields.io/badge/License-GPL--3.0--only-blue.svg)](LICENSE)
[![CI & Release](https://github.com/MR-MonkeyRay/open-daily-english/actions/workflows/ci.yml/badge.svg)](https://github.com/MR-MonkeyRay/open-daily-english/actions/workflows/ci.yml)
[![Go 1.27+](https://img.shields.io/badge/Go-1.27%2B-00ADD8.svg)](go.mod)
[![Python 3.15](https://img.shields.io/badge/Python-3.15-3776AB.svg)](scripts/requirements.txt)

**Open Daily English** 是一个公开免鉴权的中英双语「每日英语 + 随机英语」Web 门户与 8 格式公共开放 API 服务。

[核心特性](#核心特性) · [架构与目录](#系统架构与目录结构) · [快速部署](#快速部署) · [配置说明](#配置说明) · [API 文档](#api-概览与接口文档) · [本地开发](#本地开发与测试) · [引用数据清单](#引用数据与合规说明) · [开源协议](#开源协议)

## 核心特性

- **本地零点切换与防重抽样**：默认内置 `Asia/Shanghai` 时区，每日 `00:00:00` 自动切换「今日双语一词 + 每日名言」，基于 `HMAC-SHA256` 优先从近 365 天未展示的候选项中抽取，候选用尽后选最久未展示的项，再通过 `INSERT IGNORE` 幂等持久化，同时支持历史日期回溯。
- **每日词历日历**：每天抽中的单词固化在 `daily_editions` 中（近 365 天内不重复）；门户首页以月历形式展示所有已生成的日期及当天单词，点选即可查看当日词卡，接口 `/api/v1/daily/calendar` 按月提供同样的数据。
- **内存快照随机抽词与前端预取**：后端不使用 SQL `ORDER BY RAND()`，而是从加载到内存的不可变词库快照中均匀无放回抽样（支持 `CEFR`、词性、考试标签、词长与可复现 `seed` 交集过滤；无过滤时直接从 ID 列表抽取，带过滤时仅线性扫描所选词池）；前端用低水位异步预取队列提前缓存后续词卡，切换时通常无需等待网络请求，并支持朗读；英式和美式音标按词条实际数据展示。
- **双轨内容协商与 8 种输出格式**：原生支持路径后缀（`.svg`、`.md`、`.csv` 等）、`?format=` 查询参数与 [RFC 9110 `Accept` 权重协商](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Content_negotiation)，统一输出 `JSON`、`Text`、`CSV`、`XML`、`YAML`、`Markdown`、`SVG` 矢量卡片与 `JS` 网页挂件。
- **动静物理拆分与零停机热更新**：按需运行的批处理容器 `etl-worker` 先在暂存表完成导入，再用一条 `RENAME TABLE` 同时切换五张语料表，补齐切换期间新增刊期所需的记录后递增数据版本，随后退出释放内存；常驻服务 `api-server` 仅持最小只读权限账号，通过 `sync/atomic.Pointer` 轮询版本号实现零停机快照热切换。
- **根级非特权安全运行与纯 YAML 配置**：三套官方 GHCR 多架构镜像均默认强制 `USER 1000:1000`，采用 `deployments/` 相对目录挂载（零 Docker 命名数据卷），配置解析器严格校验未知字段并禁止显式 `null` 值。

## 系统架构与目录结构

系统由三组职责正交的组件与用户自备的外部 MySQL 8.0+ / MariaDB 10.6+ 数据库组成：

1. **`web-gateway`（Nginx 1.30 + Vue 3 SPA，端口 `10620`）**：对外统一入口，托管门户和接口规范，代理 API 和健康探针，并在网关限流。
2. **`api-server`（Go 1.27，端口 `10621`）**：7×24 无状态接口服务，使用最小权限数据库账号（`ode_api_ro`：全库 `SELECT` + 仅 `daily_editions` 单表 `INSERT`）提供高并发查询与多格式渲染。
3. **`etl-worker`（Python 3.15，按需运行）**：离线语料拉取、NFKC 归一化、CEFR 等级对齐、双语例句优选与暂存表原子切换批处理任务（Compose `profiles: ["etl"]`），校验通过后即刻退出。同一数据库同时只允许一个 ETL 运行；`seed` 和 `incremental` 保留本次未更新的数据，`full` 移除本次未写入的数据，但保留历史刊期引用的词条、释义和名言。首次导入全量词库前，请按下方的数据规模说明预留数据库磁盘和 API 内存。

```text
open-daily-english/
├── cmd/api-server/            # Go API 服务启动入口与生命周期管理
├── internal/                  # 编译器隔离的 9 个高内聚私有包
│   ├── clock/                 # IANA 时区解析与本地零点倒计时计算
│   ├── config/                # 严格 KnownFields 与非 null 校验的 YAML 配置加载器
│   ├── formatter/             # 双轨内容协商器与 8 种格式安全渲染器
│   ├── handler/               # HTTP 路由、参数白名单、可选限流与 RFC 9457 错误响应
│   ├── lexicon/               # 词条、释义、双语例句、名言与信封模型及字段投影
│   ├── sampler/               # 内存快照无放回随机采样与 ChaCha8 可复现种子
│   ├── store/                 # MySQL 连接池、每日刊期固化与 atomic.Pointer 热重载器
│   ├── usagestats/            # 匿名用量的小时与日期聚合、JSON 持久化与统计摘要
│   └── version/               # 编译期 -ldflags 版本元数据注入与缓存
├── api/openapi.yaml           # OpenAPI 3.1 机器可读接口契约
├── docs/api.md                # 公共开放 API 详细参考手册
├── web/                       # Vue 3 + TypeScript + Vite 双语门户（今日一词与词历日历、词库探索、公开统计、静态 API 文档）
├── scripts/                   # Python 3.15 ETL 模块（ode_etl/、run_etl.py、DDL 与授权脚本）
├── build/                     # 构建打包脚本（build.sh）与多架构 Dockerfile.{api,web,etl}
├── deployments/               # 自包含纯部署目录（docker-compose.yml、configs/、nginx/）
├── Makefile                   # 统一格式化、静态检查、三端测试、构建与编排命令
└── VERSION                    # 语义化版本号单一事实源
```

## 快速部署

### 前置准备：初始化外部数据库与最小权限账号

在外部 MySQL 8.0+ 或 MariaDB 10.6+ 实例上，先用 `scripts/grants.example.sql` 创建数据库并配置最小权限账号，再用 `scripts/schema.sql` 在指定库中建表。执行前请替换授权脚本中的示例密码，并将 `MYSQL_HOST` 改为实际地址。

默认库名为 `open_daily_english`。若使用自定义库名，请统一修改授权脚本中所有库名引用、下方的 `DB_NAME`，以及 `api.yaml` 和 `etl.yaml` 中的 `database.name`。

```bash
MYSQL_HOST='127.0.0.1'
DB_NAME='open_daily_english'
mysql -h "$MYSQL_HOST" -P 3306 -u root -p < scripts/grants.example.sql
mysql -h "$MYSQL_HOST" -P 3306 -u root -p --database="$DB_NAME" < scripts/schema.sql
```

如果旧版 ETL 将数据误写入 `open_daily_english`，这些数据仍留在原库；如需在目标库中使用，请另行迁移。

**升级旧库：** 先备份数据库，再在维护窗口运行 ETL。默认 `etl.init_schema: true` 会按顺序应用所需迁移；设为 `false` 时，须先在目标库按顺序手动执行 ETL 提示的迁移，否则 ETL 会拒绝导入：[`001_case_sensitive_headwords.sql`](scripts/migrations/001_case_sensitive_headwords.sql) 使词头区分大小写，[`002_drop_random_buckets.sql`](scripts/migrations/002_drop_random_buckets.sql) 删除旧 SQL 分桶表，[`003_drop_unused_word_columns.sql`](scripts/migrations/003_drop_unused_word_columns.sql) 删除未使用的 `rand_key`、`bnc_rank`、`frq_rank` 及相关索引，[`004_add_cefr_source.sql`](scripts/migrations/004_add_cefr_source.sql) 增加难度等级来源字段，[`005_drop_sense_synset_id.sql`](scripts/migrations/005_drop_sense_synset_id.sql) 删除释义表中未使用的 `synset_id` 字段。应用 `001` 后请重新导入受影响的语料，恢复此前因大小写冲突而丢失的释义。

### 启动容器服务（`deployments/` 自包含部署）

`deployments/docker-compose.yml` 直接拉取 GitHub Container Registry 官方镜像（`ghcr.io/mr-monkeyray/open-daily-english/*`），所有挂载文件均位于 `deployments/` 下：

```bash
cd deployments
mkdir -p data/api data/etl
cp configs/api.example.yaml configs/api.yaml
cp configs/etl.example.yaml configs/etl.yaml

# 1. 编辑 configs/api.yaml 与 configs/etl.yaml 填入外部数据库连接地址与对应密码
# 2. 所有容器默认以 1000:1000 非特权用户运行；若宿主机当前账号非 1000:1000，请授权数据目录可写：
chown -R 1000:1000 data/api data/etl

# 3. 执行一次性词库初始化导入与完整性校验（默认 seed 模式无需外网下载，完成后自动退出）
docker compose --profile etl run --rm etl-worker

# 4. 后台启动常驻 API 服务（宿主机网络，默认仅监听 127.0.0.1:10621）与 Web 网关（10620）
docker compose up -d api-server web-gateway
```

**升级已有部署：** 从 [`api.example.yaml`](deployments/configs/api.example.yaml) 将 `stats` 段加入现有的 `configs/api.yaml`，保留其他配置。在 `deployments/` 下创建 `data/api`，将其所有者设为 `1000:1000`，再应用新版 Compose 文件，使统计卷挂载和 `stop_grace_period` 生效：

```bash
mkdir -p data/api
chown 1000:1000 data/api
docker compose up -d
```

服务就绪后可通过以下地址访问验证：

- **双语门户（今日一词与词历日历、词库探索、公开统计与静态 API 文档）**：`http://localhost:10620/`
- **OpenAPI 3.1 接口规范文件**：`http://localhost:10620/openapi.yaml`
- **公开统计 API**：`http://localhost:10620/api/v1/stats`
- **健康检查探针**：网关 `http://localhost:10620/livez` 检查 API 进程存活，`http://localhost:10620/readyz` 检查数据库和快照就绪（兼容别名 `/healthz`）；也可从宿主机直连 API 的 `127.0.0.1:10621`。
- **内部 Prometheus 指标**：见 [抓取地址与指标清单](docs/api.md#内部指标get-metrics)。

## 配置说明

运行参数由 YAML 配置文件提供。字段说明见 [API 配置样例](deployments/configs/api.example.yaml)和 [ETL 配置样例](deployments/configs/etl.example.yaml)。所有服务使用宿主机网络（`network_mode: host`），宿主机需空出 `10620` 与 `10621` 端口，宿主机上的数据库直接以 `127.0.0.1` 访问。镜像默认使用 `latest` 标签，升级时执行 `docker compose pull` 后再 `docker compose up -d`；如需固定版本，用环境变量 `ODE_VERSION` 指定（如 `ODE_VERSION=v0.1.4`）。

> **数据库密码与 TLS**：两份配置共用数据库连接、密码和 TLS 字段；连接池与超时字段仅用于 API。若通过 Docker Secrets 等文件提供密码，请设置 `password_file`，并注释掉 `password` 或将其设为空字符串。文件必须可读，且移除末尾的一个 `CRLF` 或 `LF` 后内容不能为空；其余字符（包括空格）原样保留。
>
> 连接远程数据库时，推荐设置 `tls.mode: verify-full`，同时校验证书链和主机名（最低 TLS 1.2）。使用私有 CA 时，将 PEM 格式的 CA 证书挂载到容器内，并通过 `tls.ca_file` 指定路径；省略时使用系统根证书。如果连接地址与证书中的名称不同，请用 `tls.server_name` 指定证书名称；省略时使用 `database.host`。这两个选项仅在 `verify-full` 下可用。API 使用 Go 的证书校验，证书须在 SAN 中包含该名称（只写在 CN 中的名称不被接受，MySQL 自动生成的自签名证书即属此类）。`skip-verify` 会加密连接，但不验证服务器身份，无法防御中间人攻击；`disabled` 为默认值，不启用 TLS。请求 TLS 而服务器未启用 TLS 时，两个服务都会拒绝连接，不会退回明文。

> **配置校验规则**：Go 与 Python 配置加载器均拒绝未知字段、无效字段类型和显式 `null` 值；不需要自定义的可选配置项请保持 `#` 注释状态，切勿填写 `: null`。

### 公开统计

公开统计只汇总成功的 `GET` 业务请求，包括端点、响应格式、随机词筛选条件，以及核心每日词池内的词条查询热度。统计数据不保存 IP、User-Agent、请求 ID、原始路径或查询文本；健康探针、内部指标、元信息和统计接口本身也不计数。

无需鉴权的 `GET /api/v1/stats` 提供调用趋势、热门项、语料规模与近期刊期，默认展示 `7d`，也可选择从 `24h` 到 `1y` 的滚动窗口或今天、本周、本月、本年；支持 JSON、YAML、路径后缀和强 `ETag` 缓存验证。完整范围与字段见 [API 指南](docs/api.md#公开用量与语料统计get-apiv1stats)。

API 在内存中维护小时与日期聚合桶，并按 `stats.flush_interval` 将变更原子写入 `stats.data_file` 指定的本地 JSON 文件。每个 API 实例必须配置独立文件，不能共享同一路径；留空则只在内存中计数，重启后丢失。过期桶会在保存时自动裁剪，但运维人员仍需按需清理重置后遗留的旧文件和自动隔离的 `.corrupt-*` 损坏文件；如需重置统计，请先停止该实例，再移走当前 JSON 文件并重启。首次采集后的停机时段按零请求显示；超过保留期限的时段显示为无数据。

## API 概览与接口文档

[接口速查](docs/api.md#端点速查总表)列出各路径及其输出格式；[API 指南](docs/api.md)包含调用示例、内容协商、缓存与限流说明。参数和响应结构见 [OpenAPI 契约](api/openapi.yaml)。

## 本地开发与测试

本地开发需准备 **Go 1.27+**、**Python 3.15**（或 3.12+ 兼容环境）及 **Node.js 26 LTS**。常用工程任务均已封装于 [`Makefile`](Makefile)：

| 命令 | 说明 |
| :--- | :--- |
| `make fmt` / `make vet` | 使用 `gofmt -s` 格式化全部 Go 源码并运行 `go vet ./...` 静态检查 |
| `make test` | 一键串联运行后端（`test-go`）、ETL（`test-etl`）与前端 Vitest + 类型检查（`test-web`）；设置 `TEST_MYSQL_PORT=3306` 可启用实库集成测试；需先按 [CI 的授权和种子导入步骤](.github/workflows/ci.yml)准备测试数据库 |
| `make build-api` / `make build-web` | 编译注入版本信息的 `bin/api-server` 二进制与 `web/dist` 前端生产静态包 |
| `make package` | 在 `dist/` 生成跨架构发行归档包（`linux-amd64` / `linux-arm64` / `web`）及 `SHA256SUMS.txt` |
| `make images` | 使用 `build/package/Dockerfile.{api,web,etl}` 构建三套容器镜像：默认按本机架构构建并载入本地；`IMAGE_PLATFORMS=linux/arm64` 可指定目标架构；`PUSH_IMAGES=true` 时默认构建 `linux/amd64,linux/arm64` 多架构镜像并推送（跨架构构建需 QEMU 或原生构建节点；多架构推送可使用 `docker buildx create --use` 创建的构建器，加载到本地则需支持多架构的镜像存储） |

[CI](.github/workflows/ci.yml)运行版本校验、三端静态检查与测试、依赖漏洞扫描和 Compose 冒烟测试。实库测试覆盖 MySQL 8.0、8.4 与 MariaDB 10.6、12.3；Compose 冒烟还检查 amd64 和 arm64 的 API 二进制架构。通过检查后，`main` 分支才可发布。[Dependabot](.github/dependabot.yml)每周检查依赖更新。

Python 依赖的直接声明位于 `scripts/requirements.in`（运行时）和 `scripts/requirements-dev.in`（测试、Lint 与审计工具）；修改后按文件头注释用 `uv pip compile` 重新生成带哈希的 `requirements.txt` 与 `requirements-dev.txt`，不要手工编辑生成的锁文件。

发布新版本时，更新 `VERSION`、`api/openapi.yaml` 的 `info.version`，以及 `web/package.json` 和 `web/package-lock.json` 的版本。`VERSION` 保留 `v` 前缀，OpenAPI 和 npm 版本不带 `v`。Compose 镜像默认使用 `latest`，无需随版本修改。运行 `build/check-version.sh` 校验 `VERSION` 与 OpenAPI、`package.json` 一致，并确认 Compose 镜像均为 `${ODE_VERSION:-latest}`。

## 引用数据与合规说明

### 引用的开源数据集清单

本项目严格遵循开放数据 [TASL（Title, Author, Source, License）署名规范](https://creativecommons.org/use-remix/)，词库构建、难度分级、双语例句及每日名言所引用的全部外部开源数据与内置语料如下表所示（单条记录的 `attribution` 与 `license` 字段以及接口 `meta.license_notice` 均在运行时完整保留署名）：

| 数据集名称（Title） | 作者 / 维护机构（Author） | 官方来源（Source） | 开源许可证（License） | 在本项目中的具体用途与接入方式 |
| :--- | :--- | :--- | :--- | :--- |
| **ECDICT (`ecdict.csv` & `lemma.en.txt`)** | skywind3000（韦易笑） | [skywind3000/ECDICT](https://github.com/skywind3000/ECDICT) | `MIT` | `incremental`/`full` 模式使用固定提交 `39cfb96` 的文件并校验 SHA-256，导入所有有效词条（包括专有名词、短语和罕见词），提供英汉释义、以英式为主的音标（仅写入英式字段）、柯林斯星级、牛津 3000 标记、考试标签、词形变化及词干还原表 |
| **Kaikki.org English Wiktionary Data** | Tatu Ylönen & Wiktionary Contributors（基于 [wiktextract](https://github.com/tatuylonen/wiktextract) 提取） | [Kaikki.org Raw Dictionary Data](https://kaikki.org/dictionary/rawdata.html) | 数据 `CC-BY-SA-4.0`（兼容 `GFDL`）<br>提取工具 `MIT` | 提取英式（RP）与美式（GA）双音标 IPA、结构化英文义项及中文译词（支持 `full` 模式离线 JSONL 流式导入与种子融合） |
| **Open English WordNet (OEWN) 2025+** | Global WordNet Association | [en-word.net](https://en-word.net/downloads) · [globalwordnet/english-wordnet](https://github.com/globalwordnet/english-wordnet) | `CC-BY-4.0` | 内置种子词库英文释义的整理来源（种子词义 `source` 标注 `+oewn`）；当前没有自动导入流程 |
| **CEFR-J Vocabulary Profile v1.5** | 东京外国语大学投野由纪夫研究室（Tono Lab, TUFS） | [openlanguageprofiles/olp-en-cefrj](https://github.com/openlanguageprofiles/olp-en-cefrj) | Tono Lab 免费学术与商用署名许可 | `incremental`/`full` 模式使用固定提交 `d4e45b7` 的文件并校验 SHA-256，提供核心词汇 `A1`–`B2` 难度等级映射 |
| **Octanove Vocabulary Profile C1/C2 v1.0** | Octanove Labs | [openlanguageprofiles/olp-en-cefrj](https://github.com/openlanguageprofiles/olp-en-cefrj) | `CC-BY-SA-4.0` | `incremental`/`full` 模式使用固定提交 `d4e45b7` 的文件并校验 SHA-256，提供高阶学术与专业词汇 `C1`–`C2` 难度等级映射 |
| **New General Service List (NGSL) 1.2** | Charles Browne, Brent Culligan & Joseph Phillips | [newgeneralservicelist.com](https://www.newgeneralservicelist.com/new-general-service-list) | `CC-BY-SA-4.0` | 内置种子词库 `ngsl_tier` 分层标注（`NGSL` / `NGSL_SPOKEN` / `NAWL` / `TSL` / `BSL`）的来源；在线模式尚未拉取 NGSL 词表 |
| **Tatoeba & ManyThings.org (`cmn-eng`)** | Tatoeba Contributors & Charles Kelly (ManyThings.org) | [Tatoeba Downloads](https://tatoeba.org/en/downloads) · [ManyThings.org Anki](https://www.manythings.org/anki/) | 例句全集 `CC-BY-2.0-FR`<br>谚语子集 `CC0-1.0` | `incremental`/`full` 模式通过 HTTP ETag 缓存滚动更新的中英双语例句，可用 `etl.manythings_sha256` 固定归档校验值；完整保留原生贡献者编号署名；收录公有领域英语谚语子集 |
| **English Wikiquote** | Wikiquote Contributors | [en.wikiquote.org](https://en.wikiquote.org/wiki/Main_Page) | `CC-BY-SA-4.0` | 内置种子名言中标注 `wikiquote` 的条目（英文原文与出处，逐条标注 `CC-BY-SA-4.0`）；当前没有自动抓取流程 |
| **Open Daily English Curated Seed Corpus** | Open Daily English Authors & Classical Public Domain Works | 仓库内置 [`scripts/ode_etl/seed_corpus.py`](scripts/ode_etl/seed_corpus.py) | 逐条标注：自编例句 `CC0-1.0`；Wikiquote 名言 `CC-BY-SA-4.0`；公有领域文献与 Tatoeba 谚语 `CC0-1.0`；词条释义随其上游（ECDICT / Kaikki / OEWN）许可 | 提供零外网依赖冷启动词库（含现代工程技术词汇、自编双语例句及名言格言） |

词条的 `words.cefr_source` 记录难度等级的来源：`cefrj` 为 CEFR-J，`octanove` 为 Octanove，`curated` 为种子词库人工分级，`inferred` 为按词频、柯林斯星级与考试标签推断。未分级的词条为 `NULL`；旧库迁移后，ETL 会在重新导入词条时补上可确定的来源。

### 全量词库与部署容量

`seed` 模式只读内置种子词库。默认不设词条上限时，`incremental` 和 `full` 都读取完整的 `ecdict.csv`。本版本固定文件约 66 MB，离线解析得到约 77 万条词条、85 万条义项（不含其他语料）。`etl.max_upstream_words` 可限制调试时读取的行数，但仍会下载完整文件。

核心词池不影响词条入库。候选词须有至少一个同时包含中英文释义的义项，还须符合至少一项学习依据：CEFR-J、Octanove 或人工分级、牛津 3000、至少一颗柯林斯星，或考试标签。满足这些条件后，还须有已匹配的例句、至少三颗柯林斯星，或来源明确且非推断的 B1、B2、C1 分级。

导入时，数据库需同时容纳现有语料表和新暂存表（均含索引），另给事务日志和二进制日志留出空间。首次从种子词库升级时，请按新词库的规模预留暂存空间；全量词库更新时，暂存表约为另一份词库。API 快照仍加载全量词库，切换时旧快照和新快照可能同时占用内存；部署前请在目标环境实测磁盘与内存峰值。

参考数据（单次实测，MySQL 8.0 容器，不含 Kaikki；不同硬件和数据库配置下会有差异）：

| 项目 | 实测值 |
|---|---|
| 入库数据 | 770,609 个词条、850,339 条义项、27,616 条例句；核心词池 8,056 个词 |
| 语料表（含索引） | 约 275 MB |
| 从种子词库首次 `incremental` 导入 | 9 分 45 秒，ETL 进程峰值内存约 156 MB |
| 在全量词库上再次 `full` 刷新 | 10 分 34 秒，ETL 进程峰值内存约 219 MB；期间 API 持续响应并在切换后热加载新快照 |
| API 快照 | 加载约 1 秒；加载后进程常驻内存约 35 MB，热切换期间新旧快照短暂并存 |

### 合规校验机制与明确排除的数据源

数据库禁止 `examples` 和 `daily_quotes` 的 `attribution` 与 `license` 为 `NULL`；启用导入后校验时，ETL 还会检查空字符串。同时，为确保全量词库可合法开源再分发与商用部署，项目明确**排除**以下存在版权缺陷、非商用（`NC`）限制或已停更的数据集：

| 已排除数据源 | 排除原因说明 |
| :--- | :--- |
| [kajweb/dict](https://github.com/kajweb/dict) | 仓库未提供开源许可证，且数据抓取自商业背单词软件及受版权保护的教材词书 |
| [mahavivo/english-wordlists](https://github.com/mahavivo/english-wordlists) | 仓库未提供开源许可证，混编了商业词典（如牛津高阶双解、金山词霸等）受版权保护的释义文本 |
| [KyleBing/english-vocabulary](https://github.com/KyleBing/english-vocabulary) | 上游数据血统派生自无授权的 `kajweb/dict`，存在上游商业词书版权污染风险 |
| [IWSLT/ted_talks_iwslt](https://huggingface.co/datasets/IWSLT/ted_talks_iwslt) | 采用 `CC-BY-NC-ND-4.0` 协议，带有非商业性使用（`NC`）与禁止演绎（`ND`）限制，与开源自由分发不兼容 |
| [rspeer/wordfreq](https://github.com/rspeer/wordfreq) | 已于 2024 年 9 月正式归档停更（见其 `SUNSET.md`），本项目改用可溯源的 CEFR-J / Octanove / NGSL 与 BNC 词频体系 |

## 开源协议

本项目源代码基于 **GNU General Public License v3.0 only (`GPL-3.0-only`)** 协议开源，完整条款请参阅仓库根目录下的 [LICENSE](LICENSE) 文件。
