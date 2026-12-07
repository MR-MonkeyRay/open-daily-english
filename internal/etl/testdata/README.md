# ETL 合成夹具与黄金文件

`upstream/` 中的内容均为手写的合成测试数据，可自由使用，未从真实词典、维基词典或句对语料中复制。解析器产出的署名与许可字段用于验证格式和回退规则，不表示这些夹具来自相应的上游项目。

| 夹具 | 验证内容 |
| :--- | :--- |
| `ecdict.csv` | ECDICT 表头；CRLF、引号内逗号和真实换行、双引号转义、非法 UTF-8、长短不一的 CSV 记录；大小写不同的词头、96 字符边界、词性别名与复合标签、纯注释回退、双语词义顺序、变形冲突、全角数字和 CEFR 推断。 |
| `ecdict-bom.csv`、`ecdict-header-edges.csv` | BOM 不从表头剥除，重复列名以后列为准，默认非严格模式接受文件末尾未闭合的引号。独立的小文件不进入数据库。 |
| `lemma.en.txt` | 注释、坏行、词干后缀、空项、重复变体后值覆盖、非法 UTF-8 替换，以及带点大写 I 和希腊词尾 sigma 的小写转换。 |
| `cefrj.csv`、`octanove_c1c2.csv` | 两种表头、空字段回退、斜杠变体、大小写折叠、无效等级和跨源合并；CEFR-J 同级优先，Octanove 更低等级可覆盖。 |
| `kaikki.jsonl`、`kaikki.jsonl.gz` | 同一份 Kaikki 数据。覆盖语言及空记录过滤、UK/US 标签优先级和先到先得、IPA 原样保留、中文译文去重后取前 5、每条 sense 取首个新释义且总计至多 3 个。 |
| `kaikki-invalid.jsonl` | 独立错误样例；Kaikki 拒绝非法 UTF-8，不使用替换字符。 |
| `cmn-eng.txt`、`cmn-eng.zip` | ManyThings 的同一份 TSV，ZIP 先跳过 `_ABOUT.txt`，读 `cmn.txt`，忽略 `second.txt`。覆盖低分过滤、英文归一化去重、缺省署名、255 码点截断、额外列，以及对齐所用的大小写、lemma、exchange 和后缀猜测。 |
| `cmn-eng-no-corpus.zip` | 只有说明文件和大写扩展名成员，不产出例句。 |

不要转码或转换换行：部分文件故意保留非法字节和 CRLF。修改原文时同步更新对应压缩文件（gzip 的 mtime 为 0；ZIP 成员使用固定时间，保留路径和顺序）。

## 冻结的黄金文件

`golden/` 下的 JSON 由已移除的 Python ETL 生成，现作为 Go ETL 回归测试的冻结基准。只有在有意改变 Go 行为时，才直接编辑相应的 JSON，并在同一提交的说明中写明为什么要改变该行为。测试失败时，先判断是 Go 实现有误，还是预期结果确实需要更新。

- `golden/normalize.json` 按函数分组：`input` 是位置参数数组，`output` 是预期结果；分词结果已排序，元组写为数组。
- `golden/parsers.json` 保留解析器的产出顺序，并记录行数上限、CEFR 映射和 lemma 查表的结果。
- `golden/config.json` 记录独立的 YAML 输入及对应的配置或错误；错误中的配置路径固定为 `etl.yaml`。

[`../seed/seed_corpus.json`](../seed/seed_corpus.json) 是种子语料的唯一权威来源，包含按原始顺序排列的种子词条、例句和名言及其全部字段。

### 数据库快照

下表列出 Go 集成测试对照的场景。运行这些测试时，`TEST_MYSQL_PORT` 和 `TEST_MYSQL_DB` 必须指向**可丢弃的专用库**：测试会删除并重建 ETL 表（包括刊期）。

| 输出 | 场景 |
| :--- | :--- |
| `db_S1.json` | 空库 → seed。 |
| `db_S2.json` | 空库 → incremental。 |
| `db_S3.json` | 重建 S2 → 原输入加 Kaikki 后 full；`Orbit` 覆盖 ECDICT 与 Kaikki 的合并，`journey` 还验证种子语料最后写入。 |
| `db_S4.json` | 重建 S2 → 刊期引用 `lanternfish` → 从 full 输入移除该词及其例句；刊期和词条保留，例句被裁剪。 |
| `db_S5.json` | 重建 S2 → 改写临时夹具中的例句（英文首字母改为小写并更新译文，保留英文摘要键）并新增 `fixturecomet` → incremental。 |

快照按业务键排序，保留数据库 ID；`exchange_json` 比较 JSON 内容，不比较数据库返回的序列化文本。不保存时间戳或 `etl_fingerprint`，但保留 `etl_source_ts` 的模式标记。
