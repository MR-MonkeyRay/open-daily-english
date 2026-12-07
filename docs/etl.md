# Open Daily English ETL 行为参考

本文描述 Python `ode-etl` 的实际行为，供 Go 移植和测试使用。ETL 按来源顺序读取并归一化语料，在 MySQL / MariaDB 的暂存表中构建完整快照，再一次换名发布五张语料表并更新版本信标。Go 版有意改变的行为见第 9 节。

- [1. 输入、模式与输出表](#1-输入模式与输出表)
- [2. CLI 与配置](#2-cli-与配置)
- [3. 内置种子语料](#3-内置种子语料)
- [4. 上游清单与下载缓存](#4-上游清单与下载缓存)
- [5. 上游解析器](#5-上游解析器)
- [6. 归一化与 Python 兼容语义](#6-归一化与-python-兼容语义)
- [7. 发布协议与数据库校验](#7-发布协议与数据库校验)
- [8. 启动引导、指纹与恢复](#8-启动引导指纹与恢复)
- [9. Go 移植说明](#9-go-移植说明)

## 1. 输入、模式与输出表

### 1.1 输入链与覆盖顺序

输入为 `etl.yaml`、内置种子、上游下载缓存（非 `seed`）、可选的本地 Kaikki 文件（仅 `full`），以及已有的数据库内容和刊期。目标库须预先创建，发布需要对该库及其暂存/旧表具备 [`scripts/grants.example.sql:23–28`](../scripts/grants.example.sql#L23-L28) 所列的写入和 DDL 权限。输出是发布后的语料、版本元数据与 CLI 结果 JSON。依据：[`main`（scripts/run_etl.py:72–142）](../scripts/run_etl.py#L72-L142)、[`_import_corpus`（scripts/run_etl.py:145–215）](../scripts/run_etl.py#L145-L215)。

| 模式 | 词条及释义（写入顺序） | 例句（写入顺序） | 删除行为 |
| :--- | :--- | :--- | :--- |
| `seed` | `SEED_WORDS`；外部 lemma 映射为空 | `SEED_EXAMPLES` | 不按本次输入裁剪语料；照常替换本次刷新例句的关联。 |
| `incremental` | ECDICT → `SEED_WORDS` | ManyThings → `SEED_EXAMPLES` | 同 `seed`；仍复制并替换整套语料表，不是只写差量。 |
| `full` | ECDICT → Kaikki（配置路径时） → `SEED_WORDS` | ManyThings → `SEED_EXAMPLES` | 裁剪未写入的词条、例句、名言及孤立关联、释义，保护刊期引用；见第 7 节。 |

三种模式的名言均只取 `SEED_QUOTES`，在词条和例句之后写入。非 `seed` 模式按清单顺序取完全部五个远端文件；跳过判断未命中时，先构造 CEFR-J + Octanove 映射，再读 `lemma.en.txt`，随后以惰性迭代器依序消费各来源。词条、释义等不按来源整体去重：实际优先级由逐列 SQL 决定，例如后写的非 NULL IPA 优先，星级取最大值、词性位掩码取并集。所有真正发布都会重新计算整个暂存词表的每日候选资格。依据：[`_import_corpus`（scripts/run_etl.py:154–215）](../scripts/run_etl.py#L154-L215)、[`publish_corpus`（scripts/ode_etl/publisher.py:793–836）](../scripts/ode_etl/publisher.py#L793-L836)。

### 1.2 数据表与列

以下是当前 [`scripts/schema.sql:8–110`](../scripts/schema.sql#L8-L110) 的完整列清单。前五张表按表列出的顺序复制整行并参与换表。表使用 InnoDB、`utf8mb4_unicode_ci`，只有 `words.word` 显式采用 `utf8mb4_bin`。表间关联使用数值 ID，DDL 不声明外键。业务键决定 upsert；已存在的行保留其 ID，各列取值及合并规则见第 5–7 节。

| 表 | 键 | 列与写入方 |
| :--- | :--- | :--- |
| [`words`](../scripts/schema.sql#L11-L32) | PK `id`；UNIQUE `word` | `upsert_words_and_senses` 写 `word`, `sw`, `word_len`, `ipa_uk`, `ipa_us`, `cefr`, `cefr_source`, `ngsl_tier`, `collins`, `oxford_3000`, `pos_mask`, `tag_csv`, `exchange_json`；`recompute_daily_eligibility` 写 `is_daily_eligible`（初始 0）；数据库维护 `id`、`updated_at`。 |
| [`word_senses`](../scripts/schema.sql#L35-L45) | PK `id`；UNIQUE `(word_id, pos, sort_order)` | `upsert_words_and_senses` 写 `word_id`, `pos`, `zh_def`, `en_def`, `source`, `sort_order`；数据库分配 `id`。 |
| [`examples`](../scripts/schema.sql#L48-L60) | PK `id`；UNIQUE `source_key` | `upsert_examples_and_align` 写 `source_key`, `en_text`, `zh_text`, `word_count`, `source`, `source_ref_id`, `attribution`, `license`, `audio_url`；数据库分配 `id`。 |
| [`word_example_map`](../scripts/schema.sql#L63-L70) | PK `(word_id, example_id)` | `upsert_examples_and_align` 写 `word_id`, `example_id`, `rank_score`。 |
| [`daily_quotes`](../scripts/schema.sql#L73-L86) | PK `id`；UNIQUE `quote_hash` | `upsert_quotes` 写 `quote_hash`, `en_quote`, `zh_quote`, `author`, `category`, `char_len`, `source`, `attribution`, `license`；数据库分配 `id`。 |
| [`daily_editions`](../scripts/schema.sql#L89-L97) | PK `edition_date` | `edition_date`, `word_id`, `quote_id`, `server_tz`, `created_at`。ETL 可建表，但不写、删或重映射刊期行；裁剪、恢复和校验时读取其引用。 |
| [`dataset_meta`](../scripts/schema.sql#L100-L110) | PK `id`，仅允许 `1` | `_atomic_publish` 写 `id`, `version`, `word_count`, `example_count`, `quote_count`, `etl_source_ts`, `etl_fingerprint`；数据库维护 `updated_at`。尽管列名为 `etl_source_ts`，值是来源标记 `mode:<mode>` 或 `bootstrap:seed`，不是时间。 |

写入入口（`scripts/ode_etl/publisher.py`）：[`upsert_words_and_senses`（:248–370）](../scripts/ode_etl/publisher.py#L248-L370)、[`upsert_examples_and_align`（:373–514）](../scripts/ode_etl/publisher.py#L373-L514)、[`upsert_quotes`（:517–573）](../scripts/ode_etl/publisher.py#L517-L573)、[`recompute_daily_eligibility`（:676–706）](../scripts/ode_etl/publisher.py#L676-L706)、[`_restore_edition_references`（:709–731）](../scripts/ode_etl/publisher.py#L709-L731)、[`_atomic_publish`（:748–790）](../scripts/ode_etl/publisher.py#L748-L790)。

## 2. CLI 与配置

### 2.1 参数与执行分支

依据：[`parse_args`（scripts/run_etl.py:29–69）](../scripts/run_etl.py#L29-L69)、[`main`（:72–142）](../scripts/run_etl.py#L72-L142)。

| 参数 | 默认值及语义 |
| :--- | :--- |
| `--config PATH` | 取下述默认路径；显式指定时直接构造 `Path`。 |
| `--mode seed\|incremental\|full` | 缺省使用 `etl.mode`；CLI 值区分大小写、不去空白。覆盖发生在 YAML 校验之后，不能绕过无效的 YAML 模式。 |
| `--verify-only` | 默认 false。只连接并执行 `verify_database`，不加锁、不迁移、不建表、不导入。 |
| `--migrate-only` | 默认 false。取锁、探测迁移，且仅在 `init_schema: true` 时应用所需迁移和 schema，然后退出；不恢复换表、不导入、不校验数据。 |
| `--bootstrap` | 默认 false。取锁、迁移/建表，再按第 8 节决定是否写入种子。 |
| `--force` | 默认 false。普通导入跳过指纹匹配判断，不跳过下载校验、模式保护或锁。其他命令接受但忽略（引导的种子发布总是强制）。 |
| `--lock-timeout SECONDS` | 以 Python `int` 转换，默认 `0`（立即尝试）；负数触发用法错误 `--lock-timeout must be at least 0`。只改变 `GET_LOCK` 等待时间。 |
| `-h`, `--help` | argparse 向 stdout 输出帮助后退出 0，不读配置。 |

`--verify-only`、`--migrate-only`、`--bootstrap` 三者互斥；其他参数不属于互斥组。无位置参数。标准 argparse 支持 `--flag=value` 形式的带值选项和无歧义长选项前缀。先解析参数、校验 YAML，再对普通导入校验实际模式，最后连库；三个专用命令绕过普通导入的 `full` 输入检查。连接使用 `utf8mb4`、关闭 autocommit、`DictCursor`，密码转 UTF-8 字节，TLS 未启用时显式传 `False`。依据：[`main`（scripts/run_etl.py:78–114）](../scripts/run_etl.py#L78-L114)、[`connect_mysql`（scripts/ode_etl/publisher.py:84–118）](../scripts/ode_etl/publisher.py#L84-L118)。

### 2.2 默认路径与 YAML 校验顺序

[`default_config_path`（scripts/ode_etl/config.py:82–91）](../scripts/ode_etl/config.py#L82-L91)：若 `/etc/open-daily-english` 是目录，用其下的 `etl.yaml`，即使文件不存在也不回退；否则按 `config.py` 解析后的文件位置定位仓库根目录的 `deployments/configs/`，有 `etl.yaml` 就选它（不要求是普通文件），否则选 `etl.example.yaml`。显式相对路径及配置中的相对数据、密码、CA、Kaikki 路径均以进程工作目录为基准，不相对 YAML 本身，不展开 `~` 或环境变量。

[`load_config`（scripts/ode_etl/config.py:203–278）](../scripts/ode_etl/config.py#L203-L278)、[`_validate_section`（:94–116）](../scripts/ode_etl/config.py#L94-L116)：

1. 路径不存在报 `ETL configuration file not found: {path}`；UTF-8 读取、解码或 `yaml.safe_load` 失败（`OSError` / `UnicodeError` / `yaml.YAMLError`）报 `Invalid ETL configuration file: {path}`，保留异常链。空文件、仅注释或 YAML 顶层 null 都解析为 `None`，视作 `{}`；其他非字典根报 `Top-level YAML root must be a mapping`。
2. 根只允许 `database`、`etl`，均为可省略的 mapping。每个被检查的映射先查未知键，再查 null，最后按解码后的字典顺序查类型。未知键报 `Unknown configuration keys: {joined}`；null 报 `Configuration fields must not be null ({joined_null}); comment out unused optional keys instead`。两处均按键排序并以 `, ` 拼接，带段名前缀（如 `database.tls.`）。
3. 类型要求 `type(value) is expected`，布尔不算整数，不转字符串。错误为 `{prefix}{key} must be {type_label}, got {actual_type_name}`，期望标签为 `a mapping`、`a string`、`an integer` 或 `a boolean`（实际如 `dict`、`str`、`int`、`bool`、`float`）。沿用 PyYAML 标量解释（如未加引号的 `on` 可解析成布尔），不额外拒绝重复键（解码时后值覆盖）。
4. 通过根校验后先处理 `database`（类型 → 端口 → `host`、`name`、`user` → 密码 → TLS），再处理 `etl`（类型 → 模式 → 词条上限 → 例句上限 → 摘要）。本节 YAML 校验错误均为 `ConfigError`。

### 2.3 `database` 字段

依据：[`DatabaseSettings`（scripts/ode_etl/config.py:46–56）](../scripts/ode_etl/config.py#L46-L56)、[`load_config`（:219–242）](../scripts/ode_etl/config.py#L219-L242)。

| 键 | 类型 / 默认 | 检查及处理 |
| :--- | :--- | :--- |
| `host` | 字符串 / `127.0.0.1` | `strip()` 后为空报 `database.host must be non-empty`。 |
| `port` | 整数 / `3306` | 不在 `1..65535` 报 `database.port out of range: {db_port}`。 |
| `name` | 字符串 / `open_daily_english` | `strip()` 后为空报 `database.name must be non-empty`。 |
| `user` | 字符串 / `ode_etl_rw` | `strip()` 后为空报 `database.user must be non-empty`。 |
| `password` | 字符串 / `''` | 原样保留；允许空字符串。 |
| `password_file` | 字符串 / `''` | 原样作路径，空字符串等于不指定。 |
| `tls` | mapping / `{}` | 仅允许下述三个子键。 |

[`_load_password`（scripts/ode_etl/config.py:119–134）](../scripts/ode_etl/config.py#L119-L134)：两个密码字段均非空才报 `database.password and database.password_file cannot both be set`。文件按字节读取并严格用 UTF-8 解码，`OSError` 或 `ValueError`（含解码失败）包装成 `Cannot read database.password_file {password_file!r}`。结尾仅移除一个 `\r\n`（优先）或 `\n`，保留其他换行、孤立 CR、空白与 BOM；若结果为空，报 `database.password_file {password_file!r} is empty`。错误模板中的 `!r` 表示 Python `repr`。

[`_load_tls`、`_ServerNameContext.wrap_socket`（scripts/ode_etl/config.py:137–200）](../scripts/ode_etl/config.py#L137-L200)：`mode`、`ca_file`、`server_name` 若出现均为字符串，不去首尾空白。

- `mode` 默认 `disabled`（显式禁用 TLS）。`skip-verify` 要求 TLS，但不验链或主机名；`verify-full` 要求 TLS 且验链和主机名。两种 TLS 模式最低 TLS 1.2；服务端不支持 TLS 时不回退明文。其他模式报 `Invalid database.tls.mode {mode!r}: use disabled, skip-verify, or verify-full`。
- `ca_file`、`server_name` 仅允许在 `verify-full` 出现，否则即使值是 `''` 也报 `database.tls.{key} requires database.tls.mode verify-full`，先查 `ca_file`。
- CA 默认为系统根证书（省略或空字符串）；非空时仅加载指定 PEM 文件。`load_verify_locations` 抛 `OSError` 或 `ValueError` 时报告 `Cannot load PEM certificates from database.tls.ca_file {ca_file!r}`；加载成功但存储中的 `x509` 计数为 0 时报告 `database.tls.ca_file {ca_file!r} contains no PEM certificates`。
- `server_name` 省略或为空时用连接的 `database.host`；非空时覆盖 `wrap_socket` 的 `server_hostname`（证书名/SNI），不改变 TCP 目标。

### 2.4 `etl` 字段

依据：[`JobSettings`（scripts/ode_etl/config.py:59–71）](../scripts/ode_etl/config.py#L59-L71)、[`load_config`（:244–278）](../scripts/ode_etl/config.py#L244-L278)、[`_validate_mode_inputs`（scripts/run_etl.py:218–226）](../scripts/run_etl.py#L218-L226)。

| 键 | 类型 / 默认 | 检查及处理 |
| :--- | :--- | :--- |
| `mode` | 字符串 / `seed` | `strip()` 后区分大小写，其他值报 `Unsupported etl.mode {mode!r}; expected ['full', 'incremental', 'seed']`。 |
| `data_dir` | 字符串 / `/work/data` | 直接构造 `Path`，不 trim、不预检；空字符串表示当前目录。下载时创建。 |
| `init_schema` | 布尔 / `true` | 控制建表和迁移，false 时仍做迁移探测。 |
| `verify_after_import` | 布尔 / `true` | 普通导入（含跳过）后校验；`--bootstrap` 仅实际发布种子后校验。对另两个专用命令无影响。 |
| `max_upstream_words` | 整数 / 未设置 | `<= 0` 报 `etl.max_upstream_words must be a positive integer`。限制 ECDICT 原始 CSV 数据记录数，而非写入数或下载量；实际模式为 `full` 时禁止设置。 |
| `max_upstream_examples` | 整数 / 未设置 | `<= 0` 报 `etl.max_upstream_examples must be a positive integer`。限制 ManyThings 过滤前读取行数；实际模式为 `full` 时禁止设置。 |
| `kaikki_jsonl_path` | 字符串 / 未设置 | 非空原样构造 `Path`，空字符串等于省略；仅 `full` 使用并检查是否为现有普通文件。解析器按文件后缀选择 gzip。 |
| `http_user_agent` | 字符串 / 未设置 | 非空字符串 `strip()`；空或仅空白最终均用默认 UA。不预校验 HTTP 头值。 |
| `manythings_sha256` | 字符串 / 未设置 | 不 trim；须满足 `re.fullmatch(r'[0-9a-f]{64}', value)`，否则报 `etl.manythings_sha256 must be 64 lowercase hexadecimal characters`。 |

### 2.5 stdout、stderr 与退出码

成功执行时 stdout 仅有一个 JSON 对象加换行（帮助除外）。下表列出全部键，`*_count`、`version`、`dataset_version` 均为 JSON 整数；计数是 live 表行数（跳过时取既有元数据），不是批处理记录数，不返回释义或关联数。依据：[`main`（scripts/run_etl.py:108–142）](../scripts/run_etl.py#L108-L142)、[`_import_corpus`（:171–215）](../scripts/run_etl.py#L171-L215)、[`_unchanged_dataset`、`_bootstrap`（:289–325）](../scripts/run_etl.py#L289-L325)、[`verify_database`（scripts/ode_etl/publisher.py:843–896）](../scripts/ode_etl/publisher.py#L843-L896)。

| 分支 | stdout JSON（示例值） | Python 序列化 |
| :--- | :--- | :--- |
| 普通发布 | `{"dataset_version": 1, "version": 1, "word_count": 36, "example_count": 23, "quote_count": 12}`（两个版本字段相同） | `indent=2, ensure_ascii=False` |
| 普通导入跳过 | `{"skipped": true, "dataset_version": 1, "word_count": 36, "example_count": 23, "quote_count": 12}`（没有 `version`） | 同上 |
| `--verify-only` | `{"status": "OK", "dataset_version": 1, "word_count": 36, "example_count": 23, "quote_count": 12}`（`status` 为固定字符串） | `indent=2, default=str` |
| `--migrate-only` | `{"migrated": true}`（即使无需迁移仍为 true） | 默认 |
| `--bootstrap` | `{"bootstrap": "seeded", "dataset_version": 1, "upstream_pending": true, "upstream_mode": "full"}`（`bootstrap` 为 `seeded` 或 `initialized`，`upstream_pending` 为布尔，`upstream_mode` 为目标模式字符串） | `ensure_ascii=False`，无缩进 |

日志走 stderr，级别 INFO 及以上，格式 `%(asctime)s %(levelname)s [ode-etl] %(message)s`，记录连接目标/用户/模式/配置路径（不打印密码）、迁移、抓取、暂存汇总、跳过或校验结果；也可看到 HTTP 库日志。普通导入和引导的附加校验只写日志。参数错误由 argparse 写 usage 与错误到 stderr；未捕获异常由 Python 写 traceback，不转换成 JSON 错误。

| 退出码 | 条件 |
| :--- | :--- |
| `0` | 成功、成功跳过或显示帮助。 |
| `1` | 配置、模式保护、下载、解析、数据库、校验等未捕获异常；发布后校验出错不会撤回已提交的版本。 |
| `2` | argparse 用法错误：未知/不完整参数、非法模式、非法或负数锁超时、互斥命令组合等。 |
| `75` | `GET_LOCK` 返回 0；捕获 `EtlLockHeldError`，stderr 记 `another ETL run holds the lock`，无结果 JSON。返回 NULL 等其他非 1 值是运行错误，不是 75。 |
| `130`（Unix shell 所见） | Python 默认 SIGINT 抛 `KeyboardInterrupt`；暂存发布中的 `except BaseException` 尝试清理后重抛。CPython/Unix 下调用方可见 SIGINT 终止而非正常 `exit(130)`，shell 通常折算为 130；SIGTERM 无同等清理保证。 |

退出依据：[`parse_args`、`main`（scripts/run_etl.py:29–142）](../scripts/run_etl.py#L29-L142)、[`sys.exit(main())`（:328–329）](../scripts/run_etl.py#L328-L329)、[`etl_lock`（scripts/ode_etl/publisher.py:62–81）](../scripts/ode_etl/publisher.py#L62-L81)、[`publish_corpus`（:805–836）](../scripts/ode_etl/publisher.py#L805-L836)。

## 3. 内置种子语料

[`scripts/ode_etl/seed_corpus.py`](../scripts/ode_etl/seed_corpus.py#L1-L1185) 是无网络启动所需的有序种子语料。文件 GPL 头只适用于代码；语料许可按记录或词义的来源确定，不能把整个文件统一当作 GPL 数据。Go 端导出的 `seed_corpus.json` 必须保留三个顶层列表的源顺序、每个字段及 `null`/空字符串/空对象之间的区别。

### 3.1 `SEED_WORDS`

[`SEED_WORDS`](../scripts/ode_etl/seed_corpus.py#L15-L817) 含 **36** 个词头，固定顺序为：

`serendipity`, `resilient`, `ubiquitous`, `ephemeral`, `pragmatic`, `meticulous`, `eloquent`, `catalyst`, `ambiguous`, `alleviate`, `scrutinize`, `sustainable`, `momentum`, `authentic`, `viable`, `benchmark`, `threshold`, `idempotent`, `hallucination`, `agentic`, `immutable`, `orchestrate`, `curiosity`, `persevere`, `perspective`, `illuminate`, `cultivate`, `concise`, `synthesis`, `empirical`, `journey`, `discover`, `horizon`, `harmony`, `breakthrough`, `collaborate`。

每条词头都显式包含相同的键：

| 字段 | Python 类型 | 语义 |
| :--- | :--- | :--- |
| `word` | `str` | 词头；不预先生成 `sw` 或 `word_len`，发布器在写入时计算。 |
| `ipa_uk`, `ipa_us` | `str` | 英式和美式 IPA；36 条均为字符串。 |
| `cefr` | `str` | 策展的 CEFR 等级。 |
| `cefr_source` | `str` | 36 条均为 `curated`。 |
| `ngsl_tier` | `str \| None` | 23 条为字符串，13 条为 `None`。 |
| `collins` | `int` | Collins 等级数值。 |
| `oxford_3000` | `int` | `0`/`1` 标志。 |
| `tags` | `str` | 已经是逗号分隔的标签文本；发布器将它作为 `tag_csv` 的备用值。 |
| `exchange` | `dict[str, str]` | 有序词形 map；可为空对象，非空时在发布器内序列化为 JSON。 |
| `senses` | `list[tuple[str, str \| None, str \| None, str]]` | 有序 `(pos, zh_def, en_def, source)` 列表。 |

共有 **38** 条词义：34 个词头各 1 条，2 个词头各 2 条。词义 `source` 分布为 `ecdict+oewn` 22 条、`kaikki+oewn` 13 条、`kaikki` 3 条；词义没有单独的 `license` 或 `attribution`；按项目[语料致谢](../README.md#上游开源语料致谢tasl)，ECDICT 为 MIT，Kaikki/Wiktionary 为 CC BY-SA 4.0，Open English WordNet 为 CC BY 4.0。发布器按列表下标生成 `sort_order` `0, 1, ...`，所以列表顺序是数据库契约（[`upsert_words_and_senses`](../scripts/ode_etl/publisher.py#L343-L352)）。

### 3.2 `SEED_EXAMPLES`

[`SEED_EXAMPLES`](../scripts/ode_etl/seed_corpus.py#L819-L1074) 含 **23** 条双语例句，按清单中的 `source_key` 从 `tatoeba_cc0:001` 至 `tatoeba_cc0:023` 排列，不得按文本或词头重排。每条都含以下字符串字段：

- `source_key`：数据库幂等自然键；
- `en`、`zh`：英文和中文例句；
- `source`：23 条均为 `curated_cc0`；
- `ref_id`：从 `cc0-001` 至 `cc0-023`；
- `attribution`：23 条均为 `Open Daily English Curated Bilingual Corpus · CC0 1.0`；
- `license`：23 条均为 `CC0-1.0`。

发布时会用英文/中文内容重新计算 `word_count` 和评分，然后按词头对齐；种子本身不存储评分、对齐 ID 或 `audio_url`。依据：[`upsert_examples_and_align`（scripts/ode_etl/publisher.py:425–514）](../scripts/ode_etl/publisher.py#L425-L514)。

### 3.3 `SEED_QUOTES`

[`SEED_QUOTES`](../scripts/ode_etl/seed_corpus.py#L1076-L1185) 含 **12** 条名言，每条均含字符串字段 `en`、`zh`、`author`、`category`、`source`、`attribution`、`license`。列表顺序与作者如下：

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

名言没有预存自然键；发布器以 `sha1_hex(en)` 生成 `quote_hash`，因此摘要忽略首尾空白，并按 Python Unicode `lower()` 转换大小写（[`upsert_quotes`](../scripts/ode_etl/publisher.py#L529-L557)）。

### 3.4 在三种模式中的位置

[`_import_corpus`](../scripts/run_etl.py#L182-L214) 始终把三个种子列表交给发布器：词头是 ECDICT 与（仅 `full` 且配置了路径时）Kaikki 之后的最后一段；例句是 ManyThings 之后的最后一段；名言仅有种子列表。在无上游下载的 `seed` 模式中，词头和例句列表就是全部输入。

## 4. 上游清单与下载缓存

本节定义 `incremental` 与 `full` 模式所用的上游文件，以及 `data_dir` 中缓存文件的可观察行为。`seed` 模式不调用下载器；模式的编排和来源优先级见第 1 节。

### 4.1 固定清单

`UPSTREAM_MANIFEST` 按下表的插入顺序迭代；当前顺序也是下载顺序。除 ManyThings 外的四个仓库文件由 URL 中的 Git commit 固定，并再以 SHA-256 校验内容；ManyThings 是滚动 URL。来源：[`UPSTREAM_MANIFEST`](../scripts/ode_etl/fetcher.py#L45-L77)（`scripts/ode_etl/fetcher.py:45–77`）。

| 清单键 | `data_dir` 缓存文件 | URL / 固定版本 | SHA-256 | 用途 |
| --- | --- | --- | --- | --- |
| `ecdict` | `ecdict.csv` | `https://raw.githubusercontent.com/skywind3000/ECDICT/39cfb9672c0906b63569e0453c2e6abfb9ab182a/ecdict.csv` | `d1ecbdf9ee2b920afb6f430ca6b6bb9f559588cf0dff86e04bd255f9390843cc` | 词头、双语释义、音标、频率、标签和词形变化。 |
| `ecdict_lemma` | `lemma.en.txt` | `https://raw.githubusercontent.com/skywind3000/ECDICT/39cfb9672c0906b63569e0453c2e6abfb9ab182a/lemma.en.txt` | `e255b097404e3e0052060e2ddf6e15a1414f577071d63d51d2ca0ce9dacee0fc` | 例句对齐所用的“变体 → 词元”表。 |
| `cefrj` | `cefrj.csv` | `https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/d4e45b75b38f27b30dfc5c44d8c571aec7e7092f/cefrj-vocabulary-profile-1.5.csv` | `b0dd3c635f1c9a4fdf1490c7e5b7c48e8bbe55b652ad0c9860a95f98e10ae498` | CEFR-J `A1`–`B2` 分级。 |
| `octanove_c1c2` | `octanove_c1c2.csv` | `https://raw.githubusercontent.com/openlanguageprofiles/olp-en-cefrj/d4e45b75b38f27b30dfc5c44d8c571aec7e7092f/octanove-vocabulary-profile-c1c2-1.0.csv` | `18c33a407f2f89f7b8de9671c6d45fe3ea0bce45e7d2d7dcaab48d73e0f7b380` | Octanove `C1`/`C2` 补充。 |
| `manythings_cmn` | `cmn-eng.zip` | 滚动 URL `https://www.manythings.org/anki/cmn-eng.zip` | 清单中为 `None`；可用配置项 `etl.manythings_sha256` 提供 64 位小写十六进制操作员固定值 | 中英双语例句。 |

Kaikki **不在** `UPSTREAM_MANIFEST` 中；项目[语料致谢](../README.md#上游开源语料致谢tasl)给出上游地址 `https://kaikki.org/dictionary/English/`，但下载器不请求该地址，也没有其 commit、SHA-256 或 ETag 元数据。它只能通过 `etl.kaikki_jsonl_path` 指向已有的本地 JSONL 文件（文件名以 `.gz` 结尾时解压），并且仅由 `full` 模式读取。来源：[`_import_corpus`](../scripts/run_etl.py#L182-L203)（`scripts/run_etl.py:182–203`）、[`_validate_mode_inputs`](../scripts/run_etl.py#L218-L226)（`scripts/run_etl.py:218–226`）。

### 4.2 缓存命名与完整性判定

`fetch_upstream()` 只是返回路径的包装；真正契约由 `fetch_upstream_result()` 实现，返回 `FetchResult(path, sha256)`。默认超时为 `120.0` 秒，默认请求头为：

```text
User-Agent: OpenDailyEnglish-ETL (+https://github.com/MR-MonkeyRay/open-daily-english)
```

依据：[`DEFAULT_USER_AGENT`、`FetchResult`（scripts/ode_etl/fetcher.py:24–43）](../scripts/ode_etl/fetcher.py#L24-L43)、[`fetch_upstream`、`fetch_upstream_result`（:89–129）](../scripts/ode_etl/fetcher.py#L89-L129)。

目标文件为 `data_dir / source.filename`；非直接命中固定缓存时先执行 `data_dir.mkdir(parents=True, exist_ok=True)`；滚动源的元数据文件为在完整文件名后追加 `.etag.json`，例如 `cmn-eng.zip.etag.json`。预期摘要 `expected` 的选择规则是 `source.sha256 or rolling_sha256`；`source.sha256 is None` 才算滚动源。文件摘要由逐字节 SHA-256 和文件描述符上的文件长度（`os.fstat(...).st_size`）构成。来源：[`_fingerprint`](../scripts/ode_etl/fetcher.py#L80-L82)（`scripts/ode_etl/fetcher.py:80–82`）、[`fetch_upstream_result`](../scripts/ode_etl/fetcher.py#L131-L158)（`scripts/ode_etl/fetcher.py:131–158`）。

缓存判定必须保持以下不对称行为：

1. **固定源**：仅当目标存在且 SHA-256 等于清单固定值时，直接返回且完全不发 HTTP 请求；缺失或摘要不符时重新下载。
2. **滚动源且配置了 `manythings_sha256`**：先计算已有目标的摘要，但即使相符也仍发条件请求；相符缓存才有资格携带旧 ETag/Last-Modified。摘要不符的缓存不得发送条件头，必须重新下载并校验，旧文件在成功替换前保留。
3. **滚动源且未固定摘要**：调用前不预先计算缓存摘要；只要目标和有效元数据文件都存在，就可发条件请求。无 pin 时即使缓存内容已被本地改动，仍可能收到 304 并采用改动后的字节。收到合法 `304` 后才读取目标并计算摘要。

每次命中缓存或完成下载都以 INFO 记录 URL、摘要和大小，格式为 `Cached|Downloaded <url>: sha256=<hex> size=<decimal> bytes`。来源：[`_log_source`](../scripts/ode_etl/fetcher.py#L85-L86)（`scripts/ode_etl/fetcher.py:85–86`）、[`fetch_upstream_result`](../scripts/ode_etl/fetcher.py#L131-L137)（`scripts/ode_etl/fetcher.py:131–137`）。

### 4.3 ETag / Last-Modified 协商

只有滚动源会读取 `.etag.json`。必须同时满足：目标文件存在；若有操作员摘要固定值，现有文件摘要与其一致；元数据文件存在。元数据以 UTF-8 JSON 读取；读取失败或 JSON 非法时静默忽略。只有顶层为对象且其中 `url` 与当前 `source.url` **完全相等**时，才分别把为真值的 `etag` 和 `last_modified` 值送为 `If-None-Match` 与 `If-Modified-Since`（不验证类型；无效头值可导致请求出错）。来源：[`fetch_upstream_result`](../scripts/ode_etl/fetcher.py#L141-L158)（`scripts/ode_etl/fetcher.py:141–158`）。

只有在响应状态为 `304` 且本次确实发送了至少一个条件头时，才视为缓存命中；摘要取前面已计算的 `cached`，否则现场计算目标文件。若没有发送条件头，`304` 不走缓存分支，而进入 `raise_for_status()`。来源：[`fetch_upstream_result`](../scripts/ode_etl/fetcher.py#L160-L174)（`scripts/ode_etl/fetcher.py:160–174`）。

滚动源成功收到并安装非 `304` 响应后，覆盖写入以下 JSON；`json.dumps(..., indent=2)` 使用 Python 默认 `ensure_ascii=True`，且写入文本本身没有额外末尾换行。`ETag` 或 `Last-Modified` 缺失时值为 JSON `null`：

```json
{
  "url": "https://www.manythings.org/anki/cmn-eng.zip",
  "etag": "\"example-etag\"",
  "last_modified": null
}
```

元数据写入不是临时文件加原子替换；若写入失败，语料目标可能已经成功替换。来源：[`fetch_upstream_result`](../scripts/ode_etl/fetcher.py#L202-L209)（`scripts/ode_etl/fetcher.py:202–209`）。

### 4.4 HTTP、流式落盘与失败语义

下载使用同步 `httpx.Client`，`follow_redirects=True`，以该标量传入 HTTPX 超时（connect/read/write/pool，并非整次下载总时限），使用配置中去空白后非空的 UA，否则使用上述默认请求头，并以 `GET` 流式读取。所有非缓存命中的响应先执行 `raise_for_status()`；没有重试或下载失败时退回旧缓存的分支。来源：[`fetch_upstream_result`](../scripts/ode_etl/fetcher.py#L139-L174)（`scripts/ode_etl/fetcher.py:139–174`）。

通过 `resp.iter_bytes(chunk_size=131072)` 迭代解码后的响应体字节，末块可更短。临时文件与目标位于同一 `data_dir`，名字形如 `<目标文件名>.<随机串>.part`，以 `delete=False` 建立；写入同时累计 SHA-256 和字节数。写完关闭后先记录 `Downloaded`，再校验预期摘要，最后用 `Path.replace(dest)` 原子替换目标。无论流读取、写入、摘要校验还是替换是否成功，`finally` 都删除尚存的 `.part` 文件。来源：[`fetch_upstream_result`](../scripts/ode_etl/fetcher.py#L175-L200)（`scripts/ode_etl/fetcher.py:175–200`）。

失败契约如下：

- 摘要不符抛出 `ValueError("SHA-256 mismatch for <url>: expected <expected>, got <observed>")`；不替换旧目标，不改旧 `.etag.json`，并删除部分文件。
- DNS、连接、超时、HTTP 状态、流中断等 `httpx` 异常原样向上传播；现有目标保持不变，部分文件删除。
- 创建 `data_dir`、文件 I/O、原子替换、元数据读写的异常除“读取旧元数据时的 `OSError`/`ValueError`”外均向上传播。
- 中断发生在目标 `replace` 之前时，旧缓存或“没有目标”的状态不变；发生在目标替换之后、元数据写入之前时，新语料已经生效，旧元数据仍可能存在。

这些行为由 [`test_digest_mismatch_keeps_prior_cache_and_removes_partial`](../scripts/tests/test_fetcher.py#L58-L85)、[`test_interrupted_download_removes_partial`](../scripts/tests/test_fetcher.py#L113-L127) 和 [`test_fetch_replaces_stale_cache_with_verified_content`](../scripts/tests/test_fetcher.py#L88-L110) 直接锁定。

## 5. 上游解析器

ECDICT、lemma、两份 CEFR CSV 和 ManyThings 文本以 UTF-8 和 `errors='replace'` 打开：非法 UTF-8 字节变为 U+FFFD，而不是拒绝整份输入。CSV 使用 Python `csv.DictReader`，因此必须保留标准 CSV 引号、双引号转义和引号内换行语义。文本规范化、POS 归一、释义拆分、标签、CEFR 推断、例句评分和 SHA-1 的精确定义见第 6 节。

### 5.1 `lemma.en.txt`：变体到词元

`load_lemma_lookup(lemma_file)` 在路径为 `None` 或不存在时返回空字典；若路径存在但不可读，异常向上传播。逐行处理顺序如下：

1. 对整行 `strip()`；以 `;` 开头或不含 `->` 的行跳过。
2. 以第一个 `->` 分为左右两段。
3. 左段以第一个 `/` 分割，仅取之前部分，再 `strip().lower()` 得到 `stem`；空 `stem` 跳过整行。
4. 右段按 `,` 分割；每个形式 `strip().lower()`，非空就执行 `lookup[form] = stem`。

因此同一变体后出现的行覆盖先前值；返回字典保持键第一次插入的位置，但覆盖不改变该位置。来源：[`load_lemma_lookup`](../scripts/ode_etl/fetcher.py#L212-L237)（`scripts/ode_etl/fetcher.py:212–237`）。

### 5.2 CEFR-J 与 Octanove 合并

`load_cefr_map(cefrj_path, octanove_path=None)` 依次处理 `(cefrj_path, 'cefrj')`、`(octanove_path, 'octanove')`；不存在的路径跳过，故必填参数在运行时也可以因不存在而产生空/不完整映射。来源：[`load_cefr_map`](../scripts/ode_etl/fetcher.py#L240-L271)（`scripts/ode_etl/fetcher.py:240–271`）。

每个 CSV 行的词头取 `(row['headword'] or row['word'] or '').strip()`，即 `headword` 为非空字符串时不会回退 `word`；级别取 `(row['CEFR'] or row['cefr'] or '').strip().upper()`。词头为空或级别不在 `A1,A2,B1,B2,C1,C2` 时跳过。词头按 `/` 拆成变体，各自 `strip().lower()`；空变体跳过。

级别序为 `A1 < A2 < B1 < B2 < C1 < C2`。新记录只在键尚不存在，或新级别**严格低于**旧级别时覆盖；相同级别和更高级别都保留旧记录。因此：

- 同一文件重复词头取最低级别；同级取第一次；
- CEFR-J 先读，所以与 Octanove 同级时 CEFR-J 胜出；
- Octanove 若给出严格更低的级别，会覆盖 CEFR-J，并把来源改成 `octanove`。

返回值为 `lowercase_headword -> (level, 'cefrj'|'octanove')`。

### 5.3 ECDICT CSV

`iter_ecdict_csv(csv_path, cefr_map, ngsl_map=None, max_rows=None)` 流式产生供发布器写入的词条。`max_rows` 限制的是从零开始枚举的**原始 CSV 数据行**：在解析、过滤前检查 `idx >= max_rows`，标题行不计数，被 `DictReader` 跳过的空记录不计数；已返回但被业务规则过滤的记录仍消耗额度。`ngsl_map` 为 falsy（包括空字典）时换为空字典；当前主流水线没有传入该参数。来源：[`iter_ecdict_csv`](../scripts/ode_etl/fetcher.py#L274-L348)（`scripts/ode_etl/fetcher.py:274–348`）、[`_import_corpus`](../scripts/run_etl.py#L187-L193)（`scripts/run_etl.py:187–193`）。

实际读取的 CSV 列为 `word`、`definition`、`translation`、`phonetic`、`collins`、`oxford`、`bnc`、`frq`、`tag`、`exchange`；ECDICT 的 `pos` 列不直接读取，POS 完全由双语释义行推导。

逐行规则：

1. `word = (row.get('word') or '').strip()`；空词或 Python 字符数 `> 96` 跳过，恰好 96 保留。
2. `sw = strip_word(word)`；空 `sw` 跳过。
3. `split_bilingual_senses(definition, translation, source='ecdict')`；结果为空跳过。该函数还决定 sense 顺序和 POS；详见规范化一节。
4. `phonetic` 经 `normalize_text()`；非空时执行 `f'/{phonetic.strip("/")}/'` 写入 `ipa_uk`，否则为 `None`。`ipa_us` 恒为 `None`。这里只剥离首尾 `/`，并不验证 IPA；例如只含 `/` 的规范化值会得到 `//`。
5. `collins`、`bnc`、`frq` 各自读取原始字段（缺失或假值变为 `''`）；只有 `raw.isdigit()` 为真时才执行 `int(raw)`，否则为 `0`。没有先 `strip()`，也不把 Collins 星级钳制在 0–5。这里的 `str.isdigit()` 是 Unicode 判定，并非 ASCII 正则：全角和部分其他十进制数字可被 `int()` 接受；`²` 等字符会让 `isdigit()` 为真、随后却令 `int()` 抛出 `ValueError`。`oxford_3000` 仅当 `oxford.strip() == '1'` 时为 `1`，否则为 `0`。
6. 查表键为原始已去首尾空白词头的 `word.lower()`。`ngsl_tier = ngsl_map.get(word_key)`，随后由 `normalize_tags(tag, ngsl_tier)` 生成 `tag_csv`。
7. 若 `cefr_map[word_key]` 存在，原样采用其 `(cefr, cefr_source)`；否则调用 `infer_cefr_level(None, bnc, frq, collins, tags_csv)`，有结果时来源为 `inferred`，无结果时二者均为 `None`。
8. `exchange = parse_ecdict_exchange(row.get('exchange'))`；`pos_mask = compute_pos_mask(s[0] for s in senses)`。

每个产出对象的键如下。黄金文件中的记录按产出顺序排列，JSON 对象键按名称排序：

```text
word, sw, word_len, ipa_uk, ipa_us, cefr, cefr_source, ngsl_tier,
collins, oxford_3000, pos_mask, tag_csv, exchange, senses
```

其中 `word_len = len(word)` 是 Unicode code point 数；`exchange` 是字典；`senses` 是 `(pos, zh_def, en_def, source)` 元组列表。来源：[`iter_ecdict_csv`](../scripts/ode_etl/fetcher.py#L333-L348)（`scripts/ode_etl/fetcher.py:333–348`）。

### 5.4 Kaikki JSONL / JSONL.GZ

`iter_kaikki_jsonl(jsonl_path, max_rows=None)` 仅当路径最终 suffix **恰好**为 `.gz` 时用 `gzip.open(..., 'rb')`，否则作为未压缩二进制文件打开；每个经二进制 `bytes.strip()` 后非空的物理行原样交给 `orjson.loads()`（无 UTF-8 替换），坏 JSON、坏 gzip 或 I/O 异常均向上传播。`max_rows` 限制的是**已产出记录数**，每次取出一行后、解析前检查；空行和所有被过滤行不消耗额度。来源：[`iter_kaikki_jsonl`](../scripts/ode_etl/fetcher.py#L351-L376)（`scripts/ode_etl/fetcher.py:351–376`）。

仅接受 `obj.get('lang_code') == 'en'`；缺失视为不匹配。JSON 对象和内部字段形状没有预校验；合法 JSON 但类型不符可能抛出异常。词头取 `(obj.get('word') or '').strip()`，随后计算 `sw`；`sw` 为空或 Python 字符数 `> 96` 跳过。POS 取 `canonicalize_pos(obj.get('pos') or 'n')`。

音标严格按 `sounds` 原顺序填槽：

1. 没有 truthy `ipa` 的 sound 跳过；`tags` 的每个元素执行 `lower()` 后组成集合。
2. tags 含 `received-pronunciation` 或 `uk`：只尝试 `ipa_uk = ipa_uk or ipa`。
3. 否则，tags 含 `general-american` 或 `us`：只尝试 `ipa_us = ipa_us or ipa`。
4. 否则把同一 IPA 分别填入仍为空的 UK、US 槽。

因此每个槽“先到先得”，无标签音标若先出现并填满两槽，后面的明确 UK/US 音标不会覆盖。IPA 原样保留，不经 `normalize_text()`，也不增删 `/`。来源：[`iter_kaikki_jsonl`](../scripts/ode_etl/fetcher.py#L382-L397)（`scripts/ode_etl/fetcher.py:382–397`）。

中文翻译遍历 `translations` 原顺序，仅接受 `code` 为 `zh` 或 `cmn` 且 `word` truthy 的项；`word` 经 `normalize_text()`，按规范化后的完整字符串去重并保持第一次顺序。收集阶段不限数量，最终只用前 5 条，以全角分号 `；` 连接。来源：[`iter_kaikki_jsonl`](../scripts/ode_etl/fetcher.py#L398-L404)（`scripts/ode_etl/fetcher.py:398–404`）。

英文释义遍历 `senses` 原顺序；在每个 sense 的 `glosses` 中选第一条“规范化后非空且尚未收录”的 gloss，然后立即处理下一个 sense。若前一 gloss 是重复项，会继续试该 sense 的下一条。保持第一次顺序且最多收集 3 条，以 `; ` 连接。中英文均为空时整条记录跳过。来源：[`iter_kaikki_jsonl`](../scripts/ode_etl/fetcher.py#L405-L416)（`scripts/ode_etl/fetcher.py:405–416`）。

产出记录固定为：`word`、`sw`、`word_len`、上述 `ipa_uk`/`ipa_us`；`cefr`、`cefr_source`、`ngsl_tier` 均为 `None`；`collins=0`、`oxford_3000=0`；`pos_mask` 仅由该条 POS 计算；`tag_csv=None`、`exchange={}`；且只有一个 sense：

```text
(pos, '中文1；…；中文5' or None, 'English 1; English 2; English 3' or None, 'kaikki')
```

来源：[`iter_kaikki_jsonl`](../scripts/ode_etl/fetcher.py#L418-L441)（`scripts/ode_etl/fetcher.py:418–441`）。

### 5.5 ManyThings ZIP / TSV

`iter_manythings_bilingual(path, max_rows=None)` 在路径 suffix **恰好**为 `.zip` 时按 ZIP 处理，否则按普通 UTF-8 TSV 文本处理。ZIP 按 `ZipFile.namelist()` 原顺序选择第一个名字以小写 `.txt` 结尾且 `name.lower()` 不含 `about` 的成员；找不到时不产生记录。只读该一个成员，其余候选忽略；成员路径和压缩方式不另作限制。ZIP/成员/文本错误向上传播。来源：[`iter_manythings_bilingual`](../scripts/ode_etl/fetcher.py#L444-L508)（`scripts/ode_etl/fetcher.py:444–508`）。

逐物理行处理；`max_rows` 在所有解析和过滤前按从零开始的原始行号检查，所以空行、坏行、低分行和重复行均消耗额度。每行先 `rstrip('\r\n')`，再按所有 `\t` 分割；不足两列跳过，多余列除第三列外忽略。第一、二列分别经 `normalize_text()` 得到 `en_text`、`zh_text`；存在第三列时也规范化为 `raw_attr`，否则为空字符串。

随后调用 `score_example_sentence(en_text, zh_text)`，只使用返回的 `score`；`score == 0` 跳过。对通过评分的英文调用 `sha1_hex(en_text)`；同一次解析中已见过同一摘要则跳过。去重只看规范化英文、不看中文和 attribution；低分行不会先占用摘要。`seen` 的作用域仅为本次 `_parse_stream`，即一次迭代调用。来源：[`iter_manythings_bilingual._parse_stream`](../scripts/ode_etl/fetcher.py#L458-L475)（`scripts/ode_etl/fetcher.py:458–475`）。

每条产出记录如下。自带非空第三列时原样采用其规范化结果；否则使用固定后备署名。`attribution[:255]` 按 Python Unicode code point 截断：

```text
source_key = "manythings:" + sha1_hex(en_text)[:24]
en          = en_text
zh          = zh_text
source      = "manythings"
ref_id      = sha1_hex(en_text)[:12]
attribution = (raw_attr or "Tatoeba / ManyThings.org Bilingual Corpus · CC BY 2.0 FR")[:255]
license     = "CC-BY-2.0-FR"
```

来源：[`iter_manythings_bilingual._parse_stream`](../scripts/ode_etl/fetcher.py#L476-L485)（`scripts/ode_etl/fetcher.py:476–485`）。

## 6. 归一化与 Python 兼容语义

Go 实现必须把本节规则当作可测试的输入—输出契约，而不是依赖 Go 标准库“大致等价”的默认行为。本节的直接依据是 [`scripts/ode_etl/normalizer.py`](../scripts/ode_etl/normalizer.py)。

### 6.1 POS 规范名与位掩码

[`POS_BIT_MAP`](../scripts/ode_etl/normalizer.py#L14-L24) 将九个规范 POS 映射为位：`n=1`、`v=2`、`adj=4`、`adv=8`、`prep=16`、`pron=32`、`conj=64`、`interj=128`、`phrase=256`。

[`POS_ALIAS_MAP`](../scripts/ode_etl/normalizer.py#L26-L77) 的完整别名映射如下：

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

[`_first_pos_label`](../scripts/ode_etl/normalizer.py#L108-L110) 先对输入做 `strip().lower()`，再用 `re.split(r'[\s&/]+', ...)[0]` 取复合标签的第一段，最后去掉末尾的任意个 `.`。因此 `vt. & vi.` 得到 `vt`，`adj. / adv.` 得到 `adj`。

[`canonicalize_pos`](../scripts/ode_etl/normalizer.py#L113-L125) 的顺序是：

1. `strip().lower().rstrip('.')`；
2. 若剩余文本含 `&` 或 `/`，取 `_first_pos_label` 并查别名表，未知时回退为 `n`；
3. 否则直接查别名表；未知且含空格时回退为 `phrase`，其他未知值（包括空字符串）回退为 `n`。

[`compute_pos_mask`](../scripts/ode_etl/normalizer.py#L128-L141) 按输入迭代顺序规范每个 POS，将对应位逐个按位或；未收录的规范值按 `0` 处理。实际上 `canonicalize_pos` 当前总会产生表内值。

### 6.2 文本、词头与标签

#### `strip_word`

[`strip_word`](../scripts/ode_etl/normalizer.py#L85-L94) 使用 `re.sub(r'[^a-zA-Z0-9]+', '', word)` 删除所有非 ASCII 英文字母或数字，再做 Python `str.lower()`，最后按 Unicode 码点取前 `128` 个字符。例如 `Co-operate! -> cooperate`、`AI-2026 -> ai2026`；非 ASCII 字母在转小写之前已被删除。

#### `normalize_text`

[`normalize_text`](../scripts/ode_etl/normalizer.py#L97-L105) 对 `None` 或任何假值返回 `''`；其他输入严格按下列顺序处理：

1. `unicodedata.normalize('NFKC', text)`；
2. 将两个字符的转义序列（反斜杠 + `n`，Python 源码写作 `'\\n'`）替换为真实换行，删除两个字符的转义序列（反斜杠 + `r`）；这一步不是直接删除 U+000D；
3. 用 `re.sub(r'<[^>]+>', '', ...)` 删除 HTML 样式标签；`[^>]` 可跨换行，从 `<` 到下一个 `>` 全部删除（`<>` 不匹配）；
4. 用 Python `splitlines()` 分行；每行用无参数 `split()` 按 Unicode 空白切分，再用单个 ASCII 空格连接；
5. 丢弃空行，用 `\n` 连接余下各行，不保留首尾换行。

#### `normalize_tags`

[`normalize_tags`](../scripts/ode_etl/normalizer.py#L218-L240) 创建集合：若 `tag_raw` 为真，对其 `strip().lower()` 后用 `re.split(r'[\s,|]+', ...)` 切分，丢弃空 token；若 `ngsl_tier` 为真，将 `ngsl_tier.lower()` 原样加入（不 `strip`、不再切分）。集合去重后按 Python 字符串默认顺序 `sorted()`，用逗号连接，再按 Unicode 码点取前 `128` 个字符。空集合返回 `None`，否则即使截断落在 tag 或逗号中间也直接返回截断结果。

### 6.3 ECDICT 变形字段

[`parse_ecdict_exchange`](../scripts/ode_etl/normalizer.py#L144-L156) 对 `None` 或空字符串返回空字典。否则以 `/` 切段：不含 `:` 的段忽略；其他段仅在第一个 `:` 处分成键值，两端分别 `strip()`；键或值为空则忽略。重复键由后值覆盖，但 Python `dict` 保留该键首次插入的位置。函数不校验键名，也不拆分一个键对应的多个词形。

### 6.4 双语词义拆分

[`split_bilingual_senses`](../scripts/ode_etl/normalizer.py#L159-L215) 返回 `(pos, zh_def, en_def, source)` 四元组列表，其中默认 `source='ecdict'`。流程如下：

1. 英文 `definition_raw` 和中文 `translation_raw` 分别先经 `normalize_text`。
2. 先注册中文行，再注册英文行；共用一个 `pos_order`，因此输出 POS 顺序是“中文首次出现顺序，再补英文新 POS 的首次出现顺序”。
3. 行以 `[` 开头且任何后续位置含 `]` 时整行跳过。
4. POS 行正则为 `^([a-zA-Z]{1,10}(?:\.?\s*[&/]\s*[a-zA-Z]{1,10})*)\.\s*(.+)$`。它要求行首是 1–10 个 ASCII 字母，可跟任意个由 `&` 或 `/` 连接的同类标签，整个标签后必须有 `.`，且点后至少一个字符。
5. 正则匹配且第一个 POS 标签在别名表时，用 `canonicalize_pos`，gloss 取第二组并 `strip()`。正则匹配但标签未知时（例如 `etc.`、`esp.`），整行 `strip()` 作为 gloss，POS 为 `n`。
6. 不匹配时，若整行含 ASCII 空格且 Python `len(line) < 25`，POS 为 `phrase`；否则为 `n`。gloss 为 `line.strip()`。
7. 空 gloss 丢弃。每种语言在同一 POS 桶内按首次出现顺序去重（字符串全等判断）。
8. 若注册结束后 `pos_order` 仍为空，但任一归一化文本非空，返回单条 `('n', zh_norm or None, en_norm or None, source)`。这会保留“只有一行且形如 `[网络] 旅途`”的注释文本；但同类行与其他有效词义并存时会被第 3 步丢弃。两侧均空时返回空列表。
9. 每个 POS 产生一条词义：中文桶用全角分号 `；` 连接，英文桶用 `; ` 连接；缺失的一侧为 `None`。

例如，只传中文 `[网络] 旅途` 得到 `[('n', '[网络] 旅途', None, 'ecdict')]`。英文 `imp. & p. p. of Abase` 的首个 POS 为 `imp`，结果是 `('v', None, 'p. of Abase', 'ecdict')`，不会吞掉第二个 `p.`。依据：[`test_split_bilingual_senses_keeps_unknown_leading_words`、`test_split_bilingual_senses_keeps_annotation_only_glosses`（scripts/tests/test_etl.py:104–118）](../scripts/tests/test_etl.py#L104-L118)。

### 6.5 CEFR 推断

[`infer_cefr_level`](../scripts/ode_etl/normalizer.py#L243-L286) 先处理显式等级：只要 `explicit_cefr` 为真，对其直接 `upper()`（不 `strip`）；值为 `A1/A2/B1/B2/C1/C2` 时立即返回，否则继续推断。

`best_rank` 是 `bnc_rank` 和 `frq_rank` 中所有 `> 0` 值的最小值；都不大于 `0` 时为 `0`。`tags_csv` 为真时仅用逗号直接切成集合，不修剪、不转小写；否则为空集合。之后严格按以下优先级返回：

1. 含 `zk`，或 `1 <= best_rank <= 1000`，或 `collins == 5`：仅当 `1 <= best_rank <= 500` 返回 `A1`，否则返回 `A2`。因此只有 `zk`/Collins 5 但无有效 rank 时是 `A2`。
2. 含 `gk` 或 `cet4`，或 `1000 < best_rank <= 3500`，或 `collins == 4`：`B1`。
3. 含 `cet6`/`ky`/`kaoyan`，或 `3500 < best_rank <= 8000`，或 `collins == 3`：`B2`。
4. 含 `ielts`/`toefl`，或 `8000 < best_rank <= 16000`，或 `collins == 2`：`C1`。
5. 含 `gre`，或 `16000 < best_rank <= 35000`，或 `collins == 1`：`C2`。
6. 其他情况返回 `None`。

上述是有顺序的 `if` 链，因此冲突信号总是较早的分支胜出，不是选“更高”或“更低”等级。

### 6.6 分词与词形还原

[`_WORD_TOKEN_RE`](../scripts/ode_etl/normalizer.py#L82) 为 `[A-Za-z][A-Za-z'-]*[A-Za-z]|[A-Za-z]`：只识别 ASCII 字母词；长 token 可在中间包含 ASCII `'` 或 `-`，但必须以字母开头和结尾；单字母由第二个分支匹配。

[`tokenize_and_lemmatize`](../scripts/ode_etl/normalizer.py#L289-L328) 以正则 `finditer` 顺序遍历句子，对 token 做 Python `lower()`；lower 后长度 `< 2` 则忽略。每个其余 token 先将表层形加入结果集合，然后严格按下列互斥顺序处理：

1. `low_tok in lemma_lookup`：加入查表结果，不再做后缀猜测；查表结果不会被再次小写或验证。
2. `low_tok in known_headwords`：不猜测后缀。
3. 以 `ies` 结尾且长度 `> 4`：加入 `token[:-3] + 'y'`。
4. 否则以 `es` 结尾且长度 `> 4`：依次加入 `token[:-2]` 和 `token[:-1]`。
5. 否则以 `s` 结尾、不以 `ss` 结尾且长度 `> 3`：加入 `token[:-1]`。
6. 否则以 `ing` 结尾且长度 `> 5`：依次加入 `token[:-3]` 和 `token[:-3] + 'e'`。
7. 否则以 `ed` 结尾且长度 `> 4`：依次加入 `token[:-2]` 和 `token[:-1]`。

返回值是集合，包含表层形与解析/猜测形，无顺序保证。规则不处理双写字母；例如仅靠猜测时 `running` 会产生 `runn` 和 `runne`，需依赖 lemma 查表才得到 `run`。

### 6.7 例句评分

[`score_example_sentence`](../scripts/ode_etl/normalizer.py#L331-L353) 用 `_WORD_TOKEN_RE.findall(en_text)` 计算 `word_count`。若词数 `< 4` 或 `> 32`，或 `zh_text.strip()` 为空，立即返回 `(word_count, 0)`。否则基础分为：

| ASCII 英文 token 数 | 基础分 |
| :--- | ---: |
| `7..18` | `90` |
| `5..6` 或 `19..24` | `75` |
| `4` 或 `25..32` | `55` |

若 `en_text[0].isupper()` 为真且最后一个字符是 ASCII `.`/`!`/`?`，再加 `8` 分。这里检查原字符串的第一、最后一个 Unicode 码点，不先修剪；Python `isupper()` 是 Unicode-aware。前置拒绝分支避免了对空英文串索引。

### 6.8 稳定键摘要

[`sha1_hex`](../scripts/ode_etl/normalizer.py#L356-L358) 精确计算 `SHA-1(UTF-8(text.strip().lower()))`，并返回 `40` 位小写十六进制字符串。`strip()` 和 `lower()` 均是 Python Unicode 语义，不做 NFKC 或内部空白归一化。

### 6.9 Go 端必须显式复制的 Python 语义

以下行为会改变规则输出、数据库内容或测试黄金文件：

- **Unicode 空白**：无参数 `str.split()` 识别 Python 定义的 Unicode 空白，包括 U+001C–U+001F、U+0085、U+2028 和 U+2029 等，并合并连续空白、丢弃首尾空白。无参数 `str.strip()` 使用同一类空白；不能把两者简化成仅处理 ASCII space/tab。
- **分行**：`str.splitlines()` 不只识别 `\n`/`\r\n`，还识别 `\r`、`\v`、`\f`、U+001C–U+001E、U+0085、U+2028、U+2029（**不**以 U+001F 分行）；空串返回空列表，末尾分行符不产生额外空行。
- **大小写**：所有 `str.lower()` 与 `str.upper()` 按 Python 的完整 Unicode 映射处理；例如 U+0130 `İ`.lower() 为两个码点 `i̇`（U+0069 U+0307）；希腊大写 sigma 有上下文相关的小写映射。但正则中显式写出的 `[A-Za-z]` 和 `[a-zA-Z0-9]` 始终只是 ASCII。
- **截断与长度**：`[:128]`、`[:255]` 及 `len(str)` 按 Unicode 码点，不按 UTF-8 字节，也不按 grapheme cluster。发布器中 `word_len=min(len(word), 255)` 同样如此（[`upsert_words_and_senses`](../scripts/ode_etl/publisher.py#L305-L329)）；ManyThings `attribution[:255]` 也如此（[`iter_manythings_bilingual`](../scripts/ode_etl/fetcher.py#L473-L484)）。
- **NFKC**：仅 `normalize_text` 明确调用 `unicodedata.normalize('NFKC')`。不应将 NFKC 悄然扩展到 `strip_word`、键摘要或其他字段。
- **Python `re`**：按原正则语义复制。`\s` 默认是 Unicode 空白；显式字符类仍是 ASCII；`+` 贪婪；`^` 在这些未开启 `MULTILINE` 的正则中只匹配整个字符串开头；`_HTML_TAG_RE` 的 `[^>]` 包含换行。
- **CSV 与解码**：ECDICT 和 CEFR CSV 通过 `csv.DictReader` 解析，因此必须支持引号字段、字段内逗号、双引号转义和引号字段内换行。默认逗号分隔、双引号引用、`doublequote=True`、`skipinitialspace=False`、`strict=False`；标题原样用作键（不剥 BOM），短行缺列为 `None`，多列归到 `None` 键，重复列名以后列为准，不要求字段数一致。文本流默认通用换行转换（CRLF 或 CR → LF），文件以 UTF-8 `errors='replace'` 解码，非法字节变为 U+FFFD，不报错（[`load_cefr_map`](../scripts/ode_etl/fetcher.py#L244-L278)、[`iter_ecdict_csv`](../scripts/ode_etl/fetcher.py#L281-L348)）。ManyThings 解压文本与备用本地文本也用 `errors='replace'`（[`iter_manythings_bilingual`](../scripts/ode_etl/fetcher.py#L486-L508)）。
- **整数解析**：ECDICT 的 `collins`/`bnc`/`frq` 仅在字符串 `.isdigit()` 为真时交给 `int()`，否则为 `0`（[`iter_ecdict_csv`](../scripts/ode_etl/fetcher.py#L315-L320)）。必须测试与 Python 完全一致的字符集，而不是笼统地用 Go 的整数解析。特别是 Python `.isdigit()` 并非 ASCII-only：某些 Unicode 十进制数字也可被 `int()` 接受；另一些字符（如上标数字）`.isdigit()` 为真却会使 `int()` 抛 `ValueError`。符号、空白、下划线、小数点会在 `.isdigit()` 阶段被拒绝；Python 还可能对过长的十进制转换抛 `ValueError`（默认上限 4,300 位，可由解释器配置）。
- **字典顺序**：Python `dict` 按首次插入顺序迭代；已有键被覆盖不改变位置。这会影响 `parse_ecdict_exchange` 的结果顺序以及后续 JSON 文本。`split_bilingual_senses` 另用明确的 `pos_order` 保留首见顺序。
- **集合顺序**：Python `set` 迭代顺序不是契约，且可受进程 hash seed 影响。`normalize_tags` 在输出前明确 `sorted()`；`tokenize_and_lemmatize` 则返回无序集合，发布器依次建立的对齐行的插入顺序不稳定，但由唯一键与 upsert 后的关系集合应一致（[`upsert_examples_and_align`](../scripts/ode_etl/publisher.py#L475-L498)）。
- **`sorted()` 顺序**：字符串按 Unicode 码点逐个比较，大小写敏感，不按 locale。文件指纹还按相对路径的 POSIX 字符串排序（[`_pipeline_revision`](../scripts/run_etl.py#L226-L240)），上游摘要 map 在指纹 JSON 中也按键排序（[`_etl_fingerprint`](../scripts/run_etl.py#L243-L269)）。
- **`exchange_json`**：非空 `exchange` 用 `json.dumps(ex_dict, ensure_ascii=False)` 生成，空字典和其他假值写 `NULL`（[`upsert_words_and_senses`](../scripts/ode_etl/publisher.py#L305-L329)）。默认设置保留字典顺序，键值分隔符为 `: `，成员分隔符为 `, `，非 ASCII 字符直接输出。Go 对等性测试应比较 JSON 语义；数据库可能重新序列化 JSON，不应将数据库返回字节当成 Python 序列化的保证。
- **种子及管道顺序**：列表按源码顺序迭代；`itertools.chain` 不预取或重排。首次建库 ID 受该顺序影响，Go 种子 JSON 与解析器不得通过 map 重排记录。

## 7. 发布协议与数据库校验

发布器把五张语料表视为一个快照：`words`、`word_senses`、`examples`、`word_example_map`、`daily_quotes`。每张表都有同名的 `_staging` 和 `_old` 变体；表名是代码内固定的 `CorpusTables`，不接受用户指定的表名。`daily_editions` 与 `dataset_meta` 不参与换表：前者保存不可变的历史刊期引用，后者保存新快照的版本和计数。（`scripts/ode_etl/publisher.py:33-55`，`CorpusTables`、`_LIVE`、`_STAGING`、`_OLD`）

### 7.1 连接和会话级互斥锁

`connect_mysql()` 用 `utf8mb4`、`autocommit=False` 和 `DictCursor` 建立 PyMySQL TCP 连接。`tls=False` 同时传入 `ssl=None`、`ssl_disabled=True`；`tls` 为 `SSLContext` 时将该上下文交给 PyMySQL；`tls=None` 则不主动改变 PyMySQL 的默认 TLS 行为。（`scripts/ode_etl/publisher.py:84-118`，`connect_mysql`）

调用方必须在同一条连接上持有 `etl_lock()`，因为 MySQL advisory lock 属于会话而不是事务。锁名为 `CONCAT('ode_etl:', DATABASE())`；通过 `GET_LOCK(..., timeout)` 获取：返回 `0` 时抛出 `EtlLockHeldError('another ETL run holds the lock')`，返回值不是 `0` 或 `1`（包括 `NULL`）时抛出 `RuntimeError('could not acquire the ETL database lock')`。成功后把本会话的 `lock_wait_timeout` 设为 `30` 秒。离开上下文时执行同名 `RELEASE_LOCK`；释放失败只记异常日志，不掩盖原始结果。（`scripts/ode_etl/publisher.py:58-81`，`EtlLockHeldError`、`etl_lock`）

### 7.2 SQL 文件执行和迁移探测

`apply_schema()` 按 UTF-8 读取 SQL，以 Python `splitlines()` 逐行扫描；空行和去除首尾空白后以 `--` 开头的整行注释被丢弃。其余行按原样累积；某行去空白后以 `;` 结尾时，用 `\n` 拼起累积行，执行 `.strip().rstrip(';').strip()`（移除全部连续尾分号），非空才作为一条 SQL 执行，再清空累积行。它不解析字符串或行内注释中的分号，也不会执行文件末尾没有分号的残留文本。全部语句成功后只提交一次。（`scripts/ode_etl/publisher.py:121-148`，`apply_schema`）

`apply_pending_migrations()` 固定按 `001` 到 `006` 的顺序运行以下探针；探针返回一行即表示待迁移，返回空即跳过：（`scripts/ode_etl/publisher.py:151-245`，`apply_pending_migrations`）

1. `001_case_sensitive_headwords.sql`：`words.word` 存在且排序规则不是 `utf8mb4_bin`。迁移把该列改成 `VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL`。（`scripts/ode_etl/publisher.py:158-168`；`scripts/migrations/001_case_sensitive_headwords.sql:9-11`）
2. `002_drop_random_buckets.sql`：`word_random_buckets`、`word_random_buckets_staging`、`word_random_buckets_old` 中至少一张存在。迁移 `DROP TABLE IF EXISTS` 三张表。（`scripts/ode_etl/publisher.py:169-180`；`scripts/migrations/002_drop_random_buckets.sql:7-8`）
3. `003_drop_unused_word_columns.sql`：`words.rand_key` 存在。迁移同时删除 `idx_cefr_rand`、`rand_key`、`bnc_rank`、`frq_rank`。（`scripts/ode_etl/publisher.py:181-190`；`scripts/migrations/003_drop_unused_word_columns.sql:7-11`）
4. `004_add_cefr_source.sql`：`words` 存在但没有 `cefr_source`。迁移先处理存在但缺列的 `words_old`，在 `cefr` 列之后增加 `cefr_source ENUM('cefrj','octanove','curated','inferred') DEFAULT NULL`，再处理 `words`；动态语句通过 `PREPARE` 执行。（`scripts/ode_etl/publisher.py:191-202`；`scripts/migrations/004_add_cefr_source.sql:8-41`）
5. `005_drop_sense_synset_id.sql`：`word_senses.synset_id` 存在。迁移先从存在该列的 `word_senses_old` 删除它，再从 `word_senses` 删除它。（`scripts/ode_etl/publisher.py:203-212`；`scripts/migrations/005_drop_sense_synset_id.sql:8-32`）
6. `006_add_etl_fingerprint.sql`：`dataset_meta` 存在但没有 `etl_fingerprint`。迁移执行 `ALTER TABLE dataset_meta ADD COLUMN etl_fingerprint CHAR(64) NULL AFTER etl_source_ts`。（`scripts/ode_etl/publisher.py:213-224`；`scripts/migrations/006_add_etl_fingerprint.sql:3`）

发现待迁移且 `init_schema=true` 时，记录 `Applying migration migrations/<文件名>` 并调用 `apply_schema()`。`init_schema=false` 时不改库，立即报错：一般为 `apply scripts/migrations/<文件名> to the selected database before importing with etl.init_schema=false`；对 `001`，前面还会加 `words.word uses collation '<实际值>'; `。（`scripts/ode_etl/publisher.py:227-245`）

探针均限定 `TABLE_SCHEMA = DATABASE()`：001/003/005 查询 `information_schema.COLUMNS`，002 查询 `information_schema.TABLES` 的表名集合（`LIMIT 1`），004/006 查询存在的 live 表并以 `NOT EXISTS` 检查对应列。空库中的缺表本身不会触发迁移；`init_schema=true` 时探针全部处理后应用 schema（`SET NAMES utf8mb4;` 与七条 `CREATE TABLE IF NOT EXISTS`）。`init_schema=false` 且无待迁移时不执行 schema，因此 `--migrate-only` 即使遇到缺表也可能返回成功。（`scripts/ode_etl/publisher.py:151-245`，`apply_pending_migrations`；`scripts/run_etl.py:113-124`，`main`；`scripts/schema.sql:8-110`）

这些探针只覆盖代码列出的旧结构。例如 `003` 只探测 `rand_key`：若该列已无、但 `bnc_rank` 或 `frq_rank` 仍在，迁移不会运行；`004`、`005` 也以 live 表为探针，因此只有 `_old` 不兼容时不会单独触发。这是 Python 行为，Go 端的兼容测试应覆盖这些部分迁移状态。

### 7.3 开始发布：恢复旧快照并复制 staging

`publish_corpus()` 的顺序固定为：恢复可能中断的历史引用 → 建 staging → 写 words/senses → 写 examples/alignments → 写 quotes → `full` 模式裁剪 → 重算每日候选资格 → 原子换表、恢复历史引用、更新版本 → 删除 `_old`。（`scripts/ode_etl/publisher.py:793-836`，`publish_corpus`）

进入发布时，`_recover_edition_references()` 查询 `words_old`、`word_senses_old`、`daily_quotes_old` 是否三张都存在；只有计数恰好为 `3` 才执行历史引用恢复，然后提交。恢复逻辑见 7.9。（`scripts/ode_etl/publisher.py:734-745`，`_recover_edition_references`）

`_create_staging()` 首先执行一条 `DROP TABLE IF EXISTS`，删除五张 `_staging` 和五张 `_old`；随后按 `words`、`word_senses`、`examples`、`word_example_map`、`daily_quotes` 的顺序，对每张 live 表执行 `CREATE TABLE <staging> LIKE <live>` 和 `INSERT INTO <staging> SELECT * FROM <live>`。除没有自增列的 `word_example_map` 外，再读取 live 表的 `SHOW CREATE TABLE`，用正则 `\bAUTO_INCREMENT=(\d+)` 找到高水位，匹配到时执行 `ALTER TABLE <staging> AUTO_INCREMENT = <值>`（未匹配则不执行）。该步骤保留自增高水位，避免从 `MAX(id) + 1` 重新分配而复用此前已删除的 ID。整组操作结束后提交；DDL 本身在 MySQL/MariaDB 上也会隐式提交。（`scripts/ode_etl/publisher.py:576-592`，`_create_staging`）

因此 `seed` 和 `incremental` 都从完整 live 快照开始并保留未触碰记录；`full` 也先复制 live 快照，等所有新输入写完后再按“本轮写入集合”裁剪。

### 7.4 单词和释义 upsert

`upsert_words_and_senses()` 保持输入迭代顺序，每 `1000` 个 word record 刷新一次，尾批也刷新；每批在一个事务内用 `executemany()` 批写词、解析 ID，再用 `executemany()` 批写释义，成功后 `commit()`；执行写入和解析 ID 的过程中若抛出 `Exception`，本批回滚并重抛；外层发布另做全局清理。返回值是处理过的输入 record 数，不是新增行数。`word = rec['word'].strip()` 后为空时抛出 `ValueError('Headword must not be empty')`。（`scripts/ode_etl/publisher.py:248-370`，`upsert_words_and_senses`）

写 `words` 的值为：`word`；`rec.get('sw') or strip_word(word)`；`min(len(word), 255)`；`ipa_uk`；`ipa_us`；`cefr`；仅当 `cefr is not None` 时才写 `cefr_source`；`ngsl_tier`；默认 `0` 的 `collins`、`oxford_3000`；`rec.get('pos_mask')`，若为假值则从 `rec.get('senses') or []` 的 POS 重算；`rec.get('tag_csv') or rec.get('tags')`；以及仅当 `exchange` 为真值时执行 `json.dumps(exchange, ensure_ascii=False)`，否则为 `NULL`。（`scripts/ode_etl/publisher.py:305-329`，`upsert_words_and_senses._flush`）

在 `utf8mb4_bin` 排序规则下 `word` 唯一键冲突时，各列严格按下列规则合并；没有列出的 `sw`、`word_len`、`is_daily_eligible` 在这条 upsert 中保留 staging 原值：（`scripts/ode_etl/publisher.py:272-291`）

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

写词后用本批所有 `word` 执行 `SELECT id, word ... WHERE word IN (...)`，构造 `id_by_word`；任何词无法解析 ID 时抛出 `RuntimeError(f'Could not resolve headword ID for {word!r}')`。`full` 模式把解析到的所有 ID 加入 `written_words`。（`scripts/ode_etl/publisher.py:332-358`）

每条输入 sense 是四元组 `(pos, zh_def, en_def, source)`，`sort_order` 是该 record 内 `enumerate()` 的零基下标。唯一键 `(word_id, pos, sort_order)` 冲突时，`zh_def`、`en_def` 仅以非 `NULL` 新值覆盖，`source` 总以新值覆盖；本轮没有对应新 sense 的旧 sense 不会因此删除。`full` 只在清理孤儿时删除没有对应词条的 sense。（`scripts/ode_etl/publisher.py:292-300,343-352`）

```sql
ON DUPLICATE KEY UPDATE
    zh_def = COALESCE(VALUES(zh_def), zh_def),
    en_def = COALESCE(VALUES(en_def), en_def),
    source = VALUES(source)
```

### 7.5 例句写入、ID 解析和词例对齐

`upsert_examples_and_align()` 先流式扫描 staging 的全部 `words(id, word, exchange_json)`，建立两个大小写索引：（`scripts/ode_etl/publisher.py:373-423`，`upsert_examples_and_align`）

- 若 `word == word.lower()`，`lowercase_ids[word.lower()] = id`；精确小写词优先。
- 其余大小写变体按小写值归组：唯一变体保存其 ID，同一小写值出现第二个非小写变体后永久变成 `None`，避免歧义。
- `known_headwords = ChainMap(lowercase_ids, variant_ids)` 只用于 membership；即使歧义变体的值是 `None`，键仍视为已知词。
- `dynamic_lemma = ChainMap({}, lemma_lookup)`；每个可解析的 `exchange_json` 中，键属于 `{'p','d','i','3','r','t','s'}` 且值是字符串时，以 `form.lower() -> headword.lower()` 写入最前层，覆盖上游 lemma。SQL 按 `ORDER BY id` 升序扫描；同一小写词形被多个词头声称时，ID 最大的词头胜出。词形不修剪、不拆分。JSON 是字符串时先 `json.loads()`；`TypeError`、`ValueError` 被忽略。代码假定解析结果有 `.items()`；JSON 为合法的非对象值时可能抛出未捕获的 `AttributeError`。

输入例句先调用 `score_example_sentence(en, zh)`；返回 `score == 0` 时完全跳过。其余保持输入顺序，每 `1000` 条一个事务批次；`ex_count` 是通过评分并尝试写入的数量。每批写入 `source_key`、`en` → `en_text`、`zh` → `zh_text`、评分函数返回的 `word_count`、`source`、`ref_id` → `source_ref_id`、`attribution`、`license`、`audio_url`。`ref_id`、`audio_url` 缺失时写 NULL。（`scripts/ode_etl/publisher.py:425-465,504-514`）

`source_key` 冲突时只覆盖 `en_text`、`zh_text`、`attribution`、`license`；旧 `word_count`、`source`、`source_ref_id`、`audio_url` 保留，即便新文本、来源或音频不同。（`scripts/ode_etl/publisher.py:425-435`）

```sql
ON DUPLICATE KEY UPDATE
    en_text = VALUES(en_text),
    zh_text = VALUES(zh_text),
    attribution = VALUES(attribution),
    license = VALUES(license)
```

写入后按本批 keys 查询 `id, source_key`。找不到 ID 的 item 被静默跳过对齐。对每个已解析 item，调用 `tokenize_and_lemmatize(en, dynamic_lemma, known_headwords)`；对返回的每个 token，用 `lowercase_ids.get(tok) or variant_ids.get(tok)` 解析 ID，只有真值 ID 才生成 `(word_id, example_id, score)`。随后，无论是否生成新 links，都先删除本批所有已解析 example ID 的旧 `word_example_map`，从而移除在当前词库/lemma 下已失效的猜测，再批量插入新 links；主键冲突时执行 `ON DUPLICATE KEY UPDATE rank_score = VALUES(rank_score)`。批次成功后提交，并在 `full` 模式把已解析的 `source_key` 加入 `written_examples`。返回 `(ex_count, link_count)`；`link_count` 是尝试插入的 link 元组数，同批重复 `source_key` 对应的输入可能产生重复元组（单条输入的 token 已由集合去重），不等同于最终表行数。（`scripts/ode_etl/publisher.py:466-502`）

### 7.6 名言 upsert

`upsert_quotes()` 保持输入顺序；`en`、`zh` 分别 `.strip()`，任一为空就跳过。每条写入：英文 `sha1_hex(en_q)`（按第 6 节 trim/lower 后计算摘要） 作为 `quote_hash`；英文、中文；`author` 或 `Anonymous`；`category` 或 `wisdom`；`min(len(en), 65535)`；`source`、`attribution`、`license`。所有有效 quotes 一次 `executemany()` 并一次提交，没有 `1000` 的分批。返回有效输入数；`full` 模式把这些 hash 加入 `written_quotes`。（`scripts/ode_etl/publisher.py:517-573`，`upsert_quotes`）

`quote_hash` 冲突时只覆盖 `zh_quote`、`author`、`category`、`attribution`、`license`；旧 `en_quote`、`char_len`、`source` 保留。（`scripts/ode_etl/publisher.py:535-546`）

```sql
ON DUPLICATE KEY UPDATE
    zh_quote = VALUES(zh_quote),
    author = VALUES(author),
    category = VALUES(category),
    attribution = VALUES(attribution),
    license = VALUES(license)
```

### 7.7 `full` 模式裁剪及保护条件

只有 `mode == 'full'` 时，发布器分别收集本轮写到的 word ID、example `source_key`、quote hash 并调用 `prune_full_corpus()`。进入时 `written_words` 或 `written_quotes` 为空，立即抛出 `ValueError('A full import must write at least one word and one quote')`。（`scripts/ode_etl/publisher.py:808-825`；`scripts/ode_etl/publisher.py:622-632`，`prune_full_corpus`）

裁剪以 `id > after_id ORDER BY id LIMIT 1000` 分页扫描并在关闭查询 cursor 后删除；word 以 `id` 是否在 `written_words` 判断，example 以 `source_key`，quote 以 `quote_hash`。未写的 words/quotes 只有在没有任何 `daily_editions.word_id/quote_id` 引用时才删除；examples 没有刊期保护。若发现有待删除的 example 且 `written_examples` 为空（原表已经为空则不触发），抛出 `ValueError('A full import cannot remove every example')`。（`scripts/ode_etl/publisher.py:595-619`，`_missing_id_batches`；`scripts/ode_etl/publisher.py:633-652`）

随后删除两类孤儿：没有对应 word 的 `word_senses`；以及没有对应 word 或 example 的 `word_example_map`。若某条孤儿清理语句确实删除了行，且清理后对应表为空，则抛出 `ValueError('A full import cannot empty <table>')`。如果删除数为 `0`，代码不会检查该表原本是否已空。全部裁剪成功后一次提交。（`scripts/ode_etl/publisher.py:653-673`）

### 7.8 每日候选资格重算

裁剪后、换表前，以下 SQL 重算整个 staging 词表的 `is_daily_eligible`，完成后提交。模板中的 `tables` 为 `_STAGING`；`%s` 参数为 `r'(^|,)(zk|gk|cet4|cet6|ky|kaoyan|ielts|toefl|gre)(,|$)'`。双语释义要求同一条 sense 中两列均非 NULL（空串仍是非 NULL）；`cefr_source` 为 NULL 时不能满足 `<> 'inferred'` 这一支。依据：`recompute_daily_eligibility`（`scripts/ode_etl/publisher.py:676-706`）、`_EXAM_TAG_PATTERN`（`:27-30`）。

```sql
UPDATE {tables.words} w
SET w.is_daily_eligible = CASE
    WHEN (
        w.cefr_source IN ('cefrj', 'octanove', 'curated')
        OR w.oxford_3000 = 1
        OR w.collins >= 1
        OR w.tag_csv REGEXP %s
    ) AND EXISTS (
        SELECT 1 FROM {tables.senses} ws
        WHERE ws.word_id = w.id
          AND ws.zh_def IS NOT NULL
          AND ws.en_def IS NOT NULL
    ) AND (
        EXISTS (
            SELECT 1 FROM {tables.example_map} wem
            WHERE wem.word_id = w.id
        )
        OR w.collins >= 3
        OR (w.cefr IN ('B1', 'B2', 'C1') AND w.cefr_source <> 'inferred')
    )
    THEN 1 ELSE 0
END
```

### 7.9 历史刊期恢复、原子换表和版本更新

`_atomic_publish()` 生成一条 `RENAME TABLE`，按 7.3 的表顺序，每张表依次列出 `<live> TO <old>, <staging> TO <live>`，所有改名放在同一条 DDL 中。此处的“原子”指五组改名作为一条语句同时完成；MySQL DDL 会隐式提交。（`scripts/ode_etl/publisher.py:748-755`，`_atomic_publish`）

改名后立即调用 `_restore_edition_references()`，处理 staging 裁剪扫描结束后 API 可能新建的刊期，以及前一次中断后仍引用旧 ID 的刊期：（`scripts/ode_etl/publisher.py:709-731`，`_restore_edition_references`）

1. 对 `daily_editions` 中所有 distinct `word_id`，若新 live `words` 缺该 ID，从 `word_senses_old` 把该 ID 的全部 senses `INSERT INTO word_senses SELECT s.*`。
2. 对 words 和 quotes 分别处理：若新 live 缺 `daily_editions` 引用的 ID，则从对应 `_old` `INSERT ... SELECT prior.*` 恢复整行。

恢复不复制例句关联、不重新计算已恢复词的候选资格；`daily_editions` 本身不写入。恢复完成后统计 live `words`、`examples`、`daily_quotes` 行数，分别成为 `word_count`、`example_count`、`quote_count`。然后 upsert `dataset_meta(id=1)`：首个版本写 `version=1`、三个计数、`source_tag` 到 `etl_source_ts`、fingerprint 到 `etl_fingerprint`；已有行则 `version = version + 1` 并覆盖上述五个值。读回 version 后提交。（`scripts/ode_etl/publisher.py:757-786`，`_atomic_publish`）

最后用一条 `DROP TABLE words_old, word_senses_old, examples_old, word_example_map_old, daily_quotes_old` 删除旧快照，并返回 `{'version': version, **counts}`。函数没有在该语句后显式 `commit()`，但 `DROP TABLE` 是隐式提交的 DDL。（`scripts/ode_etl/publisher.py:788-790`）

### 7.10 失败清理与崩溃恢复

`publish_corpus()` 捕获 `BaseException`，因此普通异常、`KeyboardInterrupt` 和 `SystemExit` 都进入清理：先 `rollback()` 未提交 DML，再执行 `DROP TABLE IF EXISTS` 删除五张 `_staging`；它刻意不删除 `_old`，因为 `RENAME` 可能已经成功而后续恢复/版本更新失败。清理本身发生 PyMySQL 错误时只记录 `Could not clean up ETL staging tables`，随后仍抛出原始异常。（`scripts/ode_etl/publisher.py:827-836`）

- **换表前崩溃**：live 快照未变；下次开始时清掉遗留 staging/old 后重建。下载缓存和数据库发布是两个独立原子边界。
- **`RENAME` 后、恢复完成前崩溃**：新表已 live，`_old` 保留；下次 `_recover_edition_references()` 仅在 `words_old`、`word_senses_old`、`daily_quotes_old` 三者都存在时补回刊期引用并提交，然后 `_create_staging()` 才删除全部 `_old` 并复制当前 live。
- **`RENAME` 后、`dataset_meta` 提交前崩溃**：live 数据已经改变，但 dataset version/fingerprint 可能仍是旧值；下次恢复历史引用并重新发布，最终再递增版本。Python 没有把换表和 `dataset_meta` 更新放进一个可回滚事务。
- **版本提交后、`_old` 删除前崩溃**：live 和元数据已经完成；下次会先恢复历史引用，再在创建 staging 时删除 `_old`。遗留 `_old` 禁止跳过，下次实际导入会重新发布并递增版本（第 8 节）。
- **并发运行**：同一数据库的同名 advisory lock 串行化整个过程；锁随连接断开自动释放。不同数据库的锁名不同，互不阻塞。

一个重要实现边界是：恢复函数要求三张关键 `_old` 同时存在；只剩其中一部分时不恢复，而 `_create_staging()` 随后会把残留 `_old` 删除。测试恢复时分别构造三张关键旧表齐全、部分缺失两种状态。

### 7.11 发布后数据库校验

`verify_database()` 是只读校验，成功返回 `{'status': 'OK', 'dataset_version': <int>, 'word_count': <int>, 'example_count': <int>, 'quote_count': <int>}`；失败抛出 `VerificationError`，按以下顺序在首个错误处停止：（`scripts/ode_etl/publisher.py:839-896`，`VerificationError`、`verify_database`）

1. 查询 `dataset_meta.id=1`；缺行或 `version < 1`：`dataset_meta row missing or version < 1`。
2. 分别检查 `examples`、`daily_quotes`，任一行 `attribution`/`license` 为 `NULL` 或空字符串：`<table> contains rows missing attribution/license`。
3. 统计 live `words`、`examples`、`daily_quotes`。`words` 或 `daily_quotes` 为零时报 `<table> is empty`；`examples` 允许为空。这里不核对实际计数是否等于 `dataset_meta` 中保存的计数。
4. `words` 中没有任何 `is_daily_eligible = 1`：`no daily-eligible word`。
5. `daily_editions` 左连接 words/quotes 后存在孤儿：`daily_editions has a missing word or quote on <edition_date>`。
6. `information_schema.TABLES` 中存在任意五张 `_staging`、五张 `_old`、`word_random_buckets_staging`、`word_random_buckets_old`：`leftover corpus swap table: <name>`。

校验不检查 senses、alignments 是否为空或孤立，不检查 `dataset_meta` 计数一致性，也不检查 live schema/排序规则；也不验证署名或许可文本是否正确，仅按上述 SQL 谓词检查。

## 8. 启动引导、指纹与恢复

### 8.1 引导与 `full` 保护

依据：[`main`（scripts/run_etl.py:113–137）](../scripts/run_etl.py#L113-L137)、[`_dataset_meta`（:272–286）](../scripts/run_etl.py#L272-L286)、[`_bootstrap`（:311–325）](../scripts/run_etl.py#L311-L325)。

1. `--bootstrap` 取同一个 ETL 锁，先探测迁移及按需建表。查询 `dataset_meta WHERE id = 1` 中的 `version, word_count, example_count, quote_count, etl_source_ts, etl_fingerprint`；无行时版本/计数视为 0，两项 `etl_*` 视为 NULL。
2. **只用 `int(version) == 0` 判断是否种子发布**，不检查语料表是否为空。版本为 0 时运行 `_import_corpus(conn, cfg, 'seed', force=True, source_tag='bootstrap:seed')`，重读元数据并返回 `bootstrap: "seeded"`；否则返回 `"initialized"`，不恢复残留换表。仅 `seeded` 且 `verify_after_import` 为 true 时执行后置校验。
3. `upstream_pending` 当且仅当目标模式不是 `seed` 且元数据标记仍为 `bootstrap:seed`；`upstream_mode` 始终回显目标模式。本命令不下载，也不启动后台导入，由调用方安排。普通 `--mode seed` 使用不同的 `mode:seed` 标记。

[`_validate_mode_inputs`（scripts/run_etl.py:218–226）](../scripts/run_etl.py#L218-L226)：普通导入在连库前和进入 `_import_corpus` 时各校验一次实际模式。非 `full` 直接返回；`full` 任一调试上限不为 `None` 就报 `debug row limits would prune the corpus in full mode`。随后，若已配置 Kaikki 路径但 `Path.is_file()` 为 false，报 `configured Kaikki JSONL is not an existing regular file: {kaikki}`。允许指向普通文件的符号链接；这一步不检查扩展名、内容完整性或最小词条数。引导可接受目标 `full` 加调试上限或无效 Kaikki 路径，直到实际运行 `full` 才会失败。发布还有第 7 节的裁剪保护。

### 8.2 指纹与跳过条件

依据：[`_pipeline_revision`、`_etl_fingerprint`、`_unchanged_dataset`（scripts/run_etl.py:229–308）](../scripts/run_etl.py#L229-L308)、[`_import_corpus`（:154–188）](../scripts/run_etl.py#L154-L188)。

- **管线版本**：以 `scripts/` 为根，将 `run_etl.py`、`ode_etl/` 下递归发现的 `*.py`、`schema.sql` 和 `migrations/` 下直接匹配的 `*.sql` 按相对 POSIX 路径排序。每个文件依次向同一 SHA-256 输入相对路径 UTF-8 字节长度（4 字节无符号大端）、相对路径 UTF-8 字节、文件原始字节（内容没有长度字段或分隔符）。结果为小写十六进制。
- **输入指纹**：对象键为 `source_tag`、`mode`、`pipeline_revision`、`upstream_sha256`（按源键排序的实际文件 SHA-256 对象；`seed` 为 `{}`）、`max_upstream_words`、`max_upstream_examples`（即使该模式不用也入指纹，缺省为 null）、`kaikki`。仅 `full` 且配置 Kaikki 时最后一项为 `{"path": <resolve 后的绝对路径字符串>, "size": <st_size 字节>, "mtime_ns": <st_mtime_ns 纳秒>}`，否则为 null。Kaikki 不计算内容摘要；同路径、大小和纳秒修改时间下替换内容可能被视作未变。执行 `json.dumps(document, sort_keys=True, separators=(',', ':'))`（默认 `ensure_ascii=True`），对 UTF-8 字节做 SHA-256，输出小写十六进制。认证、TLS、缓存目录、UA、建表与校验开关不直接入指纹；ManyThings pin 只影响获取到的内容。
- **跳过**：在迁移/可选建表和**获取完上游之后**、解析之前判断。未指定 `--force`，且元数据版本 `>= 1`、`etl_fingerprint` 精确相等、当前 schema 中五张语料表均无 `_staging` 或 `_old` 残留，才返回 `skipped: true` 和元数据中的计数。不核对实际计数，也不更新语料、版本、指纹、来源标记或 `updated_at`；仍可能更新缓存、做迁移和执行后置校验。旧的 `word_random_buckets_*` 不在跳过探测中，由迁移/校验另行识别。

### 8.3 并发、中断与运行成本

- **并发**：同一数据库中遵守协议的写入命令由连接级 `GET_LOCK` 串行化（含获取上游、跳过判定和后置校验）；它不锁 API 的刊期写入或无锁的 `--verify-only`，也不协调不同数据库共享的缓存目录。参见 [`etl_lock`（scripts/ode_etl/publisher.py:62–81）](../scripts/ode_etl/publisher.py#L62-L81)、[`main`（scripts/run_etl.py:97–140）](../scripts/run_etl.py#L97-L140)。
- **数据库发布中断**：第 7.10 节区分换名前、换名后未提交版本、版本已提交但旧表尚存三种状态。恢复只发生在下一次实际发布；迁移、下载缓存与数据库换表并不是一个事务。
- **下载中断**：同目录 `.part` 只在下载完整且通过适用校验后才替换正式文件；正常异常退出清理临时文件，硬杀可遗留 `.part`，后续不续传。旁车在文件替换后单独写入，可能丢失、损坏或仍是旧值。见 [`fetch_upstream_result`（scripts/ode_etl/fetcher.py:117–209）](../scripts/ode_etl/fetcher.py#L117-L209)。
- **本地实测**：开发机本地 MariaDB 12.3、快速网络、空库冷启动 `full` 约 **138 秒**（约 2 分 20 秒，下载约 10 秒）；暂存累计处理 **770,644 条词记录、27,616 条例句、195,620 条关联**，ETL RSS 采样约 **150 MiB**。这些是该次运行的观测值；`Staged …` 可含重复 upsert，不等于 live 去重后的行数。源解析逐行、词条/例句每批 1,000，例句关联流式扫描词表但保留内存词头/词形映射，`full` 还保留本次写入键集合。真实发布须为整套暂存表、索引和写入日志预留磁盘空间。见 [`publish_corpus`（scripts/ode_etl/publisher.py:805–825）](../scripts/ode_etl/publisher.py#L805-L825)、[`upsert_examples_and_align`（:397–423）](../scripts/ode_etl/publisher.py#L397-L423)。

## 9. Go 移植说明

以下是 Go 版的行为差异；前八节描述 Python 基线。用 Python 生成黄金样例时按前文保留现状，尤其是第 6 节的 Unicode 数字行为：计划中的“只接受 ASCII 数字”与实际 `.isdigit()` + `int()` 不一致。

- **默认配置路径**：若 `/etc/open-daily-english` 是目录，仍使用其下的 `etl.yaml`，即使文件不存在也不回退。否则从进程工作目录查找 `deployments/configs/etl.yaml`；若不存在，使用 `deployments/configs/etl.example.yaml`。Go 不再从 Python 模块位置推导仓库根目录。从其他目录启动时可用 `--config` 指定路径。
- **配置值**：Go 保留黄金样例涉及的 PyYAML 标量语义（包括未加引号的 `on/off` 转布尔和重复键后值覆盖），并支持六十进制整数。`max_upstream_words` 和 `max_upstream_examples` 超出 Go 的 `int` 范围时报配置错误，而不是使用 Python 的任意精度整数。
- **数据库 TLS**：`verify-full` 在省略 `ca_file` 时由 Go TLS 使用系统根证书。自定义 CA 文件应使用标准 PEM 证书块；Go 不接受 OpenSSL 专用的 `TRUSTED CERTIFICATE` 块。
- **ECDICT 整数**：`pystr.ParseDigits` 按十进制解析 Unicode `Nd` 数字（包括混合字形）。空值、符号、空白、下划线，以及 `²` 等能通过 `.isdigit()` 却不能被 `int()` 解析的字符，都返回 `(0, false)`，供调用方按 `0` 处理。超过 Python 默认的 4,300 位限制或超出 Go `int` 范围也按 `0` 处理。
- **ECDICT 字段范围**：`collins` 超出 Go `int` 范围时报解析错误（Python 会把任意大的整数交给数据库再失败）；超大的 `bnc`/`frq` 与 Python 一样只影响 CEFR 推断。
- **下载**：临时文件使用同目录随机后缀的 `*.part`，写完先 `fsync` 再原子改名。默认 120 秒超时分别作用于建连、TLS 握手、等待响应头和正文读取的无数据间隔，不限制整次下载的总时长。代理取自 `HTTP(S)_PROXY`/`NO_PROXY`，并补充 `ALL_PROXY`；`net/http` 自行协商 gzip 传输压缩并在计算摘要前解压，与 httpx 读取解码后正文的结果相同。最多跟随 20 次重定向。
- **ManyThings ZIP**：成员只支持 stored、deflate 和 bzip2 压缩；Python `zipfile` 另外支持的 lzma 等格式会报错。
- **Unicode 归一化**：当前 Go 与 `x/text` 使用 Unicode 17.0 数据，与生成黄金文件的 Python 3.15 基线一致。长组合序列保持 Python NFKC 的行为：不额外插入 U+034F，保留输入中已有的 U+034F。
- **管线版本**：改用嵌入 SQL、嵌入种子 JSON、`normalize.RulesRevision`、`version.Current()` 的 version + commit 做 SHA-256。每次归一化规则变化（包括影响结果的 Unicode 数据更新）都须手动递增 `RulesRevision`。外层指纹输入与跳过规则保留；切换 Go 后首次实际导入预期会重新发布。
- **命令行**：参数、互斥规则、默认值、用法错误（退出码 2）、标准输出 JSON 的键与值类型与 Python 一致；JSON 的键顺序和空白可能不同。新增 `--version`。`--lock-timeout` 受 Go `int` 范围限制。日志格式保持 `<时间> <级别> [ode-etl] <消息>`。
- **信号**：SIGINT 和 SIGTERM 都取消 Go 运行上下文；第二个信号不会跳过清理，进程以 `130` 退出且不打印堆栈；发布器在批边界停止，用独立短时上下文清理 `_staging`，保留恢复所需的 `_old`，显式退出 `130`。
- **发布事务**：Go 用一个专用 `*sql.Conn` 持有锁并执行全部语句，开启 `InterpolateParams` 在客户端拼接多行 `INSERT`，按服务器 `max_allowed_packet` 和 1,024,000 字节上限分块，不受预处理语句 65,535 个占位符的限制。取消只在批与批之间检查，清理 `_staging` 时会话仍持锁。换名成功后，刊期引用修复与版本递增在同一事务内完成，不再被取消打断；删除 `_old` 前被取消则保留 `_old` 供下次恢复。
- **`exchange_json` 校验**：对齐扫描遇到合法 JSON 却不是对象（如数组或 `null`）时报错并中止；Python 在此处会抛出未捕获的 `AttributeError`。格式错误的 JSON 与 Python 一样忽略。
- **打包**：用 `go:embed` 读取 `internal/etl/publish/sql/` 的 schema 和 001–006 迁移；并存期间测试 SQL 与 Python 目录逐字节相同。种子一次性导出至 `internal/etl/seed/seed_corpus.json` 并嵌入，保留所有字段和顺序；移除 Python 后该 JSON 成为权威来源。API 进程仍监督独立的 `ode-etl` 子进程，数据库写凭据不进入 HTTP 进程。
