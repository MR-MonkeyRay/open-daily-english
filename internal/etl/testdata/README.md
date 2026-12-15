# ETL 合成夹具与黄金文件

`upstream/` 中的文件均为手写合成测试数据，未从真实词典、维基词典或双语句对语料中复制；解析器产出的署名与许可证字段仅用于校验格式和回退逻辑。

| 夹具 | 验证内容 |
| :--- | :--- |
| `ecdict.csv` | ECDICT 表头、CRLF、引号内逗号与换行、双引号转义、非法 UTF-8、变长行、大小写词头、`96` 码点边界、词性别名与复合标签回退、双语词义排序、词形冲突、全角数字与 CEFR 推断。 |
| `ecdict-bom.csv`、`ecdict-header-edges.csv` | 表头不剥除 BOM、重复列名后列覆盖、默认容忍文件末尾未闭合引号（仅单元测试读取，不入库）。 |
| `lemma.en.txt` | `;` 注释、坏行、`/` 词干截断、空项、重复变体后值覆盖、非法 UTF-8 替换，以及 `İ` 和希腊词尾 `ς` 的 Unicode 小写映射。 |
| `cefrj.csv`、`octanove_c1c2.csv` | 两种表头列名回退、`/` 斜杠变体、大小写折叠、非法等级过滤与跨源合并（同级 CEFR-J 优先，Octanove 严格更低等级覆盖）。 |
| `kaikki.jsonl`、`kaikki.jsonl.gz` | 同一份 Kaikki 输入：语言与空记录过滤、UK/US 音标标签优先级与先到先得、IPA 保留首尾空白与无斜杠原拼写、中文译文去重取前 5、每条 sense 取首个新英文释义且总计至多 3 条。 |
| `kaikki-invalid.jsonl` | 独立错误样例：验证 Kaikki 严格拒绝非法 UTF-8，不替换为 `U+FFFD`。 |
| `kaikki-zh-proverb.jsonl`、`kaikki-zh-proverb.jsonl.gz` | 同一份维基词典中文谚语输入：按词条和义项分类（字符串或对象）筛选普通话谚语，跳过仅属其他方言的义项。规范简体形式优先于异体，方言形式不参与选择；无合适形式时，检测到繁体标记才用 `cedict.txt` 转换，遇歧义字则跳过。验证中文键去重、英文标点及分号处理：双分句保留两段译文，单分句只取首选译法，剔除用法说明和括号省略补文，斜杠分隔的译法只取第一种。在 `upstream/` 下用 `gzip -n -c kaikki-zh-proverb.jsonl > kaikki-zh-proverb.jsonl.gz` 重新生成压缩文件。 |
| `analects/lunyu.json`、`analects/chapter-*.xhtml` | 两篇仿《论语》的合成语料。测试单独提供对齐表，验证按表中顺序配对、跳过未对齐段落、按英译本章号署名，保留行内标签中的文字和内层单引号，合并续段并去除续段起始引号与 `U+2060`，保留带闭引号的“said,”和“said:”引语，排除中文对话、说话人不一致及中文过长的语录。黄金文件验证 MIT 许可及中英来源署名。 |
| `cedict.txt`、`cedict.txt.gz` | 同一份 CC-CEDICT 输入：成语与谚语标签、超过 4 个汉字的成语按谚语处理、按全角逗号和字数识别无标签谚语、直译与意译优先级、同一义项内的分句拼接、英文清洗、长度与行数上限、中文键去重；末条「风过而桥留」与 Tatoeba 的「风过桥留。」英译不同，合并时按汉字集合相似度 0.8 去重。另为谚语夹具提供繁转简映射和歧义字 `髮`。在 `upstream/` 下用 `gzip -n -c cedict.txt > cedict.txt.gz` 重新生成压缩文件。 |
| `tatoeba/*.tsv`、`tatoeba/*.tsv.bz2` | 同一组 Tatoeba 英中两份标签、英中链接与两份句子明细：验证谚语标签筛选、排除两侧影响句子或译文的 `@` 维护标签（保留仅标注 `@wrong transliteration` 的中文句子）和讨论谚语的句子、优先选取无需转换的译文、同级取最小编号、用 `cedict.txt` 繁转简并规范句末半角句点、同时含繁体标记和歧义字的译文跳过、英文或译文缺失、缺省用户名署名，以及按英文编号排序并保留重复句对。在 `upstream/tatoeba/` 下用 `bzip2 -k -9 *.tsv` 生成压缩副本（已有副本时加 `-f` 覆盖）。 |
| `cmn-eng.txt`、`cmn-eng.zip` | 同一份 ManyThings TSV（ZIP 跳过 `_ABOUT.txt`、读取 `cmn.txt` 并忽略 `second.txt`）：覆盖低分过滤、英文 SHA-1 去重、缺省署名、`255` 码点截断、多余列及词形对齐规则。 |
| `cmn-eng-no-corpus.zip` | 仅含说明文件与大写 `.TXT` 扩展名成员，验证无可用语料成员报错。 |

> **编辑注意**：部分夹具故意包含非法 UTF-8 字节与 CRLF，切勿自动转码或统一换行符。修改明文夹具后须同步重新生成对应压缩文件（gzip `mtime=0`；ZIP 成员保持固定时间戳、路径与归档顺序）。

## 冻结的黄金文件

`golden/` 下的 JSON 为 Go ETL 回归测试的冻结基准（[`../seed/seed_corpus.json`](../seed/seed_corpus.json) 为内置种子语料的唯一权威来源）。仅在有意变更 ETL 行为时同步更新对应 JSON，并在提交说明中写明变更原因：

- `golden/normalize.json`：按归一化函数分组，`input` 为位置参数数组，`output` 为预期结果（分词集合已排序）。
- `golden/parsers.json`：锁定各解析器产出顺序、行数上限截断、CEFR 映射与 lemma 查表结果。
- `golden/config.json`：锁定独立 YAML 输入的解析结果或精确错误文案（测试配置路径固定为 `etl.yaml`）。

### 数据库集成快照

运行实库集成测试时，`TEST_MYSQL_PORT` 与 `TEST_MYSQL_DB`（可选配合 `TEST_MYSQL_HOST`、`TEST_MYSQL_RW_USER`/`PASS`、`TEST_MYSQL_RO_USER`/`PASS`，多包联跑须加 `-p 1` 防共享库并发重置冲突）必须指向**可丢弃的专用测试库**：重置逻辑会 `DROP` 语料表、暂存/旧表与 `dataset_meta`，并 `DELETE` 清空已存在的 `daily_editions`。

| 快照文件 | 集成验证场景 |
| :--- | :--- |
| `db_S1.json` | 空库 → `seed` 模式导入。 |
| `db_S2.json` | 空库 → `incremental` 模式导入。 |
| `db_S3.json` | 重建 `S2` → 启用 `kaikki.jsonl.gz` 执行 `full`（`Orbit` 验证 ECDICT 与 Kaikki 合并，`journey` 验证内置种子最后覆盖）。 |
| `db_S4.json` | 重建 `S2` → 写入引用 `lanternfish` 的刊期 → 启用 `kaikki.jsonl.gz` 并从 `full` 输入移除该词及其例句：验证刊期、词条及其原有 `word_senses`（保留原 sense ID）均被保护保留，例句与孤立 `word_example_map` 被裁剪。 |
| `db_S5.json` | 重建 `S2` → 注入例句脏元数据（含非空 `audio_url`），改写夹具例句首字母小写、译文与第 3 列署名并新增 `fixturecomet` → 执行 `incremental`：验证 `source_key` 冲突保留 `examples.id`、全量覆盖非键列（`audio_url` 清回 `NULL`）并重算 `rank_score`（`98 → 90`）。 |

快照按业务键排序并保留数据库分配的 ID；`exchange_json` 比较反序列化后的 JSON 结构；不记录时间戳与 `etl_fingerprint`，但校验 `etl_source_ts` 模式标记。

如需重新生成 `db_S1.json` 至 `db_S5.json`，在仓库根目录执行以下命令（将 `<port>`、`<db>` 替换为**可丢弃的专用测试库**的端口与库名）：

```sh
ODE_UPDATE_GOLDEN=1 TEST_MYSQL_PORT=<port> TEST_MYSQL_DB=<db> go test -count=1 -p 1 -run '^TestPipelineDatabaseGoldens$' ./internal/etl/pipeline
```

仅 `pipeline` 测试写入快照；设置 `ODE_UPDATE_GOLDEN=1` 时，`publish` 测试会跳过快照比对。核对快照差异后，取消设置该变量，串行重跑两组测试：

```sh
unset ODE_UPDATE_GOLDEN
TEST_MYSQL_PORT=<port> TEST_MYSQL_DB=<db> go test -count=1 -p 1 -run '^Test(Pipeline|Publish)DatabaseGoldens$' ./internal/etl/pipeline ./internal/etl/publish
```
