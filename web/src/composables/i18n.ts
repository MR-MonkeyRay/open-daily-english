/**
 * @fileoverview Lightweight, zero-dependency bilingual i18n (`zh-CN` / `en`)
 * with automatic browser language detection and localStorage persistence.
 */

import {computed, ref, type ComputedRef, type Ref} from 'vue';
import type {ThemePreference} from './theme';

/** Supported UI display locales. */
export type Locale = 'zh-CN' | 'en';

/** Persisted locale preference (`'auto'` follows `navigator.languages`). */
export type LocalePreference = 'auto' | Locale;

/** localStorage key storing the user's explicit locale choice. */
export const LOCALE_STORAGE_KEY = 'ode-locale';

const MESSAGES = {
  'zh-CN': {
    // Navigation & Topbar
    'brand.homeAria': 'Open Daily English 首页',
    'nav.aria': '主导航',
    'nav.today': '今日',
    'nav.explore': '词库',
    'nav.docs': '文档',
    'topbar.searchAria': '快速查词（快捷键 /）',
    'topbar.searchTitle': '快速查词 (/)',
    'topbar.themeAria': '切换主题，当前：{label}',
    'topbar.themeTitle': '主题：{label}',
    'topbar.localeSwitchAria': '切换为英文',
    'topbar.localeSwitchTitle': 'Switch to English',
    'topbar.localeToggleLabel': 'EN',
    'theme.system': '跟随系统',
    'theme.light': '浅色',
    'theme.dark': '深色',

    // Today View & Redesigned Date Bar
    'today.stageAria': '今日一词',
    'today.dateTitle': '选择刊期日期（{tz}）',
    'today.dateAria': '选择刊期日期',
    'today.prevDayAria': '前一天',
    'today.prevDayTitle': '查看前一天',
    'today.nextDayAria': '后一天',
    'today.nextDayTitle': '查看后一天',
    'today.historyAria': '近期刊期',
    'today.recentEditions': '近期刊期',
    'today.todayTag': '今日',
    'today.pickAnyDate': '选择任意日期…',
    'today.viewDateAria': '查看 {date} 刊期',
    'today.backToToday': '回今日',
    'today.rolloverTooltip': '服务端时区：{tz}，零点自动切换',
    'today.rolloverPrefix': '距更新',
    'today.retry': '重试',
    'today.fallbackWithDate': '{from} 暂无刊期，当前显示 {to}。',
    'today.fallbackLatest': '{from} 暂无刊期，当前显示最近一期。',
    'today.loadingAria': '加载今日一词',
    'today.loadFailed': '加载失败 (HTTP {status})',
    'today.networkError': '无法连接至后端 API 服务',

    // Explore View
    'explore.stageAria': '词库探索',
    'explore.searchPlaceholder': '查词，如 serendipity…',
    'explore.searchAria': '精准查词输入',
    'explore.clearSearchAria': '清除搜索',
    'explore.searchBtn': '查询',
    'explore.searchingBtn': '查询中…',
    'explore.filterBtn': '筛选',
    'explore.filterDrawerAria': '筛选条件',
    'explore.cefrLabel': 'CEFR 等级',
    'explore.cefrAria': 'CEFR 等级',
    'explore.cefrAll': '全部等级',
    'explore.cefrA1': 'A1 入门',
    'explore.cefrA2': 'A2 基础',
    'explore.cefrB1': 'B1 进阶',
    'explore.cefrB2': 'B2 高阶',
    'explore.cefrC1': 'C1 流利',
    'explore.cefrC2': 'C2 精通',
    'explore.posLabel': '词性',
    'explore.posAria': '词性',
    'explore.posAll': '全部词性',
    'explore.posN': '名词 (n.)',
    'explore.posV': '动词 (v.)',
    'explore.posAdj': '形容词 (adj.)',
    'explore.posAdv': '副词 (adv.)',
    'explore.tagLabel': '词表标签',
    'explore.tagAria': '词表',
    'explore.tagAll': '全部词表',
    'explore.ipaLabel': '音标偏好',
    'explore.ipaAria': '音标偏好',
    'explore.ipaBoth': '英美双音标',
    'explore.ipaUs': '仅美式',
    'explore.ipaUk': '仅英式',
    'explore.ipaUsChip': '仅美式音标',
    'explore.ipaUkChip': '仅英式音标',
    'explore.posChip': '词性 {pos}',
    'explore.resetFilters': '重置全部筛选',
    'explore.removeFilterAria': '移除筛选：{label}',
    'explore.loadingAria': '加载随机词卡',
    'explore.prevWord': '上一词',
    'explore.prevWordTitle': '上一词 (快捷键 ←)',
    'explore.nextWord': '换一词',
    'explore.nextWordTitle': '换一词 (快捷键 →)',
    'explore.refreshQuote': '换句名言',
    'explore.notFound': '未找到 “{query}”',
    'explore.clearLookupBtn': '返回随机词',
    'explore.lookupFailedStatus': '查询失败 (HTTP {status})',
    'explore.lookupFailedFormat': '查询 “{query}” 失败，请重试',
    'explore.lookupError': '查词请求异常',
    'explore.emptyFilter': '当前筛选条件下未找到匹配单词，请切换等级或词性。',
    'explore.emptyNext': '当前筛选条件下暂无匹配词条，请放宽筛选条件重试。',
    'explore.loadRandomFailed': '加载随机词卡失败',

    // WordCard
    'word.cefrInferredSuffix': ' · 推断',
    'word.cefrSource.cefrj': 'CEFR-J 词表',
    'word.cefrSource.octanove': 'Octanove C1/C2 词表',
    'word.cefrSource.curated': '人工标注',
    'word.cefrSource.inferred': '等级根据词频、柯林斯星级和考试标签推断，非官方标注',
    'word.pronounceUkAria': '朗读 {word} 英式发音',
    'word.pronounceUsAria': '朗读 {word} 美式发音',
    'word.inflections': '词形变化（{count}）',
    'word.examplesAria': '双语例句',
    'word.examplesHeading': '例句',
    'word.exchange.p': '过去式',
    'word.exchange.d': '过去分词',
    'word.exchange.i': '现在分词',
    'word.exchange.3': '三单',
    'word.exchange.r': '比较级',
    'word.exchange.t': '最高级',
    'word.exchange.s': '复数',
    'word.exchange.0': '词干',

    // Docs View (Redesigned Static Reference)
    'docs.tocAria': '文档目录',
    'docs.toc.overview': '快速上手',
    'docs.toc.endpoints': '端点速查',
    'docs.toc.reference': '端点参考',
    'docs.toc.negotiation': '输出格式',
    'docs.toc.limits': '限速与缓存',
    'docs.toc.errors': '错误状态码',

    'docs.overview.title': 'API 快速上手',
    'docs.overview.lead': '免鉴权、只读 CORS（GET / HEAD / OPTIONS），支持双轨内容协商与 8 种输出格式。',
    'docs.pill.noAuth': '免鉴权',
    'docs.pill.cors': 'CORS 只读',
    'docs.pill.formats': '8 种格式',
    'docs.pill.openapi': 'OpenAPI 3.1',
    'docs.copy': '复制',
    'docs.copied': '已复制',
    'docs.copyBaseAria': '复制 Base URL',
    'docs.copiedBaseAria': '已复制 Base URL',
    'docs.codeTabsAria': '示例代码语言',
    'docs.copyCodeAria': '复制示例代码',
    'docs.copiedCodeAria': '已复制示例代码',
    'docs.openapiLink': '查看 OpenAPI 契约',

    'docs.endpoints.title': '端点速查',
    'docs.endpoints.lead': '所有业务接口默认返回 {data, meta} 信封，探针返回纯 JSON 对象。',
    'docs.table.endpoint': '端点',
    'docs.table.desc': '说明',
    'docs.table.formats': '格式',
    'docs.table.cache': '缓存',
    'docs.table.action': '详情',
    'docs.table.jump': '参数与样例 ↓',
    'docs.formatsCount': '{n} 种',
    'docs.ep.daily': '当日或指定历史日期的双语一词与名言',
    'docs.ep.history': '近期已落库每日刊期列表（倒序）',
    'docs.ep.randomWords': '按等级、词性、标签、长度无放回随机抽词',
    'docs.ep.randomQuotes': '按分类与长度无放回随机双语名言',
    'docs.ep.dictionary': '精准单词查询（支持拼写规范化回退）',
    'docs.ep.meta': '服务版本、词库规模、时区与筛选项统计',
    'docs.ep.probes': '进程存活与数据库/快照就绪探针',

    'docs.ref.title': '端点详细参考',
    'docs.ref.lead': '逐一列出各端点的查询参数、取值约束、请求命令与响应结构样例。',
    'docs.ref.whitelistNote': '所有 /api/v1/* 业务端点均执行区分大小写的查询参数白名单校验，传入未定义参数（如 ?foo=1）将返回 400 Invalid Query Parameter。',
    'docs.ref.colParam': '参数',
    'docs.ref.colType': '类型 / 范围',
    'docs.ref.colDefault': '默认值',
    'docs.ref.colDesc': '说明',
    'docs.ref.required': '必填',
    'docs.ref.pathTag': 'path',
    'docs.ref.headerTag': 'header',
    'docs.ref.commonParamsToggle': '公共格式、字段投影与条件请求参数（{n} 项）',
    'docs.ref.noParams': '忽略所有查询参数，无需传参。',
    'docs.ref.tabRequest': '请求样例',
    'docs.ref.tabResponse': '200 响应样例',
    'docs.ref.showExamples': '展开样例',
    'docs.ref.hideExamples': '收起样例',
    'docs.ref.extSuffix': '支持 .ext 后缀',
    'docs.ref.noExtSuffix': '仅 JSON',
    'docs.ref.deprecatedAlias': '旧别名 /api/v1/words/{word} 已弃用；查询单词 "random" 请务必使用 /api/v1/dictionary/random。',
    'docs.ref.probesNote': '/healthz 为 /readyz 的兼容别名；/metrics 仅限宿主机 127.0.0.1:10621 内部抓取，公网网关返回 404。',

    // Parameter descriptions
    'docs.p.date': '历史日期（YYYY-MM-DD），超前于服务端今日返回 400；缺失刊期自动回退并写入 meta.fallback_from_date。',
    'docs.p.days': '最多返回的已落库刊期数（非自然日跨度）。',
    'docs.p.before': '截止日期（含当日），查询截至今日时会先尝试补齐当日刊期。',
    'docs.p.pool': 'core 仅从每日核心词池抽样；all 从全词库抽样。',
    'docs.p.countWords': '最多返回词条数，无放回抽样；匹配不足时按实际数量返回。',
    'docs.p.countQuotes': '最多返回名言条数，无放回抽样。',
    'docs.p.seed': '固定随机种子；相同 dataset_version、词池与筛选条件下可复现，且响应允许缓存 24h 并返回 ETag。',
    'docs.p.cefr': '逗号分隔（OR 匹配）：A1, A2, B1, B2, C1, C2。跨维度筛选按 AND 取交集。',
    'docs.p.pos': '逗号分隔（OR 匹配）：n, v, adj, adv, prep, conj, pron, interj, phrase。',
    'docs.p.tag': '逗号分隔词表或 NGSL 分层标签（如 cet4, ielts, gre, ngsl），可用列表见 /api/v1/meta。',
    'docs.p.diff': '综合难度过滤（0 关闭）；优先映射 CEFR（A1=1 … C1/C2=5），无等级时按柯林斯星级映射。',
    'docs.p.minLenWord': '词头最小字符长度，0 表示不限。',
    'docs.p.maxLenWord': '词头最大字符长度，0 表示不限；同时指定时须 ≥ min_len。',
    'docs.p.category': '逗号分隔名言分类（如 wisdom, learning），可用分类见 /api/v1/meta 的 quote_categories。',
    'docs.p.minLenQuote': '英文名言最小字符长度，0 表示不限。',
    'docs.p.maxLenQuote': '英文名言最大字符长度，0 表示不限；同时指定时须 ≥ min_len。',
    'docs.p.wordPath': 'URL 编码词头；优先按 utf8mb4_bin 精确匹配，未命中回退至规范化 stripword。',
    'docs.p.format': '覆盖 Accept 请求头（忽略大小写与前导点，如 .YML）；仅当未传路径 .ext 后缀时生效。',
    'docs.p.formatMeta': '支持 json 或 yaml（别名 yml）。',
    'docs.p.formatHistory': '支持 json、csv、xml、yaml（yml）、markdown（md）。',
    'docs.p.formatDict': '支持 json、text（txt/plain）、markdown（md）、xml、yaml（yml）、svg。',
    'docs.p.include': '逗号分隔投影字段（ipa, senses, zh, en, examples, exchange, tags）；省略返回全部字段，不影响 id/word/cefr。',
    'docs.p.examples': '是否返回双语例句（最多 3 条）；显式传值优先于 include 投影。',
    'docs.p.ipaVariant': '音标变体筛选：both（英美双音标）、us（美式）、uk（英式）。',
    'docs.p.theme': 'SVG 词卡主题（仅 dark 启用暗色，其余值均为浅色）。',
    'docs.p.select': 'JS 输出格式的挂载容器 CSS 选择器。',
    'docs.p.ifNoneMatch': '携带上次响应的 ETag；未变更时返回空响应体 304 Not Modified。',

    // Content Negotiation & Formats
    'docs.negotiation.title': '内容协商与输出格式',
    'docs.negotiation.lead': '所有业务端点遵循统一四级优先级：路径后缀 → 查询参数 → Accept 头 → 默认 JSON。',
    'docs.negotiation.chainAria': '内容协商优先级',
    'docs.negotiation.defaultEnvelope': '默认信封',
    'docs.fmt.colName': '规范名 / 别名',
    'docs.fmt.colAccept': '匹配 Accept',
    'docs.fmt.colContentType': '响应 Content-Type',
    'docs.fmt.colNotes': '特点与安全说明',
    'docs.fmt.json': '完整 {data, meta} 信封，2 空格缩进，不转义原生音标字符。',
    'docs.fmt.text': '纯文本排版，适合 curl 命令行与终端欢迎语（MOTD）。',
    'docs.fmt.csv': '含表头 CSV（LF）；内置 CWE-1236 公式注入防护（前置单引号）。',
    'docs.fmt.xml': 'UTF-8 <response> 结构；省略动态键名映射 exchange。',
    'docs.fmt.yaml': '与 JSON 结构一致的完整 YAML 序列化。',
    'docs.fmt.markdown': '含加粗词头、释义列表与引用块，适合 Obsidian / Notion。',
    'docs.fmt.svg': '560×210 矢量词卡，支持 ?theme=light|dark，动态文本经 HTML 实体转义。',
    'docs.fmt.js': '零依赖脚本，通过 textContent 安全注入纯文本，不解析 HTML。',

    // Rate Limiting & Caching
    'docs.limits.title': '服务端限速与缓存策略',
    'docs.limits.lead': '合理使用 ETag 条件请求与本地缓存可大幅降低配额消耗；触发限流时请严格遵守 Retry-After。',
    'docs.limits.gwTitle': 'Nginx 网关层限流',
    'docs.limits.gwBadge': '默认启用',
    'docs.limits.gwRateLabel': '单 IP 平均速率',
    'docs.limits.gwBurstLabel': '瞬时突发上限',
    'docs.limits.gwZoneLabel': '共享状态容量',
    'docs.limits.gwZoneVal': '~16 万 IP (10m)',
    'docs.limits.gwDesc': '作用于 /api/* 及所有健康探针（早于 Go 路由执行）。超限时返回 HTTP 429（application/problem+json），附带 Retry-After: 1 与 X-Request-ID，且均通过 Access-Control-Expose-Headers 对跨域脚本暴露。',
    'docs.limits.appTitle': 'Go 应用层令牌桶限流',
    'docs.limits.appBadge': '可选启用',
    'docs.limits.appRateLabel': '默认配置速率',
    'docs.limits.appCapLabel': '最大追踪 IP',
    'docs.limits.appCapVal': '8,192 IP',
    'docs.limits.appHeaderLabel': '标准响应头',
    'docs.limits.appDesc': '直连暴露 10621 端口时在 configs/api.yaml 启用 security.rate_limit.enabled: true。开启后同步返回 RateLimit-Limit、RateLimit-Remaining、RateLimit-Reset 及 429 时的 Retry-After；满容仅淘汰空闲桶，否则新 IP 返回 429。',
    'docs.limits.probeCallout': '探针限流差异：/livez、/readyz、/healthz 豁免 Go 应用层限流，但仍受前置 Nginx 网关限流约束。',
    'docs.limits.sampleToggle': '查看 429 Too Many Requests 网关响应样例',
    'docs.cache.heading': 'Cache-Control 与 ETag 缓存规则',
    'docs.cache.colScene': '接口场景',
    'docs.cache.colPolicy': 'Cache-Control',
    'docs.cache.colNote': 'ETag 与生效说明',
    'docs.cache.s1': '探针 (/livez, /readyz) 与错误响应',
    'docs.cache.n1': '无 ETag，禁止中间层缓存，不返回 304。',
    'docs.cache.s2': 'GET /api/v1/meta',
    'docs.cache.n2': '60 秒短缓存，附带强 ETag，兼顾热更新感知。',
    'docs.cache.s3': 'GET /api/v1/daily（当日刊期）',
    'docs.cache.n3': '动态对齐服务端本地午夜 00:00:00 失效；含倒计时字段，ETag 随时间变化。',
    'docs.cache.s4': 'GET /api/v1/daily?date=...（已落库历史）',
    'docs.cache.n4': '已固化历史刊期缓存 24 小时，附带强 ETag。',
    'docs.cache.s5': 'GET /api/v1/daily?date=...（回退 / 合成）',
    'docs.cache.n5': '短缓存 60 秒，便于及时感知历史补录或词库更新。',
    'docs.cache.s6': 'GET /api/v1/daily/history',
    'docs.cache.n6': '5 分钟公共缓存，附带强 ETag。',
    'docs.cache.s7': '随机单词 / 名言（未传 seed 或空白）',
    'docs.cache.n7': '每次重新抽样，无 ETag。',
    'docs.cache.s8': '随机单词 / 名言（非空 seed）',
    'docs.cache.n8': '同一 dataset_version 内可复现，缓存 24 小时并附带强 ETag。',
    'docs.cache.s9': 'GET /api/v1/dictionary/{word}',
    'docs.cache.n9': '命中词条缓存 24 小时，附带强 ETag。',
    'docs.cache.etagFoot': '所有可缓存响应均带 Vary: Accept, Accept-Encoding；经网关 Gzip 压缩后强 ETag 可能转为弱标签（W/），原样传给 If-None-Match 即可命中 304。',

    // Error Handling
    'docs.errors.title': '错误处理与状态码',
    'docs.errors.lead': '业务错误与网关限流统一遵循 RFC 9457 Problem Details（application/problem+json）。',
    'docs.errors.sampleLabel': 'RFC 9457 错误响应样例 (400)',
    'docs.errors.colCode': '状态码',
    'docs.errors.colTitle': '典型 title',
    'docs.errors.colTrigger': '触发条件',
    'docs.errors.colAction': '客户端处理建议',
    'docs.err.400.trigger': '未知查询参数、不支持的格式、未来日期或参数越界',
    'docs.err.400.action': '根据 detail 修正参数名或取值后重试',
    'docs.err.404.trigger': '词典未匹配到目标词头',
    'docs.err.404.action': '检查单词拼写或路径编码',
    'docs.err.405.trigger': '使用了 POST / PUT / DELETE 等非只读方法',
    'docs.err.405.action': '改用 GET 或 HEAD（Allow 头列出可用方法）',
    'docs.err.406.trigger': '未指定显式格式，且 Accept 中无当前端点支持的媒体类型',
    'docs.err.406.action': '调整 Accept 头或通过 .ext / ?format= 指定格式',
    'docs.err.429.trigger': '触发 Nginx 网关限流或 Go 应用层单 IP 限流',
    'docs.err.429.action': '至少等待 Retry-After 指定的秒数再重试',
    'docs.err.500.trigger': '数据库查询、刊期生成或编码异常',
    'docs.err.500.action': '结合响应头 X-Request-ID 排查服务端日志',
    'docs.err.503.trigger': 'MySQL 不可达或词库快照尚未加载完成',
    'docs.err.503.action': '退避重试并检查 /readyz 就绪状态',

    // Minimal Footer
    'footer.githubAria': '访问 Open Daily English GitHub 仓库',
  },
  en: {
    // Navigation & Topbar
    'brand.homeAria': 'Open Daily English Home',
    'nav.aria': 'Primary navigation',
    'nav.today': 'Today',
    'nav.explore': 'Explore',
    'nav.docs': 'Docs',
    'topbar.searchAria': 'Quick lookup (Shortcut /)',
    'topbar.searchTitle': 'Quick lookup (/)',
    'topbar.themeAria': 'Switch theme, current: {label}',
    'topbar.themeTitle': 'Theme: {label}',
    'topbar.localeSwitchAria': '切换为中文',
    'topbar.localeSwitchTitle': '切换为中文',
    'topbar.localeToggleLabel': '中',
    'theme.system': 'System',
    'theme.light': 'Light',
    'theme.dark': 'Dark',

    // Today View & Redesigned Date Bar
    'today.stageAria': 'Word of the Day',
    'today.dateTitle': 'Select edition date ({tz})',
    'today.dateAria': 'Select edition date',
    'today.prevDayAria': 'Previous day',
    'today.prevDayTitle': 'Previous day',
    'today.nextDayAria': 'Next day',
    'today.nextDayTitle': 'Next day',
    'today.historyAria': 'Recent editions',
    'today.recentEditions': 'Recent editions',
    'today.todayTag': 'Today',
    'today.pickAnyDate': 'Pick any date…',
    'today.viewDateAria': 'View {date} edition',
    'today.backToToday': 'Today',
    'today.rolloverTooltip': 'Server timezone: {tz}, rolls over at midnight',
    'today.rolloverPrefix': 'Next in',
    'today.retry': 'Retry',
    'today.fallbackWithDate': 'No edition for {from}; showing {to}.',
    'today.fallbackLatest': 'No edition for {from}; showing latest available.',
    'today.loadingAria': 'Loading daily edition',
    'today.loadFailed': 'Failed to load (HTTP {status})',
    'today.networkError': 'Unable to reach the API server',

    // Explore View
    'explore.stageAria': 'Dictionary Explorer',
    'explore.searchPlaceholder': 'Look up a word, e.g. serendipity…',
    'explore.searchAria': 'Exact word lookup',
    'explore.clearSearchAria': 'Clear search',
    'explore.searchBtn': 'Look up',
    'explore.searchingBtn': 'Searching…',
    'explore.filterBtn': 'Filter',
    'explore.filterDrawerAria': 'Filter options',
    'explore.cefrLabel': 'CEFR Level',
    'explore.cefrAria': 'CEFR Level',
    'explore.cefrAll': 'All levels',
    'explore.cefrA1': 'A1 Beginner',
    'explore.cefrA2': 'A2 Elementary',
    'explore.cefrB1': 'B1 Intermediate',
    'explore.cefrB2': 'B2 Upper-Int.',
    'explore.cefrC1': 'C1 Advanced',
    'explore.cefrC2': 'C2 Proficient',
    'explore.posLabel': 'Part of speech',
    'explore.posAria': 'Part of speech',
    'explore.posAll': 'All POS',
    'explore.posN': 'Noun (n.)',
    'explore.posV': 'Verb (v.)',
    'explore.posAdj': 'Adjective (adj.)',
    'explore.posAdv': 'Adverb (adv.)',
    'explore.tagLabel': 'Word list',
    'explore.tagAria': 'Word list',
    'explore.tagAll': 'All lists',
    'explore.ipaLabel': 'IPA variant',
    'explore.ipaAria': 'IPA preference',
    'explore.ipaBoth': 'UK & US IPA',
    'explore.ipaUs': 'US only',
    'explore.ipaUk': 'UK only',
    'explore.ipaUsChip': 'US IPA only',
    'explore.ipaUkChip': 'UK IPA only',
    'explore.posChip': 'POS {pos}',
    'explore.resetFilters': 'Reset filters',
    'explore.removeFilterAria': 'Remove filter: {label}',
    'explore.loadingAria': 'Loading random word',
    'explore.prevWord': 'Prev',
    'explore.prevWordTitle': 'Previous word (Shortcut ←)',
    'explore.nextWord': 'Next',
    'explore.nextWordTitle': 'Next word (Shortcut →)',
    'explore.refreshQuote': 'New quote',
    'explore.notFound': 'Word “{query}” not found',
    'explore.clearLookupBtn': 'Back to random',
    'explore.lookupFailedStatus': 'Lookup failed (HTTP {status})',
    'explore.lookupFailedFormat': 'Lookup for “{query}” failed, please retry',
    'explore.lookupError': 'Lookup request error',
    'explore.emptyFilter': 'No words match the active filters. Try relaxing CEFR or POS.',
    'explore.emptyNext': 'No matching words left. Relax your filters and try again.',
    'explore.loadRandomFailed': 'Failed to load random words',

    // WordCard
    'word.cefrInferredSuffix': ' · Inferred',
    'word.cefrSource.cefrj': 'CEFR-J Vocabulary Profile',
    'word.cefrSource.octanove': 'Octanove C1/C2 Wordlist',
    'word.cefrSource.curated': 'Curated entry',
    'word.cefrSource.inferred': 'Inferred from frequency, Collins rating, and exam tags (not official)',
    'word.pronounceUkAria': 'Pronounce {word} in British English',
    'word.pronounceUsAria': 'Pronounce {word} in American English',
    'word.inflections': 'Inflections ({count})',
    'word.examplesAria': 'Bilingual examples',
    'word.examplesHeading': 'Examples',
    'word.exchange.p': 'Past',
    'word.exchange.d': 'Past part.',
    'word.exchange.i': 'Present part.',
    'word.exchange.3': '3rd sg.',
    'word.exchange.r': 'Comparative',
    'word.exchange.t': 'Superlative',
    'word.exchange.s': 'Plural',
    'word.exchange.0': 'Lemma',

    // Docs View (Redesigned Static Reference)
    'docs.tocAria': 'Documentation navigation',
    'docs.toc.overview': 'Quickstart',
    'docs.toc.endpoints': 'Overview',
    'docs.toc.reference': 'Endpoints',
    'docs.toc.negotiation': 'Formats',
    'docs.toc.limits': 'Rate Limits & Cache',
    'docs.toc.errors': 'Errors',

    'docs.overview.title': 'API Quickstart',
    'docs.overview.lead': 'Unauthenticated, read-only CORS (GET / HEAD / OPTIONS) with dual-track content negotiation across 8 output formats.',
    'docs.pill.noAuth': 'No Auth',
    'docs.pill.cors': 'CORS Read-Only',
    'docs.pill.formats': '8 Formats',
    'docs.pill.openapi': 'OpenAPI 3.1',
    'docs.copy': 'Copy',
    'docs.copied': 'Copied',
    'docs.copyBaseAria': 'Copy Base URL',
    'docs.copiedBaseAria': 'Base URL copied',
    'docs.codeTabsAria': 'Code example language',
    'docs.copyCodeAria': 'Copy code example',
    'docs.copiedCodeAria': 'Code example copied',
    'docs.openapiLink': 'OpenAPI Spec',

    'docs.endpoints.title': 'Endpoint Overview',
    'docs.endpoints.lead': 'Business endpoints return a {data, meta} envelope by default; health probes return plain JSON.',
    'docs.table.endpoint': 'Endpoint',
    'docs.table.desc': 'Description',
    'docs.table.formats': 'Formats',
    'docs.table.cache': 'Cache',
    'docs.table.action': 'Details',
    'docs.table.jump': 'Params & Examples ↓',
    'docs.formatsCount': '{n}',
    'docs.ep.daily': 'Daily or historical bilingual word & quote',
    'docs.ep.history': 'Recent persisted daily editions (newest first)',
    'docs.ep.randomWords': 'Filtered random word sampling without replacement',
    'docs.ep.randomQuotes': 'Filtered random bilingual quotes without replacement',
    'docs.ep.dictionary': 'Exact dictionary lookup with normalized fallback',
    'docs.ep.meta': 'Service version, inventory counts, timezone & filter enums',
    'docs.ep.probes': 'Process liveness & database/snapshot readiness probes',

    'docs.ref.title': 'Endpoint Reference',
    'docs.ref.lead': 'Complete query parameters, value bounds, request commands, and JSON response examples for each route.',
    'docs.ref.whitelistNote': 'All /api/v1/* endpoints enforce a case-sensitive query parameter whitelist. Unknown parameters (e.g. ?foo=1) return 400 Invalid Query Parameter.',
    'docs.ref.colParam': 'Parameter',
    'docs.ref.colType': 'Type / Range',
    'docs.ref.colDefault': 'Default',
    'docs.ref.colDesc': 'Description',
    'docs.ref.required': 'required',
    'docs.ref.pathTag': 'path',
    'docs.ref.headerTag': 'header',
    'docs.ref.commonParamsToggle': 'Common format, projection & conditional headers ({n})',
    'docs.ref.noParams': 'Ignores all query parameters.',
    'docs.ref.tabRequest': 'Request',
    'docs.ref.tabResponse': '200 Response',
    'docs.ref.showExamples': 'Show examples',
    'docs.ref.hideExamples': 'Hide examples',
    'docs.ref.extSuffix': '.ext suffix',
    'docs.ref.noExtSuffix': 'JSON only',
    'docs.ref.deprecatedAlias': 'Legacy alias /api/v1/words/{word} is deprecated; always use /api/v1/dictionary/random to look up the word "random".',
    'docs.ref.probesNote': '/healthz is a compatible alias for /readyz. /metrics is only exposed internally on 127.0.0.1:10621; the public gateway returns 404.',

    // Parameter descriptions
    'docs.p.date': 'Historical date (YYYY-MM-DD). Future dates return 400; missing dates fall back and set meta.fallback_from_date.',
    'docs.p.days': 'Maximum number of persisted editions to return (not a calendar day span).',
    'docs.p.before': 'Inclusive cutoff date; querying up to today attempts to ensure today’s edition exists.',
    'docs.p.pool': 'core samples from daily-eligible core words; all samples from the full dictionary.',
    'docs.p.countWords': 'Maximum words to return without replacement; fewer returned if fewer match.',
    'docs.p.countQuotes': 'Maximum quotes to return without replacement.',
    'docs.p.seed': 'Deterministic draw seed; reproducible within the same dataset_version & filters, cached 24h with ETag.',
    'docs.p.cefr': 'Comma-separated (OR): A1, A2, B1, B2, C1, C2. Combined across dimensions with AND.',
    'docs.p.pos': 'Comma-separated (OR): n, v, adj, adv, prep, conj, pron, interj, phrase.',
    'docs.p.tag': 'Comma-separated corpus or NGSL tier tags (e.g. cet4, ielts, gre, ngsl); list available via /api/v1/meta.',
    'docs.p.diff': 'Composite difficulty filter (0 disables). Maps CEFR first (A1=1 … C1/C2=5), else Collins rating.',
    'docs.p.minLenWord': 'Minimum headword length in characters (0 disables).',
    'docs.p.maxLenWord': 'Maximum headword length in characters (0 disables); must be ≥ min_len when both are positive.',
    'docs.p.category': 'Comma-separated quote categories (e.g. wisdom, learning); list available in /api/v1/meta.',
    'docs.p.minLenQuote': 'Minimum English quote length in characters (0 disables).',
    'docs.p.maxLenQuote': 'Maximum English quote length in characters (0 disables); must be ≥ min_len when both are positive.',
    'docs.p.wordPath': 'URL-encoded headword; exact utf8mb4_bin match first, then normalized stripword fallback.',
    'docs.p.format': 'Overrides Accept (case-insensitive, leading dot allowed e.g. .YML) when no .ext path suffix is present.',
    'docs.p.formatMeta': 'Accepted: json, yaml (alias yml).',
    'docs.p.formatHistory': 'Accepted: json, csv, xml, yaml (yml), markdown (md).',
    'docs.p.formatDict': 'Accepted: json, text (txt/plain), markdown (md), xml, yaml (yml), svg.',
    'docs.p.include': 'Comma-separated projection fields (ipa, senses, zh, en, examples, exchange, tags); omit for all. Always keeps id, word, cefr.',
    'docs.p.examples': 'Include up to 3 bilingual examples. Explicit value overrides include projection.',
    'docs.p.ipaVariant': 'IPA filter: both (UK & US), us, or uk.',
    'docs.p.theme': 'SVG card theme (dark enables dark palette; any other value uses light).',
    'docs.p.select': 'CSS selector for the JavaScript output target element.',
    'docs.p.ifNoneMatch': 'Send a previous ETag; returns empty 304 Not Modified when unchanged.',

    // Content Negotiation & Formats
    'docs.negotiation.title': 'Content Negotiation & Formats',
    'docs.negotiation.lead': 'All business routes resolve format in strict order: path .ext → ?format= → Accept header → default JSON.',
    'docs.negotiation.chainAria': 'Content negotiation priority',
    'docs.negotiation.defaultEnvelope': 'Default envelope',
    'docs.fmt.colName': 'Format / Aliases',
    'docs.fmt.colAccept': 'Matched Accept',
    'docs.fmt.colContentType': 'Response Content-Type',
    'docs.fmt.colNotes': 'Structure & Security',
    'docs.fmt.json': 'Full {data, meta} envelope, 2-space indented, unescaped IPA symbols.',
    'docs.fmt.text': 'Plain-text layout ideal for curl and terminal MOTD banners.',
    'docs.fmt.csv': 'Headered LF CSV with CWE-1236 spreadsheet formula-injection neutralization.',
    'docs.fmt.xml': 'UTF-8 <response> XML document; omits dynamic-key exchange map.',
    'docs.fmt.yaml': 'Full {data, meta} YAML serialization matching the JSON schema.',
    'docs.fmt.markdown': 'Formatted bilingual study note ready for Obsidian or Notion.',
    'docs.fmt.svg': '560×210 vector word card (?theme=light|dark) with HTML-escaped dynamic text.',
    'docs.fmt.js': 'Zero-dependency script injecting plain text via textContent (no HTML parsing).',

    // Rate Limiting & Caching
    'docs.limits.title': 'Rate Limiting & Caching',
    'docs.limits.lead': 'Use ETag conditional requests and local caching to stay well within limits. Always respect Retry-After on 429 responses.',
    'docs.limits.gwTitle': 'Nginx Gateway Limit',
    'docs.limits.gwBadge': 'Active by default',
    'docs.limits.gwRateLabel': 'Sustained per IP',
    'docs.limits.gwBurstLabel': 'Burst allowance',
    'docs.limits.gwZoneLabel': 'Zone capacity',
    'docs.limits.gwZoneVal': '~160k IPs (10m)',
    'docs.limits.gwDesc': 'Enforced on /api/* and all health probes before reaching Go. Exceeding limits returns HTTP 429 (application/problem+json) with Retry-After: 1 and X-Request-ID exposed to cross-origin scripts.',
    'docs.limits.appTitle': 'Go App-Layer Token Bucket',
    'docs.limits.appBadge': 'Optional',
    'docs.limits.appRateLabel': 'Default config',
    'docs.limits.appCapLabel': 'Tracked IP cap',
    'docs.limits.appCapVal': '8,192 IPs',
    'docs.limits.appHeaderLabel': 'Response headers',
    'docs.limits.appDesc': 'Enable security.rate_limit.enabled: true in configs/api.yaml when exposing port 10621 directly. Emits RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset, and Retry-After on 429.',
    'docs.limits.probeCallout': 'Probe exemption: /livez, /readyz, and /healthz bypass Go app-layer rate limiting, but remain subject to Nginx gateway limits.',
    'docs.limits.sampleToggle': 'View 429 Too Many Requests gateway response example',
    'docs.cache.heading': 'Cache-Control & ETag Matrix',
    'docs.cache.colScene': 'Endpoint / Scenario',
    'docs.cache.colPolicy': 'Cache-Control',
    'docs.cache.colNote': 'ETag & Behavior',
    'docs.cache.s1': 'Probes (/livez, /readyz) & error responses',
    'docs.cache.n1': 'No ETag; never cached by intermediaries, no 304.',
    'docs.cache.s2': 'GET /api/v1/meta',
    'docs.cache.n2': '60s short cache with strong ETag for fast hot-reload visibility.',
    'docs.cache.s3': 'GET /api/v1/daily (today)',
    'docs.cache.n3': 'Dynamically expires at server local midnight; ETag changes with rollover countdown.',
    'docs.cache.s4': 'GET /api/v1/daily?date=... (persisted)',
    'docs.cache.n4': 'Immutable historical edition cached for 24h with strong ETag.',
    'docs.cache.s5': 'GET /api/v1/daily?date=... (fallback / synthetic)',
    'docs.cache.n5': '60s short cache so backfills or dataset reloads surface quickly.',
    'docs.cache.s6': 'GET /api/v1/daily/history',
    'docs.cache.n6': '5-minute public cache with strong ETag.',
    'docs.cache.s7': 'Random words / quotes (no seed)',
    'docs.cache.n7': 'Fresh draw on every request; no ETag.',
    'docs.cache.s8': 'Random words / quotes (non-empty seed)',
    'docs.cache.n8': 'Reproducible within the same dataset_version; 24h cache + strong ETag.',
    'docs.cache.s9': 'GET /api/v1/dictionary/{word}',
    'docs.cache.n9': 'Matched entry cached for 24h with strong ETag.',
    'docs.cache.etagFoot': 'Cacheable responses include Vary: Accept, Accept-Encoding. Gateway Gzip may weaken strong ETags (W/); pass the received ETag verbatim in If-None-Match for 304.',

    // Error Handling
    'docs.errors.title': 'Errors & Status Codes',
    'docs.errors.lead': 'API business errors and gateway 429s follow RFC 9457 Problem Details (application/problem+json).',
    'docs.errors.sampleLabel': 'RFC 9457 Error Example (400)',
    'docs.errors.colCode': 'Status',
    'docs.errors.colTitle': 'Typical title',
    'docs.errors.colTrigger': 'Trigger',
    'docs.errors.colAction': 'Recommended Action',
    'docs.err.400.trigger': 'Unknown query parameter, unsupported format, future date, or out-of-range value',
    'docs.err.400.action': 'Fix the parameter name or value per detail and retry',
    'docs.err.404.trigger': 'Dictionary headword not found',
    'docs.err.404.action': 'Verify spelling and URL encoding',
    'docs.err.405.trigger': 'Non-read-only method (POST, PUT, DELETE, PATCH)',
    'docs.err.405.action': 'Use GET or HEAD (see Allow header)',
    'docs.err.406.trigger': 'No explicit format and Accept has no supported media type',
    'docs.err.406.action': 'Update Accept or specify .ext / ?format=',
    'docs.err.429.trigger': 'Nginx gateway or Go app-layer per-IP limit exceeded',
    'docs.err.429.action': 'Wait at least Retry-After seconds before retrying',
    'docs.err.500.trigger': 'Database query, edition generation, or encoding failure',
    'docs.err.500.action': 'Trace server logs with X-Request-ID',
    'docs.err.503.trigger': 'MySQL unreachable or dataset snapshot not loaded yet',
    'docs.err.503.action': 'Back off and check /readyz status',

    // Minimal Footer
    'footer.githubAria': 'Visit Open Daily English on GitHub',
  },
} as const;

/** Valid translation key union derived from the default zh-CN catalog. */
export type MessageKey = keyof (typeof MESSAGES)['zh-CN'];

const preference = ref<LocalePreference>('auto');
const browserLocale = ref<Locale>('zh-CN');

/** Resolves a BCP-47 language tag list to a supported UI locale. */
export function detectBrowserLocale(
  languages?: readonly string[] | null,
  fallbackLanguage?: string | null,
): Locale {
  const effectiveLangs =
    languages !== undefined
      ? languages
      : typeof navigator !== 'undefined'
        ? navigator.languages
        : undefined;
  const effectiveFallback =
    fallbackLanguage !== undefined
      ? fallbackLanguage
      : typeof navigator !== 'undefined'
        ? navigator.language
        : undefined;
  const candidates: string[] = [];
  if (effectiveLangs && effectiveLangs.length > 0) {
    for (const lang of effectiveLangs) {
      if (typeof lang === 'string' && lang.trim().length > 0) {
        candidates.push(lang.trim().toLowerCase());
      }
    }
  }
  if (typeof effectiveFallback === 'string' && effectiveFallback.trim().length > 0) {
    candidates.push(effectiveFallback.trim().toLowerCase());
  }

  for (const tag of candidates) {
    if (tag === 'zh' || tag.startsWith('zh-')) {
      return 'zh-CN';
    }
    if (tag.length > 0) {
      return 'en';
    }
  }
  return 'en';
}

function readNavigatorLocale(): Locale {
  if (typeof navigator === 'undefined') {
    return 'zh-CN';
  }
  return detectBrowserLocale(navigator.languages, navigator.language);
}

const activeLocale = computed<Locale>(() =>
  preference.value === 'auto' ? browserLocale.value : preference.value,
);

function syncDocumentLang(loc: Locale): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = loc;
  }
}

/** Reads persisted locale preference (if any) and syncs `<html lang>`. */
export function initLocalePreference(): Locale {
  browserLocale.value = readNavigatorLocale();
  try {
    const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (saved === 'zh-CN' || saved === 'en' || saved === 'auto') {
      preference.value = saved;
    } else {
      preference.value = 'auto';
    }
  } catch {
    preference.value = 'auto';
  }
  syncDocumentLang(activeLocale.value);
  return activeLocale.value;
}

/** Explicitly sets the UI locale and persists it to localStorage. */
export function setLocale(next: LocalePreference): void {
  preference.value = next;
  if (next === 'auto') {
    browserLocale.value = readNavigatorLocale();
  }
  try {
    if (next === 'auto') {
      window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    } else {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    }
  } catch {
    // Ignore storage failures in restricted contexts.
  }
  syncDocumentLang(activeLocale.value);
}

/** Toggles between `zh-CN` and `en`. */
export function toggleLocale(): void {
  setLocale(activeLocale.value === 'zh-CN' ? 'en' : 'zh-CN');
}

/** Translates a message key using the currently active locale with `{var}` interpolation. */
export function translate(
  key: MessageKey,
  params?: Record<string, string | number>,
): string {
  const table = MESSAGES[activeLocale.value];
  let text: string = table[key] ?? MESSAGES['zh-CN'][key] ?? key;
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}

/** Returns the localized human-readable label for a theme preference. */
export function translateThemeLabel(pref: ThemePreference): string {
  if (pref === 'light') {
    return translate('theme.light');
  }
  if (pref === 'dark') {
    return translate('theme.dark');
  }
  return translate('theme.system');
}

/** Reactive i18n composable for Vue components. */
export function useI18n(): {
  locale: ComputedRef<Locale>;
  preference: Ref<LocalePreference>;
  t: typeof translate;
  setLocale: typeof setLocale;
  toggleLocale: typeof toggleLocale;
} {
  return {
    locale: activeLocale,
    preference,
    t: translate,
    setLocale,
    toggleLocale,
  };
}
