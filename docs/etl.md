# Open Daily English ETL 行为参考

[`ode-etl`](../cmd/ode-etl/) 是按需运行的 Go 批处理。它在暂存表里构建词库快照，原子切换五张语料表，再用独立事务修复刊期引用并更新 `dataset_meta.version`。

**运行前**：按 [README](../README.md#快速开始docker-compose) 在 MySQL 8.0+ / MariaDB 10.6+ 建库并为 `ode_etl_rw` [授权](../scripts/grants.example.sql#L23-L28)。`make deploy-init` 只创建目录并复制缺失的配置文件；请在 `deployments/configs/etl.yaml` 填入写库连接信息，指向与 API 相同的库。Compose 将该文件只读挂载到 `/etc/open-daily-english/etl.yaml`，将 `deployments/data/etl` 挂载到 `/work/data`。本机拉取上游时，另用 `--config` 指定一份 `etl.data_dir` 可写的配置。

| 场景 | 命令（仓库根目录） | 说明 |
| :--- | :--- | :--- |
| 本机离线种子 | `make etl-seed` | 用本机 Go 强制导入 `seed`。手动导入后，API 重启不会自动补拉上游。 |
| Compose 同步（默认增量） | `make compose-etl` | 在运行中的 `api-server` 容器内执行，`ETL_MODE` 默认为 `incremental`，覆盖 `etl.mode`。 |
| Compose 全量裁剪 | `ETL_MODE=full make compose-etl` | 显式选择 `full`；先确认下方风险与滚动升级顺序。 |
| 独立二进制 | `./bin/ode-etl --config deployments/configs/etl.yaml` | 需先 `make build-etl` 或使用已有二进制；未传 `--mode` 时读 YAML 的 `etl.mode`（默认 `seed`）。 |
| API 启动引导 | 启动 `api-server` | 默认首次空库先导入种子，再按 `api.yaml` 的 `bootstrap.mode`（默认 `full`）后台同步，不按 `etl.yaml` 的 `etl.mode` 执行。不会定时同步。见[第 8 节](#8-启动引导指纹与恢复)。 |

一次性容器与写凭据隔离挂载见 [`README.md`](../README.md#数据同步与运维)。

**主要风险**：
- **`full` 与 `incremental`**：`incremental` 复制并替换整套五张表（非行级差量），不删旧词条、释义、例句或名言。`full` 构建五张 `_staging` 表，仅复制四张，`word_senses_staging` 从空表重建，并裁剪未写入的词条、例句、名言与孤立关联；`daily_editions` 仅豁免引用的词条（为本轮未写入的保护词回填旧释义）和名言，**`examples` 无豁免**。
- **升级顺序、空间与调试上限**：执行 `full` 前先更新所有会写 `daily_editions` 的 API 实例；`full` 禁用 `max_upstream_*` 调试上限；数据库须同时容纳线上表、`_staging`/`_old`、索引与日志。升级后重导策略见[第 8.2 节](#82-管线指纹跳过条件与升级重发)。
- **`--force` 与 `--allow-shrink`**：前者仅在普通导入跳过指纹判定（不跳过摘要校验、模式/缩减保护或锁）；后者仅允许 `full` 裁掉超 `50%` 的现有词条、例句或名言（不跳过空源或整表清空底线，勿写入日常脚本）。

**只读核查**（脚本推荐；不加锁、不迁移、不恢复，若并发导入正在运行可能看到临时表）：

```bash
docker compose -f deployments/docker-compose.yml exec -T api-server ode-etl --verify-only
```

- **看结果**：`--verify-only` 返回 `"status": "OK"` 表示校验通过。普通导入成功时，`"skipped": true` 表示本次未重新发布；否则可用 `dataset_version` 与 `/api/v1/meta` 的 `data.dataset_version` 比对，确认 API 是否已加载新版本。
- **看退出码**：`ode-etl` 返回 `75` 表示 ETL 锁忙，等当前任务结束后再试。返回 `1` 时查 `stderr`，换表后报错不会回滚，见[第 7 节](#7-崩溃恢复与数据库校验)。脚本应直接调用二进制或使用上面的 `exec -T`，不要依赖 `make` 或 `go run` 透传[原始退出码](#25-标准输出日志与退出码)。

## 目录

- [1. 输入、模式与输出表](#1-输入模式与输出表)
- [2. CLI 与配置](#2-cli-与配置)
- [3. 内置种子与上游缓存](#3-内置种子与上游缓存)
- [4. 上游解析器](#4-上游解析器)
- [5. 归一化与评分规则](#5-归一化与评分规则)
- [6. 数据库发布协议](#6-数据库发布协议)
- [7. 崩溃恢复与数据库校验](#7-崩溃恢复与数据库校验)
- [8. 启动引导、指纹与恢复](#8-启动引导指纹与恢复)

代码包索引：[`cmd/ode-etl`](../cmd/ode-etl/)（CLI、日志与退出码）· [`internal/etl/config`](../internal/etl/config/)（`etl.yaml` 校验）· [`internal/etl/seed`](../internal/etl/seed/)（内嵌种子）· [`internal/etl/source`](../internal/etl/source/)（下载缓存与解析）· [`internal/etl/quotemerge`](../internal/etl/quotemerge/)（名言合并去重）· [`internal/etl/normalize`](../internal/etl/normalize/) / [`pystr`](../internal/etl/pystr/)（归一化与评分）· [`internal/etl/publish`](../internal/etl/publish/)（迁移、暂存、换表与校验）· [`internal/etl/pipeline`](../internal/etl/pipeline/)（编排与指纹）· [`internal/bootstrap`](../internal/bootstrap/)（API 引导监督）。

## 1. 输入、模式与输出表

### 1.1 模式与覆盖顺序

目标数据库须预先创建，且写库账号需具备 [`scripts/grants.example.sql`](../scripts/grants.example.sql#L23-L28) 所列的库级读写与 DDL 权限。

| 模式 | 词条及释义写入顺序 | 例句写入顺序 | 裁剪与重建行为 |
| :--- | :--- | :--- | :--- |
| `seed` | 内置种子 `words`（外部 lemma 为空） | 内置种子 `examples` | 不裁剪既有语料；仅刷新本次写入例句的 `word_example_map` 关联。 |
| `incremental` | ECDICT → 内置种子 `words` | ManyThings → 内置种子 `examples` | 同 `seed`；不删除既有词条、释义、例句或名言，但仍会复制并替换整套五张语料表，并非行级差量写入。 |
| `full` | ECDICT → Kaikki（配置路径时）→ 内置种子 `words` | ManyThings → 内置种子 `examples` | `word_senses` 从空表重建；裁剪本次未写入的词条、例句、名言与孤立关联，自动保留已发布刊期引用。 |

- **名言、谚语与成语**：`seed` 离线读取 12 条内置记录；`incremental` 与 `full` 将种子和四个名言上游[合并去重](#46-名言谚语与成语)，在词条和例句之后写入 `daily_quotes`。
- **连库前完整性检查**：上游导入先按清单拉取文件，构建 CEFR 与 lemma 映射，再探读 ECDICT、ManyThings 及启用的本地 Kaikki 英文词条。任一启用的词条、例句或名言上游产出 `0` 条有效记录，或任一名言上游下载失败、解析报错，都会中止整个导入（四个名言上游分别按跨源去重前的有效记录数检查）；词条、例句和名言均不发布，API 继续提供上一版数据。修复网络访问或等待上游恢复后重新运行。`--pending-only` 会先建短连接加锁并执行迁移与 `RecoverSwap` 后预检 `dataset_meta`（无需同步且已发布上游快照时按 `verify_after_import` 校验并提前返回，不请求上游）。
- **逐列合并与候选重算**：正式发布阶段按序流式读取词条和例句，冲突时按第 6.3 节逐列更新；名言直接使用已在内存中合并好的列表。每次实际发布都会全表重算 `words.is_daily_eligible`。

### 1.2 数据表与列

[`schema.sql`](../internal/etl/publish/sql/schema.sql#L8-L110) 共定义 7 张 InnoDB 表（默认 `utf8mb4_unicode_ci`，唯独 `words.word` 显式采用区分大小写的 `utf8mb4_bin`；表间以数值 ID 关联，不声明物理外键）。前 5 张表按序构建 `_staging` 暂存表并参与原子换表：

| 表名 | 主键 / 唯一键 | 列结构与写入契约 |
| :--- | :--- | :--- |
| [`words`](../internal/etl/publish/sql/schema.sql#L11-L32) | PK `id`；UNIQUE `word` | `upsertWords` 写 `word`, `sw`, `word_len`, `ipa_uk`, `ipa_us`, `cefr`, `cefr_source`, `ngsl_tier`, `collins`, `oxford_3000`, `pos_mask`, `tag_csv`, `exchange_json`；`recomputeEligibility` 写 `is_daily_eligible`；数据库维护 `id`, `updated_at`。 |
| [`word_senses`](../internal/etl/publish/sql/schema.sql#L35-L45) | PK `id`；UNIQUE `(word_id, pos, sort_order)` | `upsertWords` 写 `word_id`, `pos`, `zh_def`, `en_def`, `source`, `sort_order`（每条输入记录内从 `0` 递增）；数据库分配 `id`。 |
| [`examples`](../internal/etl/publish/sql/schema.sql#L48-L60) | PK `id`；UNIQUE `source_key` | `upsertExamples` 写 `source_key`, `en_text`, `zh_text`, `word_count`, `source`, `source_ref_id`, `attribution`, `license`, `audio_url`；数据库分配 `id`。 |
| [`word_example_map`](../internal/etl/publish/sql/schema.sql#L63-L70) | PK `(word_id, example_id)` | `upsertExamples` 写 `word_id`, `example_id`, `rank_score`。 |
| [`daily_quotes`](../internal/etl/publish/sql/schema.sql#L73-L86) | PK `id`；UNIQUE `quote_hash` | `upsertQuotes` 写 `quote_hash`, `en_quote`, `zh_quote`, `author`, `category`, `char_len`, `source`, `attribution`, `license`；数据库分配 `id`。 |
| [`daily_editions`](../internal/etl/publish/sql/schema.sql#L89-L97) | PK `edition_date` | `edition_date`, `word_id`, `quote_id`, `server_tz`, `created_at`。ETL 仅建表并只读检查/恢复其引用的 `word_id` 与 `quote_id`，从不增删改刊期行。 |
| [`dataset_meta`](../internal/etl/publish/sql/schema.sql#L100-L110) | PK `id`（`CHECK id = 1`） | `atomicPublish` 与 `RecoverSwap` 写 `id=1`, `version`, `word_count`, `example_count`, `quote_count`, `etl_source_ts`（`mode:<mode>`、`bootstrap:seed` 或 `recovery:unconfirmed`）, `etl_fingerprint`；数据库维护 `updated_at`。 |

## 2. CLI 与配置

### 2.1 命令行参数

带值长选项（`--config`、`--mode`、`--lock-timeout`）支持 `--flag=value`（无值标志传 `=value` 报退出码 `2`），所有长选项支持无歧义前缀，不接受位置参数；`--verify-only`、`--migrate-only`、`--bootstrap` 与 `--pending-only` 四者两两互斥。

| 参数 | 默认值与行为说明 |
| :--- | :--- |
| `--config PATH` | 指定 `etl.yaml` 路径（显式传空串按 `.` 处理）。缺省探测顺序：若 `/etc/open-daily-english` 为目录则固定取其下 `etl.yaml`（不存在也不回退）；否则取工作目录下的 `deployments/configs/etl.yaml`，不存在则回退 `deployments/configs/etl.example.yaml`。所有相对路径均相对于进程工作目录，不展开 `~` 或环境变量。 |
| `--mode seed\|incremental\|full` | 覆盖 `etl.mode`（区分大小写、不去空白；在 YAML 完整校验通过后生效）。 |
| `--verify-only` | 仅连接数据库执行只读完整性校验（`publish.Verify`），不加锁、不迁移、不导入。 |
| `--migrate-only` | 获取 ETL 锁并探测迁移（`init_schema: true` 时执行待定迁移与幂等建表），随后无条件执行 `RecoverSwap` 恢复残留换表后退出（不运行只读数据校验）。 |
| `--bootstrap` | 获取 ETL 锁、执行迁移/建表并恢复残留换表后，仅在 `dataset_meta.version == 0` 时发布内置种子（见第 8.1 节）。 |
| `--pending-only` | 仅用于导入：下载前预检与下载后发布前都会加锁执行迁移与 `RecoverSwap`；仅当目标模式不是 `seed` 且来源仍为 `bootstrap:seed` 或 `recovery:unconfirmed` 才继续，否则跳过发布（若来源已是 `mode:full`/`mode:incremental`，按 `verify_after_import` 校验），成功后返回 `"skipped": true`。 |
| `--force` | 仅普通导入跳过输入指纹一致判定强制重发（不跳过下载/摘要校验、模式保护、缩减保护或数据库锁；`--verify-only`/`--migrate-only` 忽略，`--bootstrap` 在 `version == 0` 时固定强制写入种子）。 |
| `--allow-shrink` | 仅 `full` 模式生效：允许裁掉超过现有表行数 50% 的词条、例句或名言（不跳过空源检查或整表清空保护）。 |
| `--lock-timeout SECONDS` | `GET_LOCK` 等待秒数（默认 `0` 立即返回；接受非负十进制整数及位间单下划线，负数或超 Go `int` 报用法错误）。 |
| `-h`, `--help` / `--version` | 向 `stdout` 打印帮助或构建版本号后立即退出 `0`（不读取配置文件）。 |

### 2.2 YAML 解码与严格校验顺序

1. **单文档读取**：路径不存在或非法（`os.ErrNotExist` / `os.ErrInvalid`）报 `ETL configuration file not found: <path>`；非有效 UTF-8、YAML 语法错误或以 `---` 分隔的多文档流均报 `Invalid ETL configuration file: <path>`。空文件、纯注释或顶层 `null` 视为空映射 `{}`；其他非映射根节点报 `Top-level YAML root must be a mapping`。支持 YAML `<<` 映射合并（序列靠前者优先，本地显式键最高）。
2. **未知键与禁 `null` 检查**：顶层仅允许 `database` 与 `etl`。每个映射段按“未知键 → `null` 值 → 字段类型”顺序检查：未知键报 `Unknown configuration keys: <sorted_keys>`；任何 `null` 值报 `Configuration fields must not be null (<sorted_keys>); comment out unused optional keys instead`。
3. **严格标量类型**：不将布尔视为整数，也不做隐式转字符串（未加引号的 `yes/no/on/off` 按 YAML 1.1 布尔解码）；不符时报 `<prefix><key> must be <a mapping|a string|an integer|a boolean>, got <actual>`。

### 2.3 `database` 与 `tls` 配置

| 配置键 | 类型 / 默认值 | 校验与处理规则 |
| :--- | :--- | :--- |
| `host` / `name` / `user` | 字符串 / `"127.0.0.1"` / `"open_daily_english"` / `"ode_etl_rw"` | 去除首尾 Unicode 空白后不得为空，否则报 `database.<field> must be non-empty`。 |
| `port` | 整数 / `3306` | 超出 `1..65535` 报 `database.port out of range: <port>`。 |
| `password` / `password_file` | 字符串 / `""` / `""` | 两者均非空时报 `database.password and database.password_file cannot both be set`。`password_file` 须为有效 UTF-8（否则报 `Cannot read database.password_file '<path>'`），仅剥除末尾一组 `\r\n` 或单个 `\n`；剥除后为空报 `database.password_file '<path>' is empty`。 |
| `tls.mode` | 字符串 / `"disabled"` | 取值 `disabled` \| `skip-verify` \| `verify-full`（不去空白，其他值报 `Invalid database.tls.mode ...`）。后两种模式均强制 TLS 1.2+ 且不回退明文。 |
| `tls.ca_file` / `tls.server_name` | 字符串 / 未设置 | **仅允许在 `verify-full` 下出现**（其他模式下即使设为空串也报 `database.tls.<key> requires database.tls.mode verify-full`）。`server_name` 为空时默认取 `database.host`；`ca_file` 为空时使用系统根证书。 |

**自定义 CA PEM 逐块校验（`readPEMBundle`）**：按行首 `-----BEGIN ` 严格切块，禁止跳过畸形块。仅接受 `CERTIFICATE` / `X509 CERTIFICATE`（载入根证书池）与 `X509 CRL`（校验吊销列表语法），显式拒绝 OpenSSL 专用的 `TRUSTED CERTIFICATE` 与任何畸形 PEM/DER，忽略私钥等其他合法封装块。若文件无法读取、含坏块，或未包含任何有效证书/CRL 块，报 `Cannot load PEM certificates from database.tls.ca_file '<path>'`；若仅含有效 `X509 CRL` 而无根证书，报 `database.tls.ca_file '<path>' contains no PEM certificates`。

### 2.4 `etl` 配置

| 配置键 | 类型 / 默认值 | 校验与处理规则 |
| :--- | :--- | :--- |
| `mode` | 字符串 / `"seed"` | 去空白后须精确匹配 `seed`、`incremental` 或 `full`，否则报 `Unsupported etl.mode ...`。 |
| `data_dir` | 字符串 / `"/work/data"` | 经 POSIX 路径清理（`cleanPath`：折叠连续 `/`、移除 `.` 段与尾 `/`、保留 `..` 及恰好两个前导斜杠 `//`，空串或 `.` 归一为 `"."`）；下载时递归创建。 |
| `init_schema` | 布尔 / `true` | 导入前是否自动应用迁移与 `schema.sql`；设为 `false` 时仍执行待迁移探测，发现未迁移项即报错中止。 |
| `verify_after_import` | 布尔 / `true` | 普通导入（含指纹跳过）后、`--bootstrap` 实际写入种子后，以及 `--pending-only` 发现已发布 `mode:full` 或 `mode:incremental` 快照时执行只读校验。 |
| `max_upstream_words` / `max_upstream_examples` | 整数 / 未设置 | 须为正整数（`<= 0` 报 `must be a positive integer`，超出 Go `int` 报 `etl.<name> exceeds the Go integer range`）；分别限制 ECDICT 原始数据行数与 ManyThings 过滤前原始行数。**最终模式为 `full` 时禁止设置**（报 `debug row limits would prune the corpus in full mode`）。 |
| `kaikki_jsonl_path` | 字符串 / 未设置 | 非空时同样经 `cleanPath` 归一化（空串视为未设置）；仅 `full` 模式读取并在连库前校验必须为现有普通文件（允许符号链接指向普通文件；`seed`/`incremental` 忽略此项且不校验存在性）。 |
| `http_user_agent` | 字符串 / 未设置 | 去空白后非空则覆盖默认抓取 `User-Agent`，否则使用内置默认值。 |
| `upstream_sha256` | 映射 / 未设置 | 按第 3.2 节的滚动源清单键固定文件摘要，值须为 64 位小写十六进制字符串 `[0-9a-f]{64}`（不去空白）。未知键或清单已固定摘要的键均报错。 |
| `manythings_sha256` | 字符串 / 未设置 | `upstream_sha256.manythings_cmn` 的兼容别名，格式相同；同时配置时值必须一致。 |

### 2.5 标准输出、日志与退出码

成功时（除 `--help` / `--version` 外）`stdout` 仅输出单个 JSON 对象（普通发布与 `--verify-only` 的计数取自数据库 live 表；跳过时返回 JSON 中的计数取自既有 `dataset_meta` 行，但启用 `verify_after_import` 时仍可能执行 `Verify` 扫描 live 表；导入与 `--verify-only` 为 2 空格缩进，`--migrate-only` 与 `--bootstrap` 为单行紧凑 JSON）：

| 执行分支 | `stdout` JSON 示例 |
| :--- | :--- |
| 普通发布 | `{"dataset_version": 1, "version": 1, "word_count": 50, "example_count": 23, "quote_count": 12}` |
| 指纹未变或 `--pending-only` 跳过 | `{"skipped": true, "dataset_version": 1, "word_count": 50, "example_count": 23, "quote_count": 12}` |
| `--verify-only` | `{"status": "OK", "dataset_version": 1, "word_count": 50, "example_count": 23, "quote_count": 12}` |
| `--migrate-only` | `{"migrated": true}` |
| `--bootstrap` | `{"bootstrap": "seeded", "dataset_version": 1, "upstream_pending": true, "upstream_mode": "full"}` |

`--bootstrap` 中 `bootstrap` 取 `"seeded"` 或 `"initialized"`，`upstream_pending` 为布尔值，`upstream_mode` 为目标模式。`--pending-only` 返回 `"skipped": true` 可能是已同步上游，也可能是目标为 `seed` 或来源为 `mode:seed`（手动种子），不代表一定同步过上游。

运行日志与运行时错误输出至 `stderr`（格式 `<时间> <级别> [ode-etl] <消息>`，不主动打印密码或 Go 堆栈；词条暂存每 `100,000` 条打印一次进度）；退出码 `2` 的参数错误直接输出 usage 与 `ode-etl: error: <消息>`。`make compose-etl` 与 `go run` 包装会改写输出和退出码（见文首）。

| 退出码 | 触发条件 |
| :--- | :--- |
| `0` | 发布成功、指纹或 `--pending-only` 跳过、巡检/迁移/引导完成，或输出帮助/版本。 |
| `1` | 配置、模式保护、下载、解析、数据库、`ode_day:` 刊期锁超时（固定 `5s`）或后置校验等运行时错误（换表提交后的元数据/清理/校验报错不会回滚新版本）。 |
| `2` | 命令行参数错误（未知选项、缺值、布尔标志带 `=value`、互斥标志冲突、非法模式或负数 `--lock-timeout`）。 |
| `75` | ETL 锁（`ode_etl:<db>`）`GET_LOCK` 等待 `--lock-timeout` 后超时返回 `0`（`stderr` 记录 `another ETL run holds the lock`，不输出 JSON；返回 `NULL` 等异常仍归为 `1`）。 |
| `130` | 因 `SIGINT` / `SIGTERM` 取消而返回。若已进入暂存阶段会尝试清理；换表成功后，清理和后置校验不因信号中断。未发生发布的跳过分支仍可能响应取消。 |

## 3. 内置种子与上游缓存

### 3.1 内置种子语料

[`internal/etl/seed/seed_corpus.json`](../internal/etl/seed/seed_corpus.json) 通过 `go:embed` 编译进二进制，作为离线启动及三种模式兜底覆盖的唯一权威种子源（精确列表顺序与字段定义直接以该 JSON 文件为准）：

| 顶层列表 | 规模 | 输入字段与发布期派生规则 |
| :--- | :--- | :--- |
| `words` | `50` 词头 / `52` 词义 | 含 `word`, `ipa_uk`, `ipa_us`, `cefr`, `cefr_source`（`"curated"`）, `ngsl_tier`, `collins`, `oxford_3000`, `tags`（直接作为 `tag_csv` 写入，不重排）, `exchange`（有序词形映射）, `senses`（`[pos, zh_def, en_def, source]` 数组，按下标生成 `sort_order`）；`sw` 与 `word_len` 在发布写入时计算。 |
| `examples` | `23` 条双语例句 | 自然键 `tatoeba_cc0:001`–`023`（`source="curated_cc0"`, `license="CC0-1.0"`）；发布时动态计算 `word_count`、质量评分并与当前暂存词表做词形对齐。 |
| `quotes` | `9` 条名言 / `3` 条谚语 | 含 `en`, `zh`, `author`, `category`, `source`, `attribution`, `license`；内置种子沿用英文键 `quote_hash = SHA1Hex(en)`，中文原文作键的规则见第 6.3 节。 |

### 3.2 上游固定清单

`incremental` 与 `full` 按 [`source.Manifest`](../internal/etl/source/fetch.go) 顺序拉取 33 个文件，其中 5 个用于词条和例句，28 个用于名言、谚语和成语。Kaikki 的**中文谚语**自动下载；**英文词条**只在 `full` 模式配置了 `etl.kaikki_jsonl_path` 时从本地读取。

| 清单键 | 缓存文件名 | 固定 URL / 版本来源 | SHA-256 摘要校验 |
| :--- | :--- | :--- | :--- |
| `ecdict` | `ecdict.csv` | `https://raw.githubusercontent.com/skywind3000/ECDICT/39cfb9672c0906b63569e0453c2e6abfb9ab182a/ecdict.csv` | `d1ecbdf9ee2b920afb6f430ca6b6bb9f559588cf0dff86e04bd255f9390843cc` |
| `ecdict_lemma` | `lemma.en.txt` | `https://raw.githubusercontent.com/skywind3000/ECDICT/39cfb9672c0906b63569e0453c2e6abfb9ab182a/lemma.en.txt` | `e255b097404e3e0052060e2ddf6e15a1414f577071d63d51d2ca0ce9dacee0fc` |
| `cefrj` | `cefrj.csv` | `https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/d4e45b75b38f27b30dfc5c44d8c571aec7e7092f/cefrj-vocabulary-profile-1.5.csv` | `b0dd3c635f1c9a4fdf1490c7e5b7c48e8bbe55b652ad0c9860a95f98e10ae498` |
| `octanove_c1c2` | `octanove_c1c2.csv` | `https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/d4e45b75b38f27b30dfc5c44d8c571aec7e7092f/octanove-vocabulary-profile-c1c2-1.0.csv` | `18c33a407f2f89f7b8de9671c6d45fe3ea0bce45e7d2d7dcaab48d73e0f7b380` |
| `manythings_cmn` | `cmn-eng.zip` | `https://www.manythings.org/anki/cmn-eng.zip` | 滚动更新 |
| `cc_cedict` | `cedict_1_0_ts_utf-8_mdbg.txt.gz` | [MDBG 的 CC-CEDICT 导出](https://www.mdbg.net/chinese/export/cedict/cedict_1_0_ts_utf-8_mdbg.txt.gz) | 滚动更新 |
| `tatoeba_eng_tags` | `eng_tags.tsv.bz2` | [Tatoeba 英文标签](https://downloads.tatoeba.org/exports/per_language/eng/eng_tags.tsv.bz2) | 滚动更新 |
| `tatoeba_eng_cmn_links` | `eng-cmn_links.tsv.bz2` | [Tatoeba 英中句对](https://downloads.tatoeba.org/exports/per_language/eng/eng-cmn_links.tsv.bz2) | 滚动更新 |
| `tatoeba_cmn_sentences` | `cmn_sentences_detailed.tsv.bz2` | [Tatoeba 中文句子明细](https://downloads.tatoeba.org/exports/per_language/cmn/cmn_sentences_detailed.tsv.bz2) | 滚动更新 |
| `tatoeba_eng_sentences` | `eng_sentences_detailed.tsv.bz2` | [Tatoeba 英文句子明细](https://downloads.tatoeba.org/exports/per_language/eng/eng_sentences_detailed.tsv.bz2) | 滚动更新 |
| `tatoeba_cmn_tags` | `cmn_tags.tsv.bz2` | [Tatoeba 中文标签](https://downloads.tatoeba.org/exports/per_language/cmn/cmn_tags.tsv.bz2) | 滚动更新 |
| `kaikki_zh_proverb` | `kaikki-zh-proverb.jsonl` | [Wiktionary 中文谚语（kaikki.org）](https://kaikki.org/dictionary/Chinese/pos-proverb/kaikki.org-dictionary-Chinese-by-pos-proverb.jsonl) | 滚动更新 |
| `chinese_poetry_lunyu` | `lunyu.json` | [chinese-poetry/chinese-poetry 的《论语》](https://github.com/chinese-poetry/chinese-poetry/blob/b8594f81a89752241442f2ce267d6f66f96704ee/论语/lunyu.json) | 清单固定 |
| `legge_analects_1` 至 `legge_analects_20` | `legge-analects-chapter-<编号>.xhtml` | [Standard Ebooks 的 James Legge 英译本（20 篇）](https://github.com/standardebooks/confucius_analects_james-legge/tree/236b8cad1d7688a3d67507a3dfa044a8b9f54fc3/src/epub/text) | 清单逐篇固定 |

### 3.3 缓存命中、条件协商与流式原子落盘

1. **三分支缓存判定**：
   - **清单固定源（前 4 项及《论语》中英文本）**：本地文件存在且 SHA-256 匹配清单值时直接命中（`Cached <url>`），零 HTTP 请求；缺失或摘要不符则全量重下。
   - **滚动源 + 已配对应的 `upstream_sha256`**：即使本地文件摘要匹配固定值，仍发起请求；仅当摘要匹配且旁车 `<filename>.etag.json` 中 `url` 与 `sha256` 均吻合时附带 `If-None-Match` / `If-Modified-Since`。摘要不符时不发条件头，直接重下校验。
   - **滚动源 + 未配固定值**：仅当本地文件实际 SHA-256 与 `.etag.json` 记录的 `sha256` 及 `url` 完全一致时发送非空条件头；读取旁车失败或 JSON 损坏时静默忽略（但旁车中为真值的非字符串条件头字段会报错）。仅在确实发送了条件头且收到 `304` 时视为缓存命中（未发条件头收到 `304` 报错）。
2. **HTTP 传输与 `.part` 原子替换**：
   - 默认单阶段超时 `120s`（建连、TLS 握手、响应头及正文无数据间隔），单文件总时限 `30m`；最多跟随 `20` 次重定向且禁止 HTTPS 降级至 HTTP；默认 `User-Agent` 为 `OpenDailyEnglish-ETL (+https://github.com/MR-MonkeyRay/open-daily-english)`；代理遵循 `HTTP_PROXY` / `HTTPS_PROXY` 优先于 `ALL_PROXY` 及 `NO_PROXY` 规则（报错仅提示变量名，不泄露代理凭据）；非 `304` 时仅接受 `200`，不自动重试或回退旧缓存。
   - 每次抓取前先清理同源超过 `24h` 的陈旧 `.part` 文件；响应体以 `128 KiB` 缓冲流式写入同目录 `<filename>.<rand>.part`（单文件下载上限 `2 GiB`），同时累加 SHA-256；写完设为 `0644` 权限、`fsync` 并关闭，校验摘要（`.zip` 目标额外验证可作为合法 ZIP 打开），通过后原子改名替换目标文件，滚动源再以 `0644` 原子写入 `.etag.json`（2 空格缩进，含 `url`, `sha256`, `etag`, `last_modified`）。改名前失败或取消会保留原缓存文件并删除本次 `.part`。

## 4. 上游解析器

通用读取约束：ECDICT、lemma、两份 CEFR CSV 与 ManyThings TSV 均经 `textReader` 读取（将 `CRLF` / `CR` 转为 `LF`，非法 UTF-8 字节替换为 `U+FFFD`，单物理行上限 `16 MiB`）；CSV 解析器 `dictReader` 兼容引号内逗号与换行、双引号转义、文件末尾未闭合引号，表头不剥除 UTF-8 BOM，重复列名以后列为准，单字段上限 `131,072` 个 Unicode 码点。上游词头、词干与变体均先剥除控制字符，再执行首尾去空白与长度判定。

- **4.1 `lemma.en.txt`（变体 → 词元）**：整行去空白后跳过 `;` 注释行与不含 `->` 的行；左段截取首个 `/` 之前部分去空白转小写得 `stem`（空则跳过），右段按 `,` 拆分去空白转小写，依次写入 `lookup[form] = stem`（同名变体后行覆盖前行）。
- **4.2 CEFR-J 与 Octanove 合并**：依次读取 `cefrj` 与 `octanove`，词头取非空 `headword`（否则回退 `word`）并按 `/` 拆分为小写变体，等级取 `CEFR`/`cefr` 大写（仅限 `A1`–`C2`）。按 `A1 < A2 < B1 < B2 < C1 < C2` 比较：**仅当词头未收录或新等级严格更低时才覆盖**（同文件取最低级，跨源同级保留先读的 `cefrj`，Octanove 给出更低等级时覆盖并改标 `octanove`）。
- **4.3 ECDICT CSV**：`max_upstream_words` 按 0 基原始数据行截断（空行被读取器跳过不计数，业务过滤丢弃的行仍计入额度）。读取 `word`, `definition`, `translation`, `phonetic`, `collins`, `oxford`, `bnc`, `frq`, `tag`, `exchange` 共 10 列（忽略原始 `pos` 列）：
  1. `word` 去空白后为空、`> 96` 码点、`StripWord(word)` 为空，或 `SplitBilingualSenses(definition, translation)` 为空时整行跳过。
  2. `phonetic` 经 `NormalizeSingleLine`（`NormalizeText` 后将换行转为空格）处理，若非空则剥除首尾所有 `/` 再包裹为 `/.../` 写入 `ipa_uk`（`ipa_us` 恒为 `NULL`）。
  3. `collins`、`bnc`、`frq` 不去空白：非全 Unicode 数字字符（`!IsDigit`）取 `0`；通过 `IsDigit` 但含 `²` 等非 `Nd` 十进制字符或超过 `4,300` 位数字报错；`collins` 超出 Go `int` 报错，而超范围的 `bnc`/`frq` 钳制为 `math.MaxInt`。`oxford` 去空白等于 `"1"` 时 `oxford_3000 = 1`。
  4. 以 `Lower(word)` 查 `cefr_map`；未命中时调 `InferCEFRLevel`（命中则 `cefr_source = "inferred"`，否则双列 `NULL`）。标签经 `NormalizeTags` 归一，`exchange` 经 `ParseECDICTExchange` 解析，`pos_mask` 取各词义位掩码并集。
- **4.4 Kaikki 英文词条 JSONL / `.gz`**：仅路径后缀恰好为 `.gz` 时启用 gzip 流式解压（兼容空 gzip 与多成员间零字节填充），单物理行上限 `64 MiB`（超限报错），管线无行数截断（`maxRows = nil`）。非 ASCII 空白物理行先完整校验严格 UTF-8、UTF-16 代理项转义与顶层 JSON 对象语法（重复键后值整替，坏行直接报错，且仅解码词条所需字段），再过滤 `lang_code == "en"`、非空 `sw` 及 `word <= 96` 码点：
  - **音标填槽**：按 `sounds` 原顺序扫描非空 `ipa`（调用 `StripControls` 移除控制字符，不做其他归一化或 `/` 增删）；`tags` 含 `received-pronunciation`/`uk` 仅填 `ipa_uk`，否则含 `general-american`/`us` 仅填 `ipa_us`，无上述标签则同时填入仍为空的 `ipa_uk`/`ipa_us`（先到先得，不覆盖已有值）。
  - **双语词义**：`translations` 中取 `code` 为 `zh`/`cmn` 的 `word` 归一化去重后取前 `5` 条以 `；` 连接；`senses` 中每条取 `glosses` 内首个归一化非空且未收录的释义，最多取 `3` 条以 `; ` 连接；中英皆空则跳过，否则产出单条 `(CanonicalizePOS(pos||'n'), zh, en, "kaikki")` 词义（其余分级/星级/标签/变形字段均为空或 `0`）。
- **4.5 ManyThings `.zip` / TSV**：后缀恰好为 `.zip` 时在归档内（最多 `10,000` 项，支持 stored/deflate/bzip2）按序选取首个以小写 `.txt` 结尾且小写名不含 `about` 的成员（同名成员重复时取最后一项，解压上限 `128 MiB`，超限报错），否则按普通 TSV 读取。`max_upstream_examples` 在过滤前按原始物理行截断；按 `\t` 取前两列经 `NormalizeText` 处理、可选第三列署名经 `NormalizeSingleLine` 处理，`ScoreExampleSentence == 0` 或同次运行英文句子的 20 字节 SHA-1 摘要已出现则跳过。设 `sha1_hex = SHA1Hex(en)`，产出 `source_key = "manythings:" + sha1_hex[:24]`、`ref_id = sha1_hex[:12]`、`source = "manythings"`、`license = "CC-BY-2.0-FR"`、`attribution`（缺省 `"Tatoeba / ManyThings.org Bilingual Corpus · CC BY 2.0 FR"`，按 `255` 码点截断）。

### 4.6 名言、谚语与成语

只选用上游已有的人工译文或释义，不做机器翻译。下表按合并优先级排列，示例为一组上游文件的解析结果（合并去重前），滚动源的数量会随版本变化。

| 来源（`source`） | 类型（`category`） | 记录许可（`license`） | 示例条数 | 筛选规则 |
| :--- | :--- | :--- | ---: | :--- |
| 内置种子（`wikiquote`、`public_domain`、`curated`） | `quote`、`proverb` | `CC-BY-SA-4.0` 或 `CC0-1.0` | 12 | 沿用种子中的双语文本与逐条署名。 |
| [《论语》](../internal/etl/source/analects.go)（`classics`） | `quote` | `MIT` | 215 | 按[对齐表](../internal/etl/source/analects_align.json)配对 chinese-poetry 中文原文（MIT）与 James Legge 英译（公有领域，Standard Ebooks 版本贡献为 CC0）。只取中英说话人一致的单人语录，去掉引语前缀与外层引号。 |
| [Tatoeba](../internal/etl/source/tatoeba.go)（`tatoeba_proverb`） | `proverb` | `CC-BY-2.0-FR` | 184 | 用 5 份分语言导出文件关联带谚语或俗语标签的英文句子及中文译文。排除影响句对的维护标签和仅讨论谚语的句子，优先选无需繁转简的译文。选定后规范汉字后的半角标点（包括引号前的句点和连用的「?!」），将两个以上连续的「─」改为「——」，保留小数点和英文缩写。 |
| [CC-CEDICT](../internal/etl/source/cedict.go)（`cc_cedict`） | `idiom`、`proverb` | `CC-BY-SA-4.0` | 5,994 | 带 `proverb` 或 `saying` 标签的词条归入谚语。仅标为 `idiom` 时，简体词头超过 4 个汉字（不计标点）也归入谚语，如「一山不容二虎」；其余归入成语。无上述标签但含全角逗号且长度至少 7 个码点的词头也算谚语。英文优先用引申义，跳过交叉引用和用法说明。 |
| [Wiktionary](../internal/etl/source/wiktionary.go)（`wiktionary`） | `proverb` | `CC-BY-SA-4.0` | 573 | 限 `lang_code=zh`、`pos=proverb` 且词条或义项属于 `Mandarin proverbs`。优先取规范简体形式，英文排除异体引用、冒犯性义项、用法说明和含括号省略补文的片段。括号和引号之外以 ` / ` 分隔的译法只取第一种。拼接两段译文时，若第二段以大写字母接小写字母或以单独的 `A`、`I` 开头，则另起一句；若第一段已以句末标点结束而第二段小写开头，只取第一段；否则用分号连接。 |

- **繁转简**：Tatoeba 译文和缺少可用简体形式的 Wiktionary 词头，只有检测到繁体标记才逐字转换。映射表来自 CC-CEDICT 等长繁简词头对；最常见对应字占比低于 95% 的字视为歧义字，转换时遇到就跳过该候选。
- **粗俗用语过滤**：[中英文词表](../internal/etl/source/quote.go)用于 Tatoeba、CC-CEDICT 和 Wiktionary，涵盖脏话、排泄物及性相关粗俗用语。中文命中即跳过整条；英文按完整单词或短语匹配，命中时 Tatoeba 跳过整对句子，两个词典仅剔除相应译文片段。单独的 `sex` 和 `lustrous` 不命中。
- **合并顺序与屏蔽名单**：[`quotemerge`](../internal/etl/quotemerge/merge.go) 按 **种子 →《论语》→ Tatoeba → CC-CEDICT → Wiktionary** 的顺序保留首条及其署名。去重前，所有来源先按 `QuoteZHKey` 匹配内置中文屏蔽名单，命中的记录计入 `blocked`。
- **中文去重**：所有记录都按 `QuoteZHKey` 去重。归一化英文相同且汉字集合 Jaccard 相似度 ≥ 0.5 的视为异体写法（如「温故知新」与「温故而知新」）。若双方都不是成语，且各有至少 4 个不同汉字，则相似度 ≥ 0.8 时即使英译不同也只保留首条（如「三人行，则必有我师」与「三人行，必有我师」）。
- **英文去重**：种子和 Tatoeba 跳过英文比较键 `ENKey` 为空的记录，另按英文入库键 `QuoteENKey`、`ENKey` 及近似度去重。近似匹配要求双方各有至少 3 个不同实词、实词集合 Jaccard 相似度 ≥ 0.8，且否定词个数奇偶相同。否定词只用于判断肯定或否定，不计入实词集合。
- **入库自然键**：《论语》、CC-CEDICT 和 Wiktionary 以归一化中文为键，允许不同成语共用同一英译。种子和 Tatoeba 沿用英文键，更新同键记录时保留原行及 ID（见第 6.3 节）。

本例合并后共 **6,361 条**：名言（`quote`）222 条、谚语（`proverb`）1,278 条、成语（`idiom`）4,861 条。每日刊期抽取名言或谚语，仅当全库都是成语时才回退到全库；随机接口可用 `/api/v1/quotes/random?category=idiom` 单独抽取成语。

## 5. 归一化与评分规则

为保证跨语言迁移后自然键、词义切分与词例对齐确定性一致，`internal/etl/pystr` 与 `normalize`（当前 `RulesRevision = "3"`）遵循以下四项 Unicode 基线：
- **空白与分行**：去空白/切词识别完整 Unicode 空白及 ASCII 分隔符 `U+001C–U+001F`、`U+0085`、`U+2028`、`U+2029`；分行识别 `\r`、`\n`、`\r\n`、`\v`、`\f`、`U+001C–U+001E`、`U+0085`、`U+2028`、`U+2029`（**不含 `U+001F`**）。
- **大小写与字符类**：`Lower`/`Upper` 执行完整 Unicode 映射（如 `İ → i\u0307`、希腊词尾 `ς`），而显式正则字符类 `[A-Za-z0-9]` 严格限定于 ASCII。
- **码点计数与截断**：所有长度限制（`96`、`128`、`255`、`word_len`、`char_len`）均按 Unicode 码点（rune）计数，而非 UTF-8 字节数。
- **NFKC 范围**：`NormalizeText` 与 `QuoteZHKey` 均执行基于 Unicode 17.0 的 NFKC 归一化，且禁用 `x/text` 在长组合字符序列中自动插入 `U+034F` 的流安全截断行为。

### 5.1 词性（POS）位掩码与别名归一

9 个规范词性及位掩码：`n=1`, `v=2`, `adj=4`, `adv=8`, `prep=16`, `pron=32`, `conj=64`, `interj=128`, `phrase=256`。

| 规范 POS | 接受的原始标签别名 |
| :--- | :--- |
| `n` | `n`, `noun`, `abbr`, `pl`, `num`, `art`, `pref`, `suf`, `suff`, `comb`, `un`, `na` |
| `v` | `v`, `vt`, `vi`, `verb`, `aux`, `vbl`, `pp`, `imp`, `p`, `pret` |
| `adj` / `adv` | `adj`: `a`, `adj`, `adjective`, `s`, `superl` · `adv`: `r`, `adv`, `adverb`, `ad` |
| `prep` / `pron` / `conj` | `prep`: `prep`, `preposition` · `pron`: `pron`, `pronoun` · `conj`: `conj`, `conjunction` |
| `interj` / `phrase` | `interj`: `int`, `interj`, `interjection`, `exclam`, `intj` · `phrase`: `phrase`, `idiom`, `proverb`, `phr`, `st`, `pr` |

`CanonicalizePOS` 先去首尾空白、转小写并剥除尾 `.`：若含 `&` 或 `/`（如 `vt. & vi.`），截取首个分隔符或空白前的第一段去尾 `.` 查表，未命中回退 `n`；否则直接查表，未命中但含空格回退 `phrase`，其余回退 `n`。

### 5.2 词头、文本、标签、词形与键摘要

- **`StripWord`**：仅保留 ASCII 字母与数字并转小写，上限 `128` 字符（如 `Co-operate! → cooperate`）。
- **`NormalizeText`**：按序执行 ① NFKC → ② 字面量 `\n` 替换为换行、删除字面量 `\r` → ③ 剥除跨行 `<[^>]+>` HTML 标签（`<>` 不匹配）→ ④ 移除控制字符并保留段落分隔 → ⑤ 按行折叠行内连续空白为单个 ASCII 空格 → ⑥ 丢弃空行并以 `\n` 拼接。
- **控制字符清理**：词头、标签、词形、Kaikki `ipa` 及内置种子的所有单行元数据（含种子音标与署名）调用 `StripControls`，直接移除全部 C0（含 `\t`/`\n`/`\r`）、DEL 与 C1（种子可选列清空后转为 `NULL`）。内置种子的多行释义、例句与名言调用 `StripMultilineControls`（保留 `\n` 与 `\t`，其余 C0/C1 分行控制符转 `\n`、`U+001F` 转空格并移除其余控制符）；上游多行释义与例句经 `NormalizeText` 将 `\t` 与连续空白折叠为空格，ECDICT `phonetic` 与 ManyThings `attribution` 再经 `NormalizeSingleLine` 将 `\n` 转为空格。该清理仅作用于当次读取的输入字段，未重写或因刊期保护保留的历史记录维持原样。
- **`NormalizeTags`**：将 `tag_raw` 去空白转小写后按空白、`,`、`|` 切分去重，并入小写 `ngsl_tier`（若有），按码点升序排序后以 `,` 拼接并截断至 `128` 码点（空集返回 `NULL`）。
- **`ParseECDICTExchange`**：按 `/` 切段，取首个 `:` 分割键值并去空白；忽略空键/空值，重复键原地更新值并保留首次插入顺序。
- **`QuoteZHKey`**：先执行 NFKC，再移除所有空白、Unicode 标点（`P*`）、符号（`S*`）与不可见格式字符（`Cf`，如零宽空格、BOM），并把拉丁字母转为小写（与 `SHA1Hex` 一致），保留汉字、字母和数字等。仅用于生成中文键，不改写展示文本（如 `「数不胜数！」` 与 `数不胜数` 的键相同，`AA制` 与 `aa制` 的键相同）。
- **`SHA1Hex`**：计算 `SHA-1(UTF-8(Lower(Strip(text))))`，输出 40 位小写十六进制。名言的 `quote_hash` 默认为 `SHA1Hex(en)`，指定 `KeyZH` 时为 `SHA1Hex("zh\x00" + QuoteZHKey(zh))`，用 `zh` 和一个 NUL 字节作为前缀区分两类键。`SHA1Digest` 返回同一摘要的 20 字节原始表示，用于 ManyThings 例句去重。

### 5.3 双语词义拆分（`SplitBilingualSenses`）

对中英文文本分别执行 `NormalizeText` 后，**先遍历中文行、再遍历英文行**注册 POS 桶（决定最终词义输出顺序）：
1. 以 `[` 开头且后续含 `]` 的注释行直接跳过。
2. 行首匹配 `1–10` 个 ASCII 字母（允许 `&`/`/` 串联复合标签）加 `.` 且点后非空（贪婪复合匹配如 `imp. & p. p. of Abase` 消费 `imp. & p.` 得 `('v', NULL, 'p. of Abase')`；若末段点后无释义则自动回退至前一有效 `.`，如 `vt. & vi.` 得 `('v', NULL, '& vi.')`）：首个标签命中别名表时归入对应规范 POS，否则整行归入 `n`；不匹配标签格式时，含空格且 `< 25` 码点归入 `phrase`，否则归入 `n`。
3. 同一语言在同一 POS 桶内按首次出现顺序精确去重；中文以 `；` 拼接，英文以 `; ` 拼接，缺失侧为 `NULL`。
4. 若所有行均被跳过（例如仅有一行 `[网络] 旅途`）但归一化原文非空，则回退产出单条 `('n', zh_norm, en_norm, source)`。

### 5.4 CEFR 推断、分词还原与例句评分

**CEFR 推断（`InferCEFRLevel`）**：无显式 `A1`–`C2` 时，取 `bnc` 与 `frq` 中正数的最小值 `best_rank`（均 `<= 0` 则为 `0`），按以下优先级命中首档即返回（均未命中返回 `NULL`）：

| 优先档位 | 触发条件（任一满足即命中该档） | 产出等级 |
| :---: | :--- | :--- |
| `1` | 含 `zk` 标签，或 `1 <= best_rank <= 1000`，或 `collins == 5` | `1 <= best_rank <= 500` 为 `A1`，否则 `A2` |
| `2` | 含 `gk` / `cet4` 标签，或 `1000 < best_rank <= 3500`，或 `collins == 4` | `B1` |
| `3` | 含 `cet6` / `ky` / `kaoyan` 标签，或 `3500 < best_rank <= 8000`，或 `collins == 3` | `B2` |
| `4` | 含 `ielts` / `toefl` 标签，或 `8000 < best_rank <= 16000`，或 `collins == 2` | `C1` |
| `5` | 含 `gre` 标签，或 `16000 < best_rank <= 35000`，或 `collins == 1` | `C2` |

**分词与词形还原（`TokenizeAndLemmatize`）**：按 `[A-Za-z][A-Za-z'-]*[A-Za-z]|[A-Za-z]` 提取英文词元，长度 `< 2` 忽略；转小写后先将表层词加入集合，再按互斥顺序执行首条匹配：① 命中 `lemma_lookup` 加入词元 → ② 命中已知词头集合则停止猜测 → ③ `len > 4` 且 `-ies` 补 `-y` → ④ `len > 4` 且 `-es` 补去 `es` 与去 `s` → ⑤ `len > 3` 且单 `-s`（非 `-ss`）补去 `s` → ⑥ `len > 5` 且 `-ing` 补词干与词干加 `e` → ⑦ `len > 4` 且 `-ed` 补去 `ed` 与去 `d`。

**例句评分（`ScoreExampleSentence`）**：按同一英文词元正则统计 `word_count`（包含 `I`、`a` 等单字母词）；若 `< 4`、`> 32` 或中文去空白为空，返回 `score = 0`（丢弃）。否则 `7..18` 词得 `90` 分、`5..6` 或 `19..24` 词得 `75` 分、`4` 或 `25..32` 词得 `55` 分；若原英文串首码点为 Unicode 大写且末字节为 `.`/`!`/`?`，额外 `+8` 分（满分 `98`）。

## 6. 数据库发布协议

### 6.1 单会话连接、互斥锁与分块插值

`publish.Open` 与 `Connect` 在每个数据库会话阶段建立一条专用 `*sql.Conn` 贯穿该阶段（`--pending-only` 在下载前预检与下载后发布各建立一次会话；TCP 拨号超时 `10s`，握手/TLS/认证与 `SET SESSION lock_wait_timeout = 30` 共限 `30s`，启用 `utf8mb4`、`autocommit=0` 与客户端参数插值 `InterpolateParams=true`）。写操作在该会话上执行 `SELECT GET_LOCK(CONCAT('ode_etl:', DATABASE()), ?)` 串行化并发运行（超时返回退出码 `75`），退出时用独立 `30s` 超时执行 `RELEASE_LOCK`。另在 `full` 写入例句非空时，换表瞬间临时申请刊期短时锁 `ode_day:` + `SHA1(DATABASE())`（固定等待上限 `5s`，超时返回退出码 `1`，哈希用于满足 MySQL 64 字符锁名限制）。批量写入按 `min(max_allowed_packet - 5, 1,024,000)` 字节动态分块（兼容 `NO_BACKSLASH_ESCAPES`）。

### 6.2 增量迁移探测（`001`–`006`）

获取锁后，`publish.Migrate` 依次在当前库探测以下 6 项历史结构特征（空库缺表不触发迁移；`init_schema=true` 时执行完待定迁移后再应用幂等 `schema.sql`；`init_schema=false` 且检出待迁移项时直接报错并提示发行包 `sql/migrations/` 或镜像 `/usr/local/share/open-daily-english/sql/migrations/` 路径）：

| 编号 | 迁移文件 | 触发条件（当前库 `information_schema` 探针） | 执行变更 |
| :---: | :--- | :--- | :--- |
| `001` | `001_case_sensitive_headwords.sql` | `words.word` 存在且排序规则非 `utf8mb4_bin` | 将 `words.word` 改为 `VARCHAR(128) COLLATE utf8mb4_bin NOT NULL`。 |
| `002` | `002_drop_random_buckets.sql` | 存在 `word_random_buckets`（或 `_staging` / `_old`） | `DROP TABLE IF EXISTS` 清理已废弃的三张随机桶表。 |
| `003` | `003_drop_unused_word_columns.sql` | 存在 `words.rand_key` 列 | 删除 `idx_cefr_rand` 索引及 `rand_key`, `bnc_rank`, `frq_rank` 列。 |
| `004` | `004_add_cefr_source.sql` | `words` 表存在但无 `cefr_source` 列 | 先升级存在的 `words_old`，再为 `words` 添加 `cefr_source ENUM(...)`。 |
| `005` | `005_drop_sense_synset_id.sql` | 存在 `word_senses.synset_id` 列 | 先从存在的 `word_senses_old`、再从 `word_senses` 删除 `synset_id`。 |
| `006` | `006_add_etl_fingerprint.sql` | `dataset_meta` 表存在但无 `etl_fingerprint` 列 | 在 `etl_source_ts` 后新增 `etl_fingerprint CHAR(64) NULL`。 |

### 6.3 暂存表构建与三类实体 Upsert

1. **前次恢复与复制暂存（`RecoverSwap` → `createStaging`）**：先恢复残留 `_old` 表（见第 7.1 节）；随后单条 `DROP TABLE IF EXISTS` 清理全部 10 张 `_staging`/`_old` 表，按序对五张表执行 `CREATE TABLE <staging> LIKE <live>` 并 `INSERT INTO <staging> SELECT * FROM <live>`（**`full` 模式下 `word_senses_staging` 保持空表不复制**）。每张表复制后立即在不可取消上下文中 `COMMIT`（防止取消时大事务回滚卡死会话），并通过 `SHOW CREATE TABLE` 匹配 `\bAUTO_INCREMENT=([0-9]+)` 同步自增高水位，避免复用已删 ID。
2. **词条与释义（`upsertWords`，每 `1,000` 条一事务）**：`word_len = min(码点数, 255)`；`cefr` 为 `NULL` 时强制清空 `cefr_source`；非空 `exchange` 按首次插入键序序列化为 `: ` / `, ` 分隔且直出非 ASCII 字符的 JSON（空则写 `NULL`）。`words` 冲突时 `ipa_uk`/`ipa_us`/`cefr`/`ngsl_tier`/`tag_csv`/`exchange_json` 以非 `NULL` 新值优先（`COALESCE(VALUES(col), col)`），`cefr_source` 在新 `cefr` 非 `NULL` 时同步更新，`collins` 与 `oxford_3000` 取 `GREATEST`，`pos_mask` 按位或；反查本批 `word_id` 后写入 `word_senses_staging`，`(word_id, pos, sort_order)` 冲突时非 `NULL` 释义覆盖且 `source` 恒更新为新值。
3. **例句与词例对齐（`upsertExamples`，每 `1,000` 条一事务）**：首条合格例句触发扫描 `words_staging` 构建内存对齐表（`full` 仅索引本次写入或已有刊期引用的词条）——精确全小写词头优先绑定 ID，无全小写词头时仅唯一大小写变体可绑定 ID（2 个及以上变体置空防误配）；`exchange_json`（非法 JSON 忽略，但数组/`null` 等合法非对象 JSON 直接报错中止）中键属于 `{'p','d','i','3','r','t','s'}` 的字符串词形覆盖上游 `lemma_lookup`（同词形多词头声称时大 ID 胜出）。`examples` 按 `source_key` 冲突时全量覆盖非键列（缺失的 `source_ref_id`/`audio_url` 清为 `NULL`），随后先删除本批 `example_id` 的全部旧 `word_example_map_staging` 行，再批量写入新 `(word_id, example_id, rank_score)`。
4. **名言（`upsertQuotes`，单事务一次提交）**：去首尾空白后中英任一为空则跳过，`author` 缺省 `Anonymous`，`category` 缺省 `quote`，`char_len = min(英文码点数, 65535)`。
   - 默认沿用英文键 `quote_hash = SHA1Hex(en)`。中文原文为准的名言指定 `KeyZH = true`，改用 `quote_hash = SHA1Hex("zh\x00" + QuoteZHKey(zh))`；若 `QuoteZHKey(zh)` 为空则跳过。同一英译可对应多条不同的中文成语。
   - `quote_hash` 冲突时保留原 `id`，更新 `en_quote`, `zh_quote`, `author`, `category`, `char_len`, `source`, `attribution`, `license`。

### 6.4 `full` 模式缩减保护与裁剪

仅在 `mode == "full"` 时按以下严格顺序执行：
1. **50% 缩减阈值保护（`guardShrink`，未传 `--allow-shrink` 时先执行）**：若本轮写入的词条或名言为 `0`，或 live 表原有例句而本轮未写入例句，直接短路交由下一步报空输入错误（live 表与本轮都没有例句时照常检查词条和名言）；否则分别计算 `words_staging`、`examples_staging` 与 `daily_quotes_staging` 的预定删除数 `deleted = staging总数 - 本轮写入数`（词条和名言扣减未写入但受 `daily_editions` 引用、因而保留的行数）。若原 live 表非空且 `deleted > copied / 2`（整数除法），拒绝发布并报错：`full import would prune <deleted> of <copied> live <words|examples|quotes> (over 50%); use --allow-shrink to proceed`。
2. **分页裁剪与非空底线（`pruneFull`）**：
   - 本轮写入词条或名言数为 `0` 时立即报 `a full import must write at least one word and one quote`。
   - 按 `id > after ORDER BY id LIMIT 10000` 分页删除未写入行：`words` 与 `daily_quotes` 自动豁免被 `daily_editions` 引用的 ID；`examples` 无刊期豁免，但若存在待删行且本轮未写入任何例句，报 `a full import cannot remove every example`。
   - **回填保护词释义（`preserveEditionSenses`）**：将保留在暂存表但本轮未写入的刊期保护词的旧 `word_senses`（保留原 `id`）从 live 表拷入 `word_senses_staging`；若原 live 表有释义而此时 `word_senses_staging` 为空，报 `a full import cannot empty word_senses_staging`。
   - **孤立关联清理（`pruneOrphanLinks`）**：按复合主键 `(word_id, example_id)` 每页 `10,000` 行删除缺失词头或例句的关联；若原 live 表非空或清理删除过关联，且最终暂存关联表为空，报 `a full import cannot empty word_example_map_staging`。

### 6.5 每日候选重算与原子换表

`full` 模式在写入例句非空时会在换表前获取 `ode_day:` 短时锁（`5s` 等待上限）并复查刊期引用。若例句对齐后有新增刊期保护了未参与对齐的词条，导入会在换表前中止，保留线上数据。请重试导入，让该词条参与例句对齐。

该短时锁不影响已有刊期的读取。**滚动升级时，先更新所有会新增刊期的 API 实例，再执行全量导入。** 旧版 API 和直接写表的脚本不会自动遵守此锁。

1. **每日候选重算（`recomputeEligibility`）**：每次查询 `id > after` 的首个存在主键 `first`（自动跳过大段 ID 空洞），按 `[first, first + 19999]` ID 跨度分段提交更新。当且仅当词条同时满足以下三项时 `is_daily_eligible = 1`：
   - **权威来源/词表**：`cefr_source IN ('cefrj','octanove','curated')`、`oxford_3000 = 1`、`collins >= 1` 或 `tag_csv` 命中 `(zk|gk|cet4|cet6|ky|kaoyan|ielts|toefl|gre)`；
   - **双语释义完整**：至少存在一条 `zh_def` 与 `en_def` 均非 `NULL` 的词义；
   - **例句或高置信分级**：存在至少一条关联例句，或 `collins >= 3`，或 `cefr IN ('B1','B2','C1') AND cefr_source <> 'inferred'`。
2. **原子换表与元数据提交（`atomicPublish`）**：单条 `RENAME TABLE` 将五张 `<table>` 移至 `<table>_old` 并将 `<table>_staging` 升为 `<table>`；**`RENAME TABLE` 会隐式提交，与后续 `dataset_meta` 更新不属于同一原子事务。** 随后在独立的不可取消事务内执行 `restoreEditions`（按 `information_schema.COLUMNS` 共有列从 `_old` 补回换表窗口期新建刊期可能引用的缺失释义、词条与名言）、统计 live 三表行数并 upsert `dataset_meta`（首次 `version = 1`，后续 `version = version + 1`）；最后在独立 `30s` 上下文内 `DROP TABLE` 删除五张 `_old` 表（若删除失败，会返回错误但新版本已提交，`_old` 留待下次写锁恢复清理）。

## 7. 崩溃恢复与数据库校验

### 7.1 失败回滚与三阶段崩溃边界

发布中途报错或取消且尚未提交新版本时，会在持锁连接上用独立 `30s` 上下文**尝试**执行 `ROLLBACK` 并 `DROP TABLE IF EXISTS` 清理五张 `_staging` 表，**不删除 `_old` 表**（不保证清理一定成功，失败时错误会一并返回；孤立 `_staging` 仅在后续实际导入走到 `createStaging` 且 `RecoverSwap` 完成后才会清理）。

- **换表前中断**：线上 live 表保持不变；下次实际导入走到 `createStaging` 时会自动清理残留 `_staging` 重建（`--migrate-only` 中的 `RecoverSwap` 只处理 `_old`，不清理 `_staging`）。
- **`RENAME` 后、刊期引用修复/元数据提交前崩溃**：新表已上线且 `_old` 保留。下次 `--bootstrap`、`--migrate-only`、`--pending-only` 或导入获取写锁后，`RecoverSwap` 仅在对应旧表存在时（`words_old` 与 `word_senses_old` 须同时存在；`daily_quotes_old` 单独判定）补齐缺失刊期引用，再执行 `verifyEditions`。若仍有刊期缺少词条或名言，则回滚恢复事务、保留旧表和版本，须先修复缺失数据。引用完整时才重算行数、递增 `version`、置空 `etl_fingerprint`，并在提交后于独立 `30s` 上下文删除 `_old`（若 `DROP TABLE` 失败，元数据已递增且 `_old` 保留）。已有版本保留 `etl_source_ts`；缺少元数据或原版本为 `0` 时记为 `recovery:unconfirmed`，后续启用非 `seed` 引导的 API 启动才会据此触发后台补做上游导入（手动 `--migrate-only` 本身不会启动后台任务）。
- **元数据已提交、`_old` 删除前崩溃**：新版本已生效；下次写锁操作执行同一恢复清理流程（再递增一次版本并置空指纹，使后续导入重新计算指纹）；`--verify-only` 不加锁、不迁移、不恢复。

### 7.2 发布后只读校验（`publish.Verify`）

`--verify-only` 不加 ETL 锁、不执行迁移、不恢复残留表（可能看到并发导入正在使用的临时表；排查残留前先确认无并发运行）。按顺序执行 6 项只读检查，遇首个失败即返回错误：
1. `dataset_meta(id=1)` 存在且 `version >= 1`（否则报 `dataset_meta row missing or version < 1`）；
2. `examples` 与 `daily_quotes` 无任何 `attribution` 或 `license` 为 `NULL`/空串（否则报 `<table> contains rows missing attribution/license`）；
3. `words` 与 `daily_quotes` 行数均 `> 0`（`examples` 允许为 `0`；否则报 `<table> is empty`）；
4. 至少存在 1 条 `words.is_daily_eligible = 1`（否则报 `no daily-eligible word`）；
5. `daily_editions` 所有记录关联的 `words` 与 `daily_quotes` 均存在（否则报 `daily_editions has a missing word or quote on <date>`）；
6. 当前库无任何残留的 `_staging`、`_old` 或旧版 `word_random_buckets_*` 临时表（否则报 `leftover corpus swap table: <name>`）。

## 8. 启动引导、指纹与恢复

### 8.1 `--bootstrap` 与 `api-server` 子进程监督

1. **`ode-etl --bootstrap` 契约**：获取 ETL 锁、执行迁移/建表与 `RecoverSwap` 后，**仅凭 `dataset_meta.version == 0` 判断是否首次灌库**——为 `0` 时强制写入内置种子（`etl_source_ts = "bootstrap:seed"`）并返回 `"bootstrap": "seeded"`；已 `>= 1` 时直接返回 `"initialized"`。当且仅当目标 `--mode` 非 `seed` 且库内标记为 `"bootstrap:seed"` 或 `"recovery:unconfirmed"` 时，返回 `"upstream_pending": true`。
2. **`api-server` 监督与锁超时保护（`internal/bootstrap`）**：
   - **同步引导**：当 `bootstrap.enabled: true`、`etl_config` 为普通文件且 `etl_command` 可执行时，API 启动阶段同步运行 `ode-etl --bootstrap --mode <bootstrap.mode>`（覆盖 `etl.yaml` 的 `etl.mode`，并将 `--lock-timeout` **封顶为 `min(lock_timeout, 30s)`** 向上取整为秒）。
   - **引导失败处理**：若退出码为 `75`，仅当库内已有就绪词库（`version >= 1` 且词条、名言均非空）时放行启动；其他引导失败在记录错误日志后仍尝试加载既有库表（加载成功则启动但不拉起后台同步，加载失败则中止启动）。手动执行 `make etl-seed` 写入 `mode:seed` 后，`--bootstrap` 会返回 `initialized` 与 `"upstream_pending": false`，不会自动补拉上游。
   - **后台补做与重试**：若返回 `upstream_pending: true`，或非 `seed` 模式因退出码 `75` 从就绪词库启动，API 在后台以完整 `lock_timeout`（向上取整为秒）运行 `ode-etl --pending-only --mode <bootstrap.mode>`（镜像中 `/usr/local/bin/ode-etl` 通过 `build/package/ode-etl` 以 `nice -n 10` 包装）。子进程先加写锁迁移、恢复并检查 `etl_source_ts`，仍待同步时释放锁拉取语料，发布前再次加锁复查；遇锁竞争或失败按 `1m → 5m → 15m → 1h` 间隔退避重试，**仅在后台进程成功退出时**立即调用一次 `CheckAndReloadOnce`。
   - **停机与手动重试**：停机时向子进程发 `SIGINT`（子进程 `WaitDelay` `15s`，主进程最多等待 `16s`）。日志中的手动重试提示命令（`docker compose exec api-server ode-etl --mode <mode>`）假定工作目录为 `deployments/`，仓库根目录执行请加 `-f deployments/docker-compose.yml`。

3. **发布后校验失败**：上游快照提交后不会因校验失败回滚。启用 `verify_after_import` 时，`--pending-only` 无论在下载前还是发布前发现上游快照已经提交，都会在锁内重新校验当前快照，不重复发布。校验仍失败则退出 `1`，后台继续退避重试，**不会主动通知 API 热加载**（但 API 定期轮询仍可能发现并尝试加载已提交版本）；修复数据后，下次重试只需校验通过，无需重新下载或递增版本。

### 8.2 管线指纹、跳过条件与升级重发

- **管线版本（`pipelineRevision`）**：按大端长度前缀帧对所有内嵌 SQL（按相对 POSIX 路径排序）、`seed_corpus.json`、`analects_align.json`、`normalize.RulesRevision`、`quotemerge.Revision`、`source.QuoteRulesRevision` 以及构建 `Version` 与 `GitCommit` 计算 SHA-256。修改归一化规则、合并规则或名言解析器的筛选与选取规则时须递增相应版本号（自行构建且 `Version`/`GitCommit` 未变时，未纳入哈希的 Go 逻辑改动不会改变 `pipelineRevision`）。
- **输入指纹（`etl_fingerprint`）**：对按字典序排列键的紧凑 ASCII JSON `{kaikki, max_upstream_examples, max_upstream_words, mode, pipeline_revision, source_tag, upstream_sha256}` 计算 SHA-256（其中 `upstream_sha256` 记录各清单文件的实际摘要；`kaikki` 仅在 `full` 且配置路径时记录解析符号链接后的 `{mtime_ns, path, size}`，不哈希文件内容）。
- **跳过与升级行为**：在完成上游下载、词条与例句探读、名言合并、加锁、迁移与 `RecoverSwap` 后，若未传 `--force`、`dataset_meta.version >= 1`、`etl_fingerprint` 精确匹配且库内无任何五张语料表的 `_staging` / `_old` 残留，则跳过暂存与换表（返回 `"skipped": true`）。管线版本变化会使下次手动导入重新发布，但不会在服务重启时自动触发导入。升级所有 API 实例后按目标选择：保留旧行并导入新名言库/更新种子分类执行 `ETL_MODE=incremental make compose-etl`；离线或仅用种子语料的部署执行 `ETL_MODE=seed make compose-etl` 修正 12 条内置记录；需要删除旧规则不再产出的旧词条/例句/名言或按留存词条与历史刊期保护词重建 `word_example_map` 对齐时执行 `ETL_MODE=full make compose-etl`（自行构建且版本与提交未变时可按需加 `--force`）。发布完成后，API 在下一个 `lexicon.reload_poll_interval` 周期（默认 `60s`）发现版本变化时会**尝试**加载新快照（加载失败则记录告警并保留旧快照）。

### 8.3 并发与运行资源基线

- **锁隔离边界**：数据库会话级 `GET_LOCK`（`ode_etl:<db>`）串行化同一目标库上的所有 ETL 写操作与迁移，但不阻塞 `api-server` 的读请求、`daily_editions` 追加写入（`full` 仅在写入例句非空时于换表瞬间获取 `ode_day:` 短时锁）或无锁的 `--verify-only`；**该锁也不覆盖上游下载阶段**，因此不仅跨库共享目录，同库的并发运行（如 `--pending-only` 释放锁下载时与手动导入并行）也可能争用同一 `data_dir` 缓存。
- **既有实测基线与内存/空间特点**：此前在 MariaDB 12.3 上导入真实上游语料（约 `77.1` 万词条、`84.6` 万词义、`2.8` 万双语例句、`19.6` 万词例关联）的参考记录显示，Go `incremental` 与 `full` 全程均约 **`1 分 40 秒–2 分钟`**，进程峰值 RSS 约 **`170 MB`**。`ode-etl` 对词条和例句采用流式解析与按需分配的 `65,536` ID 分页位图，但合并后的名言列表与例句对齐表会在内存中常驻。数据库侧需为线上表、`_staging` / `_old` 暂存表与事务日志预留至少 **`1.0–1.5 GB`** 可用磁盘空间；`etl.data_dir` 另需容纳缓存文件及 `.part` 临时文件（单文件下载上限 `2 GiB`）。
