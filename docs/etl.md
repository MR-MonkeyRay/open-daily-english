# Open Daily English ETL 行为参考

Go 命令 [`ode-etl`](../cmd/ode-etl/) 按来源顺序读取并归一化语料，在 MySQL / MariaDB 的暂存表中构建完整快照，再一次换名发布五张语料表并更新版本信标。安装与运行命令见项目的[快速开始](../README.md#快速开始docker-compose)。

- [1. 输入、模式与输出表](#1-输入模式与输出表)
- [2. CLI 与配置](#2-cli-与配置)
- [3. 内置种子语料](#3-内置种子语料)
- [4. 上游清单与下载缓存](#4-上游清单与下载缓存)
- [5. 上游解析器](#5-上游解析器)
- [6. 归一化与 Python 兼容语义](#6-归一化与-python-兼容语义)
- [7. 发布协议与数据库校验](#7-发布协议与数据库校验)
- [8. 启动引导、指纹与恢复](#8-启动引导指纹与恢复)
- [9. 与旧版 Python ETL 的差异](#9-与旧版-python-etl-的差异)

## 1. 输入、模式与输出表

### 1.1 输入链与覆盖顺序

输入为 `etl.yaml`、内置种子、上游下载缓存（非 `seed`）、可选的本地 Kaikki 文件（仅 `full`），以及已有的数据库内容和刊期。目标库须预先创建，发布需要对该库及其暂存/旧表具备 [`scripts/grants.example.sql:23–28`](../scripts/grants.example.sql#L23-L28) 所列的写入和 DDL 权限。输出是发布后的语料、版本元数据与 CLI 结果 JSON。依据：[`runWith`](../cmd/ode-etl/run.go)、[`pipeline.importCorpus`](../internal/etl/pipeline/pipeline.go)。

| 模式 | 词条及释义（写入顺序） | 例句（写入顺序） | 删除行为 |
| :--- | :--- | :--- | :--- |
| `seed` | `words`；外部 lemma 映射为空 | `examples` | 不按本次输入裁剪语料；照常替换本次刷新例句的关联。 |
| `incremental` | ECDICT → `words` | ManyThings → `examples` | 同 `seed`；仍复制并替换整套语料表，不是只写差量。 |
| `full` | ECDICT → Kaikki（配置路径时） → `words` | ManyThings → `examples` | 裁剪未写入的词条、例句、名言及孤立关联，重建释义并保护刊期引用；见第 7 节。 |

三种模式的名言均只取 `quotes`，在词条和例句之后写入。非 `seed` 模式按清单顺序取完全部五个远端文件；连库前构造 CEFR-J + Octanove 和 lemma 映射，并逐个探读 ECDICT、ManyThings 及配置的 Kaikki，确认每个来源至少产出一条有效记录。种子不参与此检查。实际发布时重新打开各来源，以惰性迭代器按顺序消费。词条、释义等不按来源整体去重：实际优先级由逐列 SQL 决定，例如后写的非 NULL IPA 优先，星级取最大值、词性位掩码取并集。所有真正发布都会重新计算整个暂存词表的每日候选资格。依据：[`pipeline.importCorpus`](../internal/etl/pipeline/pipeline.go)、[`publish.Publish`](../internal/etl/publish/publish.go)。

### 1.2 数据表与列

以下是当前 [`schema.sql`](../internal/etl/publish/sql/schema.sql#L8-L110) 的完整列清单。前五张表按表列出的顺序构建暂存表并参与换表。表使用 InnoDB、`utf8mb4_unicode_ci`，只有 `words.word` 显式采用 `utf8mb4_bin`。表间关联使用数值 ID，DDL 不声明外键。业务键决定 upsert；已存在的行保留其 ID（`full` 重建的释义除外），各列取值及合并规则见第 5–7 节。

| 表 | 键 | 列与写入方 |
| :--- | :--- | :--- |
| [`words`](../internal/etl/publish/sql/schema.sql#L11-L32) | PK `id`；UNIQUE `word` | `upsertWords` 写 `word`, `sw`, `word_len`, `ipa_uk`, `ipa_us`, `cefr`, `cefr_source`, `ngsl_tier`, `collins`, `oxford_3000`, `pos_mask`, `tag_csv`, `exchange_json`；`recomputeEligibility` 写 `is_daily_eligible`（初始 0）；数据库维护 `id`、`updated_at`。 |
| [`word_senses`](../internal/etl/publish/sql/schema.sql#L35-L45) | PK `id`；UNIQUE `(word_id, pos, sort_order)` | `upsertWords` 写 `word_id`, `pos`, `zh_def`, `en_def`, `source`, `sort_order`；数据库分配 `id`。 |
| [`examples`](../internal/etl/publish/sql/schema.sql#L48-L60) | PK `id`；UNIQUE `source_key` | `upsertExamples` 写 `source_key`, `en_text`, `zh_text`, `word_count`, `source`, `source_ref_id`, `attribution`, `license`, `audio_url`；数据库分配 `id`。 |
| [`word_example_map`](../internal/etl/publish/sql/schema.sql#L63-L70) | PK `(word_id, example_id)` | `upsertExamples` 写 `word_id`, `example_id`, `rank_score`。 |
| [`daily_quotes`](../internal/etl/publish/sql/schema.sql#L73-L86) | PK `id`；UNIQUE `quote_hash` | `upsertQuotes` 写 `quote_hash`, `en_quote`, `zh_quote`, `author`, `category`, `char_len`, `source`, `attribution`, `license`；数据库分配 `id`。 |
| [`daily_editions`](../internal/etl/publish/sql/schema.sql#L89-L97) | PK `edition_date` | `edition_date`, `word_id`, `quote_id`, `server_tz`, `created_at`。ETL 可建表，但不写、删或重映射刊期行；裁剪、恢复和校验时读取其引用。 |
| [`dataset_meta`](../internal/etl/publish/sql/schema.sql#L100-L110) | PK `id`，仅允许 `1` | `atomicPublish` 写 `id`, `version`, `word_count`, `example_count`, `quote_count`, `etl_source_ts`, `etl_fingerprint`；数据库维护 `updated_at`。尽管列名为 `etl_source_ts`，值是来源标记 `mode:<mode>` 或 `bootstrap:seed`，不是时间。 |

写入入口：[`publish.upsertWords`](../internal/etl/publish/words.go)、[`publish.upsertExamples`](../internal/etl/publish/examples.go)、[`publish.upsertQuotes`](../internal/etl/publish/quotes.go)、[`publish.recomputeEligibility`](../internal/etl/publish/prune.go)、[`publish.restoreEditions`](../internal/etl/publish/publish.go)、[`publish.atomicPublish`](../internal/etl/publish/publish.go)。

## 2. CLI 与配置

### 2.1 参数与执行分支

依据：[`parseArgs`](../cmd/ode-etl/flags.go)、[`runWith`](../cmd/ode-etl/run.go)。

| 参数 | 默认值及语义 |
| :--- | :--- |
| `--config PATH` | 取下述默认路径；显式指定时直接使用该路径；空字符串按 `.` 处理。 |
| `--mode seed\|incremental\|full` | 缺省使用 `etl.mode`；CLI 值区分大小写、不去空白。覆盖发生在 YAML 校验之后，不能绕过无效的 YAML 模式。 |
| `--verify-only` | 默认 false。只连接并执行 `publish.Verify`，不加锁、不迁移、不建表、不导入。 |
| `--migrate-only` | 默认 false。取锁、探测迁移，且仅在 `init_schema: true` 时应用所需迁移和 schema，然后退出；不恢复换表、不导入、不校验数据。 |
| `--bootstrap` | 默认 false。取锁、迁移/建表，再按第 8 节决定是否写入种子。 |
| `--force` | 默认 false。普通导入跳过指纹匹配判断，不跳过下载校验、模式保护或锁。其他命令接受但忽略（引导的种子发布总是强制）。 |
| `--allow-shrink` | 默认 false。仅允许 `full` 裁掉超过一半的现有词条或例句；不跳过空源检查或其他裁剪保护。 |
| `--lock-timeout SECONDS` | 接受带可选正负号、位间单个下划线的 Unicode 十进制整数，允许首尾空白；超出 Go `int` 范围为用法错误。默认 `0`（立即尝试）；负数触发用法错误 `--lock-timeout must be at least 0`。只改变 `GET_LOCK` 等待时间。 |
| `-h`, `--help` | 向 stdout 输出帮助后退出 0，不读配置。 |
| `--version` | 向 stdout 输出构建版本后退出 0，不读配置。 |

`--verify-only`、`--migrate-only`、`--bootstrap` 三者互斥；其他参数不属于互斥组。无位置参数。支持 `--flag=value` 形式的带值选项和无歧义长选项前缀。先解析参数、校验 YAML，再对普通导入校验实际模式，上游导入先下载并检查各来源非空，再连库；三个专用命令绕过普通导入的 `full` 输入检查。连接与锁见第 7.1 节。依据：[`runWith`](../cmd/ode-etl/run.go)、[`publish.Open`](../internal/etl/publish/connection.go)。

### 2.2 默认路径与 YAML 校验顺序

[`config.DefaultPath`](../internal/etl/config/config.go)：若 `/etc/open-daily-english` 是目录，用其下的 `etl.yaml`，即使文件不存在也不回退；否则从进程工作目录查找 `deployments/configs/etl.yaml`（不要求是普通文件），找不到则用 `deployments/configs/etl.example.yaml`。从其他目录启动时可用 `--config` 指定。显式相对路径及配置中的相对数据、密码、CA、Kaikki 路径均以进程工作目录为基准，不相对 YAML 本身，不展开 `~` 或环境变量。

[`config.Load`](../internal/etl/config/config.go)、[`config.mapping.validate`](../internal/etl/config/config.go)：

1. 路径不存在报 `ETL configuration file not found: {path}`；其他文件读取、UTF-8 解码或 YAML 解析失败报 `Invalid ETL configuration file: {path}`，保留异常链。空文件、仅注释或 YAML 顶层 null 均视作 `{}`；其他非字典根报 `Top-level YAML root must be a mapping`。
2. 根只允许 `database`、`etl`，均为可省略的 mapping。每个被检查的映射先查未知键，再查 null，最后按解码后的字典顺序查类型。未知键报 `Unknown configuration keys: {joined}`；null 报 `Configuration fields must not be null ({joined_null}); comment out unused optional keys instead`。两处均按键排序并以 `, ` 拼接，带段名前缀（如 `database.tls.`）。
3. 严格检查类型，布尔不算整数，不转字符串。错误为 `{prefix}{key} must be {type_label}, got {actual_type_name}`，期望标签为 `a mapping`、`a string`、`an integer` 或 `a boolean`（实际如 `dict`、`str`、`int`、`bool`、`float`）。沿用 PyYAML 标量解释（如未加引号的 `on/off` 可解析为布尔，支持六十进制整数），不额外拒绝重复键（解码时后值覆盖）。
4. 通过根校验后先处理 `database`（类型 → 端口 → `host`、`name`、`user` → 密码 → TLS），再处理 `etl`（类型 → 模式 → 词条上限 → 例句上限 → 摘要）。

### 2.3 `database` 字段

依据：[`config.DatabaseSettings`](../internal/etl/config/config.go)、[`config.Load`](../internal/etl/config/config.go)。

| 键 | 类型 / 默认 | 检查及处理 |
| :--- | :--- | :--- |
| `host` | 字符串 / `127.0.0.1` | `strip()` 后为空报 `database.host must be non-empty`。 |
| `port` | 整数 / `3306` | 不在 `1..65535` 报 `database.port out of range: {db_port}`。 |
| `name` | 字符串 / `open_daily_english` | `strip()` 后为空报 `database.name must be non-empty`。 |
| `user` | 字符串 / `ode_etl_rw` | `strip()` 后为空报 `database.user must be non-empty`。 |
| `password` | 字符串 / `''` | 原样保留；允许空字符串。 |
| `password_file` | 字符串 / `''` | 原样作路径，空字符串等于不指定。 |
| `tls` | mapping / `{}` | 仅允许下述三个子键。 |

[`config.loadPassword`](../internal/etl/config/config.go)：两个密码字段均非空才报 `database.password and database.password_file cannot both be set`。文件按字节读取并严格用 UTF-8 解码，读取或解码失败报 `Cannot read database.password_file {password_file!r}`。结尾仅移除一个 `\r\n`（优先）或 `\n`，保留其他换行、孤立 CR、空白与 BOM；若结果为空，报 `database.password_file {password_file!r} is empty`。错误模板中的 `!r` 表示 Python `repr`。

[`config.loadTLS`](../internal/etl/config/config.go)：`mode`、`ca_file`、`server_name` 若出现均为字符串，不去首尾空白。

- `mode` 默认 `disabled`（显式禁用 TLS）。`skip-verify` 要求 TLS，但不验链或主机名；`verify-full` 要求 TLS 且验链和主机名。两种 TLS 模式最低 TLS 1.2；服务端不支持 TLS 时不回退明文。其他模式报 `Invalid database.tls.mode {mode!r}: use disabled, skip-verify, or verify-full`。
- `ca_file`、`server_name` 仅允许在 `verify-full` 出现，否则即使值是 `''` 也报 `database.tls.{key} requires database.tls.mode verify-full`，先查 `ca_file`。
- 省略 `ca_file` 或设为空字符串时，Go TLS 使用系统根证书；非空时仅加载指定 PEM 文件。自定义 CA 使用标准 `CERTIFICATE` 块，不接受 OpenSSL 专用的 `TRUSTED CERTIFICATE` 块。读取或解析失败时报 `Cannot load PEM certificates from database.tls.ca_file {ca_file!r}`；解析成功但没有证书 时报告 `database.tls.ca_file {ca_file!r} contains no PEM certificates`。
- `server_name` 省略或为空时用连接的 `database.host`；非空时覆盖 TLS 的 `ServerName`（证书名/SNI），不改变 TCP 目标。

数据库密码和运行时 TLS 配置只用于建连，不进入配置的 JSON 表示；YAML 读取和校验规则不变。

### 2.4 `etl` 字段

依据：[`config.JobSettings`](../internal/etl/config/config.go)、[`config.Load`](../internal/etl/config/config.go)、[`pipeline.validateModeInputs`](../internal/etl/pipeline/pipeline.go)。

| 键 | 类型 / 默认 | 检查及处理 |
| :--- | :--- | :--- |
| `mode` | 字符串 / `seed` | `strip()` 后区分大小写，其他值报 `Unsupported etl.mode {mode!r}; expected ['full', 'incremental', 'seed']`。 |
| `data_dir` | 字符串 / `/work/data` | 按路径解释，不 trim、不预检；空字符串表示当前目录。下载时创建。 |
| `init_schema` | 布尔 / `true` | 控制建表和迁移，false 时仍做迁移探测。 |
| `verify_after_import` | 布尔 / `true` | 普通导入（含跳过）后校验；`--bootstrap` 仅实际发布种子后校验。对另两个专用命令无影响。 |
| `max_upstream_words` | 整数 / 未设置 | `<= 0` 报 `etl.max_upstream_words must be a positive integer`。超出 Go `int` 范围也报配置错误。限制 ECDICT 原始 CSV 数据记录数，而非写入数或下载量；实际模式为 `full` 时禁止设置。 |
| `max_upstream_examples` | 整数 / 未设置 | `<= 0` 报 `etl.max_upstream_examples must be a positive integer`。超出 Go `int` 范围也报配置错误。限制 ManyThings 过滤前读取行数；实际模式为 `full` 时禁止设置。 |
| `kaikki_jsonl_path` | 字符串 / 未设置 | 非空按路径解释，不 trim；空字符串等于省略；仅 `full` 使用并检查是否为现有普通文件。解析器按文件后缀选择 gzip。 |
| `http_user_agent` | 字符串 / 未设置 | 非空字符串 `strip()`；空或仅空白最终均用默认 UA。不预校验 HTTP 头值。 |
| `manythings_sha256` | 字符串 / 未设置 | 不 trim；须满足 `re.fullmatch(r'[0-9a-f]{64}', value)`，否则报 `etl.manythings_sha256 must be 64 lowercase hexadecimal characters`。 |

### 2.5 stdout、stderr 与退出码

成功执行时 stdout 仅有一个 JSON 对象加换行（帮助和版本信息除外）。下表列出全部键，`*_count`、`version`、`dataset_version` 均为 JSON 整数；计数是 live 表行数（跳过时取既有元数据），不是批处理记录数，不返回释义或关联数。普通发布、跳过和只读校验使用两空格缩进；迁移和引导使用紧凑 JSON。依据：[`runWith`](../cmd/ode-etl/run.go)、[`pipeline.importCorpus`](../internal/etl/pipeline/pipeline.go)、[`publish.UnchangedDataset`](../internal/etl/publish/meta.go)、[`pipeline.Runner.bootstrap`](../internal/etl/pipeline/pipeline.go)、[`publish.Verify`](../internal/etl/publish/meta.go)。

| 分支 | stdout JSON（示例值） |
| :--- | :--- |
| 普通发布 | `{"dataset_version": 1, "version": 1, "word_count": 36, "example_count": 23, "quote_count": 12}`（两个版本字段相同） |
| 普通导入跳过 | `{"skipped": true, "dataset_version": 1, "word_count": 36, "example_count": 23, "quote_count": 12}`（没有 `version`） |
| `--verify-only` | `{"status": "OK", "dataset_version": 1, "word_count": 36, "example_count": 23, "quote_count": 12}`（`status` 为固定字符串） |
| `--migrate-only` | `{"migrated": true}`（即使无需迁移仍为 true） |
| `--bootstrap` | `{"bootstrap": "seeded", "dataset_version": 1, "upstream_pending": true, "upstream_mode": "full"}`（`bootstrap` 为 `seeded` 或 `initialized`，`upstream_pending` 为布尔，`upstream_mode` 为目标模式字符串） |

日志走 stderr，级别 INFO 及以上，格式为 `<时间> <级别> [ode-etl] <消息>`，记录连接目标/用户/模式/配置路径（不打印密码）、迁移、抓取、各来源有效记录数、暂存汇总、跳过或校验结果。从开始发布计时，逐表记录暂存复制（或创建空释义表），再记录词条与释义、例句与对齐、名言、裁剪、资格重算、换表及清理阶段的起点；暂存词条每处理 100,000 条报告一次累计数。普通导入和引导的附加校验只写日志。用法错误将 usage 和错误写到 stderr；运行错误也写到 stderr，不生成错误 JSON 或打印堆栈。依据：[`configureLogging`](../cmd/ode-etl/logging.go)、[`runWith`](../cmd/ode-etl/run.go)。

| 退出码 | 条件 |
| :--- | :--- |
| `0` | 成功、成功跳过或显示帮助/版本。 |
| `1` | 配置、模式保护、下载、解析、数据库、校验等运行错误；发布后校验出错不会撤回已提交的版本。 |
| `2` | 用法错误：未知/不完整参数、非法模式、非法或负数锁超时、互斥命令组合等。 |
| `75` | `GET_LOCK` 返回 0；返回 `publish.ErrLocked`，stderr 记 `another ETL run holds the lock`，无结果 JSON。返回 NULL 等其他非 1 值是运行错误，不是 75。 |
| `130` | SIGINT 或 SIGTERM 在提交前取消操作时退出；已提交的发布完成清理及配置的后置校验后正常返回。第二个信号不会跳过清理；发布的清理边界见第 7.10 节。 |

退出依据：[`parseArgs`](../cmd/ode-etl/flags.go)、[`runWith`](../cmd/ode-etl/run.go)、[`main`](../cmd/ode-etl/main.go)、[`publish.Lock`](../internal/etl/publish/connection.go)、[`publish.Publish`](../internal/etl/publish/publish.go)。

## 3. 内置种子语料

[`seed_corpus.json`](../internal/etl/seed/seed_corpus.json) 是无网络启动所需的有序种子语料，也是其唯一权威来源。它从旧版种子一次性导出，由 [`seed`](../internal/etl/seed/seed.go) 用 `go:embed` 嵌入，保留三个顶层列表的源顺序、每个字段及 `null`/空字符串/空对象之间的区别。项目代码采用 GPL；种子语料许可按记录或词义的来源确定。

### 3.1 `words`

[`words`](../internal/etl/seed/seed_corpus.json) 含 **36** 个词头，固定顺序为：

`serendipity`, `resilient`, `ubiquitous`, `ephemeral`, `pragmatic`, `meticulous`, `eloquent`, `catalyst`, `ambiguous`, `alleviate`, `scrutinize`, `sustainable`, `momentum`, `authentic`, `viable`, `benchmark`, `threshold`, `idempotent`, `hallucination`, `agentic`, `immutable`, `orchestrate`, `curiosity`, `persevere`, `perspective`, `illuminate`, `cultivate`, `concise`, `synthesis`, `empirical`, `journey`, `discover`, `horizon`, `harmony`, `breakthrough`, `collaborate`。

每条词头都显式包含相同的键：

| 字段 | JSON 类型 | 语义 |
| :--- | :--- | :--- |
| `word` | `string` | 词头；不预先生成 `sw` 或 `word_len`，发布器在写入时计算。 |
| `ipa_uk`, `ipa_us` | `string` | 英式和美式 IPA；36 条均为字符串。 |
| `cefr` | `string` | 策展的 CEFR 等级。 |
| `cefr_source` | `string` | 36 条均为 `curated`。 |
| `ngsl_tier` | `string \| null` | 23 条为字符串，13 条为 `null`。 |
| `collins` | 整数 | Collins 等级数值。 |
| `oxford_3000` | 整数 | `0`/`1` 标志。 |
| `tags` | `string` | 已经是逗号分隔的标签文本；解码为发布时使用的 `tag_csv`。 |
| `exchange` | 字符串到字符串的对象 | 有序词形 map；可为空对象，非空时在发布器内序列化为 JSON。 |
| `senses` | 数组（元素为四项数组） | 有序 `(pos, zh_def, en_def, source)` 列表。四项均为字符串，其中释义两项也可为 `null`。 |

共有 **38** 条词义：34 个词头各 1 条，2 个词头各 2 条。词义 `source` 分布为 `ecdict+oewn` 22 条、`kaikki+oewn` 13 条、`kaikki` 3 条；词义没有单独的 `license` 或 `attribution`；按项目[语料致谢](../README.md#上游开源语料致谢tasl)，ECDICT 为 MIT，Kaikki/Wiktionary 为 CC BY-SA 4.0，Open English WordNet 为 CC BY 4.0。发布器按列表下标生成 `sort_order` `0, 1, ...`，所以列表顺序是数据库契约（[`publish.upsertWords`](../internal/etl/publish/words.go)）。

### 3.2 `examples`

[`examples`](../internal/etl/seed/seed_corpus.json) 含 **23** 条双语例句，按清单中的 `source_key` 从 `tatoeba_cc0:001` 至 `tatoeba_cc0:023` 排列，不得按文本或词头重排。每条都含以下字符串字段：

- `source_key`：数据库幂等自然键；
- `en`、`zh`：英文和中文例句；
- `source`：23 条均为 `curated_cc0`；
- `ref_id`：从 `cc0-001` 至 `cc0-023`；
- `attribution`：23 条均为 `Open Daily English Curated Bilingual Corpus · CC0 1.0`；
- `license`：23 条均为 `CC0-1.0`。

发布时会用英文/中文内容重新计算 `word_count` 和评分，然后按词头对齐；种子本身不存储评分、对齐 ID 或 `audio_url`。依据：[`publish.upsertExamples`](../internal/etl/publish/examples.go)。

### 3.3 `quotes`

[`quotes`](../internal/etl/seed/seed_corpus.json) 含 **12** 条名言，每条均含字符串字段 `en`、`zh`、`author`、`category`、`source`、`attribution`、`license`。列表顺序与作者如下：

| 顺序 | `author` | `category` | `source` | `license` | `attribution` |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `Louis Pasteur` | `wisdom` | `wikiquote` | `CC-BY-SA-4.0` | `Wikiquote (Louis Pasteur) · CC BY-SA 4.0` |
| 2 | `Ludwig Wittgenstein` | `learning` | `wikiquote` | `CC-BY-SA-4.0` | `Tractatus Logico-Philosophicus / Wikiquote · CC BY-SA 4.0` |
| 3 | `Edsger W. Dijkstra` | `science` | `wikiquote` | `CC-BY-SA-4.0` | `Wikiquote (EWD498) · CC BY-SA 4.0` |
| 4 | `Aristotle` | `proverb` | `tatoeba_proverb` | `CC0-1.0` | `Tatoeba Proverb Subset · CC0 1.0` |
| 5 | `Lord Byron` | `literature` | `public_domain` | `CC0-1.0` | `Don Juan (1821, Public Domain) · CC0 1.0` |
| 6 | `English Proverb` | `proverb` | `tatoeba_proverb` | `CC0-1.0` | `Tatoeba Proverb Subset · CC0 1.0` |
| 7 | `Jimi Hendrix` | `wisdom` | `wikiquote` | `CC-BY-SA-4.0` | `Wikiquote · CC BY-SA 4.0` |
| 8 | `Benjamin Franklin` | `proverb` | `public_domain` | `CC0-1.0` | `Poor Richard's Almanack (1750, Public Domain) · CC0 1.0` |
| 9 | `Richard P. Feynman` | `science` | `wikiquote` | `CC-BY-SA-4.0` | `Wikiquote (Caltech Blackboard, 1988) · CC BY-SA 4.0` |
| 10 | `Charlemagne` | `learning` | `wikiquote` | `CC-BY-SA-4.0` | `Wikiquote · CC BY-SA 4.0` |
| 11 | `Proverb` | `proverb` | `tatoeba_proverb` | `CC0-1.0` | `Tatoeba Proverb Subset · CC0 1.0` |
| 12 | `Will Durant` | `wisdom` | `wikiquote` | `CC-BY-SA-4.0` | `The Story of Philosophy / Wikiquote · CC BY-SA 4.0` |

名言没有预存自然键；发布器以 `normalize.SHA1Hex(en)` 生成 `quote_hash`，因此摘要忽略首尾空白，并按 Python Unicode `lower()` 转换大小写（[`publish.upsertQuotes`](../internal/etl/publish/quotes.go)）。

### 3.4 在三种模式中的位置

[`pipeline.corpusInput`](../internal/etl/pipeline/pipeline.go) 始终把三个种子列表交给发布器：词头是 ECDICT 与（仅 `full` 且配置了路径时）Kaikki 之后的最后一段；例句是 ManyThings 之后的最后一段；名言仅有种子列表。在无上游下载的 `seed` 模式中，词头和例句列表就是全部输入。

## 4. 上游清单与下载缓存

本节定义 `incremental` 与 `full` 模式所用的上游文件，以及 `data_dir` 中缓存文件的可观察行为。`seed` 模式不调用下载器；模式的编排和来源优先级见第 1 节。

### 4.1 固定清单

`source.Manifest` 按下表的插入顺序迭代；当前顺序也是下载顺序。除 ManyThings 外的四个仓库文件由 URL 中的 Git commit 固定，并再以 SHA-256 校验内容；ManyThings 是滚动 URL。来源：[`source.Manifest`](../internal/etl/source/fetch.go)。

| 清单键 | `data_dir` 缓存文件 | URL / 固定版本 | SHA-256 | 用途 |
| --- | --- | --- | --- | --- |
| `ecdict` | `ecdict.csv` | `https://raw.githubusercontent.com/skywind3000/ECDICT/39cfb9672c0906b63569e0453c2e6abfb9ab182a/ecdict.csv` | `d1ecbdf9ee2b920afb6f430ca6b6bb9f559588cf0dff86e04bd255f9390843cc` | 词头、双语释义、音标、频率、标签和词形变化。 |
| `ecdict_lemma` | `lemma.en.txt` | `https://raw.githubusercontent.com/skywind3000/ECDICT/39cfb9672c0906b63569e0453c2e6abfb9ab182a/lemma.en.txt` | `e255b097404e3e0052060e2ddf6e15a1414f577071d63d51d2ca0ce9dacee0fc` | 例句对齐所用的“变体 → 词元”表。 |
| `cefrj` | `cefrj.csv` | `https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/d4e45b75b38f27b30dfc5c44d8c571aec7e7092f/cefrj-vocabulary-profile-1.5.csv` | `b0dd3c635f1c9a4fdf1490c7e5b7c48e8bbe55b652ad0c9860a95f98e10ae498` | CEFR-J `A1`–`B2` 分级。 |
| `octanove_c1c2` | `octanove_c1c2.csv` | `https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/d4e45b75b38f27b30dfc5c44d8c571aec7e7092f/octanove-vocabulary-profile-c1c2-1.0.csv` | `18c33a407f2f89f7b8de9671c6d45fe3ea0bce45e7d2d7dcaab48d73e0f7b380` | Octanove `C1`/`C2` 补充。 |
| `manythings_cmn` | `cmn-eng.zip` | 滚动 URL `https://www.manythings.org/anki/cmn-eng.zip` | 清单中未固定摘要；可用配置项 `etl.manythings_sha256` 提供 64 位小写十六进制操作员固定值 | 中英双语例句。 |

Kaikki **不在** `source.Manifest` 中；项目[语料致谢](../README.md#上游开源语料致谢tasl)给出上游地址 `https://kaikki.org/dictionary/English/`，但下载器不请求该地址，也没有其 commit、SHA-256 或 ETag 元数据。它只能通过 `etl.kaikki_jsonl_path` 指向已有的本地 JSONL 文件（文件名以 `.gz` 结尾时解压），并且仅由 `full` 模式读取。来源：[`pipeline.importCorpus`](../internal/etl/pipeline/pipeline.go)。

### 4.2 缓存命名与完整性判定

[`source.Fetch`](../internal/etl/source/fetch.go) 校验缓存或下载文件，返回 `FetchResult`（来源键、路径、SHA-256）。默认超时为 `120` 秒，默认请求头为：

```text
User-Agent: OpenDailyEnglish-ETL (+https://github.com/MR-MonkeyRay/open-daily-english)
```

依据：[`source.DefaultUserAgent`](../internal/etl/source/fetch.go)、[`source.FetchResult`](../internal/etl/source/fetch.go)。

目标文件位于 `data_dir` 下，使用清单指定的文件名；抓取开始时递归创建目录。滚动源的元数据文件为在完整文件名后追加 `.etag.json`，例如 `cmn-eng.zip.etag.json`。清单摘要非空时用清单值，否则视为滚动源，预期摘要取操作员固定值（如有）。文件指纹包含文件字节的 SHA-256 和读取的字节数。来源：[`source.Fetch`](../internal/etl/source/fetch.go)、[`source.fingerprint`](../internal/etl/source/fetch.go)。

缓存判定必须保持以下不对称行为：

1. **固定源**：仅当目标存在且 SHA-256 等于清单固定值时，直接返回且完全不发 HTTP 请求；缺失或摘要不符时重新下载。
2. **滚动源且配置了 `manythings_sha256`**：先计算已有目标的摘要，但即使相符也仍发条件请求；相符缓存才有资格按第 4.3 节携带旧 ETag/Last-Modified。摘要不符的缓存不得发送条件头，必须重新下载并校验，旧文件在成功替换前保留。
3. **滚动源且未固定摘要**：存在元数据时先计算缓存摘要。只有缓存摘要与元数据中的摘要一致时，才使用旧 ETag/Last-Modified。

每次命中缓存或完成下载都以 INFO 记录 URL、摘要和大小，格式为 `Cached|Downloaded <url>: sha256=<hex> size=<decimal> bytes`。来源：[`source.logSource`](../internal/etl/source/fetch.go)。

### 4.3 ETag / Last-Modified 协商

只有滚动源会读取 `.etag.json`。必须同时满足：目标文件存在；若有操作员摘要固定值，现有文件摘要与其一致；元数据文件存在。元数据以 UTF-8 JSON 读取；读取失败或 JSON 非法时静默忽略。只有顶层为对象且其中 `url` 与当前 `source.url`、`sha256` 与实际缓存摘要均**完全相等**时，才分别把为真值的 `etag` 和 `last_modified` 值送为 `If-None-Match` 与 `If-Modified-Since`（为真值的非字符串会报元数据错误；无效的头字符串也可导致请求出错）。来源：[`source.Fetch`](../internal/etl/source/fetch.go)。

只有在响应状态为 `304` 且本次确实发送了至少一个条件头时，才视为缓存命中；复用发送条件头前计算的摘要。若没有发送条件头，`304` 报错。来源：[`source.Fetch`](../internal/etl/source/fetch.go)。

滚动源成功安装 `200` 响应的语料后，写入以下 JSON；JSON 使用两空格缩进，无额外末尾换行；转义方式可与旧版不同。`ETag` 或 `Last-Modified` 缺失时值为 JSON `null`：

```json
{
  "url": "https://www.manythings.org/anki/cmn-eng.zip",
  "sha256": "<归档文件的 SHA-256>",
  "etag": "\"example-etag\"",
  "last_modified": null
}
```

元数据先写入同目录临时文件，再原子替换旁车路径；若原路径为符号链接，则替换链接本身，不写入其指向的文件。若写入失败，语料目标可能已替换；下次抓取会忽略摘要不符或缺少摘要的旧旁车。来源：[`source.Fetch`](../internal/etl/source/fetch.go)。

### 4.4 HTTP、流式落盘与失败语义

下载使用 `net/http` 以 `GET` 流式读取，最多跟随 20 次重定向，拒绝从 HTTPS 跳转到非 HTTPS URL。按请求协议选用 `HTTP_PROXY` 或 `HTTPS_PROXY`，未设置时才使用 `ALL_PROXY`（各变量也支持小写，大写优先）。所有代理使用相同的 `NO_PROXY` / `no_proxy` 规则，包括子域通配符和 CIDR；代理配置错误只报告变量名，不显示值。默认 120 秒分别用于建连、TLS 握手、等待响应头和正文读取的无数据间隔，每次下载另有 30 分钟总时限。UA 使用配置中去空白后的非空值，否则使用默认请求头。除条件请求命中的 `304` 外，只接受 `200` 响应；ETL 不主动重试或在失败时退回旧缓存。来源：[`source.Fetch`](../internal/etl/source/fetch.go)、[`source.fetchClient`](../internal/etl/source/fetch.go)。

以 131,072 字节缓冲区流式复制响应体，末块可更短。`net/http` 自动协商 gzip 传输压缩并在计算摘要前解压；解压后的正文最多写入 2 GiB，超过即报错。临时文件与目标位于同一 `data_dir`，名字形如 `<目标文件名>.<随机串>.part`；写入同时累计 SHA-256 和字节数。写完先 `fsync` 再关闭，记录 `Downloaded`，校验预期摘要；目标名以 `.zip` 结尾时，还须确认临时文件可作为 ZIP 打开。通过检查后，用同目录原子改名替换目标。无论读取、写入、校验还是替换是否成功，退出时均尝试删除尚存的 `.part` 文件。每次抓取开始时，删除并记录该源超过 24 小时的 `.part` 文件。来源：[`source.Fetch`](../internal/etl/source/fetch.go)。

失败契约如下：

- 摘要不符报 `SHA-256 mismatch for <url>: expected <expected>, got <observed>`；不替换旧目标，不改旧 `.etag.json`，并删除部分文件。
- DNS、连接、超时、HTTP 状态、流中断等错误向上传播；现有目标保持不变，部分文件删除。
- 创建 `data_dir`、文件 I/O、原子替换、元数据写入或条件头值类型无效的错误均向上传播；读取旧元数据失败、非法 UTF-8 或无效 JSON 则忽略。
- 中断发生在目标 `replace` 之前时，旧缓存或“没有目标”的状态不变；发生在目标替换之后、元数据写入之前时，新语料已经生效，旧元数据仍可能存在。

这些行为由 [`source.TestFetchDigestMismatchPreservesDestinationAndRemovesPart`](../internal/etl/source/fetch_test.go)、[`source.TestFetchCancellationMidBodyRemovesPart`](../internal/etl/source/fetch_test.go) 和 [`source.TestFetchPinnedSuccessAndCachedHit`](../internal/etl/source/fetch_test.go) 直接锁定。

## 5. 上游解析器

ECDICT、lemma、两份 CEFR CSV 和 ManyThings 文本通过 [`source.textReader`](../internal/etl/source/text.go) 按 UTF-8 解码：非法字节序列以 U+FFFD 替换。每个物理行最多读取 16 MiB（按解码前的字节计，不含 CR、LF 或 CRLF 行结束符）；超限报错并指出文件与从 1 开始的物理行号。CSV 引号内换行也计入物理行号，原有字段上限不变。[`source.dictReader`](../internal/etl/source/csv.go) 保留 Python `csv.DictReader` 的引号、双引号转义和引号内换行语义。文本规范化、POS 归一、释义拆分、标签、CEFR 推断、例句评分和 SHA-1 的精确定义见第 6 节。

### 5.1 `lemma.en.txt`：变体到词元

`source.LoadLemmaLookup` 在路径为空或不存在时返回空字典；若路径存在但不可读，异常向上传播。逐行处理顺序如下：

1. 对整行 `strip()`；以 `;` 开头或不含 `->` 的行跳过。
2. 以第一个 `->` 分为左右两段。
3. 左段以第一个 `/` 分割，仅取之前部分，再 `strip().lower()` 得到 `stem`；空 `stem` 跳过整行。
4. 右段按 `,` 分割；每个形式 `strip().lower()`，非空就执行 `lookup[form] = stem`。

因此同一变体后出现的行覆盖先前值；后续只按键查询，不依赖 map 的遍历顺序。来源：[`source.LoadLemmaLookup`](../internal/etl/source/ecdict.go)。

### 5.2 CEFR-J 与 Octanove 合并

[`source.LoadCEFRMap`](../internal/etl/source/ecdict.go) 依次读取 CEFR-J 和 Octanove 文件，分别标记为 `cefrj`、`octanove`。路径为空或不存在时跳过，所以允许返回空映射或只包含一个来源的映射；其他读取错误向上传播。

每个 CSV 行的词头取 `(row['headword'] or row['word'] or '').strip()`，即 `headword` 为非空字符串时不会回退 `word`；级别取 `(row['CEFR'] or row['cefr'] or '').strip().upper()`。词头为空或级别不在 `A1,A2,B1,B2,C1,C2` 时跳过。词头按 `/` 拆成变体，各自 `strip().lower()`；空变体跳过。

级别序为 `A1 < A2 < B1 < B2 < C1 < C2`。新记录只在键尚不存在，或新级别**严格低于**旧级别时覆盖；相同级别和更高级别都保留旧记录。因此：

- 同一文件重复词头取最低级别；同级取第一次；
- CEFR-J 先读，所以与 Octanove 同级时 CEFR-J 胜出；
- Octanove 若给出严格更低的级别，会覆盖 CEFR-J，并把来源改成 `octanove`。

返回值为 `lowercase_headword -> (level, 'cefrj'|'octanove')`。

### 5.3 ECDICT CSV

`source.ParseECDICT` 流式产生供发布器写入的词条。`max_rows` 限制的是从零开始枚举的**原始 CSV 数据行**：在解析、过滤前检查 `idx >= max_rows`，标题行不计数，CSV 读取器跳过的空记录不计数；已返回但被业务规则过滤的记录仍消耗额度。NGSL 映射可为空；当前管线不传入该映射。来源：[`source.ParseECDICT`](../internal/etl/source/ecdict.go)。

实际读取的 CSV 列为 `word`、`definition`、`translation`、`phonetic`、`collins`、`oxford`、`bnc`、`frq`、`tag`、`exchange`；ECDICT 的 `pos` 列不直接读取，POS 完全由双语释义行推导。

逐行规则：

1. `word = (row.get('word') or '').strip()`；空词或 Unicode 码点数 `> 96` 跳过，恰好 96 保留。
2. `sw = normalize.StripWord(word)`；空 `sw` 跳过。
3. 调用 `normalize.SplitBilingualSenses(definition, translation)`，使用默认来源 `ecdict`；结果为空则跳过。词义顺序和 POS 见第 6.4 节。
4. `phonetic` 经 `normalize.NormalizeText`；非空时去掉首尾所有 `/`，再在两端各加一个 `/` 写入 `ipa_uk`，否则为 `null`。`ipa_us` 恒为 `null`。不验证 IPA；例如只含 `/` 的规范化值会得到 `//`。
5. `collins`、`bnc`、`frq` 各自读取原始字段（缺失当作空字符串），不先去空白，不把 Collins 星级钳制在 0–5。未通过 [`pystr.IsDigit`](../internal/etl/pystr/pystr.go) 的值（包括空值、符号、空白、下划线、小数点）用 `0`。通过该检查后由 [`pystr.ParseDigits`](../internal/etl/pystr/pystr.go) 转换 Unicode `Nd` 十进制数字（支持全角及混合字形）；`²` 等非十进制数字和超过 4,300 位的数字串报解析错误。十进制 `collins` 超出 Go `int` 范围也报错；未超出位数限制但超出 `int` 的 `bnc`/`frq` 按最大 `int` 处理，超过所有 CEFR 推断阈值。`oxford_3000` 仅当 `oxford.strip() == '1'` 时为 `1`，否则为 `0`。
6. 查表键为原始已去首尾空白词头的 `word.lower()`。`ngsl_tier = ngsl_map.get(word_key)`，随后由 `normalize.NormalizeTags(tag, ngsl_tier)` 生成 `tag_csv`。
7. 若 `cefr_map[word_key]` 存在，原样采用其 `(cefr, cefr_source)`；否则调用 `normalize.InferCEFRLevel("", bnc, frq, collins, tagsCSV)`，有结果时来源为 `inferred`，无结果时二者均为 `null`。
8. `exchange = normalize.ParseECDICTExchange(row.get('exchange'))`；`pos_mask` 取各词义 POS 的位掩码并集。

每条记录的逻辑字段如下（Go 中为 [`corpus.Word`](../internal/etl/corpus/corpus.go)，`word_len` 由发布器计算）：黄金文件中的记录按产出顺序排列，JSON 对象键按名称排序：

```text
word, sw, word_len, ipa_uk, ipa_us, cefr, cefr_source, ngsl_tier,
collins, oxford_3000, pos_mask, tag_csv, exchange, senses
```

其中 `word_len` 表示 Unicode 码点数；`exchange` 保留有序词形键值对；`senses` 是有序的 `(pos, zh_def, en_def, source)` 列表。来源：[`source.ParseECDICT`](../internal/etl/source/ecdict.go)。

### 5.4 Kaikki JSONL / JSONL.GZ

`source.ParseKaikki` 仅当路径最终后缀**恰好**为 `.gz` 时用 gzip 解压，否则按未压缩二进制文件读取。空 gzip 文件视为空输入，允许 gzip 成员间有零字节填充。每个解压后的物理行最多读取 256 MiB（不含 LF）；超限报错并指出文件与从 1 开始的行号。仅用 ASCII 空白判断物理行是否为空，非空行原样交给 JSON 解码器（无 UTF-8 替换）；坏 JSON、坏 gzip 或 I/O 错误均向上传播。`max_rows` 限制的是**已产出记录数**，每次取出一行后、解析前检查；空行和所有被过滤行不消耗额度。来源：[`source.ParseKaikki`](../internal/etl/source/kaikki.go)。

仅接受 `obj.get('lang_code') == 'en'`；缺失视为不匹配。顶层必须是单个 JSON 对象，后面只能有 JSON 空白。任意嵌套层级的重复键均由最后一个值完整替换前值；对象不会合并，值的类型可以变化。内部字段按需读取，实际访问的字段类型不符可报错。非法 UTF-8 和孤立的 UTF-16 代理项转义仍报错（Python 可保留孤立代理项）；数字仍按 `float64` 解码，溢出或 `NaN`、`Infinity` 等非标准字面量仍报错。词头取 `(obj.get('word') or '').strip()`，随后计算 `sw`；`sw` 为空或 Unicode 码点数 `> 96` 跳过。POS 取 `normalize.CanonicalizePOS(obj.get('pos') or 'n')`。

音标严格按 `sounds` 原顺序填槽：

1. 没有 truthy `ipa` 的 sound 跳过；`tags` 的每个元素执行 `lower()` 后组成集合。
2. tags 含 `received-pronunciation` 或 `uk`：只尝试 `ipa_uk = ipa_uk or ipa`。
3. 否则，tags 含 `general-american` 或 `us`：只尝试 `ipa_us = ipa_us or ipa`。
4. 否则把同一 IPA 分别填入仍为空的 UK、US 槽。

因此每个槽“先到先得”，无标签音标若先出现并填满两槽，后面的明确 UK/US 音标不会覆盖。IPA 原样保留，不经 `normalize.NormalizeText`，也不增删 `/`。来源：[`source.ParseKaikki`](../internal/etl/source/kaikki.go)。

中文翻译遍历 `translations` 原顺序，仅接受 `code` 为 `zh` 或 `cmn` 且 `word` truthy 的项；`word` 经 `normalize.NormalizeText`，按规范化后的完整字符串去重并保持第一次顺序。收集阶段不限数量，最终只用前 5 条，以全角分号 `；` 连接。来源：[`source.ParseKaikki`](../internal/etl/source/kaikki.go)。

英文释义遍历 `senses` 原顺序；在每个 sense 的 `glosses` 中选第一条“规范化后非空且尚未收录”的 gloss，然后立即处理下一个 sense。若前一 gloss 是重复项，会继续试该 sense 的下一条。保持第一次顺序且最多收集 3 条，以 `; ` 连接。中英文均为空时整条记录跳过。来源：[`source.ParseKaikki`](../internal/etl/source/kaikki.go)。

产出记录固定为：`word`、`sw`、`word_len`、上述 `ipa_uk`/`ipa_us`；`cefr`、`cefr_source`、`ngsl_tier` 均为 `null`；`collins=0`、`oxford_3000=0`；`pos_mask` 仅由该条 POS 计算；`tag_csv=null`、`exchange={}`；且只有一个 sense：

```text
(pos, '中文1；…；中文5' 或 null, 'English 1; English 2; English 3' 或 null, 'kaikki')
```

来源：[`source.ParseKaikki`](../internal/etl/source/kaikki.go)。

### 5.5 ManyThings ZIP / TSV

`source.ParseManyThings` 在路径后缀**恰好**为 `.zip` 时按 ZIP 处理，否则按普通 UTF-8 TSV 文本处理；单独的前导点不算后缀。ZIP 按归档顺序选第一个以小写 `.txt` 结尾且转小写后不含 `about` 的成员名；同名成员重复时读最后一项。找不到则报 `contains no corpus .txt member`，其余候选忽略。归档最多允许 10,000 项，读取所选成员时最多允许解压 1 GiB，超过即报错。成员只读取、不解包到磁盘，不限制成员路径；压缩方式支持 stored、deflate 和 bzip2，其他格式（如 lzma）报错。ZIP、成员或文本读取错误向上传播。来源：[`source.ParseManyThings`](../internal/etl/source/manythings.go)。

逐物理行处理；`max_rows` 在所有解析和过滤前按从零开始的原始行号检查，所以空行、坏行、低分行和重复行均消耗额度。每行先 `rstrip('\r\n')`，再按所有 `\t` 分割；不足两列跳过，多余列除第三列外忽略。第一、二列分别经 `normalize.NormalizeText` 得到 `en_text`、`zh_text`；存在第三列时也规范化为 `raw_attr`，否则为空字符串。

随后调用 `normalize.ScoreExampleSentence`，只使用返回的 `score`；`score == 0` 跳过。对通过评分的英文调用 `normalize.SHA1Hex(en_text)`；同一次解析中已见过同一摘要则跳过。去重只看规范化英文、不看中文和 attribution；低分行不会先占用摘要。`seen` 的作用域仅为本次解析迭代。来源：[`source.streamManyThings`](../internal/etl/source/manythings.go)。

每条产出记录如下。自带非空第三列时原样采用其规范化结果；否则使用固定后备署名。`attribution[:255]` 按 Unicode 码点截断：

```text
source_key = "manythings:" + normalize.SHA1Hex(en_text)[:24]
en          = en_text
zh          = zh_text
source      = "manythings"
ref_id      = normalize.SHA1Hex(en_text)[:12]
attribution = (raw_attr or "Tatoeba / ManyThings.org Bilingual Corpus · CC BY 2.0 FR")[:255]
license     = "CC-BY-2.0-FR"
```

来源：[`source.streamManyThings`](../internal/etl/source/manythings.go)。

## 6. 归一化与 Python 兼容语义

[`normalize`](../internal/etl/normalize/) 定义文本如何归一化、拆成词义和对齐例句；历史语料为何沿用这些边界，见第 6.9 节。

### 6.1 POS 规范名与位掩码

[`normalize.POSBitMap`](../internal/etl/normalize/senses.go) 将九个规范 POS 映射为位：`n=1`、`v=2`、`adj=4`、`adv=8`、`prep=16`、`pron=32`、`conj=64`、`interj=128`、`phrase=256`。

[`normalize.POSAliasMap`](../internal/etl/normalize/senses.go) 的完整别名映射如下：

| 规范 POS | 接受的原始标签 |
| :--- | :--- |
| `n` | `n`, `noun`, `abbr`, `pl`, `num`, `art`, `pref`, `suf`, `suff`, `comb`, `un`, `na` |
| `v` | `v`, `vt`, `vi`, `verb`, `aux`, `vbl`, `pp`, `imp`, `p`, `pret` |
| `adj` | `a`, `adj`, `adjective`, `s`, `superl` |
| `adv` | `r`, `adv`, `adverb`, `ad` |
| `prep` | `prep`, `preposition` |
| `pron` | `pron`, `pronoun` |
| `conj` | `conj`, `conjunction` |
| `interj` | `int`, `interj`, `interjection`, `exclam`, `intj` |
| `phrase` | `phrase`, `idiom`, `proverb`, `phr`, `st`, `pr` |

[`normalize.CanonicalizePOS`](../internal/etl/normalize/senses.go) 的顺序是：

1. `strip().lower().rstrip('.')`；
2. 若剩余文本含 `&` 或 `/`，再去首尾空白，取复合标签的第一段（以 Unicode 空白、`&` 或 `/` 为界，去掉任意个尾点）并查别名表，未知时回退为 `n`。例如 `vt. & vi.` 先取 `vt`，`adj. / adv.` 先取 `adj`；
3. 否则直接查别名表；未知且含空格时回退为 `phrase`，其他未知值（包括空字符串）回退为 `n`。

[`normalize.ComputePOSMask`](../internal/etl/normalize/senses.go) 按输入迭代顺序规范每个 POS，将对应位逐个按位或；未收录的规范值按 `0` 处理。实际上 `normalize.CanonicalizePOS` 当前总会产生表内值。

### 6.2 文本、词头与标签

#### `strip_word`

[`normalize.StripWord`](../internal/etl/normalize/text.go) 删除所有非 ASCII 英文字母或数字，再做 Python `str.lower()`，最后按 Unicode 码点取前 `128` 个字符。例如 `Co-operate! -> cooperate`、`AI-2026 -> ai2026`；非 ASCII 字母在转小写之前已被删除。

#### `normalize.NormalizeText`

[`normalize.NormalizeText`](../internal/etl/normalize/text.go) 对空字符串返回 `''`；其他输入严格按下列顺序处理：

1. 做 NFKC 归一化（长组合序列的处理见第 6.9 节）；
2. 将两个字符的转义序列（反斜杠 + `n`，字符串字面量写作 `'\\n'`）替换为真实换行，删除两个字符的转义序列（反斜杠 + `r`）；这一步不是直接删除 U+000D；
3. 用 `re.sub(r'<[^>]+>', '', ...)` 删除 HTML 样式标签；`[^>]` 可跨换行，从 `<` 到下一个 `>` 全部删除（`<>` 不匹配）；
4. 按 [`pystr`](../internal/etl/pystr/pystr.go) 的分行边界切分；每行按同包定义的 Unicode 空白切分，再用单个 ASCII 空格连接；
5. 丢弃空行，用 `\n` 连接余下各行，不保留首尾换行。

#### `normalize_tags`

[`normalize.NormalizeTags`](../internal/etl/normalize/text.go) 创建集合：若 `tag_raw` 为真，对其 `strip().lower()` 后用 `re.split(r'[\s,|]+', ...)` 切分，丢弃空 token；若 `ngsl_tier` 为真，将 `ngsl_tier.lower()` 原样加入（不 `strip`、不再切分）。集合去重后按 Python 字符串默认顺序 `sorted()`，用逗号连接，再按 Unicode 码点取前 `128` 个字符。空集合返回 `nil`，否则即使截断落在 tag 或逗号中间也直接返回截断结果。

### 6.3 ECDICT 变形字段

[`normalize.ParseECDICTExchange`](../internal/etl/normalize/senses.go) 对空字符串返回空结果。否则以 `/` 切段：不含 `:` 的段忽略；其他段仅在第一个 `:` 处分成键值，两端分别 `strip()`；键或值为空则忽略。重复键由后值覆盖，有序键值对保留该键首次插入的位置。函数不校验键名，也不拆分一个键对应的多个词形。

### 6.4 双语词义拆分

[`normalize.SplitBilingualSenses`](../internal/etl/normalize/senses.go) 返回 `(pos, zh_def, en_def, source)` 四元组列表，其中默认 `source='ecdict'`。流程如下：

1. 英文 `definition_raw` 和中文 `translation_raw` 分别先经 `normalize.NormalizeText`。
2. 先注册中文行，再注册英文行；共用一个 `pos_order`，因此输出 POS 顺序是“中文首次出现顺序，再补英文新 POS 的首次出现顺序”。
3. 行以 `[` 开头且任何后续位置含 `]` 时整行跳过。
4. [`normalize.posLine`](../internal/etl/normalize/senses.go) 的匹配规则等价于 `^([a-zA-Z]{1,10}(?:\.?\s*[&/]\s*[a-zA-Z]{1,10})*)\.\s*(.+)$`：行首是 1–10 个 ASCII 字母，可跟任意个由 `&` 或 `/` 连接的同类标签，整个标签后必须有 `.`，且点后至少一个字符。
5. 匹配且第一个 POS 标签转小写后在别名表中时，使用对应的规范 POS，gloss 取第二组去首尾空白后的文本。匹配但标签未知时（例如 `etc.`、`esp.`），整行去首尾空白后作为 gloss，POS 为 `n`。
6. 不匹配时，若整行含 ASCII 空格且少于 25 个 Unicode 码点，POS 为 `phrase`；否则为 `n`。gloss 为 `line.strip()`。
7. 空 gloss 丢弃。每种语言在同一 POS 桶内按首次出现顺序去重（字符串全等判断）。
8. 若注册结束后 `pos_order` 仍为空，但任一归一化文本非空，返回单条 `('n', zh_norm 或 null, en_norm 或 null, source)`。这会保留“只有一行且形如 `[网络] 旅途`”的注释文本；但同类行与其他有效词义并存时会被第 3 步丢弃。两侧均空时返回空列表。
9. 每个 POS 产生一条词义：中文桶用全角分号 `；` 连接，英文桶用 `; ` 连接；缺失的一侧为 `null`。

例如，只传中文 `[网络] 旅途` 得到 `[('n', '[网络] 旅途', null, 'ecdict')]`。英文 `imp. & p. p. of Abase` 的首个 POS 为 `imp`，结果是 `('v', null, 'p. of Abase', 'ecdict')`，不会吞掉第二个 `p.`。依据：[`normalize.TestGolden`](../internal/etl/normalize/golden_test.go)、[`normalize.TestCompoundPOSBacktracksToEarlierDot`](../internal/etl/normalize/golden_test.go)。

### 6.5 CEFR 推断

[`normalize.InferCEFRLevel`](../internal/etl/normalize/cefr.go) 先处理显式等级：只要 `explicit_cefr` 为真，对其直接 `upper()`（不 `strip`）；值为 `A1/A2/B1/B2/C1/C2` 时立即返回，否则继续推断。

`best_rank` 是 `bnc_rank` 和 `frq_rank` 中所有 `> 0` 值的最小值；都不大于 `0` 时为 `0`。`tags_csv` 为真时仅用逗号直接切成集合，不修剪、不转小写；否则为空集合。之后严格按以下优先级返回：

1. 含 `zk`，或 `1 <= best_rank <= 1000`，或 `collins == 5`：仅当 `1 <= best_rank <= 500` 返回 `A1`，否则返回 `A2`。因此只有 `zk`/Collins 5 但无有效 rank 时是 `A2`。
2. 含 `gk` 或 `cet4`，或 `1000 < best_rank <= 3500`，或 `collins == 4`：`B1`。
3. 含 `cet6`/`ky`/`kaoyan`，或 `3500 < best_rank <= 8000`，或 `collins == 3`：`B2`。
4. 含 `ielts`/`toefl`，或 `8000 < best_rank <= 16000`，或 `collins == 2`：`C1`。
5. 含 `gre`，或 `16000 < best_rank <= 35000`，或 `collins == 1`：`C2`。
6. 其他情况返回 `nil`。

上述是有顺序的 `if` 链，因此冲突信号总是较早的分支胜出，不是选“更高”或“更低”等级。

### 6.6 分词与词形还原

[`normalize.nextWord`](../internal/etl/normalize/examples.go) 等价于正则 `[A-Za-z][A-Za-z'-]*[A-Za-z]|[A-Za-z]`：只识别 ASCII 字母词；长 token 可在中间包含 ASCII `'` 或 `-`，但必须以字母开头和结尾；单字母由第二个分支匹配。

[`normalize.TokenizeAndLemmatize`](../internal/etl/normalize/examples.go) 按 token 出现顺序遍历句子，对 token 做 Python `lower()`；lower 后长度 `< 2` 则忽略。每个其余 token 先将表层形加入结果集合，然后严格按下列互斥顺序处理：

1. `low_tok in lemma_lookup`：加入查表结果，不再做后缀猜测；查表结果不会被再次小写或验证。
2. `low_tok in known_headwords`：不猜测后缀。
3. 以 `ies` 结尾且长度 `> 4`：加入 `token[:-3] + 'y'`。
4. 否则以 `es` 结尾且长度 `> 4`：依次加入 `token[:-2]` 和 `token[:-1]`。
5. 否则以 `s` 结尾、不以 `ss` 结尾且长度 `> 3`：加入 `token[:-1]`。
6. 否则以 `ing` 结尾且长度 `> 5`：依次加入 `token[:-3]` 和 `token[:-3] + 'e'`。
7. 否则以 `ed` 结尾且长度 `> 4`：依次加入 `token[:-2]` 和 `token[:-1]`。

返回值是集合，包含表层形与解析/猜测形，无顺序保证。规则不处理双写字母；例如仅靠猜测时 `running` 会产生 `runn` 和 `runne`，需依赖 lemma 查表才得到 `run`。

### 6.7 例句评分

[`normalize.ScoreExampleSentence`](../internal/etl/normalize/examples.go) 按第 6.6 节的规则计算 `word_count`。若词数 `< 4` 或 `> 32`，或 `zh_text.strip()` 为空，立即返回 `(word_count, 0)`。否则基础分为：

| ASCII 英文 token 数 | 基础分 |
| :--- | ---: |
| `7..18` | `90` |
| `5..6` 或 `19..24` | `75` |
| `4` 或 `25..32` | `55` |

若 `en_text[0].isupper()` 为真且最后一个字符是 ASCII `.`/`!`/`?`，再加 `8` 分。这里检查原字符串的第一、最后一个 Unicode 码点，不先修剪；[`pystr.IsUpper`](../internal/etl/pystr/pystr.go) 沿用 Unicode 大写判定。前置拒绝分支避免了对空英文串索引。

### 6.8 稳定键摘要

[`normalize.SHA1Hex`](../internal/etl/normalize/text.go) 精确计算 `SHA-1(UTF-8(text.strip().lower()))`，并返回 `40` 位小写十六进制字符串。`strip()` 和 `lower()` 均是 Python Unicode 语义，不做 NFKC 或内部空白归一化。

### 6.9 为什么保留 Python 兼容语义

语料最初由 Python ETL 定义。空白、分行、大小写和遍历顺序的微小变化都可能改写词义、自然键或首次导入分配的 ID。[黄金文件](../internal/etl/testdata/README.md) 冻结了旧版的输出，作为 Go 回归测试的基准；以下规则解释了为何沿用这些语义。

- **Unicode 空白**：无参数 `str.split()` 识别 Python 定义的 Unicode 空白，包括 U+001C–U+001F、U+0085、U+2028 和 U+2029 等，并合并连续空白、丢弃首尾空白。无参数 `str.strip()` 使用同一类空白；不能把两者简化成仅处理 ASCII space/tab。
- **分行**：`str.splitlines()` 不只识别 `\n`/`\r\n`，还识别 `\r`、`\v`、`\f`、U+001C–U+001E、U+0085、U+2028、U+2029（**不**以 U+001F 分行）；空串返回空列表，末尾分行符不产生额外空行。
- **大小写**：所有 `str.lower()` 与 `str.upper()` 按 Python 的完整 Unicode 映射处理；例如 U+0130 `İ`.lower() 为两个码点 `i̇`（U+0069 U+0307）；希腊大写 sigma 有上下文相关的小写映射。但正则中显式写出的 `[A-Za-z]` 和 `[a-zA-Z0-9]` 始终只是 ASCII。
- **截断与长度**：`[:128]`、`[:255]` 及 `len(str)` 按 Unicode 码点，不按 UTF-8 字节，也不按 grapheme cluster。发布器中 `word_len=min(len(word), 255)` 同样如此（[`publish.upsertWords`](../internal/etl/publish/words.go)）；ManyThings `attribution[:255]` 也如此（[`source.ParseManyThings`](../internal/etl/source/manythings.go)）。
- **NFKC**：仅 [`normalize.NormalizeText`](../internal/etl/normalize/text.go) 做 NFKC，不扩展到词头清洗、键摘要或其他字段。当前 Go 与 `x/text` 使用 Unicode 17.0 数据，与生成黄金文件的 Python 3.15 基线一致。[`normalize.normalizeWithoutStreamLimit`](../internal/etl/normalize/nfkc.go) 不在长组合序列中额外插入 U+034F，也不移除输入中已有的 U+034F。
- **正则边界**：Go 实现沿用原 Python 正则的匹配语义。`\s` 匹配 Unicode 空白；显式字符类仍是 ASCII；`+` 贪婪；`^` 在未开启 `MULTILINE` 时只匹配整个字符串开头；HTML 标签模式的 `[^>]` 包含换行。
- **CSV 与解码**：[`source.dictReader`](../internal/etl/source/csv.go) 复现 `csv.DictReader` 的 CSV 方言：逗号分隔、双引号引用、`doublequote=True`、`skipinitialspace=False`、`strict=False`。支持字段内逗号和换行，允许文件末尾引号未闭合；每字段最多 131,072 个码点。标题原样用作键（不剥 BOM），短行缺列保留缺失状态，多余列单独保留（对应旧版的 `None` 键），重复列名以后列为准，不要求字段数一致。ECDICT、CEFR、lemma 和 ManyThings 都使用 [`source.textReader`](../internal/etl/source/text.go) 将 CRLF 或 CR 转为 LF，并按 UTF-8 的 `errors='replace'` 语义把非法序列替换为 U+FFFD。
- **整数解析**：ECDICT 沿用旧版 `.isdigit()` 再转十进制的两段判断（见第 5.3 节），而不是只匹配 ASCII 数字。旧版 `int()` 对上标数字或超出默认 4,300 位的输入会报错。[`pystr.ParseDigits`](../internal/etl/pystr/pystr.go) 对空串、非十进制数字、超出位数限制或 Go `int` 范围的输入返回 `(0, false)`；解析器再区分报错与频率排名溢出。
- **字典顺序**：[`normalize.ParseECDICTExchange`](../internal/etl/normalize/senses.go) 用有序键值对保留首次插入位置，覆盖值不改顺序，与旧版 `dict` 一致。[`normalize.SplitBilingualSenses`](../internal/etl/normalize/senses.go) 也按各 POS 首次出现的顺序返回词义。旧版 lemma 字典也保留首次插入顺序，但例句对齐只按键查询，不依赖这个顺序。
- **集合顺序**：[`normalize.NormalizeTags`](../internal/etl/normalize/text.go) 输出前明确排序；[`normalize.TokenizeAndLemmatize`](../internal/etl/normalize/examples.go) 返回无序集合。[`publish.upsertExamples`](../internal/etl/publish/examples.go) 依次建立的对齐行没有固定插入顺序，最终关系由唯一键和 upsert 决定。
- **排序**：字符串按 Unicode 码点比较，区分大小写，不按 locale。[`pipeline.revision`](../internal/etl/pipeline/fingerprint.go) 按嵌入 SQL 的相对 POSIX 路径排序；输入指纹 JSON 的对象键也排序（第 8 节）。
- **`exchange_json`**：[`publish.exchangeJSON`](../internal/etl/publish/words.go) 按 `json.dumps(..., ensure_ascii=False)` 的格式序列化非空 `exchange`：保留键的插入顺序，使用 `: ` 和 `, ` 分隔，非 ASCII 字符直接输出。空词形集合写 `NULL`。数据库可能重新序列化；回归测试比较 JSON 内容，而不是数据库返回的字节。
- **种子及管线顺序**：[`seed`](../internal/etl/seed/seed.go) 按 JSON 列表顺序提供语料，[`corpus`](../internal/etl/corpus/corpus.go) 顺序串联迭代器，不预取或重排。首次建库分配的 ID 因此保留了旧版的输入顺序。

## 7. 发布协议与数据库校验

发布器把五张语料表视为一个快照：`words`、`word_senses`、`examples`、`word_example_map`、`daily_quotes`。每张表都有同名的 `_staging` 和 `_old` 变体；表名由代码内固定的 `liveTables` 派生，不接受用户指定的表名。`daily_editions` 与 `dataset_meta` 不参与换表：前者保存不可变的历史刊期引用，后者保存新快照的版本和计数。依据：[`publish.liveTables`](../internal/etl/publish/publish.go)。

### 7.1 连接和会话级互斥锁

[`publish.Open`](../internal/etl/publish/connection.go) 通过 Go MySQL 驱动建立 TCP 连接，TCP 拨号超时 10 秒；取得专用连接（含 MySQL 握手、TLS、认证）和会话设置共用 30 秒截止时间，使用 `utf8mb4` 和 `autocommit=0`，按第 2.3 节设置 TLS。整个运行使用同一条专用 `*sql.Conn`，包括加锁、迁移、发布和校验。

写入命令由 [`publish.Lock`](../internal/etl/publish/connection.go) 在这条连接上取锁，因为 MySQL advisory lock 属于会话而不是事务。锁名为 `CONCAT('ode_etl:', DATABASE())`；`GET_LOCK(..., timeout)` 返回 `0` 时报告 `another ETL run holds the lock`；返回值不是 `0` 或 `1`（包括 `NULL`）时报 `could not acquire the ETL database lock`。建连时预先把会话的 `lock_wait_timeout` 设为 `30` 秒；连接设置的截止时间不限制之后的 `GET_LOCK` 等待。退出时用独立超时上下文执行同名 `RELEASE_LOCK`；释放失败只记日志并关闭连接，不掩盖原始结果。

驱动启用 `InterpolateParams`，通过客户端参数插值执行多行 `INSERT`，不受预处理语句 65,535 个占位符限制。[`publish.batchSQL.each`](../internal/etl/publish/sql.go) 按服务器 `max_allowed_packet`（减 5 字节协议余量）和 1,024,000 字节的软上限分块，保持输入顺序和事务边界。单行可超过软上限，但超过包限制时报错；估算考虑当前会话的 `NO_BACKSLASH_ESCAPES`。

### 7.2 SQL 文件执行和迁移探测

[`publish.applySQLFile`](../internal/etl/publish/migrate.go) 读取 `go:embed` 嵌入的 UTF-8 [schema](../internal/etl/publish/sql/schema.sql) 和 [迁移文件](../internal/etl/publish/sql/migrations/)。[`publish.splitSQL`](../internal/etl/publish/sql.go) 按 `pystr.SplitLines` 逐行扫描，丢弃空行和去空白后以 `--` 开头的整行注释；其余行原样累积。某行去空白后以 `;` 结尾时，用 `\n` 拼接累积行，去首尾空白、移除全部连续尾分号、再次去空白，执行非空结果后清空累积行。不解析字符串或行内注释中的分号，不执行文件末尾没有分号的残留文本。文件内全部语句成功后显式提交一次。

[`publish.Migrate`](../internal/etl/publish/migrate.go) 固定按 `001` 到 `006` 的顺序运行以下探针；探针返回一行即表示待迁移，返回空即跳过：

1. [`001_case_sensitive_headwords.sql`](../internal/etl/publish/sql/migrations/001_case_sensitive_headwords.sql)：`words.word` 存在且排序规则不是 `utf8mb4_bin`。迁移把该列改成 `VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL`。
2. [`002_drop_random_buckets.sql`](../internal/etl/publish/sql/migrations/002_drop_random_buckets.sql)：`word_random_buckets`、`word_random_buckets_staging`、`word_random_buckets_old` 中至少一张存在。迁移 `DROP TABLE IF EXISTS` 三张表。
3. [`003_drop_unused_word_columns.sql`](../internal/etl/publish/sql/migrations/003_drop_unused_word_columns.sql)：`words.rand_key` 存在。迁移同时删除 `idx_cefr_rand`、`rand_key`、`bnc_rank`、`frq_rank`。
4. [`004_add_cefr_source.sql`](../internal/etl/publish/sql/migrations/004_add_cefr_source.sql)：`words` 存在但没有 `cefr_source`。迁移先处理存在但缺列的 `words_old`，在 `cefr` 列之后增加 `cefr_source ENUM('cefrj','octanove','curated','inferred') DEFAULT NULL`，再处理 `words`；动态语句通过 `PREPARE` 执行。
5. [`005_drop_sense_synset_id.sql`](../internal/etl/publish/sql/migrations/005_drop_sense_synset_id.sql)：`word_senses.synset_id` 存在。迁移先从存在该列的 `word_senses_old` 删除它，再从 `word_senses` 删除它。
6. [`006_add_etl_fingerprint.sql`](../internal/etl/publish/sql/migrations/006_add_etl_fingerprint.sql)：`dataset_meta` 存在但没有 `etl_fingerprint`。迁移执行 `ALTER TABLE dataset_meta ADD COLUMN etl_fingerprint CHAR(64) NULL AFTER etl_source_ts`。

发现待迁移且 `init_schema=true` 时，记录 `Applying migration migrations/<文件名>` 并执行对应 SQL。`init_schema=false` 时不改库，报错指出待执行的 SQL：发行包中的 `sql/migrations/<文件名>`，或 API 镜像中的 `/usr/local/share/open-daily-english/sql/migrations/<文件名>`。也可在所选库的 ETL 配置中设置 `etl.init_schema: true` 后运行 `ode-etl --migrate-only`。对 `001`，错误还会注明当前排序规则。

探针均限定 `TABLE_SCHEMA = DATABASE()`：001/003/005 查询 `information_schema.COLUMNS`，002 查询 `information_schema.TABLES` 的表名集合（`LIMIT 1`），004/006 查询存在的 live 表并以 `NOT EXISTS` 检查对应列。空库中的缺表本身不会触发迁移；`init_schema=true` 时探针全部处理后应用 schema（`SET NAMES utf8mb4;` 与七条 `CREATE TABLE IF NOT EXISTS`）。`init_schema=false` 且无待迁移时不执行 schema，因此 `--migrate-only` 即使遇到缺表也可能返回成功。

这些探针只覆盖代码列出的旧结构。例如 `003` 只探测 `rand_key`：若该列已无、但 `bnc_rank` 或 `frq_rank` 仍在，迁移不会运行；`004`、`005` 也以 live 表为探针，因此只有 `_old` 不兼容时不会单独触发。

### 7.3 开始发布：恢复旧快照并复制 staging

[`publish.Publish`](../internal/etl/publish/publish.go) 的顺序固定为：恢复可能中断的历史引用 → 建 staging → 写 words/senses → 写 examples/alignments → 写 quotes → `full` 模式裁剪 → 重算每日候选资格 → 原子换表、恢复历史引用、更新版本 → 删除 `_old`。

进入发布时，[`publish.recoverEditions`](../internal/etl/publish/publish.go) 独立检测词条与名言的恢复条件：同时存在 `words_old` 和 `word_senses_old` 时恢复词条及释义，存在 `daily_quotes_old` 时恢复名言。恢复逻辑见 7.9。

[`publish.createStaging`](../internal/etl/publish/publish.go) 首先执行一条 `DROP TABLE IF EXISTS`，删除五张 `_staging` 和五张 `_old`；随后按 `words`、`word_senses`、`examples`、`word_example_map`、`daily_quotes` 的顺序，对每张 live 表执行 `CREATE TABLE <staging> LIKE <live>` 和 `INSERT INTO <staging> SELECT * FROM <live>`，但 `full` 只建空的 `word_senses_staging`，不复制其旧行。除没有自增列的 `word_example_map` 外，再读取 live 表的 `SHOW CREATE TABLE`，用正则 `\bAUTO_INCREMENT=(\d+)` 找到高水位，匹配到时执行 `ALTER TABLE <staging> AUTO_INCREMENT = <值>`（未匹配则不执行）。该步骤保留自增高水位，避免从 `MAX(id) + 1` 重新分配而复用此前已删除的 ID。整组操作结束后提交；DDL 本身在 MySQL/MariaDB 上也会隐式提交。

因此 `seed` 和 `incremental` 都从完整 live 快照开始并保留未触碰记录；`incremental` 从不删除旧释义；清理停用来源（如 Kaikki）的释义须运行 `full`。

### 7.4 单词和释义 upsert

[`publish.upsertWords`](../internal/etl/publish/words.go) 保持输入顺序，每 `1000` 条刷新一次，尾批也刷新。每批在一个事务内批写词、解析 ID、批写释义，成功后提交；出错则回滚本批并将错误交给外层发布器清理。返回处理的输入条数，不是新增行数。词头去首尾空白后为空时报 `headword must not be empty`。

写 `words` 的值为：去首尾空白后的 `word`；有 `sw` 则沿用，否则用 `normalize.StripWord`；`min(码点数, 255)`；`ipa_uk`；`ipa_us`；`cefr`；仅当 `cefr` 非 NULL 时才写 `cefr_source`；`ngsl_tier`；默认 `0` 的 `collins`、`oxford_3000`；`pos_mask` 为 `0` 时按释义的 POS 重算；`tag_csv`（种子的 `tags` 解码到同一字段）；非空词形集合序列化为 `exchange_json`，为空写 `NULL`。依据：[`publish.flushWords`](../internal/etl/publish/words.go)。

在 `utf8mb4_bin` 排序规则下 `word` 唯一键冲突时，[`publish.insertWords`](../internal/etl/publish/upsert_sql.go) 按下列规则合并；没有列出的 `sw`、`word_len`、`is_daily_eligible` 保留 staging 原值：

```sql
ON DUPLICATE KEY UPDATE
    ipa_uk = COALESCE(VALUES(ipa_uk), ipa_uk),
    ipa_us = COALESCE(VALUES(ipa_us), ipa_us),
    cefr_source = IF(VALUES(cefr) IS NULL, cefr_source, VALUES(cefr_source)),
    cefr = COALESCE(VALUES(cefr), cefr),
    ngsl_tier = COALESCE(VALUES(ngsl_tier), ngsl_tier),
    collins = GREATEST(collins, VALUES(collins)),
    oxford_3000 = GREATEST(oxford_3000, VALUES(oxford_3000)),
    pos_mask = (pos_mask | VALUES(pos_mask)),
    tag_csv = COALESCE(VALUES(tag_csv), tag_csv),
    exchange_json = COALESCE(VALUES(exchange_json), exchange_json)
```

`COALESCE` 只区分 SQL NULL，不把空字符串视为 NULL；新 `cefr` 非 NULL 时，新 `cefr_source` 即使为 NULL 也会覆盖旧值。

写词后用本批所有 `word` 执行 `SELECT id, word ... WHERE word IN (...)`，构造从词头到 ID 的映射；任何词无法解析 ID 时报 `could not resolve headword ID for <word>`。`full` 模式把解析到的所有 ID 加入 `written_words`。

每条输入 sense 是四元组 `(pos, zh_def, en_def, source)`，`sort_order` 是词义在该条记录内的零基下标。唯一键 `(word_id, pos, sort_order)` 冲突时，`zh_def`、`en_def` 仅以非 `NULL` 新值覆盖，`source` 总以新值覆盖；`seed` 和 `incremental` 保留本轮未触碰的旧释义；`full` 从空释义表重建，见第 7.7 节。依据：[`publish.insertSenses`](../internal/etl/publish/upsert_sql.go)。

```sql
ON DUPLICATE KEY UPDATE
    zh_def = COALESCE(VALUES(zh_def), zh_def),
    en_def = COALESCE(VALUES(en_def), en_def),
    source = VALUES(source)
```

### 7.5 例句写入、ID 解析和词例对齐

[`publish.loadAlignment`](../internal/etl/publish/examples.go) 有第一条通过评分的例句时，才流式扫描 staging 的全部 `words(id, word, exchange_json)`，按 `ORDER BY id` 升序构建词头索引和词形映射：

- 精确小写词优先；没有精确小写词时，只有唯一的非小写变体才能提供 ID。有两个及以上非小写变体时不选择 ID，以免误配。
- 所有小写后的键都视为已知词头，包括不能解析 ID 的歧义词。
- 保留上游 lemma 映射供查询，并从 `exchange_json` 建立优先查询的覆盖层。对象键属于 `{'p','d','i','3','r','t','s'}` 且值是字符串时，写入“词形小写 → 词头小写”并覆盖已有映射。词形不修剪、不拆分。同一小写词形被多个词头声称时，ID 最大的词头胜出。
- 格式错误的 JSON 被忽略；合法 JSON 但不是对象（包括数组和 `null`）时报错并中止。依据：[`publish.overrideLemmas`](../internal/etl/publish/examples.go)。

输入例句先调用 `normalize.ScoreExampleSentence`；返回 `score == 0` 时完全跳过。其余保持输入顺序，每 `1000` 条一个事务批次；`ex_count` 是通过评分并尝试写入的数量。每批写入 `source_key`、`en` → `en_text`、`zh` → `zh_text`、评分函数返回的 `word_count`、`source`、`ref_id` → `source_ref_id`、`attribution`、`license`、`audio_url`。`ref_id`、`audio_url` 缺失时写 NULL。依据：[`publish.upsertExamples`](../internal/etl/publish/examples.go)。

`source_key` 冲突时，[`publish.insertExamples`](../internal/etl/publish/upsert_sql.go) 保留 `id` 和 `source_key`，以本次输入刷新其余所有列；缺失的 `source_ref_id`、`audio_url` 清为 NULL。

```sql
ON DUPLICATE KEY UPDATE
    en_text = VALUES(en_text),
    zh_text = VALUES(zh_text),
    word_count = VALUES(word_count),
    source = VALUES(source),
    source_ref_id = VALUES(source_ref_id),
    attribution = VALUES(attribution),
    license = VALUES(license),
    audio_url = VALUES(audio_url)
```

写入后按本批 keys 查询 `id, source_key`。找不到 ID 的 item 被静默跳过对齐。对每个已解析 item，调用 `normalize.TokenizeAndLemmatize`；对每个 token 按上述精确小写词优先规则解析，只在找到非零 ID 时生成 `(word_id, example_id, score)`。随后，无论是否生成新 links，都先删除本批所有已解析 example ID 的旧 `word_example_map`，从而移除在当前词库/lemma 下已失效的猜测，再批量插入新 links；主键冲突时执行 `ON DUPLICATE KEY UPDATE rank_score = VALUES(rank_score)`。批次成功后提交，并在 `full` 模式把已解析的 `source_key` 加入 `written_examples`。返回 `(ex_count, link_count)`；`link_count` 是尝试插入的 link 元组数，同批重复 `source_key` 对应的输入可能产生重复元组（单条输入的 token 已由集合去重），不等同于最终表行数。

### 7.6 名言 upsert

[`publish.upsertQuotes`](../internal/etl/publish/quotes.go) 保持输入顺序；`en`、`zh` 分别去首尾空白，任一为空就跳过。每条写入：以 `normalize.SHA1Hex` 计算的英文 `quote_hash`、英文、中文、`author`（缺省 `Anonymous`）、`category`（缺省 `wisdom`）、`min(英文码点数, 65535)`、`source`、`attribution`、`license`。所有有效名言在同一事务写入并提交，不按 `1000` 条分批；SQL 仍按包大小切分。返回有效输入数；`full` 模式记录其摘要供裁剪使用。

`quote_hash` 冲突时，[`publish.insertQuotes`](../internal/etl/publish/upsert_sql.go) 只覆盖 `zh_quote`、`author`、`category`、`attribution`、`license`；旧 `en_quote`、`char_len`、`source` 保留。

```sql
ON DUPLICATE KEY UPDATE
    zh_quote = VALUES(zh_quote),
    author = VALUES(author),
    category = VALUES(category),
    attribution = VALUES(attribution),
    license = VALUES(license)
```

### 7.7 `full` 模式裁剪及保护条件

只有 `mode == 'full'` 时，发布器分别收集本轮写到的 word ID、example `source_key`、quote hash 并调用 [`publish.pruneFull`](../internal/etl/publish/prune.go)。进入时 `written_words` 或 `written_quotes` 为空，立即报 `a full import must write at least one word and one quote`。

[`publish.pruneRows`](../internal/etl/publish/prune.go) 以 `id > after_id ORDER BY id LIMIT 10000` 分页扫描并在关闭查询 cursor 后删除；word 以 `id` 是否在 `written_words` 判断，example 以 `source_key`，quote 以 `quote_hash`。未写的 words/quotes 只有在没有任何 `daily_editions.word_id/quote_id` 引用时才删除；examples 没有刊期保护。若发现有待删除的 example 且 `written_examples` 为空（原表已经为空则不触发），报 `a full import cannot remove every example`。

裁剪前分别比较词条和例句预定删除数与从 live 复制的行数。已有行且删除数超过一半时，拒绝发布并提示 `--allow-shrink`；恰好一半允许。受刊期保护的词条不计入预定删除数，新增行也不会抵消删除数。

裁剪后，从 live 复制留在暂存词表中、但本轮未写入的刊期保护词的释义，保留这些释义的 ID；本轮写入词的释义使用新 ID。若 live 有释义而重建后无释义，则拒绝发布。API 按 `sort_order`、再按 ID 排序，不暴露释义 ID。

随后删除没有对应 word 或 example 的 `word_example_map` 孤儿。若删除了行且清理后关联表为空，则报 `a full import cannot empty word_example_map_staging`；未删除行时不检查原本是否已空。按复合主键分页清理关联；其余裁剪按包大小拆分删除。每个删除分块单独提交，分块之间检查取消；取消时丢弃暂存表。

### 7.8 每日候选资格重算

裁剪后、换表前，[`publish.recomputeEligibility`](../internal/etl/publish/prune.go) 用下列 SQL 按每段最多 20,000 个 ID 重算 staging 词表的 `is_daily_eligible`，每段单独提交并在段间检查取消。`?` 参数为 `(^|,)(zk|gk|cet4|cet6|ky|kaoyan|ielts|toefl|gre)(,|$)`。双语释义要求同一条 sense 中两列均非 NULL（空串仍是非 NULL）；`cefr_source` 为 NULL 时不能满足 `<> 'inferred'` 这一支。

```sql
UPDATE words_staging w
SET w.is_daily_eligible = CASE
    WHEN (
        w.cefr_source IN ('cefrj', 'octanove', 'curated')
        OR w.oxford_3000 = 1
        OR w.collins >= 1
        OR w.tag_csv REGEXP ?
    ) AND EXISTS (
        SELECT 1 FROM word_senses_staging ws
        WHERE ws.word_id = w.id
          AND ws.zh_def IS NOT NULL
          AND ws.en_def IS NOT NULL
    ) AND (
        EXISTS (
            SELECT 1 FROM word_example_map_staging wem
            WHERE wem.word_id = w.id
        )
        OR w.collins >= 3
        OR (w.cefr IN ('B1', 'B2', 'C1') AND w.cefr_source <> 'inferred')
    )
    THEN 1 ELSE 0
END
WHERE w.id BETWEEN ? AND ?
```

### 7.9 历史刊期恢复、原子换表和版本更新

[`publish.renameTables`](../internal/etl/publish/publish.go) 生成一条 `RENAME TABLE`，按 7.3 的表顺序，每张表依次列出 `<live> TO <old>, <staging> TO <live>`，所有改名放在同一条 DDL 中。此处的“原子”指五组改名作为一条语句同时完成；MySQL DDL 会隐式提交。

改名后立即调用 [`publish.restoreEditions`](../internal/etl/publish/publish.go)，处理 staging 裁剪扫描结束后 API 可能新建的刊期，以及前一次中断后仍引用旧 ID 的刊期：

1. 对 `daily_editions` 中所有 distinct `word_id`，若新 live `words` 缺该 ID，从 `word_senses_old` 插入该 ID 的全部释义。
2. 对 words 和 quotes 分别处理：若新 live 缺 `daily_editions` 引用的 ID，则从对应 `_old` 恢复。插入和读取均显式列出新旧表的共有列（从 `information_schema.COLUMNS` 获取）：忽略旧表独有的列，新表独有的列使用默认值。

恢复不复制例句关联、不重新计算已恢复词的候选资格；`daily_editions` 本身不写入。恢复完成后统计 live `words`、`examples`、`daily_quotes` 行数，分别成为 `word_count`、`example_count`、`quote_count`。然后 upsert `dataset_meta(id=1)`：首个版本写 `version=1`、三个计数、`source_tag` 到 `etl_source_ts`、fingerprint 到 `etl_fingerprint`；已有行则 `version = version + 1` 并覆盖上述五个值。刊期引用修复、计数、版本更新和读回 version 在同一事务内进行；换名成功后此事务不会被取消打断。依据：[`publish.atomicPublish`](../internal/etl/publish/publish.go)。

最后用一条 `DROP TABLE words_old, word_senses_old, examples_old, word_example_map_old, daily_quotes_old` 删除旧快照，并返回版本及计数；版本已提交，删除使用独立的 30 秒超时，不受运行取消影响。删除失败会报出快照已发布但 `_old` 仍残留。删除没有额外的显式 `COMMIT`，但 `DROP TABLE` 是隐式提交的 DDL。

### 7.10 失败清理与崩溃恢复

[`publish.Publish`](../internal/etl/publish/publish.go) 遇到错误（含中断）时，在仍持有锁的会话上使用独立的 30 秒上下文先 `ROLLBACK`，成功后用 `DROP TABLE IF EXISTS` 删除五张 `_staging`。不删除 `_old`：换名成功后，恢复或更新版本仍可能失败。若清理也失败，将 `could not clean up ETL staging tables` 及其原因与原错误一同报告。正在执行的 SQL 批次先完成或回滚，不因取消丢失连接及会话锁；解析、扫描和批次之间会观察取消。

- **换表前崩溃**：live 快照未变；下次开始时清掉遗留 staging/old 后重建。下载缓存和数据库发布是两个独立原子边界。
- **`RENAME` 后、恢复完成前崩溃**：新表已 live，`_old` 保留；下次 `publish.recoverEditions` 按第 7.3 节的条件分别补回刊期引用并提交，然后 `publish.createStaging` 才删除全部 `_old` 并复制当前 live。
- **`RENAME` 后、`dataset_meta` 提交前崩溃**：live 数据已经改变，但 dataset version/fingerprint 可能仍是旧值；下次恢复历史引用并重新发布，最终再递增版本。换表 DDL 与 `dataset_meta` 更新不是同一个可回滚事务。
- **版本提交后、`_old` 删除前崩溃**：live 和元数据已经完成；下次会先恢复历史引用，再在创建 staging 时删除 `_old`。遗留 `_old` 禁止跳过，下次实际导入会重新发布并递增版本（第 8 节）。
- **并发运行**：同一数据库的同名 advisory lock 串行化整个过程；锁随连接断开自动释放。不同数据库的锁名不同，互不阻塞。

### 7.11 发布后数据库校验

[`publish.Verify`](../internal/etl/publish/meta.go) 只读校验数据库，成功返回第 2.5 节的巡检 JSON；失败返回 `publish.VerificationError` 或数据库错误，在下列首个失败项处停止：

1. 查询 `dataset_meta.id=1`；缺行或 `version < 1`：`dataset_meta row missing or version < 1`。
2. 分别检查 `examples`、`daily_quotes`，任一行 `attribution`/`license` 为 `NULL` 或空字符串：`<table> contains rows missing attribution/license`。
3. 统计 live `words`、`examples`、`daily_quotes`。`words` 或 `daily_quotes` 为零时报 `<table> is empty`；`examples` 允许为空。这里不核对实际计数是否等于 `dataset_meta` 中保存的计数。
4. `words` 中没有任何 `is_daily_eligible = 1`：`no daily-eligible word`。
5. `daily_editions` 左连接 words/quotes 后存在孤儿：`daily_editions has a missing word or quote on <edition_date>`。
6. `information_schema.TABLES` 中存在任意五张 `_staging`、五张 `_old`、`word_random_buckets_staging`、`word_random_buckets_old`：`leftover corpus swap table: <name>`。

校验不检查 senses、alignments 是否为空或孤立，不检查 `dataset_meta` 计数一致性，也不检查 live schema/排序规则；也不验证署名或许可文本是否正确，仅按上述 SQL 谓词检查。

## 8. 启动引导、指纹与恢复

### 8.1 引导与 `full` 保护

依据：[`runWith`](../cmd/ode-etl/run.go)、[`publish.DatasetMeta`](../internal/etl/publish/meta.go)、[`pipeline.Runner.bootstrap`](../internal/etl/pipeline/pipeline.go)。

1. `--bootstrap` 取同一个 ETL 锁，先探测迁移及按需建表。查询 `dataset_meta WHERE id = 1` 中的 `version, word_count, example_count, quote_count, etl_source_ts, etl_fingerprint`；无行时版本/计数视为 0，两项 `etl_*` 视为 NULL。
2. **只用 `version == 0` 判断是否种子发布**，不检查语料表是否为空。版本为 0 时调用 `importCorpus`（强制 `seed` 发布，来源标记为 `bootstrap:seed`），重读元数据并返回 `bootstrap: "seeded"`；否则返回 `"initialized"`，不恢复残留换表。仅 `seeded` 且 `verify_after_import` 为 true 时执行后置校验。
3. `upstream_pending` 当且仅当目标模式不是 `seed` 且元数据标记仍为 `bootstrap:seed`；`upstream_mode` 始终回显目标模式。本命令不下载，也不启动后台导入，由调用方安排。普通 `--mode seed` 使用不同的 `mode:seed` 标记。

启用 bootstrap 且写配置是普通文件、命令可执行时，[`internal/bootstrap`](../internal/bootstrap/bootstrap.go) 在 API 启动时监督 `ode-etl --bootstrap` 子进程；写凭据仅由 ETL 读取，不进入 HTTP 进程。若返回 `upstream_pending: true`，API 在后台启动目标模式，成功后立即触发词库重载。锁冲突或同步失败时记日志，可手动重试；没有定时同步。Alpine 镜像的 `/usr/local/bin/ode-etl` 以 `nice -n 10` 执行 `/usr/local/libexec/open-daily-english/ode-etl`。依据：[`Dockerfile.api`](../build/package/Dockerfile.api)。

[`pipeline.validateModeInputs`](../internal/etl/pipeline/pipeline.go)：普通导入在连库前校验实际模式。非 `full` 直接返回；`full` 任一调试上限已配置 就报 `debug row limits would prune the corpus in full mode`。随后，若已配置 Kaikki 路径但不存在或不是普通文件，报 `configured Kaikki JSONL is not an existing regular file: {kaikki}`。允许指向普通文件的符号链接；这一步不检查扩展名、内容完整性或最小词条数。引导可接受目标 `full` 加调试上限或无效 Kaikki 路径，直到实际运行 `full` 才会失败。发布还有第 7 节的裁剪保护。

### 8.2 指纹与跳过条件

依据：[`pipeline.revision`](../internal/etl/pipeline/fingerprint.go)、[`pipeline.fingerprint`](../internal/etl/pipeline/fingerprint.go)、[`publish.UnchangedDataset`](../internal/etl/publish/meta.go)、[`pipeline.importCorpus`](../internal/etl/pipeline/pipeline.go)。

- **管线版本**：[`pipeline.revision`](../internal/etl/pipeline/fingerprint.go) 对嵌入的 SQL（按相对 POSIX 路径排序）做 SHA-256，接着纳入种子 JSON、[`normalize.RulesRevision`](../internal/etl/normalize/text.go) 和 `version.Current()` 的版本及 commit。每项依次写入名称的 UTF-8 字节长度（4 字节无符号大端）、名称的 UTF-8 字节、内容原始字节（无内容长度或分隔符）；结果为小写十六进制。改变归一化规则（包括影响输出的 Unicode 数据更新）时须手动递增 `RulesRevision`。
- **输入指纹**：对象键为 `source_tag`、`mode`、`pipeline_revision`、`upstream_sha256`（按源键排序的实际文件 SHA-256 对象；`seed` 为 `{}`）、`max_upstream_words`、`max_upstream_examples`（即使该模式不用也入指纹，缺省为 null）、`kaikki`。仅 `full` 且配置 Kaikki 时最后一项为 `{"path": <解析符号链接后的绝对路径>, "size": <字节数>, "mtime_ns": <纳秒修改时间>}`，否则为 null。Kaikki 不计算内容摘要；同路径、大小和纳秒修改时间下替换内容可能被视作未变。[`pipeline.encodeFingerprint`](../internal/etl/pipeline/fingerprint.go) 使用与旧版 `json.dumps(document, sort_keys=True, separators=(',', ':'), ensure_ascii=True)` 相同的紧凑编码，对 UTF-8 字节做 SHA-256，输出小写十六进制。认证、TLS、缓存目录、UA、建表与校验开关不直接入指纹；ManyThings pin 只影响获取到的内容。
- **跳过**：在获取及探读上游、连库取锁、迁移/可选建表之后，完整解析前判断。未指定 `--force`，且元数据版本 `>= 1`、`etl_fingerprint` 精确相等、当前 schema 中五张语料表均无 `_staging` 或 `_old` 残留，才返回 `skipped: true` 和元数据中的计数。不核对实际计数，也不更新语料、版本、指纹、来源标记或 `updated_at`；仍可能更新缓存、做迁移和执行后置校验。旧的 `word_random_buckets_*` 不在跳过探测中，由迁移/校验另行识别。

### 8.3 并发、中断与运行成本

- **并发**：同一数据库中遵守协议的写入命令由连接级 `GET_LOCK` 串行化（含跳过判定和后置校验；上游下载和非空探读在取锁前）；它不锁 API 的刊期写入或无锁的 `--verify-only`，也不协调不同数据库共享的缓存目录。参见 [`publish.Lock`](../internal/etl/publish/connection.go)、[`runWith`](../cmd/ode-etl/run.go)。
- **数据库发布中断**：第 7.10 节区分换名前、换名后未提交版本、版本已提交但旧表尚存三种状态。恢复只发生在下一次实际发布；迁移、下载缓存与数据库换表并不是一个事务。
- **下载中断**：同目录 `.part` 只在下载完整且通过适用校验后才替换正式文件；正常异常退出清理临时文件，硬杀可遗留 `.part`，后续不续传；超过 24 小时后在下一次抓取该源时清理。旁车在文件替换后单独原子写入；若中断导致旧旁车仍在，下次抓取会校验摘要，不会复用不匹配的条件头。见 [`source.Fetch`](../internal/etl/source/fetch.go)。
- **本地实测**：MariaDB 12.3 上用真实语料运行，Go `full` 与 `incremental` 均约 **1 分 40 秒至 2 分钟**（同等负载下旧版 Python 用时 **4–7 分钟**），ETL 进程峰值 RSS 约 **170 MB**（优化前约 250 MB）。各阶段耗时会写入进度日志：完整导入中复制 live 词表约 23 秒、写入 77 万词条及释义约 60 秒、例句与关联约 10 秒、裁剪约 6 秒、重算每日候选约 7 秒、换表约 1 秒。旧版移除前曾验证两版真实语料结果一致；以下为当时的计数，当前 `full` 会重建释义和释义 ID：**770,609 个词条、846,446 条释义、27,616 条例句、195,620 条关联**。`Staged …` 统计处理量（曾记录 **770,644 条词记录**），可含重复 upsert，不等于 live 去重后的行数。

源解析按行进行，词条和例句每批 1,000 条；例句关联流式扫描词表，但在内存中保留词头和词形索引，`full` 还保留本次写入键集合：词条 ID 按 65,536 个 ID 一页用位图记录，按需分配；例句和名言仍按业务键记录。部署时须为完整暂存表、索引和写入日志预留磁盘空间。依据：[`publish.Publish`](../internal/etl/publish/publish.go)、[`publish.loadAlignment`](../internal/etl/publish/examples.go)。

## 9. 与旧版 Python ETL 的差异

- **运行与配置**：镜像和发行包使用 Go `ode-etl`，内嵌 SQL 与种子语料。容器外的默认配置从工作目录查找；调试上限和锁超时受 Go `int` 范围限制。`verify-full` 的 CA 文件不接受 OpenSSL 专用的 `TRUSTED CERTIFICATE` 块。
- **CLI 和中断**：新增 `--version`；结果 JSON 的键和值类型不变，但键顺序和空白可能不同。SIGINT 和 SIGTERM 都走取消和清理路径，提交前因取消退出 `130`，不打印堆栈。
- **下载与解析**：下载在改名前同步临时文件，使用第 4.4 节的分阶段超时和代理设置；ManyThings ZIP 不支持 lzma 等额外压缩方式。超出 Go `int` 的 Collins 值在解析阶段报错，不等到数据库写入；超出范围的频率排名只影响 CEFR 推断。
- **发布**：在单一数据库会话中通过客户端参数插值分块执行批量 SQL；换名后刊期引用修复与版本更新在同一事务中完成，取消不会打断该事务。对齐遇到合法但非对象的 `exchange_json` 时返回解析错误，而非旧版的未捕获异常；格式错误的 JSON 仍忽略。
- **升级**：管线版本的计算输入已改变，**升级后的首次 Go 导入会重新发布一次**，即使上游未变；后续仍按第 8.2 节的指纹规则跳过。对已有完整词库，启动引导只做所需迁移，不会因此自动重导。
