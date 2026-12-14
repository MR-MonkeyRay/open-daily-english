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
    'nav.quiz': '测验',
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

    // Today
    'today.stageAria': '今日一词',
    'today.dateTitle': '选择日期（{tz}）',
    'today.dateAria': '选择日期',
    'today.prevDayAria': '前一天',
    'today.prevDayTitle': '查看前一天',
    'today.nextDayAria': '后一天',
    'today.nextDayTitle': '查看后一天',
    'today.historyAria': '往期',
    'today.recentEditions': '往期',
    'today.todayTag': '今日',
    'today.browseCalendar': '查看日历',
    'today.viewDateAria': '查看 {date}',
    'today.backToToday': '回今日',
    'today.rolloverTooltip': '服务器时区 {tz}，零点更新',
    'today.rolloverPrefix': '距更新',
    'today.retry': '重试',
    'today.fallbackWithDate': '{from} 没有内容，显示 {to}',
    'today.fallbackLatest': '{from} 没有内容，显示最近一天',
    'today.loadingAria': '加载今日一词',
    'today.loadFailed': '加载失败 (HTTP {status})',
    'today.networkError': '无法连接服务器',

    // Calendar
    'calendar.eyebrow': '日历',
    'calendar.title': '日历',
    'calendar.navAria': '切换月份',
    'calendar.prevMonth': '上个月',
    'calendar.nextMonth': '下个月',
    'calendar.thisMonth': '本月',
    'calendar.monthCount': '本月 {n} 词',
    'calendar.monthCountOne': '本月 1 词',
    'calendar.monthEmpty': '本月暂无',
    'calendar.noEditions': '暂无内容',
    'calendar.dayAria': '{date}：{word}',
    'calendar.todaySuffix': '，今日',
    'calendar.viewingSuffix': '，正在查看',
    'calendar.legendToday': '今日',
    'calendar.legendEmpty': '无词',
    'calendar.loadingAria': '正在加载日历…',
    'calendar.loadFailed': '日历加载失败 (HTTP {status})',
    'calendar.badResponse': '日历数据异常',
    'calendar.networkError': '无法连接服务器',

    // Explore
    'explore.stageAria': '词库探索',
    'explore.searchPlaceholder': '搜索单词',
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
    'explore.resetFilters': '重置筛选',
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
    'explore.lookupError': '查询失败',
    'explore.emptyFilter': '没有符合条件的单词',
    'explore.emptyNext': '没有更多符合条件的单词',
    'explore.loadRandomFailed': '加载随机词卡失败',
    'explore.loadRandomFailedStatus': '加载随机词卡失败 (HTTP {status})',

    // WordCard
    'word.cefrInferredSuffix': ' · 推断',
    'word.cefrSource.cefrj': 'CEFR-J 词表',
    'word.cefrSource.octanove': 'Octanove C1/C2 词表',
    'word.cefrSource.curated': '人工标注',
    'word.cefrSource.inferred': '推断等级，非官方标注',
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

    // Docs
    'docs.loadingAria': '正在加载接口文档',
    'docs.tocAria': '文档目录',
    'docs.toc.overview': '快速上手',
    'docs.toc.endpoints': '接口与参数样例',
    'docs.toc.limits': '速率限制',
    'docs.toc.errors': '错误状态码',

    'docs.overview.title': 'API 快速上手',
    'docs.overview.lead': '无需鉴权，只读，支持 8 种输出格式。',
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
    'docs.endpoints.lead': '9 个只读接口，点击查看参数和示例。',
    'docs.ep.daily': '每日一词与名言',
    'docs.ep.history': '往期列表（新的在前）',
    'docs.ep.calendar': '按月列出每日一词',
    'docs.ep.randomWords': '随机单词，可按等级、词性、词表、长度筛选',
    'docs.ep.randomQuotes': '随机名言，可按分类、长度筛选',
    'docs.ep.dictionarySearch': '模糊搜索与联想',
    'docs.ep.dictionary': '查询单词',
    'docs.ep.meta': '版本、词库规模与可用筛选项',
    'docs.ep.stats': '公开统计（缓存 5 分钟）',

    'docs.ref.whitelistNote': '未定义的查询参数（如 ?foo=1）返回 400。',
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
    'docs.ref.searchNote': '仅返回 JSON（不支持 ?format= 与路径后缀）；省略例句，缓存 5 分钟。',
    'docs.ref.deprecatedAlias': '旧别名 /api/v1/words/{word} 已弃用；查单词 "random" 用 /api/v1/dictionary/random。',
    'docs.ref.statsNote': '仅接受 range 与 format；缓存 5 分钟并支持 ETag/304，自身不计入统计。',

    // Parameter descriptions
    'docs.p.date': '晚于服务器今日返回 400；历史缺口回退至最近一期（meta.fallback_from_date），早于首期时实时推算且不落库。',
    'docs.p.days': '最多返回的已存天数，非日历跨度。',
    'docs.p.before': '截止日期（含当日）；晚于服务器今日返回 400。',
    'docs.p.month': '晚于服务器当月返回 400。',
    'docs.p.pool': 'core 从核心词池抽样（为空时回退全词库），all 从全词库抽样。',
    'docs.p.countWords': '最多返回词条数（无放回，不足按实际返回）。',
    'docs.p.countQuotes': '最多返回名言数（无放回）。',
    'docs.p.seed': '固定种子；相同 dataset_version 与筛选条件下可复现，响应缓存 24h 并带 ETag。',
    'docs.p.cefr': '逗号分隔（A1–C2）；参数内 OR，跨参数 AND。',
    'docs.p.pos': '逗号分隔（OR）：n, v, adj, adv, prep, conj, pron, interj, phrase。',
    'docs.p.tag': '逗号分隔（OR），如 cet4, ielts, ngsl；可用值见 /api/v1/meta。',
    'docs.p.diff': '难度 1–5（0 不限）；优先按 CEFR（A1=1…B2=4, C1/C2=5），无 CEFR 时柯林斯 4–5 星=2、3 星=3、0–2 星=4。',
    'docs.p.minLenWord': '最小词长，0 不限。',
    'docs.p.maxLenWord': '最大词长，0 不限；非零时须 ≥ min_len。',
    'docs.p.category': '逗号分隔（OR），如 wisdom, learning；可用值见 /api/v1/meta。',
    'docs.p.minLenQuote': '英文名言最小长度，0 不限。',
    'docs.p.maxLenQuote': '英文名言最大长度，0 不限；非零时须 ≥ min_len。',
    'docs.p.q': '搜索关键词（去首尾空白后至少含 3 个 ASCII 字母、至多 64 个 Unicode 码点，否则返回 400）；规范化后优先匹配前缀，不足再以子串补足。',
    'docs.p.limit': '最多返回词条数。',
    'docs.p.wordPath': 'URL 编码单词；精确匹配优先，未命中时按规范化拼写回退。',
    'docs.p.format': '覆盖 Accept，优先级低于路径后缀；不区分大小写，允许前导点（如 .yml）。',
    'docs.p.formatMeta': 'json 或 yaml（yml）。',
    'docs.p.formatStats': 'json 或 yaml（yml）。',
    'docs.p.range': '滚动（24h, 3d, 7d, 14d, 30d, 90d, 180d, 1y）或日历（today, week, month, year）；仅影响 usage.summary。',
    'docs.p.formatHistory': 'json、csv、xml、yaml（yml）、markdown（md）。',
    'docs.p.formatCalendar': 'json、csv、yaml（yml）。',
    'docs.p.formatDict': 'json、text（txt/plain）、markdown（md）、xml、yaml（yml）、svg。',
    'docs.p.include': '逗号分隔字段（ipa, senses, zh, en, examples, exchange, tags），省略返回全部；始终保留 id、word 与分级字段。',
    'docs.p.examples': '返回例句（最多 3 条）；显式传值优先于 include。',
    'docs.p.ipaVariant': '音标筛选：both（英美）、us（美式）、uk（英式）。',
    'docs.p.theme': 'SVG 卡片主题；仅 dark 为暗色。',
    'docs.p.select': 'JS 输出的挂载元素选择器。',

    // Rate Limiting & Caching
    'docs.limits.title': '速率限制',
    'docs.limits.lead': '按 IP 限速；收到 429 时按 Retry-After 等待。',
    'docs.limits.rateLabel': '常规速率 · 突发',
    'docs.limits.searchRateLabel': '搜索速率 · 突发',
    'docs.limits.statusLabel': '超限状态码',
    'docs.limits.headerLabel': '重试等待头',
    'docs.limits.desc': '搜索限速只用于 /api/v1/dictionary；查词 /api/v1/dictionary/{word}、其他接口和探针按常规限速。超限返回 429，带 Retry-After 与 X-Request-ID。',
    'docs.limits.sampleToggle': '查看 429 Too Many Requests 响应样例',

    // Error Handling
    'docs.errors.title': '错误处理与状态码',
    'docs.errors.lead': '错误统一使用 RFC 9457 格式（application/problem+json）。',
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
    'docs.err.405.action': '改用 GET、HEAD 或 OPTIONS（Allow: GET, HEAD, OPTIONS）',
    'docs.err.406.trigger': '未指定显式格式，且 Accept 中无当前端点支持的媒体类型',
    'docs.err.406.action': '调整 Accept 头或通过 .ext / ?format= 指定格式',
    'docs.err.429.trigger': '请求频率超过单 IP 限速阈值',
    'docs.err.429.action': '至少等待 Retry-After 指定的秒数再重试',
    'docs.err.500.trigger': '服务端内部处理异常',
    'docs.err.500.action': '稍后重试；如需反馈请附带响应头 X-Request-ID',
    'docs.err.503.trigger': '数据库不可用、词库尚未就绪或快照尚未加载',
    'docs.err.503.action': '稍后退避重试',

    // Stats
    'stats.stageAria': '统计',
    'stats.tocAria': '统计分区导航',
    'stats.zone.telemetry': '调用',
    'stats.zone.corpus': '词库',
    'stats.title': '公开统计',
    'stats.updatedAt': '数据更新于 {time}',
    'stats.kpi.quotesSub': '名言 {count}',
    'stats.pos.other': '其他词性',
    'stats.ngsl.helpAria': '查看 NGSL 词频分层缩写说明',
    'stats.ngsl.helpNgsl': 'NGSL：通用高频词',
    'stats.ngsl.helpBsl': 'BSL：商务高频词',
    'stats.ngsl.helpTsl': 'TSL：托业高频词',
    'stats.ngsl.helpNawl': 'NAWL：学术高频词',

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
    'stats.section.popular': '热门',
    'stats.section.corpus': '词库',

    'stats.kpi.periodRequests': '请求数',
    'stats.kpi.todayRequests': '今日累计',
    'stats.kpi.wordCount': '词条',
    'stats.kpi.corePoolSub': '精选池 {count}',
    'stats.kpi.exampleCount': '例句',
    'stats.kpi.vsPreviousShort': '较上期',
    'stats.kpi.compareRange': '对比 {range}',
    'stats.kpi.noBaseline': '无对比数据',

    'stats.chart.trendTitle': '请求趋势',
    'stats.chart.requestsLabel': '请求数',
    'stats.chart.totalShort': '累计',
    'stats.chart.averageLabel': '均值',
    'stats.chart.trendAria': '调用趋势折线图：累计 {total} 次请求，均值 {avg}，峰值 {peak}（{peakTime}）',
    'stats.chart.trendAriaEmpty': '调用趋势折线图：所选时间段内暂无已采集数据',
    'stats.chart.hourTitle': '24 小时分布',
    'stats.chart.hourSubtitle': '服务器时间',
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

    'stats.panel.byEndpoint': '接口分布',
    'stats.panel.byFormat': '输出格式',
    'stats.panel.hotWords': '热门查词',
    'stats.panel.hotFilters': '热门筛选',
    'stats.panel.hotCefr': '热门等级筛选',
    'stats.panel.hotTags': '热门词表筛选',
    'stats.panel.cefrDist': 'CEFR 等级',
    'stats.panel.posDist': '词性构成',
    'stats.panel.tagsDist': '考试词表',
    'stats.panel.quoteCategories': '名言分类',
    'stats.panel.ngslTiers': 'NGSL 分层',
    'stats.panel.collinsStars': '柯林斯星级',
    'stats.panel.wordLength': '词长',
    'stats.panel.wordLengthUnit': '{bucket} 字符',
    'stats.action.lookupWord': '在词库中查询 {word}',
    'stats.action.lookupCount': '{count} 次查询',
    'stats.action.filterBy': '按 {label} 浏览词库',
    'stats.action.exploreWords': '去词库看看',

    'stats.loadingAria': '正在加载统计数据',
    'stats.emptyUsage': '暂无调用记录',
    'stats.emptyPopular': '暂无热门记录',
    'stats.disabledTitle': '调用统计未启用',
    'stats.disabledBody': '本服务未开启调用统计',
    'stats.collectingTitle': '统计采集中',
    'stats.collectingBody': '暂无汇总数据',
    'stats.notice.memory': '统计仅存于内存，重启后清零',
    'stats.notice.degraded': '统计暂存于内存，历史可能不完整',
    'stats.error.loadFailed': '统计数据加载失败 (HTTP {status})',
    'stats.error.badResponse': '统计数据异常',
    'stats.error.network': '无法连接服务器',
    'stats.error.rangeSwitchFailed': '加载「{range}」失败：{detail}',
    'stats.retry': '重试',

    'stats.endpoint.daily': '每日一词',
    'stats.endpoint.daily_history': '往期',
    'stats.endpoint.daily_calendar': '日历',
    'stats.endpoint.random_words': '随机抽词',
    'stats.endpoint.random_quotes': '随机名言',
    'stats.endpoint.dictionary_search': '搜索',
    'stats.endpoint.dictionary_lookup': '查词',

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

    'stats.domain.all': '全部',
    'stats.domain.daily': '每日一词',
    'stats.domain.lookup': '查词',
    'stats.domain.random': '随机',
    'stats.domain.lookupDepth': '查词/搜索',
    'stats.domain.archiveDepth': '（历史列表＋日历）÷ /daily',

    'stats.radar.clearFilter': '重置 {cefr}',
    'stats.radar.matchedWords': '联动命中 {n} 词',
    'stats.radar.exploreCefr': '浏览 {cefr} 词库',

    'stats.corpus.trackDomestic': '国内考试',
    'stats.corpus.trackInternational': '出国考试',
    'stats.corpus.cet6Baseline': '六级基准',
    'stats.corpus.waffleCoreShare': '核心 {core} ({pct})',
    'stats.corpus.rulerPeakBadge': '最常见',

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

    'stats.quoteCat.wisdom': '智慧',
    'stats.quoteCat.learning': '学习',
    'stats.quoteCat.perseverance': '坚持',
    'stats.quoteCat.literature': '文学',
    'stats.quoteCat.curiosity': '好奇',
    'stats.quoteCat.life': '人生',
    'stats.quoteCat.time': '时间',
    'stats.quoteCat.courage': '勇气',
    'stats.quoteCat.proverb': '谚语',
    'stats.quoteCat.science': '科学',

    // Quiz
    'quiz.stageAria': '词汇测验',
    'quiz.loadingAria': '正在加载词汇测验',
    'quiz.title': '词汇测验',
    'quiz.tabsAria': '测验子页',
    'quiz.tab.start': '开始测验',
    'quiz.tab.wrongbook': '错题本',
    'quiz.tab.history': '成绩历史',
    'quiz.comingSoon': '词汇自我测验功能即将上线，敬请期待。',
    'quiz.error.invalidResponse': '测验数据格式异常，请稍后重试',
    'quiz.error.network': '无法连接服务器，请检查网络后重试',
    'quiz.error.httpStatus': '加载测验失败 (HTTP {status})',
    'quiz.error.notReady': '词库正在准备中，请稍后重试',
    'quiz.error.rateLimited': '请求过于频繁，请稍后再试',
    'quiz.error.rateLimitedRetryAfter': '请求过于频繁，请在 {seconds} 秒后重试',
    'quiz.error.revisionChanged': '词库已更新，已为你准备新题组',

    // Async View Loading & Recovery
    'asyncView.loadFailedTitle': '无法加载「{view}」视图',
    'asyncView.loadFailedMessage': '视图组件加载失败，请检查网络后重试或刷新页面。',
    'asyncView.preloadFailedTitle': '「{view}」视图资源已更新或失效',
    'asyncView.preloadFailedMessage': '站点已更新，旧分包失效。可先重试，或刷新页面加载最新版本。',
    'asyncView.preloadBanner': '页面资源已更新，请刷新页面加载最新版本。',
    'asyncView.retry': '重试',
    'asyncView.reload': '刷新页面',

    // Footer
    'footer.githubAria': '访问 open-daily-english GitHub 仓库',
    'footer.licenseAria': '查看 GPL-3.0 开源协议',
  },
  en: {
    // Navigation & Topbar
    'brand.homeAria': 'Open Daily English Home',
    'nav.aria': 'Primary navigation',
    'nav.today': 'Today',
    'nav.explore': 'Explore',
    'nav.quiz': 'Quiz',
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

    // Today
    'today.stageAria': 'Word of the Day',
    'today.dateTitle': 'Pick a date ({tz})',
    'today.dateAria': 'Pick a date',
    'today.prevDayAria': 'Previous day',
    'today.prevDayTitle': 'Previous day',
    'today.nextDayAria': 'Next day',
    'today.nextDayTitle': 'Next day',
    'today.historyAria': 'Past days',
    'today.recentEditions': 'Past days',
    'today.todayTag': 'Today',
    'today.browseCalendar': 'Open calendar',
    'today.viewDateAria': 'View {date}',
    'today.backToToday': 'Today',
    'today.rolloverTooltip': 'Server time {tz}; updates at midnight',
    'today.rolloverPrefix': 'Next in',
    'today.retry': 'Retry',
    'today.fallbackWithDate': 'Nothing for {from}; showing {to}',
    'today.fallbackLatest': 'Nothing for {from}; showing the latest',
    'today.loadingAria': 'Loading word of the day',
    'today.loadFailed': 'Failed to load (HTTP {status})',
    'today.networkError': "Can't reach the server",

    // Calendar
    'calendar.eyebrow': 'Calendar',
    'calendar.title': 'Calendar',
    'calendar.navAria': 'Change month',
    'calendar.prevMonth': 'Previous month',
    'calendar.nextMonth': 'Next month',
    'calendar.thisMonth': 'This month',
    'calendar.monthCount': '{n} words this month',
    'calendar.monthCountOne': '1 word this month',
    'calendar.monthEmpty': 'Nothing this month',
    'calendar.noEditions': 'Nothing yet',
    'calendar.dayAria': '{date}: {word}',
    'calendar.todaySuffix': ', today',
    'calendar.viewingSuffix': ', now viewing',
    'calendar.legendToday': 'Today',
    'calendar.legendEmpty': 'No word',
    'calendar.loadingAria': 'Loading calendar…',
    'calendar.loadFailed': 'Failed to load the calendar (HTTP {status})',
    'calendar.badResponse': 'Calendar data is invalid',
    'calendar.networkError': "Can't reach the server",

    // Explore
    'explore.stageAria': 'Dictionary Explorer',
    'explore.searchPlaceholder': 'Search words',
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
    'explore.lookupError': 'Lookup failed',
    'explore.emptyFilter': 'No words match these filters',
    'explore.emptyNext': 'No more matching words',
    'explore.loadRandomFailed': 'Failed to load random words',
    'explore.loadRandomFailedStatus': 'Failed to load random words (HTTP {status})',

    // WordCard
    'word.cefrInferredSuffix': ' · Inferred',
    'word.cefrSource.cefrj': 'CEFR-J Vocabulary Profile',
    'word.cefrSource.octanove': 'Octanove C1/C2 Wordlist',
    'word.cefrSource.curated': 'Curated entry',
    'word.cefrSource.inferred': 'Inferred level, not official',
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

    // Docs
    'docs.loadingAria': 'Loading API documentation',
    'docs.tocAria': 'Documentation navigation',
    'docs.toc.overview': 'Quickstart',
    'docs.toc.endpoints': 'Endpoints & Examples',
    'docs.toc.limits': 'Rate Limiting',
    'docs.toc.errors': 'Errors',

    'docs.overview.title': 'API Quickstart',
    'docs.overview.lead': 'No auth, read-only, 8 output formats.',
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
    'docs.endpoints.lead': '9 read-only endpoints. Click one for parameters and examples.',
    'docs.ep.daily': 'Word and quote of the day',
    'docs.ep.history': 'Past days, newest first',
    'docs.ep.calendar': 'Daily words for one month',
    'docs.ep.randomWords': 'Random words, filterable by level, POS, list, length',
    'docs.ep.randomQuotes': 'Random quotes, filterable by category and length',
    'docs.ep.dictionarySearch': 'Fuzzy search and suggestions',
    'docs.ep.dictionary': 'Look up a word',
    'docs.ep.meta': 'Version, corpus size, available filters',
    'docs.ep.stats': 'Public stats (cached 5 min)',

    'docs.ref.whitelistNote': 'Unknown query parameters (e.g. ?foo=1) return 400.',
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
    'docs.ref.searchNote': 'JSON only (no ?format= or path extension); omits examples, cached 5 min.',
    'docs.ref.deprecatedAlias': '/api/v1/words/{word} is deprecated; use /api/v1/dictionary/random to look up "random".',
    'docs.ref.statsNote': 'Accepts only range and format; cached 5 min with ETag/304 and not counted itself.',

    // Parameter descriptions
    'docs.p.date': 'Dates after server today return 400; archive gaps fall back to the latest prior edition (meta.fallback_from_date), and dates before the first edition are derived on the fly without persisting.',
    'docs.p.days': 'Count of stored days to return, not a date span.',
    'docs.p.before': 'Inclusive cutoff date; dates after server today return 400.',
    'docs.p.month': "Months after the server's current month return 400.",
    'docs.p.pool': 'core samples the core pool (falls back to all if empty); all samples the full dictionary.',
    'docs.p.countWords': 'Max words without replacement; fewer if fewer match.',
    'docs.p.countQuotes': 'Max quotes without replacement.',
    'docs.p.seed': 'Fixed seed; reproducible for the same dataset_version and filters, cached 24h with ETag.',
    'docs.p.cefr': 'Comma-separated (A1–C2); OR within parameter, AND across parameters.',
    'docs.p.pos': 'Comma-separated (OR): n, v, adj, adv, prep, conj, pron, interj, phrase.',
    'docs.p.tag': 'Comma-separated (OR), e.g. cet4, ielts, ngsl; values in /api/v1/meta.',
    'docs.p.diff': 'Difficulty 1–5 (0 = all); maps CEFR first (A1=1…B2=4, C1/C2=5), else Collins 4–5★=2, 3★=3, 0–2★=4.',
    'docs.p.minLenWord': 'Min word length; 0 = unlimited.',
    'docs.p.maxLenWord': 'Max word length; 0 = unlimited, must be ≥ min_len when set.',
    'docs.p.category': 'Comma-separated (OR), e.g. wisdom, learning; values in /api/v1/meta.',
    'docs.p.minLenQuote': 'Min English quote length; 0 = unlimited.',
    'docs.p.maxLenQuote': 'Max English quote length; 0 = unlimited, must be ≥ min_len when set.',
    'docs.p.q': 'Search query (at least 3 ASCII letters and at most 64 Unicode code points after trimming, otherwise 400); normalized prefix hits first, then substring matches.',
    'docs.p.limit': 'Max matching words to return.',
    'docs.p.wordPath': 'URL-encoded word; exact match first, normalized spelling fallback.',
    'docs.p.format': 'Overrides Accept (path extension takes precedence); case-insensitive, leading dot allowed (e.g. .yml).',
    'docs.p.formatMeta': 'json or yaml (yml).',
    'docs.p.formatStats': 'json or yaml (yml).',
    'docs.p.range': 'Rolling (24h, 3d, 7d, 14d, 30d, 90d, 180d, 1y) or calendar (today, week, month, year); affects usage.summary only.',
    'docs.p.formatHistory': 'json, csv, xml, yaml (yml), markdown (md).',
    'docs.p.formatCalendar': 'json, csv, yaml (yml).',
    'docs.p.formatDict': 'json, text (txt/plain), markdown (md), xml, yaml (yml), svg.',
    'docs.p.include': 'Comma-separated fields (ipa, senses, zh, en, examples, exchange, tags), or omit for all; always keeps id, word, and grading fields.',
    'docs.p.examples': 'Include examples (max 3); overrides include when set.',
    'docs.p.ipaVariant': 'IPA filter: both (UK & US), us, or uk.',
    'docs.p.theme': 'SVG card theme; only dark uses the dark theme.',
    'docs.p.select': 'Target CSS selector for JS output.',

    // Rate Limiting & Caching
    'docs.limits.title': 'Rate Limiting',
    'docs.limits.lead': 'Rate-limited per IP; on 429, wait for Retry-After.',
    'docs.limits.rateLabel': 'API rate · burst',
    'docs.limits.searchRateLabel': 'Search rate · burst',
    'docs.limits.statusLabel': 'Exceeded status',
    'docs.limits.headerLabel': 'Backoff header',
    'docs.limits.desc': 'The search limit applies only to /api/v1/dictionary; lookups (/api/v1/dictionary/{word}), other endpoints and probes use the standard limit. Over the limit you get 429 with Retry-After and X-Request-ID.',
    'docs.limits.sampleToggle': 'View 429 Too Many Requests response example',

    // Error Handling
    'docs.errors.title': 'Errors & Status Codes',
    'docs.errors.lead': 'Errors use RFC 9457 (application/problem+json).',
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
    'docs.err.405.action': 'Use GET, HEAD, or OPTIONS (Allow: GET, HEAD, OPTIONS)',
    'docs.err.406.trigger': 'No explicit format and Accept has no supported media type',
    'docs.err.406.action': 'Update Accept or specify .ext / ?format=',
    'docs.err.429.trigger': 'Per-IP request rate limit exceeded',
    'docs.err.429.action': 'Wait at least Retry-After seconds before retrying',
    'docs.err.500.trigger': 'Unexpected server error',
    'docs.err.500.action': 'Retry shortly; include X-Request-ID if reporting an issue',
    'docs.err.503.trigger': 'Database unavailable, dataset not ready, or snapshot not loaded',
    'docs.err.503.action': 'Retry with exponential backoff',

    // Stats
    'stats.stageAria': 'Statistics',
    'stats.tocAria': 'Statistics section jump',
    'stats.zone.telemetry': 'Traffic',
    'stats.zone.corpus': 'Corpus',
    'stats.title': 'Public Statistics',
    'stats.updatedAt': 'Updated {time}',
    'stats.kpi.quotesSub': 'Quotes {count}',
    'stats.pos.other': 'Other POS',
    'stats.ngsl.helpAria': 'About NGSL frequency tier abbreviations',
    'stats.ngsl.helpNgsl': 'NGSL: general high-frequency words',
    'stats.ngsl.helpBsl': 'BSL: business words',
    'stats.ngsl.helpTsl': 'TSL: TOEIC words',
    'stats.ngsl.helpNawl': 'NAWL: academic words',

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
    'stats.section.popular': 'Trending',
    'stats.section.corpus': 'Corpus',

    'stats.kpi.periodRequests': 'Requests',
    'stats.kpi.todayRequests': 'Today’s requests',
    'stats.kpi.wordCount': 'Entries',
    'stats.kpi.corePoolSub': 'Core pool {count}',
    'stats.kpi.exampleCount': 'Examples',
    'stats.kpi.vsPreviousShort': 'vs prev. period',
    'stats.kpi.compareRange': 'vs {range}',
    'stats.kpi.noBaseline': 'No baseline',

    'stats.chart.trendTitle': 'Request Trend',
    'stats.chart.requestsLabel': 'Requests',
    'stats.chart.totalShort': 'Total',
    'stats.chart.averageLabel': 'Average',
    'stats.chart.trendAria': 'Request trend line chart: {total} total requests, average {avg}, peak {peak} at {peakTime}',
    'stats.chart.trendAriaEmpty': 'Request trend line chart: no collected data in the selected range',
    'stats.chart.hourTitle': 'By hour',
    'stats.chart.hourSubtitle': 'Server time',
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

    'stats.panel.byEndpoint': 'By endpoint',
    'stats.panel.byFormat': 'Formats',
    'stats.panel.hotWords': 'Top lookups',
    'stats.panel.hotFilters': 'Top filters',
    'stats.panel.hotCefr': 'Popular CEFR Filters',
    'stats.panel.hotTags': 'Popular Word Lists',
    'stats.panel.cefrDist': 'CEFR levels',
    'stats.panel.posDist': 'Part of Speech',
    'stats.panel.tagsDist': 'Exam lists',
    'stats.panel.quoteCategories': 'Quote categories',
    'stats.panel.ngslTiers': 'NGSL tiers',
    'stats.panel.collinsStars': 'Collins stars',
    'stats.panel.wordLength': 'Word length',
    'stats.panel.wordLengthUnit': '{bucket} chars',
    'stats.action.lookupWord': 'Look up {word} in Explorer',
    'stats.action.lookupCount': '{count} lookups',
    'stats.action.filterBy': 'Explore words matching {label}',
    'stats.action.exploreWords': 'Browse words',

    'stats.loadingAria': 'Loading statistics',
    'stats.emptyUsage': 'No requests in this period',
    'stats.emptyPopular': 'Nothing trending yet',
    'stats.disabledTitle': 'Usage statistics are disabled',
    'stats.disabledBody': 'Usage counting is off on this server',
    'stats.collectingTitle': 'Collecting usage statistics',
    'stats.collectingBody': 'No summary yet',
    'stats.notice.memory': 'Stats live in memory and reset on restart',
    'stats.notice.degraded': 'Stats are in memory for now; history may be incomplete',
    'stats.error.loadFailed': 'Failed to load statistics (HTTP {status})',
    'stats.error.badResponse': 'Stats data is invalid',
    'stats.error.network': "Can't reach the server",
    'stats.error.rangeSwitchFailed': 'Failed to load {range}: {detail}',
    'stats.retry': 'Retry',

    'stats.endpoint.daily': 'Daily word',
    'stats.endpoint.daily_history': 'History',
    'stats.endpoint.daily_calendar': 'Calendar',
    'stats.endpoint.random_words': 'Random words',
    'stats.endpoint.random_quotes': 'Random quotes',
    'stats.endpoint.dictionary_search': 'Search',
    'stats.endpoint.dictionary_lookup': 'Lookup',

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

    'stats.domain.all': 'All',
    'stats.domain.daily': 'Daily',
    'stats.domain.lookup': 'Lookup',
    'stats.domain.random': 'Random',
    'stats.domain.lookupDepth': 'Lookup / Search',
    'stats.domain.archiveDepth': '(History + Calendar) ÷ /daily',

    'stats.radar.clearFilter': 'Clear {cefr}',
    'stats.radar.matchedWords': '{n} matching hot words',
    'stats.radar.exploreCefr': 'Explore {cefr} words',

    'stats.corpus.trackDomestic': 'Domestic exams',
    'stats.corpus.trackInternational': 'International tests',
    'stats.corpus.cet6Baseline': 'CET-6 ref',
    'stats.corpus.waffleCoreShare': 'Core {core} ({pct})',
    'stats.corpus.rulerPeakBadge': 'Most common',

    'stats.pos.n': 'Noun',
    'stats.pos.v': 'Verb',
    'stats.pos.adj': 'Adjective',
    'stats.pos.adv': 'Adverb',
    'stats.pos.phrase': 'Phrase',
    'stats.pos.prep': 'Preposition',
    'stats.pos.conj': 'Conjunction',
    'stats.pos.pron': 'Pronoun',
    'stats.pos.interj': 'Interjection',

    'stats.tag.zk': 'Zhongkao',
    'stats.tag.gk': 'Gaokao',
    'stats.tag.cet4': 'CET-4',
    'stats.tag.cet6': 'CET-6',
    'stats.tag.ky': 'Kaoyan',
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
    'stats.quoteCat.proverb': 'Proverb',
    'stats.quoteCat.science': 'Science',

    // Quiz
    'quiz.stageAria': 'Vocabulary Quiz',
    'quiz.loadingAria': 'Loading vocabulary quiz',
    'quiz.title': 'Vocabulary Quiz',
    'quiz.tabsAria': 'Quiz sections',
    'quiz.tab.start': 'Start Quiz',
    'quiz.tab.wrongbook': 'Wrong Book',
    'quiz.tab.history': 'History',
    'quiz.comingSoon': 'Vocabulary self-quiz is coming soon.',
    'quiz.error.invalidResponse': 'Received an invalid quiz response. Please try again.',
    'quiz.error.network': "Can't reach the server. Check your connection and retry.",
    'quiz.error.httpStatus': 'Failed to load quiz (HTTP {status})',
    'quiz.error.notReady': 'The vocabulary dataset is getting ready. Please retry shortly.',
    'quiz.error.rateLimited': 'Too many requests. Please wait a moment and try again.',
    'quiz.error.rateLimitedRetryAfter': 'Too many requests. Please retry in {seconds}s.',
    'quiz.error.revisionChanged': 'The dataset was updated. A fresh quiz deck is ready.',

    // Async View Loading & Recovery
    'asyncView.loadFailedTitle': 'Unable to load the {view} view',
    'asyncView.loadFailedMessage': 'Failed to load this view. Check your connection and retry, or reload the page.',
    'asyncView.preloadFailedTitle': '{view} view assets could not be loaded',
    'asyncView.preloadFailedMessage': 'A site update invalidated old assets. Retry, or reload the page for the latest version.',
    'asyncView.preloadBanner': 'Page assets were updated. Reload the page for the latest version.',
    'asyncView.retry': 'Retry',
    'asyncView.reload': 'Reload page',

    // Footer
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
