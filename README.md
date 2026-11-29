# Open Daily English · 开放每日英语

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](https://www.gnu.org/licenses/gpl-3.0)

**Open Daily English (`open-daily-english`)** 是一个公开免鉴权的中英双语 **「每日英语 + 随机英语」** Web 门户与多格式公共 API 服务。支持在浏览器首页零延迟探索双语词卡，并通过双轨内容协商（`?format=` / `.ext` 后缀 / HTTP `Accept`）直接输出 **JSON、Text、CSV、XML、YAML、Markdown、SVG 卡片与 JS 嵌入脚本** 等 8 种格式。

---

## 核心特性

- **双栏零延迟双语首页 (`web/`)**：左栏呈现服务端权威「今日双语精选（单词 + 英美音标发音 + 双语词义 + 署名例句 + 每日名言）」与历史回溯；右栏基于滑动预取队列（`useWordPrefetchQueue`）实现 **0ms 换一词**、CEFR/词性/考试词表筛选与精准查词；底部内置 8 格式实时 API 调试台。
- **服务端本地零点权威切换 (`internal/clock` + `internal/store`)**：容器只读挂载宿主机 `/etc/localtime`，严格以服务器本地时区 `00:00:00` 切换每日刊期，通过 `HMAC-SHA256` 确定性选词 + `INSERT IGNORE INTO daily_editions` 实现无锁幂等固化，并对越界未来日期返回 `400 Bad Request`（RFC 9457 `application/problem+json`）。
- **无 `ORDER BY RAND()` 内存分桶采样 + 零停机热更新 (`internal/sampler` + `internal/reloader`)**：常驻 Go 服务将精简词表索引驻留内存，60 秒轮询 `dataset_meta.version`，通过 `sync/atomic.Pointer` 无锁切换快照。
- **双后端物理拆分 + 最小权限外部 MySQL**：
  - `api-server`（Go）：7×24 常驻无状态服务，仅需 `SELECT` + `INSERT ON daily_editions` 受限账号（`ode_api_ro`）。
  - `etl-worker`（Python 3.12，位于 `scripts/`）：一次性批处理任务（Compose `profiles: ["etl"]`），通过影子表 `RENAME TABLE` 原子换表后即刻退出释放内存。
  - **不捆绑内置 MySQL 容器**：直接连接您现有的外部 MySQL 8.0+ 或 MariaDB 10.6+。
- **严格工程规范**：目录布局遵循 Go 官方 [Organizing a Go module (Server project)](https://go.dev/doc/modules/layout) 规范，全栈代码严格遵循 [Google Style Guides](https://google.github.io/styleguide/)（[Go](https://google.github.io/styleguide/go/)、[Python](https://google.github.io/styleguide/pyguide.html)、[Shell](https://google.github.io/styleguide/shellguide.html)、[TypeScript](https://google.github.io/styleguide/tsguide.html)、[HTML/CSS](https://google.github.io/styleguide/htmlcssguide.html)）。

---

## 目录结构

```text
open-daily-english/
├── go.mod / go.sum                # Go 根模块定义
├── Makefile                       # 统一格式化、静态检查、测试、构建与 Compose 命令
├── docker-compose.yml             # 容器编排（api-server + web-gateway + 按需 etl-worker）
├── .env.example                   # 外部 MySQL 与服务配置模板
├── cmd/
│   └── api-server/main.go         # Go API 服务启动入口与优雅停机
├── internal/                      # 编译器级私有业务包（Google Go Style）
│   ├── clock/                     # 宿主机本地时区检测与零点倒计时计算
│   ├── config/                    # 环境变量解析与 MySQL DSN 构造
│   ├── lexicon/                   # 词条、释义、例句、名言与响应信封模型
│   ├── sampler/                   # 内存分桶 O(1) 随机采样器与可复现 Seed 支持
│   ├── store/                     # MySQL 最小权限存储访问与每日刊期幂等固化
│   ├── reloader/                  # atomic.Pointer 数据集快照无锁热重载器
│   ├── formatter/                 # 8 格式双轨内容协商器与渲染引擎
│   └── handler/                   # HTTP 路由、IP 令牌桶限流与 RFC 9457 错误响应
├── api/
│   └── openapi.yaml               # OpenAPI 3.1 接口规范
├── web/                           # Vue 3 + TypeScript + Vite 前端工程
├── scripts/                       # Python 3.12 离线 ETL 模块、DDL 与权限初始化 SQL
├── deployments/                   # 多阶段 Dockerfile 与 Nginx 反向代理配置
├── docs/ARCHITECTURE.md           # 架构设计与编码规范详解
└── ATTRIBUTION.md                 # 开源词典与双语语料许可证署名清单
```

---

## 快速部署指南（连接外部 MySQL 8.0+ / MariaDB 10.6+）

### 1. 初始化外部 MySQL 数据库表结构与最小权限账号

在您的外部 MySQL 8.0+（或 MariaDB 10.6+）上使用管理员账号执行：

```bash
mysql -h <YOUR_MYSQL_HOST> -P 3306 -u root -p < scripts/schema.sql
# 请先修改 scripts/grants.example.sql 中的示例密码后再执行：
mysql -h <YOUR_MYSQL_HOST> -P 3306 -u root -p < scripts/grants.example.sql
```

### 2. 配置环境变量并运行一次性词库导入 (`etl-worker`)

```bash
cp .env.example .env
# 编辑 .env 填入外部 DB_HOST、DB_READONLY_PASS 与 DB_ETL_WRITER_PASS

# 运行离线种子词库清洗、影子换表与校验（完成后容器自动退出释放内存）
docker compose --profile etl run --rm --build etl-worker
```

### 3. 启动常驻 Web 网关与 Go API 服务

```bash
docker compose up -d --build api-server web-gateway
```

启动后即可访问：
- **双语 Web 首页与实时调试台**：`http://localhost:8080/`
- **OpenAPI 3.1 规范文件**：`http://localhost:8080/openapi.yaml`
- **健康检查**：`http://localhost:8080/healthz`

---

## 公共 API 速览（8 种输出格式）

| 端点 | 说明 | 支持格式 |
| :--- | :--- | :--- |
| `GET /api/v1/daily` | 获取今日（或 `?date=YYYY-MM-DD` 历史）权威双语一词与名言 | `json`, `text`, `csv`, `xml`, `yaml`, `markdown`, `svg`, `js` |
| `GET /api/v1/daily/history` | 获取近期已固化的每日英语列表（`?days=7`） | `json`, `csv`, `xml`, `yaml`, `markdown` |
| `GET /api/v1/words/random` | O(1) 随机双语单词（支持 `count`, `seed`, `cefr`, `pos`, `tag`, `ipa_variant`） | `json`, `text`, `csv`, `xml`, `yaml`, `markdown`, `svg`, `js` |
| `GET /api/v1/quotes/random` | 随机双语格言名句（支持 `count`, `seed`, `category`） | `json`, `text`, `csv`, `xml`, `yaml`, `markdown`, `svg`, `js` |
| `GET /api/v1/words/{word}` | 精准单词词卡查询（支持 `/api/v1/words/resilience.svg`） | `json`, `text`, `markdown`, `xml`, `yaml`, `svg` |
| `GET /api/v1/meta` | 数据集版本号、词条统计、服务端时区与可筛选项枚举 | `json`, `yaml` |

### 调用示例

```bash
# 1. JSON 格式获取今日双语精选
curl -s http://localhost:8080/api/v1/daily | jq .

# 2. 终端纯文本卡片（类似 wttr.in 风格）
curl -s -H "Accept: text/plain" http://localhost:8080/api/v1/daily

# 3. 筛选 CEFR B2 动词并以 Markdown 导出 3 个可复现随机单词
curl -s "http://localhost:8080/api/v1/words/random.md?cefr=B2&pos=v&count=3&seed=demo-2026"

# 4. 直接嵌入 GitHub README / 博客的暗色 SVG 每日词卡
curl -s "http://localhost:8080/api/v1/daily.svg?theme=dark" -o daily-card.svg
```

---

## 本地开发与测试命令

```bash
make fmt        # 执行 gofmt -s -w .
make vet        # 执行 go vet ./...
make test       # 运行 Go 表驱动测试与 Python ETL 单元测试
make build-api  # 编译无 CGO 静态二进制至 bin/api-server
make build-web  # 执行 vue-tsc 严格类型检查并构建生产包至 web/dist
```

---

## 开源许可与语料署名

本项目源代码采用 [GNU GPL v3.0](LICENSE) 开源许可；词典、音标、词频及双语例句语料遵循各自的开源许可协议（详见 [ATTRIBUTION.md](ATTRIBUTION.md)）。