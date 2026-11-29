# Open Daily English · 开放每日英语

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](https://www.gnu.org/licenses/gpl-3.0)
[![CI & Release](https://github.com/MR-MonkeyRay/open-daily-english/actions/workflows/ci.yml/badge.svg)](https://github.com/MR-MonkeyRay/open-daily-english/actions/workflows/ci.yml)

**Open Daily English (`open-daily-english`)** 是一个公开免鉴权的中英双语 **「每日英语 + 随机英语」** Web 门户与多格式公共 API 服务。支持在浏览器首页零延迟探索双语词卡，并通过双轨内容协商（`?format=` / `.ext` 后缀 / HTTP `Accept`）直接输出 **JSON、Text、CSV、XML、YAML、Markdown、SVG 卡片与 JS 嵌入脚本** 等 8 种格式。

---

## 核心特性

- **双栏零延迟双语首页 (`web/`，端口 `10620`)**：左栏呈现服务端权威「今日双语精选（单词 + 英美音标发音 + 双语词义 + 署名例句 + 每日名言）」与历史回溯；右栏基于滑动预取队列（`useWordPrefetchQueue`）实现 **0ms 换一词**、CEFR/词性/考试词表筛选与精准查词；底部内置 8 格式实时 API 调试台。
- **纯 YAML 文件化配置**：彻底移除环境变量配置读取，`api-server` 与 `etl-worker` 均由严格未知键校验的分层 YAML 配置文件驱动，`deployments/configs/` 内置可直接复制启用的 `api.example.yaml` 与 `etl.example.yaml` 配置样例。
- **默认上海时区 (`TZ=Asia/Shanghai`) 与 `1000:1000` 非特权运行限制**：三套服务 `Dockerfile` 均内置 `tzdata`、`ENV TZ=Asia/Shanghai` 与默认 `USER 1000:1000`，且 `deployments/docker-compose.yml` 显式声明 `user: "1000:1000"`，所有配置与缓存均挂载在当前 `deployments/` 目录下（不使用 Docker 命名 `volumes`）。
- **连号服务端口与前置 Nginx 限流**：
  - `10620`：`web-gateway`（非特权 Nginx 静态托管 + `/api/v1` 反向代理 + `limit_req_zone` 前置限流，超限返回标准 RFC 9457 `429`）。
  - `10621`：`api-server`（Go 常驻无状态 API 服务，应用层 `security.rate_limit.enabled` 默认关闭以避免重复限流，直连暴露时可在 YAML 中开启）。

---

## 目录结构

```text
open-daily-english/
├── go.mod / go.sum                # Go 根模块定义
├── VERSION                        # 项目语义化版本号单一事实源（如 v0.1.0）
├── Makefile                       # 统一格式化、静态检查、测试、构建与部署命令
├── .github/workflows/ci.yml       # 全分支构建单测 + main 分支幂等打标、发包与 GHCR 推送
├── configs/                       # 本地开发与镜像内置默认 YAML 配置
│   ├── api.yaml                   # Go api-server 默认配置（端口 10621）
│   └── etl.yaml                   # Python etl-worker 默认配置
├── cmd/
│   └── api-server/main.go         # Go API 服务入口（-config / -version 与优雅停机）
├── internal/                      # 编译器级私有业务包（Google Go Style）
│   ├── clock/                     # 时区解析与本地零点倒计时计算
│   ├── config/                    # 严格 YAML 配置解析与参数合法性校验
│   ├── formatter/                 # 8 格式双轨内容协商器与渲染引擎
│   ├── handler/                   # HTTP 路由、可选令牌桶限流与 RFC 9457 错误响应
│   ├── lexicon/                   # 词条、释义、例句、名言与响应信封模型
│   ├── reloader/                  # atomic.Pointer 数据集快照无锁热重载器
│   ├── sampler/                   # 内存分桶 O(1) 随机采样器与可复现 Seed 支持
│   ├── store/                     # MySQL 最小权限连接池与每日刊期幂等固化
│   └── version/                   # 编译期 -ldflags 版本注入与运行期元数据导出
├── build/                         # 构建脚本与容器镜像定义（内置 TZ=Asia/Shanghai & USER 1000:1000）
│   ├── build.sh                   # 二进制交叉编译、发行包归档与镜像构建脚本
│   └── package/                   # Dockerfile.api / Dockerfile.web / Dockerfile.etl
├── deployments/                   # 自包含纯部署目录（当前目录挂载、无 Docker 命名 volumes）
│   ├── docker-compose.yml         # GHCR 容器编排（强制 user: "1000:1000"，10620/10621 连号端口）
│   ├── configs/                   # 部署配置样例（复制为 api.yaml / etl.yaml 后挂载）
│   │   ├── api.example.yaml
│   │   └── etl.example.yaml
│   ├── data/etl/                  # 当前目录下 ETL 本地缓存挂载目录（匹配 1000:1000 权限）
│   └── nginx/nginx.conf           # 非特权 Nginx 完整配置与 limit_req_zone 前置限流
├── api/openapi.yaml               # OpenAPI 3.1 接口规范
├── web/                           # Vue 3 + TypeScript + Vite 前端工程（开发端口 10620）
├── scripts/                       # Python 3.12 离线 ETL 模块、DDL 与权限初始化 SQL
├── docs/ARCHITECTURE.md           # 架构设计与配置规范详解
└── ATTRIBUTION.md                 # 开源词典与双语语料许可证署名清单
```

---

## 快速部署指南（`deployments/` 自包含目录部署）

### 1. 初始化外部 MySQL 数据库表结构与最小权限账号

```bash
mysql -h <YOUR_MYSQL_HOST> -P 3306 -u root -p < scripts/schema.sql
# 修改 scripts/grants.example.sql 中的示例密码后执行：
mysql -h <YOUR_MYSQL_HOST> -P 3306 -u root -p < scripts/grants.example.sql
```

### 2. 进入 `deployments/` 复制配置样例并启动容器

`deployments/` 目录完全自包含（所有挂载均位于 `./configs/`、`./nginx/` 与 `./data/etl/`，不使用 Docker 命名卷，且所有容器默认以 `1000:1000` 用户运行）：

```bash
cd deployments
cp configs/api.example.yaml configs/api.yaml
cp configs/etl.example.yaml configs/etl.yaml
# 编辑 configs/api.yaml 与 configs/etl.yaml 填入外部 MySQL 连接地址与对应账号密码
# 确保当前目录挂载可被 UID/GID 1000:1000 访问（如宿主部署账号非 1000，可执行 chown -R 1000:1000 data/etl）

# 运行一次性离线词库清洗、影子换表与校验（完成后自动退出释放内存）
docker compose --profile etl run --rm etl-worker

# 启动常驻 Web 网关（10620）与 Go API 服务（10621）
docker compose up -d api-server web-gateway
```

启动后访问：
- **Web 双语首页与实时调试台（Nginx 前置限流）**：`http://localhost:10620/`
- **OpenAPI 3.1 规范文档**：`http://localhost:10620/openapi.yaml`
- **Go API 直连健康探针**：`http://localhost:10621/healthz`

---

## 本地开发与测试命令

```bash
make fmt        # 执行 gofmt -s -w .
make vet        # 执行 go vet ./...
make test       # 运行 Go 表驱动测试（含配置样例一致性校验）与 Python ETL 单测
make build-api  # 编译 Go 二进制至 bin/api-server
make build-web  # 执行 vue-tsc 校验与生产包构建
make package    # 生成跨平台发行归档包与 SHA256SUMS.txt
```

---

## 开源许可与语料署名

本项目源代码采用 [GNU GPL v3.0](LICENSE) 开源许可；词典、音标、词频及双语例句语料遵循各自的开源许可协议（详见 [ATTRIBUTION.md](ATTRIBUTION.md)）。