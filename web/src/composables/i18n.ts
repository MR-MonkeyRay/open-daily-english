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
    'nav.stats': '统计',
    'nav.docs': '文档',
    'topbar.themeAria': '切换到{label}模式',
    'topbar.themeTitle': '切换到{label}模式',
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
    'today.browseCalendar': '在日历中浏览全部刊期',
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

    // Edition Calendar
    'calendar.eyebrow': '词历',
    'calendar.navAria': '切换月份',
    'calendar.prevMonth': '上个月',
    'calendar.nextMonth': '下个月',
    'calendar.thisMonth': '本月',
    'calendar.monthCount': '本月收录 {n} 个单词',
    'calendar.monthCountOne': '本月收录 1 个单词',
    'calendar.monthEmpty': '本月暂无已生成的刊期',
    'calendar.noEditions': '还没有已生成的刊期',
    'calendar.since': '自 {date} 起每日一词',
    'calendar.dayAria': '{date}：{word}',
    'calendar.todaySuffix': '，今日',
    'calendar.viewingSuffix': '，正在查看',
    'calendar.legendToday': '今日',
    'calendar.legendEmpty': '未生成',
    'calendar.legendNote': '仅可查看已生成并存档的日期',
    'calendar.loadingAria': '正在加载日历…',
    'calendar.loadFailed': '日历加载失败 (HTTP {status})',
    'calendar.badResponse': '日历数据格式异常，请重试',
    'calendar.networkError': '无法连接至后端 API 服务，日历暂不可用',

    // Explore View
    'explore.stageAria': '词库探索',
    'explore.searchPlaceholder': '输入单词查找（满 3 字母自动模糊匹配）…',
    'explore.suggestionsAria': '模糊搜索候选词',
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
    'explore.posAll': '全部词性',
    'explore.posN': '名词 (n.)',
    'explore.posV': '动词 (v.)',
    'explore.posAdj': '形容词 (adj.)',
    'explore.posAdv': '副词 (adv.)',
    'explore.tagLabel': '词表标签',
    'explore.tagAll': '全部词表',
    'explore.ipaLabel': '音标偏好',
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
    'explore.loadRandomFailedStatus': '加载随机词卡失败 (HTTP {status})',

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
    'docs.loadingAria': '正在加载接口文档',
    'docs.tocAria': '文档目录',
    'docs.toc.overview': '快速上手',
    'docs.toc.endpoints': '接口与参数样例',
    'docs.toc.limits': '速率限制',
    'docs.toc.errors': '错误状态码',

    'docs.overview.title': 'API 快速上手',
    'docs.overview.lead': '免鉴权、只读 CORS（GET / HEAD / OPTIONS），支持双轨内容协商与 8 种输出格式。',
    'docs.pill.noAuth': '免鉴权',
    'docs.pill.cors': 'CORS 只读',
    'docs.pill.openapi': 'OpenAPI 3.1',
    'docs.copy': '复制',
    'docs.copied': '已复制',
    'docs.copyFailed': '复制失败',
    'docs.copyBaseAria': '复制 Base URL',
    'docs.copiedBaseAria': '已复制 Base URL',
    'docs.copyFailedAria': '复制失败，请手动选中复制',
    'docs.codeTabsAria': '示例代码语言',
    'docs.copyCodeAria': '复制示例代码',
    'docs.copiedCodeAria': '已复制示例代码',
    'docs.openapiLink': '查看 OpenAPI 契约',

    'docs.endpoints.title': '接口与参数样例',
    'docs.endpoints.lead': '共 9 个只读业务端点，均无需鉴权；点击任意接口展开查看参数与请求 / 响应样例。',
    'docs.ep.daily': '当日或指定历史日期的双语一词与名言',
    'docs.ep.history': '近期已落库每日刊期列表（倒序）',
    'docs.ep.calendar': '按月列出已落库刊期的日期与单词（日历视图）',
    'docs.ep.randomWords': '按等级、词性、标签、长度无放回随机抽词',
    'docs.ep.randomQuotes': '按分类与长度无放回随机双语名言',
    'docs.ep.dictionarySearch': '按规范化词头模糊搜索与输入联想（前缀优先、子串补足）',
    'docs.ep.dictionary': '精准单词查询（支持拼写规范化回退）',
    'docs.ep.meta': '服务版本、词库规模、时区与筛选项统计',
    'docs.ep.stats': '公开调用统计、热门趋势、词库结构与刊期快照（带公共缓存）',

    'docs.ref.whitelistNote': '所有 /api/v1/* 业务端点均执行区分大小写的查询参数白名单校验，传入未定义参数（如 ?foo=1）将返回 400 Invalid Query Parameter。',
    'docs.ref.colParam': '参数',
    'docs.ref.colType': '类型 / 范围',
    'docs.ref.colDefault': '默认值',
    'docs.ref.colDesc': '说明',
    'docs.ref.required': '必填',
    'docs.ref.commonParamsToggle': '公共格式与字段投影参数（{n} 项）',
    'docs.ref.sampleTabsAria': '请求与响应样例',
    'docs.ref.tabRequest': '请求样例',
    'docs.ref.tabResponse': '200 响应样例',
    'docs.ref.showDetails': '参数与样例',
    'docs.ref.hideDetails': '收起',
    'docs.ref.expandAll': '全部展开',
    'docs.ref.collapseAll': '全部收起',
    'docs.ref.paramCount': '{n} 个参数',
    'docs.ref.searchNote': '仅返回 JSON（按 Accept 协商；传 ?format= 返回 400，拼接路径后缀如 /api/v1/dictionary.json 返回 404）；词条省略例句，缓存 5 分钟。',
    'docs.ref.deprecatedAlias': '旧别名 /api/v1/words/{word} 已弃用；查询单词 "random" 请务必使用 /api/v1/dictionary/random。',
    'docs.ref.statsNote': '响应带 Cache-Control: public, max-age=300 与强 ETag（支持 304）；仅接受 range 与 format 参数，请求自身不计入调用统计。summary.previous_total_requests 与 previous_start / previous_end 按当前窗口已过时长对齐上一周期（小时粒度近似）；hot_words 与 hot_filters 的每类列表最多 10 项。',

    // Parameter descriptions
    'docs.p.date': '历史日期（YYYY-MM-DD），晚于服务端今日返回 400；历史缺口回退最近一期并写入 meta.fallback_from_date（早于首期时纯内存计算，不写库）。',
    'docs.p.days': '最多返回的已落库刊期数（非自然日跨度）。',
    'docs.p.before': '截止日期（含当日），查询截至今日时会先尝试补齐当日刊期。',
    'docs.p.month': '月份（YYYY-MM），默认服务端当月，晚于当月返回 400；查询当月时会先尝试补齐当日刊期。',
    'docs.p.pool': 'core 从每日候选核心词池抽样（核心池为空时回退全词库）；all 从全词库抽样。',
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
    'docs.p.q': '搜索关键词（去空白后至少含 3 个 ASCII 字母）；规范化后优先匹配前缀，不足再以子串补足。',
    'docs.p.limit': '最多返回的候选词条数量（1–20）。',
    'docs.p.wordPath': 'URL 编码词头；优先按 utf8mb4_bin 精确匹配，未命中回退至规范化 stripword。',
    'docs.p.format': '覆盖 Accept 请求头（忽略大小写与前导点，如 .YML）；仅当未传路径 .ext 后缀时生效。',
    'docs.p.formatMeta': '支持 json 或 yaml（别名 yml）。',
    'docs.p.formatStats': '支持 json 或 yaml（别名 yml），支持路径后缀 .json / .yaml、?format= 与 Accept 协商。',
    'docs.p.range': '统计时间段：滚动（24h, 3d, 7d, 14d, 30d, 90d, 180d, 1y）或日历（today, week, month, year），仅影响 usage.summary。',
    'docs.p.formatHistory': '支持 json、csv、xml、yaml（yml）、markdown（md）。',
    'docs.p.formatCalendar': '支持 json、csv、yaml（yml）。',
    'docs.p.formatDict': '支持 json、text（txt/plain）、markdown（md）、xml、yaml（yml）、svg。',
    'docs.p.include': '逗号分隔投影字段（ipa, senses, zh, en, examples, exchange, tags）；省略返回全部字段，始终保留 id、word 与分级属性。',
    'docs.p.examples': '是否返回双语例句（最多 3 条）；显式传值优先于 include 投影。',
    'docs.p.ipaVariant': '音标变体筛选：both（英美双音标）、us（美式）、uk（英式）。',
    'docs.p.theme': 'SVG 词卡主题（仅 dark 启用暗色，其余值均为浅色）。',
    'docs.p.select': 'JS 输出格式的挂载容器 CSS 选择器。',

    // Rate Limiting & Caching
    'docs.limits.title': '速率限制',
    'docs.limits.lead': '公共接口按单 IP 限速，触发 429 时请遵守 Retry-After 响应头。',
    'docs.limits.rateLabel': '单 IP 平均速率',
    'docs.limits.burstLabel': '瞬时突发额度',
    'docs.limits.statusLabel': '超限状态码',
    'docs.limits.headerLabel': '重试等待头',
    'docs.limits.desc': '默认单 IP 限制为每秒 25 次请求，允许最多 50 次瞬时突发。超限时返回 HTTP 429（application/problem+json），并附带 Retry-After 与 X-Request-ID 响应头（浏览器跨域脚本可直接读取）。',
    'docs.limits.sampleToggle': '查看 429 Too Many Requests 响应样例',

    // Error Handling
    'docs.errors.title': '错误处理与状态码',
    'docs.errors.lead': '所有已注册 API 端点与网关限流错误响应均遵循 RFC 9457 Problem Details（application/problem+json）。',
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
    'docs.err.429.trigger': '请求频率超过单 IP 限速阈值',
    'docs.err.429.action': '至少等待 Retry-After 指定的秒数再重试',
    'docs.err.500.trigger': '服务端内部处理异常',
    'docs.err.500.action': '稍后重试；如需反馈请附带响应头 X-Request-ID',
    'docs.err.503.trigger': '数据库不可用、词库尚未就绪或快照尚未加载',
    'docs.err.503.action': '稍后退避重试',

    // Stats View (Editorial Almanac & Telemetry Bento)
    'stats.stageAria': '公开统计与馆藏语料年鉴',
    'stats.tocAria': '统计分区导航',
    'stats.zone.telemetry': '实时遥测',
    'stats.zone.corpus': '馆藏语料',
    'stats.title': '公开统计',
    'stats.updatedAt': '数据更新于 {time}',
    'stats.kpi.quotesSub': '名言 {count}',
    'stats.pos.other': '其他词性',
    'stats.ngsl.helpAria': '查看 NGSL 词频分层缩写说明',
    'stats.ngsl.helpNgsl': 'New General Service List · 新通用核心高频词表（覆盖日常英语约 92% 文本）',
    'stats.ngsl.helpBsl': 'Business Service List · 商务英语核心高频词表',
    'stats.ngsl.helpTsl': 'TOEIC Service List · 托业职场与国际交流高频词表',
    'stats.ngsl.helpNawl': 'New Academic Word List · 新学术英语核心高频词表',

    'stats.rangeAria': '选择统计时间段',
    'stats.rangeMore': '更多',
    'stats.rangeQuick.today': '今天',
    'stats.rangeQuick.24h': '24h',
    'stats.rangeQuick.7d': '7天',
    'stats.rangeQuick.30d': '30天',
    'stats.rangeGroup.rolling': '滚动',
    'stats.rangeGroup.calendar': '日历',
    'stats.range.24h': '近 24 小时',
    'stats.range.3d': '近 3 天',
    'stats.range.7d': '近 7 天',
    'stats.range.14d': '近 14 天',
    'stats.range.30d': '近 30 天',
    'stats.range.90d': '近 90 天',
    'stats.range.180d': '近 180 天',
    'stats.range.1y': '近 1 年',
    'stats.range.today': '今天',
    'stats.range.week': '本周',
    'stats.range.month': '本月',
    'stats.range.year': '今年',

    'stats.section.overview': '概览',
    'stats.section.popular': '大家在查什么',
    'stats.section.corpus': '馆藏语料快照',

    'stats.kpi.periodRequests': '期内接口调用',
    'stats.kpi.todayRequests': '今日累计',
    'stats.kpi.wordCount': '词典词条',
    'stats.kpi.corePoolSub': '精选池 {count}',
    'stats.kpi.exampleCount': '双语例句',
    'stats.kpi.vsPreviousShort': '较上期',
    'stats.kpi.compareRange': '对比 {range}',
    'stats.kpi.noBaseline': '暂无上期基线',

    'stats.chart.trendTitle': '请求趋势',
    'stats.chart.requestsLabel': '请求数',
    'stats.chart.totalShort': '累计',
    'stats.chart.averageLabel': '均值',
    'stats.chart.trendAria': '调用趋势折线图：累计 {total} 次请求，均值 {avg}，峰值 {peak}（{peakTime}）',
    'stats.chart.trendAriaEmpty': '调用趋势折线图：所选时间段内暂无已采集数据',
    'stats.chart.hourTitle': '24 小时活跃节律',
    'stats.chart.hourSubtitle': '服务端本地 00:00–23:00',
    'stats.chart.hourPeakSummary': '高峰 {hour}（{count}）',
    'stats.chart.hourAria': '24 小时活跃柱状图：累计 {total} 次请求，高峰时段 {peakHour}（{peak} 次）',
    'stats.chart.hourAriaEmpty': '24 小时活跃柱状图：所选时间段内暂无请求数据',
    'stats.chart.tableToggle': '查看数据表',
    'stats.chart.chartToggle': '返回图表视图',
    'stats.chart.colTime': '时间',
    'stats.chart.colHour': '时段',
    'stats.chart.colRequests': '请求数',
    'stats.chart.noDataCell': '未采集',
    'stats.chart.peakBadge': '峰值',
    'stats.chart.inProgressBadge': '进行中',
    'stats.chart.inProgressLabel': '{label}（进行中）',

    'stats.panel.byEndpoint': '业务端点分布',
    'stats.panel.byFormat': '输出格式占比',
    'stats.panel.hotWords': '热门查词标本席',
    'stats.panel.hotFilters': '热门筛选偏好',
    'stats.panel.hotCefr': '热门等级筛选',
    'stats.panel.hotTags': '热门词表筛选',
    'stats.panel.cefrDist': 'CEFR 难度等级结构',
    'stats.panel.posDist': '词性构成',
    'stats.panel.tagsDist': '核心考试与词表覆盖',
    'stats.panel.quoteCategories': '双语名言分类',
    'stats.panel.ngslTiers': 'NGSL 词频分层',
    'stats.panel.collinsStars': '柯林斯星级分布',
    'stats.panel.wordLength': '词长区间直方分布',
    'stats.panel.wordLengthUnit': '{bucket} 字母',
    'stats.action.lookupWord': '在词库中查询 {word}',
    'stats.action.lookupCount': '{count} 次查询',
    'stats.action.filterBy': '按 {label} 浏览词库',
    'stats.action.exploreWords': '前往词库探索单词',

    'stats.loadingAria': '正在加载统计数据',
    'stats.emptyUsage': '当前时间段内暂无调用记录',
    'stats.emptyPopular': '该时间段尚无高频查词或筛选记录',
    'stats.disabledTitle': '调用统计未启用',
    'stats.disabledBody': '此节点未开启访问计数；下方仍可浏览馆藏语料结构与近期每日一词。',
    'stats.collectingTitle': '统计采集中',
    'stats.collectingBody': '当前窗口尚未生成汇总数据；下方仍可浏览馆藏语料结构与近期每日一词。',
    'stats.notice.memory': '统计目前仅保存在内存中，服务重启后会从零开始累计。',
    'stats.notice.degraded': '统计数据暂时仅保存在内存中，服务重启或文件恢复前历史计数可能不完整。',
    'stats.error.loadFailed': '统计数据加载失败 (HTTP {status})',
    'stats.error.badResponse': '统计数据格式异常，请稍后重试',
    'stats.error.network': '无法连接至后端 API 服务，统计暂不可用',
    'stats.error.rangeSwitchFailed': '加载「{range}」失败：{detail}',
    'stats.retry': '重试',

    'stats.endpoint.daily': '每日一词',
    'stats.endpoint.daily_history': '近期刊期',
    'stats.endpoint.daily_calendar': '刊期日历',
    'stats.endpoint.random_words': '随机抽词',
    'stats.endpoint.random_quotes': '随机名言',
    'stats.endpoint.dictionary_search': '模糊搜索',
    'stats.endpoint.dictionary_lookup': '精准查词',

    'stats.format.json': 'JSON',
    'stats.format.text': '纯文本',
    'stats.format.csv': 'CSV',
    'stats.format.xml': 'XML',
    'stats.format.yaml': 'YAML',
    'stats.format.markdown': 'Markdown',
    'stats.format.svg': 'SVG 词卡',
    'stats.format.js': 'JS 嵌入',

    'stats.collins.star': '{n} 星',
    'stats.collins.unrated': '未评级',
    'stats.ngsl.unlisted': '词表外',

    'stats.chart.modeArea': '面积图',
    'stats.chart.modeBars': '柱状图',
    'stats.chart.modeMatrix': '热力矩阵',
    'stats.chart.movingAvg': '平滑均线',
    'stats.chart.movingAvgShort': '均线',
    'stats.chart.quadrantNight': '凌晨 00–05',
    'stats.chart.quadrantMorning': '上午 06–11',
    'stats.chart.quadrantAfternoon': '下午 12–17',
    'stats.chart.quadrantEvening': '夜晚 18–23',
    'stats.chart.vsMean': '{ratio}× 均值',
    'stats.chart.ofDay': '占全天 {pct}',
    'stats.chart.heatLow': '低谷',
    'stats.chart.heatHigh': '高峰',

    'stats.donut.totalLabel': '累计',
    'stats.donut.otherLabel': '其他 ({n})',
    'stats.donut.colItem': '分类',
    'stats.donut.colShare': '占比',

    'stats.domain.all': '全部域',
    'stats.domain.daily': '每日期刊',
    'stats.domain.lookup': '词典检索',
    'stats.domain.random': '随机探索',
    'stats.domain.lookupDepth': '查词深读比',
    'stats.domain.archiveDepth': '刊期回溯比',

    'stats.radar.clearFilter': '重置 {cefr}',
    'stats.radar.matchedWords': '联动命中 {n} 词',
    'stats.radar.exploreCefr': '浏览 {cefr} 词库',

    'stats.corpus.trackDomestic': '国内升学进阶',
    'stats.corpus.trackInternational': '国际学术标化',
    'stats.corpus.cet6Baseline': '六级基准',
    'stats.corpus.waffleCoreShare': '核心 {core} ({pct})',
    'stats.corpus.rulerPeakBadge': '英语词干主峰',

    'stats.pos.n': '名词',
    'stats.pos.v': '动词',
    'stats.pos.adj': '形容词',
    'stats.pos.adv': '副词',
    'stats.pos.phrase': '短语',
    'stats.pos.prep': '介词',
    'stats.pos.conj': '连词',
    'stats.pos.pron': '代词',
    'stats.pos.interj': '感叹词',

    'stats.tag.zk': '中考',
    'stats.tag.gk': '高考',
    'stats.tag.cet4': '四级',
    'stats.tag.cet6': '六级',
    'stats.tag.ky': '考研',
    'stats.tag.ielts': 'IELTS',
    'stats.tag.toefl': 'TOEFL',
    'stats.tag.gre': 'GRE',
    'stats.tag.oxford': '牛津 3k',
    'stats.tagFull.zk': '中考',
    'stats.tagFull.gk': '高考',
    'stats.tagFull.cet4': '四级 · CET-4',
    'stats.tagFull.cet6': '六级 · CET-6',
    'stats.tagFull.ky': '考研',
    'stats.tagFull.ielts': '雅思 · IELTS',
    'stats.tagFull.toefl': '托福 · TOEFL',
    'stats.tagFull.gre': 'GRE',
    'stats.tagFull.oxford': '牛津 3000',

    'stats.quoteCat.wisdom': '哲思智识',
    'stats.quoteCat.learning': '治学求知',
    'stats.quoteCat.perseverance': '坚韧笃行',
    'stats.quoteCat.literature': '文学修辞',
    'stats.quoteCat.curiosity': '探索好奇',
    'stats.quoteCat.life': '人生体悟',
    'stats.quoteCat.time': '岁月时序',
    'stats.quoteCat.courage': '勇气担当',

    // Async View Loading & Recovery
    'asyncView.loadFailedTitle': '无法加载「{view}」视图',
    'asyncView.loadFailedMessage': '页面组件加载失败，请检查网络连接后重试，或刷新整个页面。',
    'asyncView.preloadFailedTitle': '「{view}」视图资源已更新或失效',
    'asyncView.preloadFailedMessage': '站点可能刚刚发布新版本，旧资源无法继续加载。你可以先重试，或刷新页面以获取最新版本。',
    'asyncView.preloadBanner': '页面部分资源加载失败，站点可能刚刚更新，请刷新页面以获取最新版本。',
    'asyncView.retry': '重试',
    'asyncView.reload': '刷新页面',

    // Minimal Footer
    'footer.githubAria': '访问 open-daily-english GitHub 仓库',
    'footer.licenseAria': '查看 GPL-3.0 开源协议',
  },
  en: {
    // Navigation & Topbar
    'brand.homeAria': 'Open Daily English Home',
    'nav.aria': 'Primary navigation',
    'nav.today': 'Today',
    'nav.explore': 'Explore',
    'nav.stats': 'Stats',
    'nav.docs': 'Docs',
    'topbar.themeAria': 'Switch to {label} mode',
    'topbar.themeTitle': 'Switch to {label} mode',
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
    'today.browseCalendar': 'Browse all editions in the calendar',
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

    // Edition Calendar
    'calendar.eyebrow': 'Word calendar',
    'calendar.navAria': 'Change month',
    'calendar.prevMonth': 'Previous month',
    'calendar.nextMonth': 'Next month',
    'calendar.thisMonth': 'This month',
    'calendar.monthCount': '{n} words this month',
    'calendar.monthCountOne': '1 word this month',
    'calendar.monthEmpty': 'No editions stored this month',
    'calendar.noEditions': 'No editions have been stored yet',
    'calendar.since': 'One word a day since {date}',
    'calendar.dayAria': '{date}: {word}',
    'calendar.todaySuffix': ', today',
    'calendar.viewingSuffix': ', now viewing',
    'calendar.legendToday': 'Today',
    'calendar.legendEmpty': 'No edition',
    'calendar.legendNote': 'Only dates with a stored edition can be opened',
    'calendar.loadingAria': 'Loading calendar…',
    'calendar.loadFailed': 'Failed to load the calendar (HTTP {status})',
    'calendar.badResponse': 'Unexpected calendar response; please retry',
    'calendar.networkError': 'Unable to reach the API server; the calendar is unavailable',

    // Explore View
    'explore.stageAria': 'Dictionary Explorer',
    'explore.searchPlaceholder': 'Search a word (fuzzy match at 3+ letters)…',
    'explore.suggestionsAria': 'Fuzzy search suggestions',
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
    'explore.posAll': 'All POS',
    'explore.posN': 'Noun (n.)',
    'explore.posV': 'Verb (v.)',
    'explore.posAdj': 'Adjective (adj.)',
    'explore.posAdv': 'Adverb (adv.)',
    'explore.tagLabel': 'Word list',
    'explore.tagAll': 'All lists',
    'explore.ipaLabel': 'IPA variant',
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
    'explore.loadRandomFailedStatus': 'Failed to load random words (HTTP {status})',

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
    'docs.loadingAria': 'Loading API documentation',
    'docs.tocAria': 'Documentation navigation',
    'docs.toc.overview': 'Quickstart',
    'docs.toc.endpoints': 'Endpoints & Examples',
    'docs.toc.limits': 'Rate Limiting',
    'docs.toc.errors': 'Errors',

    'docs.overview.title': 'API Quickstart',
    'docs.overview.lead': 'Unauthenticated, read-only CORS (GET / HEAD / OPTIONS) with dual-track content negotiation across 8 output formats.',
    'docs.pill.noAuth': 'No Auth',
    'docs.pill.cors': 'CORS Read-Only',
    'docs.pill.openapi': 'OpenAPI 3.1',
    'docs.copy': 'Copy',
    'docs.copied': 'Copied',
    'docs.copyFailed': 'Copy failed',
    'docs.copyBaseAria': 'Copy Base URL',
    'docs.copiedBaseAria': 'Base URL copied',
    'docs.copyFailedAria': 'Copy failed; please copy manually',
    'docs.codeTabsAria': 'Code example language',
    'docs.copyCodeAria': 'Copy code example',
    'docs.copiedCodeAria': 'Code example copied',
    'docs.openapiLink': 'OpenAPI Spec',

    'docs.endpoints.title': 'Endpoints & Examples',
    'docs.endpoints.lead': 'All 9 read-only endpoints require no authentication. Click any API to expand its parameters and examples.',
    'docs.ep.daily': 'Daily or historical bilingual word & quote',
    'docs.ep.history': 'Recent persisted daily editions (newest first)',
    'docs.ep.calendar': 'Dates and words of the persisted editions in one month (calendar view)',
    'docs.ep.randomWords': 'Filtered random word sampling without replacement',
    'docs.ep.randomQuotes': 'Filtered random bilingual quotes without replacement',
    'docs.ep.dictionarySearch': 'Fuzzy word search & autocomplete (prefix first, substring fallback)',
    'docs.ep.dictionary': 'Exact dictionary lookup with normalized fallback',
    'docs.ep.meta': 'Service version, inventory counts, timezone & filter enums',
    'docs.ep.stats': 'Public usage telemetry, trends, corpus inventory & edition archive (cached)',

    'docs.ref.whitelistNote': 'All /api/v1/* endpoints enforce a case-sensitive query parameter whitelist. Unknown parameters (e.g. ?foo=1) return 400 Invalid Query Parameter.',
    'docs.ref.colParam': 'Parameter',
    'docs.ref.colType': 'Type / Range',
    'docs.ref.colDefault': 'Default',
    'docs.ref.colDesc': 'Description',
    'docs.ref.required': 'required',
    'docs.ref.commonParamsToggle': 'Common format & projection parameters ({n})',
    'docs.ref.sampleTabsAria': 'Request and response examples',
    'docs.ref.tabRequest': 'Request',
    'docs.ref.tabResponse': '200 Response',
    'docs.ref.showDetails': 'Params & examples',
    'docs.ref.hideDetails': 'Collapse',
    'docs.ref.expandAll': 'Expand all',
    'docs.ref.collapseAll': 'Collapse all',
    'docs.ref.paramCount': '{n} params',
    'docs.ref.searchNote': 'Returns JSON only via Accept (?format= returns 400; path extensions like /api/v1/dictionary.json return 404). Omits example sentences and caches for 5 minutes.',
    'docs.ref.deprecatedAlias': 'Legacy alias /api/v1/words/{word} is deprecated; always use /api/v1/dictionary/random to look up the word "random".',
    'docs.ref.statsNote': 'Sent with Cache-Control: public, max-age=300 and strong ETag (304). Accepts only range and format; calls to /api/v1/stats are excluded from telemetry. summary.previous_total_requests with previous_start / previous_end compares the same elapsed span of the previous period (approximate at hourly resolution); hot_words and each hot_filters list hold at most 10 entries.',

    // Parameter descriptions
    'docs.p.date': 'Historical date (YYYY-MM-DD). Future dates return 400; gaps fall back with meta.fallback_from_date (dates before the first edition are synthesized in memory).',
    'docs.p.days': 'Maximum number of persisted editions to return (not a calendar day span).',
    'docs.p.before': 'Inclusive cutoff date; querying up to today attempts to ensure today’s edition exists.',
    'docs.p.month': 'Month (YYYY-MM), defaulting to the server’s current month; later months return 400. Querying the current month first attempts to ensure today’s edition exists.',
    'docs.p.pool': 'core samples from daily-eligible core words (falling back to all words if none are eligible); all samples from the full dictionary.',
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
    'docs.p.q': 'Search query (at least 3 ASCII letters after trimming); normalized prefix hits first, then substring matches.',
    'docs.p.limit': 'Maximum number of matching word entries to return (1–20).',
    'docs.p.wordPath': 'URL-encoded headword; exact utf8mb4_bin match first, then normalized stripword fallback.',
    'docs.p.format': 'Overrides Accept (case-insensitive, leading dot allowed e.g. .YML) when no .ext path suffix is present.',
    'docs.p.formatMeta': 'Accepted: json, yaml (alias yml).',
    'docs.p.formatStats': 'Accepted: json, yaml (alias yml), via .json/.yaml path suffix, ?format=, or Accept.',
    'docs.p.range': 'Time window: rolling (24h, 3d, 7d, 14d, 30d, 90d, 180d, 1y) or calendar (today, week, month, year). Affects only usage.summary.',
    'docs.p.formatHistory': 'Accepted: json, csv, xml, yaml (yml), markdown (md).',
    'docs.p.formatCalendar': 'Accepted: json, csv, yaml (yml).',
    'docs.p.formatDict': 'Accepted: json, text (txt/plain), markdown (md), xml, yaml (yml), svg.',
    'docs.p.include': 'Comma-separated projection fields (ipa, senses, zh, en, examples, exchange, tags); omit for all. Always keeps id, word, and grading fields.',
    'docs.p.examples': 'Include up to 3 bilingual examples. Explicit value overrides include projection.',
    'docs.p.ipaVariant': 'IPA filter: both (UK & US), us, or uk.',
    'docs.p.theme': 'SVG card theme (dark enables dark palette; any other value uses light).',
    'docs.p.select': 'CSS selector for the JavaScript output target element.',

    // Rate Limiting & Caching
    'docs.limits.title': 'Rate Limiting',
    'docs.limits.lead': 'Public endpoints are rate-limited per IP. Respect the Retry-After header when receiving HTTP 429.',
    'docs.limits.rateLabel': 'Sustained per IP',
    'docs.limits.burstLabel': 'Burst allowance',
    'docs.limits.statusLabel': 'Exceeded status',
    'docs.limits.headerLabel': 'Backoff header',
    'docs.limits.desc': 'Each client IP is allowed 25 requests/sec sustained with bursts up to 50 requests. Exceeding the limit returns HTTP 429 (application/problem+json) with Retry-After and X-Request-ID headers exposed to cross-origin scripts.',
    'docs.limits.sampleToggle': 'View 429 Too Many Requests response example',

    // Error Handling
    'docs.errors.title': 'Errors & Status Codes',
    'docs.errors.lead': 'All registered API endpoint and gateway rate-limit errors follow RFC 9457 Problem Details (application/problem+json).',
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
    'docs.err.429.trigger': 'Per-IP request rate limit exceeded',
    'docs.err.429.action': 'Wait at least Retry-After seconds before retrying',
    'docs.err.500.trigger': 'Unexpected server error',
    'docs.err.500.action': 'Retry shortly; include X-Request-ID if reporting an issue',
    'docs.err.503.trigger': 'Database unavailable, dataset not ready, or snapshot not loaded',
    'docs.err.503.action': 'Retry with exponential backoff',

    // Stats View (Editorial Almanac & Telemetry Bento)
    'stats.stageAria': 'Public Statistics & Corpus Almanac',
    'stats.tocAria': 'Statistics section jump',
    'stats.zone.telemetry': 'Live Telemetry',
    'stats.zone.corpus': 'Corpus Snapshot',
    'stats.title': 'Public Statistics',
    'stats.updatedAt': 'Updated {time}',
    'stats.kpi.quotesSub': 'Quotes {count}',
    'stats.pos.other': 'Other POS',
    'stats.ngsl.helpAria': 'About NGSL frequency tier abbreviations',
    'stats.ngsl.helpNgsl': 'New General Service List — ~2,800 core high-frequency general English words',
    'stats.ngsl.helpBsl': 'Business Service List — core business & workplace English vocabulary',
    'stats.ngsl.helpTsl': 'TOEIC Service List — international workplace & TOEIC core vocabulary',
    'stats.ngsl.helpNawl': 'New Academic Word List — core academic & research English vocabulary',

    'stats.rangeAria': 'Select statistics time range',
    'stats.rangeMore': 'More',
    'stats.rangeQuick.today': 'Today',
    'stats.rangeQuick.24h': '24h',
    'stats.rangeQuick.7d': '7d',
    'stats.rangeQuick.30d': '30d',
    'stats.rangeGroup.rolling': 'Rolling',
    'stats.rangeGroup.calendar': 'Calendar',
    'stats.range.24h': 'Last 24 hours',
    'stats.range.3d': 'Last 3 days',
    'stats.range.7d': 'Last 7 days',
    'stats.range.14d': 'Last 14 days',
    'stats.range.30d': 'Last 30 days',
    'stats.range.90d': 'Last 90 days',
    'stats.range.180d': 'Last 180 days',
    'stats.range.1y': 'Last 1 year',
    'stats.range.today': 'Today',
    'stats.range.week': 'This week',
    'stats.range.month': 'This month',
    'stats.range.year': 'This year',

    'stats.section.overview': 'Overview',
    'stats.section.popular': 'Trending Lookups',
    'stats.section.corpus': 'Corpus Snapshot',

    'stats.kpi.periodRequests': 'Requests',
    'stats.kpi.todayRequests': 'Today’s requests',
    'stats.kpi.wordCount': 'Dictionary entries',
    'stats.kpi.corePoolSub': 'Core pool {count}',
    'stats.kpi.exampleCount': 'Bilingual examples',
    'stats.kpi.vsPreviousShort': 'vs prev. period',
    'stats.kpi.compareRange': 'vs {range}',
    'stats.kpi.noBaseline': 'No prior baseline',

    'stats.chart.trendTitle': 'Request Trend',
    'stats.chart.requestsLabel': 'Requests',
    'stats.chart.totalShort': 'Total',
    'stats.chart.averageLabel': 'Average',
    'stats.chart.trendAria': 'Request trend line chart: {total} total requests, average {avg}, peak {peak} at {peakTime}',
    'stats.chart.trendAriaEmpty': 'Request trend line chart: no collected data in the selected range',
    'stats.chart.hourTitle': '24-Hour Rhythm',
    'stats.chart.hourSubtitle': 'Server local 00:00–23:00',
    'stats.chart.hourPeakSummary': 'Peak {hour} ({count})',
    'stats.chart.hourAria': 'Hourly activity bar chart: {total} total requests, peak hour {peakHour} ({peak} requests)',
    'stats.chart.hourAriaEmpty': 'Hourly activity bar chart: no request data in the selected range',
    'stats.chart.tableToggle': 'View data table',
    'stats.chart.chartToggle': 'Back to chart',
    'stats.chart.colTime': 'Time',
    'stats.chart.colHour': 'Hour',
    'stats.chart.colRequests': 'Requests',
    'stats.chart.noDataCell': 'Not collected',
    'stats.chart.peakBadge': 'Peak',
    'stats.chart.inProgressBadge': 'in progress',
    'stats.chart.inProgressLabel': '{label} (in progress)',

    'stats.panel.byEndpoint': 'By Endpoint',
    'stats.panel.byFormat': 'By Output Format',
    'stats.panel.hotWords': 'Trending Word Specimens',
    'stats.panel.hotFilters': 'Popular Filter Dimensions',
    'stats.panel.hotCefr': 'Popular CEFR Filters',
    'stats.panel.hotTags': 'Popular Word Lists',
    'stats.panel.cefrDist': 'CEFR Level Structure',
    'stats.panel.posDist': 'Part of Speech',
    'stats.panel.tagsDist': 'Exam & Word List Coverage',
    'stats.panel.quoteCategories': 'Quote Categories',
    'stats.panel.ngslTiers': 'NGSL Frequency Tiers',
    'stats.panel.collinsStars': 'Collins Star Ratings',
    'stats.panel.wordLength': 'Word Length Histogram',
    'stats.panel.wordLengthUnit': '{bucket} chars',
    'stats.action.lookupWord': 'Look up {word} in Explorer',
    'stats.action.lookupCount': '{count} lookups',
    'stats.action.filterBy': 'Explore words matching {label}',
    'stats.action.exploreWords': 'Explore words in Dictionary',

    'stats.loadingAria': 'Loading statistics',
    'stats.emptyUsage': 'No recorded requests in this range yet',
    'stats.emptyPopular': 'No trending lookups or filters in this window yet',
    'stats.disabledTitle': 'Usage statistics are disabled',
    'stats.disabledBody': 'Traffic counting is turned off on this server. Browse the corpus snapshot and recent editions below.',
    'stats.collectingTitle': 'Collecting usage statistics',
    'stats.collectingBody': 'No usage summary has been generated yet. Browse the corpus snapshot and recent editions below.',
    'stats.notice.memory': 'Usage statistics are currently kept in memory only and reset to zero when the server restarts.',
    'stats.notice.degraded': 'Stats persistence is temporarily degraded; usage data is currently kept in memory only.',
    'stats.error.loadFailed': 'Failed to load statistics (HTTP {status})',
    'stats.error.badResponse': 'Unexpected statistics response; please retry',
    'stats.error.network': 'Unable to reach the API server; statistics are unavailable',
    'stats.error.rangeSwitchFailed': 'Failed to load {range}: {detail}',
    'stats.retry': 'Retry',

    'stats.endpoint.daily': 'Daily edition',
    'stats.endpoint.daily_history': 'Edition history',
    'stats.endpoint.daily_calendar': 'Edition calendar',
    'stats.endpoint.random_words': 'Random words',
    'stats.endpoint.random_quotes': 'Random quotes',
    'stats.endpoint.dictionary_search': 'Dictionary search',
    'stats.endpoint.dictionary_lookup': 'Dictionary lookup',

    'stats.format.json': 'JSON',
    'stats.format.text': 'Plain Text',
    'stats.format.csv': 'CSV',
    'stats.format.xml': 'XML',
    'stats.format.yaml': 'YAML',
    'stats.format.markdown': 'Markdown',
    'stats.format.svg': 'SVG Card',
    'stats.format.js': 'JS Embed',

    'stats.collins.star': '{n}-star',
    'stats.collins.unrated': 'Unrated',
    'stats.ngsl.unlisted': 'Unlisted',

    'stats.chart.modeArea': 'Area',
    'stats.chart.modeBars': 'Columns',
    'stats.chart.modeMatrix': 'Heatmap',
    'stats.chart.movingAvg': 'Moving average',
    'stats.chart.movingAvgShort': 'MA',
    'stats.chart.quadrantNight': 'Night 00–05',
    'stats.chart.quadrantMorning': 'Morning 06–11',
    'stats.chart.quadrantAfternoon': 'Afternoon 12–17',
    'stats.chart.quadrantEvening': 'Evening 18–23',
    'stats.chart.vsMean': '{ratio}× mean',
    'stats.chart.ofDay': '{pct} of day',
    'stats.chart.heatLow': 'Low',
    'stats.chart.heatHigh': 'Peak',

    'stats.donut.totalLabel': 'Total',
    'stats.donut.otherLabel': 'Other ({n})',
    'stats.donut.colItem': 'Category',
    'stats.donut.colShare': 'Share',

    'stats.domain.all': 'All domains',
    'stats.domain.daily': 'Daily',
    'stats.domain.lookup': 'Dictionary',
    'stats.domain.random': 'Random',
    'stats.domain.lookupDepth': 'Lookup / Search',
    'stats.domain.archiveDepth': 'Archive / Daily',

    'stats.radar.clearFilter': 'Clear {cefr}',
    'stats.radar.matchedWords': '{n} matching hot words',
    'stats.radar.exploreCefr': 'Explore {cefr} words',

    'stats.corpus.trackDomestic': 'Academic progression',
    'stats.corpus.trackInternational': 'International tests',
    'stats.corpus.cet6Baseline': 'CET-6 ref',
    'stats.corpus.waffleCoreShare': 'Core {core} ({pct})',
    'stats.corpus.rulerPeakBadge': 'Core stem peak',

    'stats.pos.n': 'Noun',
    'stats.pos.v': 'Verb',
    'stats.pos.adj': 'Adjective',
    'stats.pos.adv': 'Adverb',
    'stats.pos.phrase': 'Phrase',
    'stats.pos.prep': 'Preposition',
    'stats.pos.conj': 'Conjunction',
    'stats.pos.pron': 'Pronoun',
    'stats.pos.interj': 'Interjection',

    'stats.tag.zk': 'ZK',
    'stats.tag.gk': 'GK',
    'stats.tag.cet4': 'CET-4',
    'stats.tag.cet6': 'CET-6',
    'stats.tag.ky': 'KY',
    'stats.tag.ielts': 'IELTS',
    'stats.tag.toefl': 'TOEFL',
    'stats.tag.gre': 'GRE',
    'stats.tag.oxford': 'Oxford 3k',
    'stats.tagFull.zk': 'ZK (Middle School)',
    'stats.tagFull.gk': 'GK (Gaokao)',
    'stats.tagFull.cet4': 'CET-4',
    'stats.tagFull.cet6': 'CET-6',
    'stats.tagFull.ky': 'KY (Postgrad)',
    'stats.tagFull.ielts': 'IELTS',
    'stats.tagFull.toefl': 'TOEFL',
    'stats.tagFull.gre': 'GRE',
    'stats.tagFull.oxford': 'Oxford 3000',

    'stats.quoteCat.wisdom': 'Wisdom',
    'stats.quoteCat.learning': 'Learning',
    'stats.quoteCat.perseverance': 'Perseverance',
    'stats.quoteCat.literature': 'Literature',
    'stats.quoteCat.curiosity': 'Curiosity',
    'stats.quoteCat.life': 'Life',
    'stats.quoteCat.time': 'Time',
    'stats.quoteCat.courage': 'Courage',

    // Async View Loading & Recovery
    'asyncView.loadFailedTitle': 'Unable to load the {view} view',
    'asyncView.loadFailedMessage': 'This view failed to load. Check your connection and retry, or reload the page.',
    'asyncView.preloadFailedTitle': '{view} view assets could not be loaded',
    'asyncView.preloadFailedMessage': 'The site may have been updated since this tab was opened. You can retry loading or reload the page for the latest version.',
    'asyncView.preloadBanner': 'A page resource failed to load — the site may have been updated. Reload the page for the latest version.',
    'asyncView.retry': 'Retry',
    'asyncView.reload': 'Reload page',

    // Minimal Footer
    'footer.githubAria': 'Visit open-daily-english on GitHub',
    'footer.licenseAria': 'View GPL-3.0 License',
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
