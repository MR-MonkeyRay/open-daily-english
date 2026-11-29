# Open Daily English · 开放每日英语

[![License: GPL-3.0-only](https://img.shields.io/badge/License-GPL--3.0--only-blue.svg)](LICENSE)
[![CI & Release](https://github.com/MR-MonkeyRay/open-daily-english/actions/workflows/ci.yml/badge.svg)](https://github.com/MR-MonkeyRay/open-daily-english/actions/workflows/ci.yml)

**Open Daily English (`open-daily-english`)** 是一个公开免鉴权的中英双语 **「每日英语 + 随机英语」** Web 门户与多格式公共 API 服务。支持在浏览器首页零延迟探索双语词卡，并通过双轨内容协商（`?format=` / `.ext` 后缀 / HTTP `Accept`，统一携带 [Vary: Accept](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Vary) 与 [Access-Control-Expose-Headers](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Access-Control-Expose-Headers)）直接输出 **JSON、Text、CSV、XML、YAML、Markdown、SVG 卡片与 JS 嵌入脚本** 等 8 种格式。

---

## 核心架构与工程特性

- **双后端物理拆分 + 零停机无锁热更新**：
  - **`api-server`（Go 1.27+，端口 `10621`）**：7×24 常驻无状态服务，仅使用外部 MySQL 最小受限账号（`ode_api_ro`：词表 `SELECT` + `daily_editions` 单表 `INSERT`）；摒弃慢速 `ORDER BY RAND()` 全表扫描（参考 [MySQL ORDER BY RAND() 基准测试](https://jan.kneschke.de/projects/mysql/order-by-rand/)），采用内存紧凑分桶切片配合 `sync/atomic.Pointer` 轮询 `dataset_meta.version` 实现亚毫秒采样与零停机热切换。
  - **`etl-worker`（Python 3.15，`scripts/`）**：按需运行的批处理容器（Compose `profiles: ["etl"]`），流式融合开源语料后通过影子表 `RENAME TABLE` 原子切换并递增版本号，完成后作为 PID 1 直接退出释放全部内存。
- **单一事实源 YAML 配置 + 默认上海时区 + `1000:1000` 非特权运行**：
  - 移除环境变量配置读取，统一以 `deployments/configs/{api,etl}.example.yaml` 作为配置模板事实源，启用严格未知字段拦截校验。
  - 三套镜像均内置 `tzdata`、`ENV TZ=Asia/Shanghai` 与默认 `USER 1000:1000`（`deployments/docker-compose.yml` 同步强制 `user: "1000:1000"`），按本地时区 `00:00:00` 权威切换并幂等固化每日刊期。
- **连号端口与前置 Nginx 限流**：`10620` 为非特权 `web-gateway`（静态 SPA + `/api/v1` 反代 + `limit_req_zone` `25r/s` 前置限流），`10621` 为 `api-server`（应用层 `security.rate_limit.enabled` 默认关闭，直连暴露时可按需开启）。
- **规范工程布局与自动化 CI/CD**：遵循 Go 官方 [Organizing a Go module](https://go.dev/doc/modules/layout) 与 [Google Style Guides](https://google.github.io/styleguide/)（[Go](https://google.github.io/styleguide/go/)、[Python](https://google.github.io/styleguide/pyguide.html)、[Shell](https://google.github.io/styleguide/shellguide.html)、[TypeScript](https://google.github.io/styleguide/tsguide.html)、[HTML/CSS](https://google.github.io/styleguide/htmlcssguide.html)）；`.github/workflows/ci.yml` 在非 `main` 分支执行构建与单测，在 `main` 分支自动幂等检测 `VERSION` 并完成跨平台归档包、多架构 GHCR 镜像与 Git Tag / Release 发布。

---

## 目录结构

```text
open-daily-english/
├── go.mod / go.sum                # Go 根模块定义
├── VERSION                        # 语义化版本号单一事实源（如 v0.1.0）
├── Makefile                       # 统一格式化、静态检查、测试、构建与部署命令
├── .github/workflows/ci.yml       # 全分支构建单测 + main 分支幂等打标、发包与 GHCR 推送
├── cmd/api-server/main.go         # Go API 服务入口（-config / -version 与优雅停机）
├── internal/                      # 编译器强制隔离私有包（8 个高内聚领域包）
│   ├── clock/                     # 时区解析与本地零点倒计时计算
│   ├── config/                    # 严格 KnownFields YAML 配置解析与校验
│   ├── formatter/                 # 8 格式双轨内容协商器与安全转义渲染器
│   ├── handler/                   # HTTP 路由、可选令牌桶限流与 RFC 9457 错误响应
│   ├── lexicon/                   # 词条、释义、例句、名言与响应信封模型
│   ├── sampler/                   # 内存分桶 O(1) 随机采样器与可复现 Seed 支持
│   ├── store/                     # MySQL 连接池、每日固化与 atomic.Pointer 热重载器
│   └── version/                   # 编译期 -ldflags 版本注入与 sync.OnceValue 缓存
├── build/                         # 构建脚本与容器镜像定义（TZ=Asia/Shanghai, USER 1000:1000）
│   ├── build.sh                   # 二进制交叉编译、无密钥纯净归档打包与镜像构建脚本
│   └── package/                   # Dockerfile.api / Dockerfile.web / Dockerfile.etl
├── deployments/                   # 自包含纯部署目录（当前目录挂载、无 Docker 命名 volumes）
│   ├── docker-compose.yml         # 拉取 GHCR 镜像编排（10620 web / 10621 api, user 1000:1000）
│   ├── configs/                   # 唯一 YAML 配置样例（api.example.yaml / etl.example.yaml）
│   └── nginx/nginx.conf           # 非特权 Nginx 网关配置与 limit_req_zone 前置限流
├── api/openapi.yaml               # OpenAPI 3.1 接口契约（5 个核心业务路由 + /healthz）
├── web/                           # Vue 3 + TypeScript + Vite 双语首页与实时 API 调试台
└── scripts/                       # Python 3.15 离线 ETL 模块（ode_etl/、run_etl.py、DDL 与授权模板）
```

---

## 快速部署指南（`deployments/` 自包含部署 + 外部 MySQL 8.0+）

### 1. 初始化外部 MySQL 表结构与最小权限双账号

```bash
mysql -h <YOUR_MYSQL_HOST> -P 3306 -u root -p < scripts/schema.sql
# 请先修改 scripts/grants.example.sql 中的示例密码后再执行：
mysql -h <YOUR_MYSQL_HOST> -P 3306 -u root -p < scripts/grants.example.sql
```

### 2. 进入 `deployments/` 初始化配置与本地目录并启动容器

```bash
cd deployments
mkdir -p data/etl
cp configs/api.example.yaml configs/api.yaml
cp configs/etl.example.yaml configs/etl.yaml
# 编辑 configs/api.yaml 与 configs/etl.yaml 填入外部 MySQL 连接地址与密码
# 若宿主机当前账号非 1000:1000，执行 chown -R 1000:1000 data/etl 授权写入

# 运行一次性离线词库清洗、影子换表与完整性校验（完成后自动退出释放内存）
docker compose --profile etl run --rm etl-worker

# 启动常驻 Web 网关（10620）与 Go API 服务（10621）
docker compose up -d api-server web-gateway
```

启动后访问：`http://localhost:10620/`（Web 首页与 8 格式调试台）、`http://localhost:10620/openapi.yaml`（接口规范）、`http://localhost:10621/healthz`（API 直连健康探针）。

---

## 核心 API 端点与本地开发命令

| 端点 | 功能说明 | 支持格式 |
| :--- | :--- | :--- |
| `GET /api/v1/daily` | 获取今日（或 `?date=YYYY-MM-DD` 历史）权威双语一词与名言 | `json`, `text`, `csv`, `xml`, `yaml`, `markdown`, `svg`, `js` |
| `GET /api/v1/daily/history` | 获取近期已固化的每日英语列表（`?days=7`） | `json`, `csv`, `xml`, `yaml`, `markdown` |
| `GET /api/v1/words/random` | O(1) 随机双语单词（支持 `count`, `seed`, `cefr`, `pos`, `tag`, `ipa_variant`） | `json`, `text`, `csv`, `xml`, `yaml`, `markdown`, `svg`, `js` |
| `GET /api/v1/quotes/random` | 随机双语格言名句（支持 `count`, `seed`, `category`） | `json`, `text`, `csv`, `xml`, `yaml`, `markdown`, `svg`, `js` |
| `GET /api/v1/words/{word}` | 精准单词词卡查询（支持 `/api/v1/words/resilience.svg`） | `json`, `text`, `markdown`, `xml`, `yaml`, `svg` |
| `GET /api/v1/meta` | 服务版本号、数据集版本、词条规模、服务端时区与筛选项枚举 | `json`, `yaml` |

常用开发命令：`make fmt`、`make vet`、`make test`（联动运行 `test-go`、`test-etl` 与前端 Vitest `test-web`）、`make build-api`、`make build-web`、`make package`。

---

## 开源许可与语料署名（Open Corpus Attribution）

本项目源代码采用 **GNU General Public License v3.0 (`GPL-3.0-only`)**（详见 [LICENSE](LICENSE)）。所有词条、音标、分级词表、双语例句及每日名言均源自合规开源语料并在接口 `meta.license_notice` 及单条记录中保留完整署名：

1. **[skywind3000/ECDICT](https://github.com/skywind3000/ECDICT)**（**MIT License**）— 基础英汉释义、柯林斯星级、牛津 3000 标记、考试词表标签与词形变化。
2. **[Kaikki.org Raw Dictionary Data](https://kaikki.org/dictionary/rawdata.html) / [tatuylonen/wiktextract](https://github.com/tatuylonen/wiktextract)**（**CC BY-SA 4.0 / GFDL**）— 英美双音标（IPA）与结构化英文义项。
3. **[Open English WordNet 2025+](https://en-word.net/downloads)**（**CC BY 4.0**）& **[Chinese Open Wordnet v1.1](https://bond-lab.github.io/cow/)** — 同义词集（Synset）中英义项对齐。
4. **[CEFR-J Wordlist](https://github.com/openlanguageprofiles/olp-en-cefrj)** & **[New General Service List 1.2](https://www.newgeneralservicelist.com/new-general-service-list)**（**CC BY-SA 4.0**）— `A1`–`C2` 难度分级与核心高频词分层。
5. **[Tatoeba Project](https://tatoeba.org/en/downloads)** & **[ManyThings.org (`cmn-eng`)](https://www.manythings.org/anki/)**（**CC BY 2.0 FR / CC0 1.0**）— 带贡献者署名的中英双语例句对。
6. **[English Wikiquote](https://en.wikiquote.org/)**（**CC BY-SA 4.0**）— 双语谚语与每日格言金句。

> 合规红线：项目严格排除无明确许可或含非商用（`NC`）限制的数据源（如 [kajweb/dict](https://github.com/kajweb/dict)、[mahavivo/english-wordlists](https://github.com/mahavivo/english-wordlists)、[KyleBing/english-vocabulary](https://github.com/KyleBing/english-vocabulary)、[IWSLT TED2020](https://huggingface.co/datasets/IWSLT/ted_talks_iwslt) 与已归档的 [rspeer/wordfreq](https://github.com/rspeer/wordfreq)）。