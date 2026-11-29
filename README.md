# Open Daily English · 开放每日英语

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](https://www.gnu.org/licenses/gpl-3.0)
[![CI & Release](https://github.com/MR-MonkeyRay/open-daily-english/actions/workflows/ci.yml/badge.svg)](https://github.com/MR-MonkeyRay/open-daily-english/actions/workflows/ci.yml)

**Open Daily English (`open-daily-english`)** 是一个公开免鉴权的中英双语 **「每日英语 + 随机英语」** Web 门户与多格式公共 API 服务。支持在浏览器首页零延迟探索双语词卡，并通过双轨内容协商（`?format=` / `.ext` 后缀 / HTTP `Accept`）直接输出 **JSON、Text、CSV、XML、YAML、Markdown、SVG 卡片与 JS 嵌入脚本** 等 8 种格式。

---

## 核心特性

- **双栏零延迟双语首页 (`web/`)**：左栏呈现服务端权威「今日双语精选（单词 + 英美音标发音 + 双语词义 + 署名例句 + 每日名言）」与历史回溯；右栏基于滑动预取队列（`useWordPrefetchQueue`）实现 **0ms 换一词**、CEFR/词性/考试词表筛选与精准查词；底部内置 8 格式实时 API 调试台。
- **服务端本地零点权威切换 (`internal/clock` + `internal/store`)**：容器只读挂载宿主机 `/etc/localtime`，严格以服务器本地时区 `00:00:00` 切换每日刊期，通过 `HMAC-SHA256` 确定性选词 + `INSERT IGNORE INTO daily_editions` 实现无锁幂等固化。
- **无 `ORDER BY RAND()` 内存分桶采样 + 零停机热更新 (`internal/sampler` + `internal/reloader`)**：常驻 Go 服务将精简词表索引驻留内存，60 秒轮询 `dataset_meta.version`，通过 `sync/atomic.Pointer` 无锁切换快照。
- **构建与部署彻底解耦（`build/` vs `deployments/`）**：
  - `build/` 集中收纳三服务多阶段 Dockerfile 与统一构建打包脚本 `build/build.sh`。
  - `deployments/` 仅保留纯部署配置（`docker-compose.yml`、`.env.example`、`nginx/nginx.conf`），直接拉取 GitHub Container Registry（`ghcr.io/mr-monkeyray/open-daily-english/*`）预构建镜像，默认对外暴露 **5 位端口 `10620`**，不捆绑内置 MySQL 容器。
- **Go 规范版本管理与自动化 CI/CD**：根目录 `VERSION` 与 `internal/version` 联动校验，`.github/workflows/ci.yml` 在所有分支执行前后端构建与单测，合并入 `main` 时自动检测当前 `VERSION` 是否已打 Tag 与推送 GHCR 镜像（未发布则自动构建发行包、推送多架构镜像并创建 Git Tag & Release，已存在则直接跳过通过）。

---

## 目录结构

```text
open-daily-english/
├── go.mod / go.sum                # Go 根模块定义
├── VERSION                        # 项目语义化版本号单一事实源（如 v0.1.0）
├── Makefile                       # 统一格式化、静态检查、测试、构建与部署快捷命令
├── .github/workflows/ci.yml       # 全分支构建单测 + main 分支幂等打标、发包与 GHCR 推送
├── cmd/
│   └── api-server/main.go         # Go API 服务入口（支持 --version 与优雅停机）
├── internal/                      # 编译器级私有业务包（Google Go Style）
│   ├── clock/                     # 宿主机本地时区检测与零点倒计时计算
│   ├── config/                    # 环境变量解析与默认端口（10620）配置
│   ├── formatter/                 # 8 格式双轨内容协商器与渲染引擎
│   ├── handler/                   # HTTP 路由、IP 令牌桶限流与 RFC 9457 错误响应
│   ├── lexicon/                   # 词条、释义、例句、名言与响应信封模型
│   ├── reloader/                  # atomic.Pointer 数据集快照无锁热重载器
│   ├── sampler/                   # 内存分桶 O(1) 随机采样器与可复现 Seed 支持
│   ├── store/                     # MySQL 最小权限存储访问与每日刊期幂等固化
│   └── version/                   # 编译期 -ldflags 版本注入与运行期元数据导出
├── build/                         # 构建脚本与容器镜像定义
│   ├── build.sh                   # 二进制交叉编译、发行包归档与镜像构建脚本
│   └── package/                   # Dockerfile.api / Dockerfile.web / Dockerfile.etl
├── deployments/                   # 纯部署编排与网关配置（使用 GHCR 镜像，无本地 build）
│   ├── docker-compose.yml         # 生产环境容器编排（默认端口 10620）
│   ├── .env.example               # 外部 MySQL 与镜像 Tag 配置模板
│   └── nginx/nginx.conf           # Nginx 反向代理与静态缓存配置
├── api/openapi.yaml               # OpenAPI 3.1 接口规范
├── web/                           # Vue 3 + TypeScript + Vite 前端工程
├── scripts/                       # Python 3.12 离线 ETL 模块、DDL 与权限初始化 SQL
├── docs/ARCHITECTURE.md           # 架构设计与编码规范详解
└── ATTRIBUTION.md                 # 开源词典与双语语料许可证署名清单
```

---

## 快速部署指南（基于 GHCR 镜像 + 外部 MySQL 8.0+ / MariaDB 10.6+）

### 1. 初始化外部 MySQL 数据库表结构与最小权限账号

```bash
mysql -h <YOUR_MYSQL_HOST> -P 3306 -u root -p < scripts/schema.sql
# 修改 scripts/grants.example.sql 中的示例密码后执行：
mysql -h <YOUR_MYSQL_HOST> -P 3306 -u root -p < scripts/grants.example.sql
```

### 2. 配置 `deployments/.env` 并执行一次性词库导入 (`etl-worker`)

```bash
cd deployments
cp .env.example .env
# 编辑 .env 填入外部 DB_HOST、DB_READONLY_PASS、DB_ETL_WRITER_PASS（可按需固定 IMAGE_TAG=v0.1.0）

# 拉取 GHCR 镜像运行种子词库清洗、影子换表与校验（完成后自动退出释放内存）
docker compose --profile etl run --rm etl-worker
```

### 3. 启动常驻 Web 网关与 Go API 服务

```bash
docker compose up -d api-server web-gateway
```

启动后访问（默认端口 `10620`）：
- **双语 Web 首页与实时调试台**：`http://localhost:10620/`
- **OpenAPI 3.1 规范文件**：`http://localhost:10620/openapi.yaml`
- **健康与版本探针**：`http://localhost:10620/healthz`

---

## 公共 API 调用示例

```bash
# 1. JSON 格式获取今日双语精选
curl -s http://localhost:10620/api/v1/daily | jq .

# 2. 终端纯文本卡片
curl -s -H "Accept: text/plain" http://localhost:10620/api/v1/daily

# 3. 筛选 CEFR B2 动词并以 Markdown 导出 3 个可复现随机单词
curl -s "http://localhost:10620/api/v1/words/random.md?cefr=B2&pos=v&count=3&seed=demo-2026"

# 4. 生成暗色 SVG 每日词卡
curl -s "http://localhost:10620/api/v1/daily.svg?theme=dark" -o daily-card.svg
```

---

## 本地开发、构建与发版工作流

```bash
make fmt        # 执行 gofmt -s -w .
make vet        # 执行 go vet ./...
make test       # 运行 Go 表驱动测试（含 VERSION 一致性校验）与 Python ETL 单测
make build-api  # 调用 build/build.sh api 注入 VERSION / Commit 构建二进制
make build-web  # 调用 build/build.sh web 执行 vue-tsc 校验与生产包构建
make package    # 生成 linux/amd64、linux/arm64 与 web 发行归档包及 SHA256SUMS.txt
```

升级发布版本时，只需同步更新根目录 `VERSION` 与 `internal/version/version.go` 中的默认版本号（例如 `v0.2.0`），合并 PR 至 `main` 分支后，GitHub Actions 将自动完成测试、构建发行包、推送 `ghcr.io/mr-monkeyray/open-daily-english/{api-server,web-gateway,etl-worker}` 镜像并创建对应 Git Tag 与 GitHub Release。

---

## 开源许可与语料署名

本项目源代码采用 [GNU GPL v3.0](LICENSE) 开源许可；词典、音标、词频及双语例句语料遵循各自的开源许可协议（详见 [ATTRIBUTION.md](ATTRIBUTION.md)）。