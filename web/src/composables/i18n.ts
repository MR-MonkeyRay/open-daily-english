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

    // Today View
    'today.stageAria': '今日一词',
    'today.dateTitle': '选择日期（{tz}）',
    'today.dateAria': '选择刊期日期',
    'today.historyAria': '近期刊期',
    'today.viewDateAria': '查看 {date} 刊期',
    'today.backToToday': '回今日',
    'today.rolloverTooltip': '服务端时区：{tz}',
    'today.rolloverLabel': '{time} 后更新',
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
    'explore.filterBtn': '筛选',
    'explore.filterDrawerAria': '筛选条件',
    'explore.cefrAria': 'CEFR 等级',
    'explore.cefrAll': '全部等级',
    'explore.cefrA1': 'A1 入门',
    'explore.cefrA2': 'A2 基础',
    'explore.cefrB1': 'B1 进阶',
    'explore.cefrB2': 'B2 高阶',
    'explore.cefrC1': 'C1 流利',
    'explore.cefrC2': 'C2 精通',
    'explore.posAria': '词性',
    'explore.posAll': '全部词性',
    'explore.posN': '名词 (n.)',
    'explore.posV': '动词 (v.)',
    'explore.posAdj': '形容词 (adj.)',
    'explore.posAdv': '副词 (adv.)',
    'explore.tagAria': '词表',
    'explore.tagAll': '全部词表',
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

    // Docs View
    'docs.tocAria': '文档目录',
    'docs.toc.quickstart': '快速上手',
    'docs.toc.endpoints': '端点速查',
    'docs.toc.formats': '输出格式',
    'docs.toc.embed': '徽章与挂件',
    'docs.toc.playground': '实时调试',
    'docs.quickstart.title': '快速上手',
    'docs.quickstart.lead': '免鉴权、只读 CORS，支持 8 种内容协商输出。',
    'docs.pill.noAuth': '免鉴权',
    'docs.pill.cors': 'CORS',
    'docs.pill.formats': '8 格式',
    'docs.copy': '复制',
    'docs.copied': '已复制',
    'docs.copyBaseAria': '复制 Base URL',
    'docs.copiedBaseAria': '已复制 Base URL',
    'docs.codeTabsAria': '示例代码语言',
    'docs.copyCodeAria': '复制示例代码',
    'docs.copiedCodeAria': '已复制示例代码',
    'docs.endpoints.title': '端点速查',
    'docs.endpoints.lead': '点击行内「调试」自动载入下方实时调试台。',
    'docs.table.endpoint': '端点',
    'docs.table.desc': '说明',
    'docs.table.params': '常用参数',
    'docs.table.formats': '格式',
    'docs.table.action': '操作',
    'docs.table.try': '调试',
    'docs.table.tryAria': '调试 {path}',
    'docs.ep.daily': '当日或历史双语一词与名言',
    'docs.ep.history': '近期每日刊期列表',
    'docs.ep.randomWords': '按等级/词性/词表随机抽词',
    'docs.ep.randomQuotes': '随机双语名言',
    'docs.ep.dictionary': '精准查词（支持词形回退）',
    'docs.ep.meta': '版本、词库规模与标签分布',
    'docs.ep.healthz': '健康检查探针',
    'docs.formatsCount': '{n} 种',
    'docs.formats.title': '输出格式',
    'docs.formats.lead': '优先级：路径后缀 → 查询参数 → Accept 头 → 默认 JSON。',
    'docs.formats.chainAria': '内容协商优先级',
    'docs.formats.defaultEnvelope': '默认信封',
    'docs.fmt.json': '默认 {data, meta} 信封，不转义音标字符。',
    'docs.fmt.text': '终端纯文本，适合 curl 与 Shell 启动提示。',
    'docs.fmt.csv': 'RFC 4180 带表头，内置公式注入转义。',
    'docs.fmt.xml': '标准 <response> 结构输出。',
    'docs.fmt.yaml': '与 JSON 一致的 YAML 序列化（别名 yml）。',
    'docs.fmt.markdown': '适配 Obsidian、Notion 与静态文档（别名 md）。',
    'docs.fmt.svg': '560×210 矢量词卡，支持 ?theme=light|dark。',
    'docs.fmt.js': '零依赖脚本，纯文本安全注入页面容器。',
    'docs.embed.title': '徽章与挂件',
    'docs.embed.lead': '可直接嵌入 GitHub README 或静态网页。',
    'docs.embed.themeAria': 'SVG 预览主题',
    'docs.embed.light': '浅色',
    'docs.embed.dark': '深色',
    'docs.embed.sourceAria': '选择 SVG 数据源',
    'docs.embed.srcDaily': '今日精选',
    'docs.embed.srcWord': '固定词卡',
    'docs.embed.srcQuote': '随机名言',
    'docs.embed.unavailable': '预览暂不可用',
    'docs.embed.imgAlt': 'Open Daily English SVG 实时词卡预览',
    'docs.embed.mdLabel': 'Markdown (README)',
    'docs.embed.jsLabel': 'HTML / JS 挂件',
    'docs.embed.copyMdAria': '复制 Markdown 代码',
    'docs.embed.copiedMdAria': '已复制 Markdown 代码',
    'docs.embed.copyJsAria': '复制 JS 挂件代码',
    'docs.embed.copiedJsAria': '已复制 JS 挂件代码',

    // API Playground
    'pg.title': '实时调试',
    'pg.endpointAria': '选择 API 端点',
    'pg.wordAria': '查询词头',
    'pg.send': '发送',
    'pg.sending': '请求中…',
    'pg.ep.daily': '/api/v1/daily · 今日英语',
    'pg.ep.dictionary': '/api/v1/dictionary/{word} · 精准查词',
    'pg.ep.words': '/api/v1/words/random · 随机单词',
    'pg.ep.quotes': '/api/v1/quotes/random · 随机名言',
    'pg.ep.history': '/api/v1/daily/history · 历史刊期',
    'pg.ep.meta': '/api/v1/meta · 元数据',
    'pg.formatTabsAria': '输出格式切换',
    'pg.copyCurlAria': '复制 cURL 命令',
    'pg.copiedCurlAria': '已复制 cURL 命令',
    'pg.copyError': '复制失败，请手动复制',
    'pg.loadingAria': '加载响应内容',
    'pg.requestError': '请求失败，请重试',

    // Footer
    'footer.attributionFallbackPrefix': '语料署名请参阅项目 README 的',
    'footer.attributionFallbackLink': '引用数据与合规说明',
    'footer.attributionFallbackSuffix': '。',
    'footer.inventoryTooltip': '词条 {words} · 例句 {examples} · 名言 {quotes}',
    'footer.svgBadge': 'SVG 徽章',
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

    // Today View
    'today.stageAria': 'Word of the Day',
    'today.dateTitle': 'Select date ({tz})',
    'today.dateAria': 'Select edition date',
    'today.historyAria': 'Recent editions',
    'today.viewDateAria': 'View {date} edition',
    'today.backToToday': 'Today',
    'today.rolloverTooltip': 'Server timezone: {tz}',
    'today.rolloverLabel': 'Updates in {time}',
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
    'explore.filterBtn': 'Filter',
    'explore.filterDrawerAria': 'Filter options',
    'explore.cefrAria': 'CEFR Level',
    'explore.cefrAll': 'All levels',
    'explore.cefrA1': 'A1 Beginner',
    'explore.cefrA2': 'A2 Elementary',
    'explore.cefrB1': 'B1 Intermediate',
    'explore.cefrB2': 'B2 Upper-Int.',
    'explore.cefrC1': 'C1 Advanced',
    'explore.cefrC2': 'C2 Proficient',
    'explore.posAria': 'Part of speech',
    'explore.posAll': 'All POS',
    'explore.posN': 'Noun (n.)',
    'explore.posV': 'Verb (v.)',
    'explore.posAdj': 'Adjective (adj.)',
    'explore.posAdv': 'Adverb (adv.)',
    'explore.tagAria': 'Word list',
    'explore.tagAll': 'All lists',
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
    'explore.prevWordTitle': 'Previous word (←)',
    'explore.nextWord': 'Next',
    'explore.nextWordTitle': 'Next word (→)',
    'explore.refreshQuote': 'New quote',
    'explore.notFound': 'Word “{query}” not found',
    'explore.lookupFailedStatus': 'Lookup failed (HTTP {status})',
    'explore.lookupFailedFormat': 'Could not look up “{query}”. Please try again.',
    'explore.lookupError': 'Lookup request failed',
    'explore.emptyFilter': 'No matching words for the current filters. Try adjusting them.',
    'explore.emptyNext': 'No more matching words. Try broadening your filters.',
    'explore.loadRandomFailed': 'Failed to load random words',

    // WordCard
    'word.cefrInferredSuffix': ' · Est.',
    'word.cefrSource.cefrj': 'CEFR-J word list',
    'word.cefrSource.octanove': 'Octanove C1/C2 word list',
    'word.cefrSource.curated': 'Manually curated',
    'word.cefrSource.inferred': 'Estimated from frequency, Collins rating, and exam tags',
    'word.pronounceUkAria': 'Pronounce {word} (UK)',
    'word.pronounceUsAria': 'Pronounce {word} (US)',
    'word.inflections': 'Inflections ({count})',
    'word.examplesAria': 'Bilingual examples',
    'word.examplesHeading': 'Examples',
    'word.exchange.p': 'Past',
    'word.exchange.d': 'Past part.',
    'word.exchange.i': 'Pres. part.',
    'word.exchange.3': '3rd sing.',
    'word.exchange.r': 'Comparative',
    'word.exchange.t': 'Superlative',
    'word.exchange.s': 'Plural',
    'word.exchange.0': 'Lemma',

    // Docs View
    'docs.tocAria': 'Documentation sections',
    'docs.toc.quickstart': 'Quickstart',
    'docs.toc.endpoints': 'Endpoints',
    'docs.toc.formats': 'Formats',
    'docs.toc.embed': 'Badges & Widgets',
    'docs.toc.playground': 'Playground',
    'docs.quickstart.title': 'Quickstart',
    'docs.quickstart.lead': 'Zero-auth, read-only CORS API with 8 content-negotiated formats.',
    'docs.pill.noAuth': 'No Auth',
    'docs.pill.cors': 'CORS',
    'docs.pill.formats': '8 Formats',
    'docs.copy': 'Copy',
    'docs.copied': 'Copied',
    'docs.copyBaseAria': 'Copy Base URL',
    'docs.copiedBaseAria': 'Copied Base URL',
    'docs.codeTabsAria': 'Code example language',
    'docs.copyCodeAria': 'Copy code snippet',
    'docs.copiedCodeAria': 'Copied code snippet',
    'docs.endpoints.title': 'Endpoints',
    'docs.endpoints.lead': 'Click “Try” on any row to load it in the live playground below.',
    'docs.table.endpoint': 'Endpoint',
    'docs.table.desc': 'Description',
    'docs.table.params': 'Parameters',
    'docs.table.formats': 'Formats',
    'docs.table.action': 'Action',
    'docs.table.try': 'Try',
    'docs.table.tryAria': 'Try {path}',
    'docs.ep.daily': 'Today’s or historical word & quote',
    'docs.ep.history': 'Recent archived daily editions',
    'docs.ep.randomWords': 'Filtered random word sampling',
    'docs.ep.randomQuotes': 'Random bilingual quotes',
    'docs.ep.dictionary': 'Exact dictionary lookup with lemma fallback',
    'docs.ep.meta': 'Version, corpus counts, and tag stats',
    'docs.ep.healthz': 'Health check probe',
    'docs.formatsCount': '{n} formats',
    'docs.formats.title': 'Output Formats',
    'docs.formats.lead': 'Precedence: path extension → query param → Accept header → JSON.',
    'docs.formats.chainAria': 'Content negotiation precedence',
    'docs.formats.defaultEnvelope': 'default envelope',
    'docs.fmt.json': 'Default {data, meta} JSON envelope with unescaped IPA.',
    'docs.fmt.text': 'Terminal-friendly plain text for curl and shell MOTDs.',
    'docs.fmt.csv': 'RFC 4180 CSV with headers and formula-injection escaping.',
    'docs.fmt.xml': 'Standard <response> XML document output.',
    'docs.fmt.yaml': 'Structured YAML matching the JSON envelope (alias: yml).',
    'docs.fmt.markdown': 'Formatted for Obsidian, Notion, and static docs (alias: md).',
    'docs.fmt.svg': '560×210 vector card supporting ?theme=light|dark.',
    'docs.fmt.js': 'Zero-dependency widget using safe textContent injection.',
    'docs.embed.title': 'Badges & Widgets',
    'docs.embed.lead': 'Drop directly into a GitHub README or any static webpage.',
    'docs.embed.themeAria': 'SVG preview theme',
    'docs.embed.light': 'Light',
    'docs.embed.dark': 'Dark',
    'docs.embed.sourceAria': 'Select SVG source',
    'docs.embed.srcDaily': 'Daily Edition',
    'docs.embed.srcWord': 'Fixed Word',
    'docs.embed.srcQuote': 'Random Quote',
    'docs.embed.unavailable': 'Preview unavailable',
    'docs.embed.imgAlt': 'Open Daily English live SVG card preview',
    'docs.embed.mdLabel': 'Markdown (README)',
    'docs.embed.jsLabel': 'HTML / JS Widget',
    'docs.embed.copyMdAria': 'Copy Markdown snippet',
    'docs.embed.copiedMdAria': 'Copied Markdown snippet',
    'docs.embed.copyJsAria': 'Copy JS widget snippet',
    'docs.embed.copiedJsAria': 'Copied JS widget snippet',

    // API Playground
    'pg.title': 'Live Playground',
    'pg.endpointAria': 'Select API endpoint',
    'pg.wordAria': 'Headword to look up',
    'pg.send': 'Send',
    'pg.sending': 'Sending…',
    'pg.ep.daily': '/api/v1/daily · Daily Edition',
    'pg.ep.dictionary': '/api/v1/dictionary/{word} · Lookup',
    'pg.ep.words': '/api/v1/words/random · Random Words',
    'pg.ep.quotes': '/api/v1/quotes/random · Random Quotes',
    'pg.ep.history': '/api/v1/daily/history · History',
    'pg.ep.meta': '/api/v1/meta · Metadata',
    'pg.formatTabsAria': 'Output format selector',
    'pg.copyCurlAria': 'Copy cURL command',
    'pg.copiedCurlAria': 'Copied cURL command',
    'pg.copyError': 'Copy failed, please copy manually',
    'pg.loadingAria': 'Loading response',
    'pg.requestError': 'Request failed, please try again',

    // Footer
    'footer.attributionFallbackPrefix': 'See corpus attributions in the project README under ',
    'footer.attributionFallbackLink': 'Corpus Attribution & Compliance',
    'footer.attributionFallbackSuffix': '.',
    'footer.inventoryTooltip': '{words} words · {examples} examples · {quotes} quotes',
    'footer.svgBadge': 'SVG Badge',
  },
} as const;

/** Union of all valid i18n message keys. */
export type MessageKey = keyof (typeof MESSAGES)['zh-CN'];

/** Detects the best matching UI locale from browser language preferences. */
export function detectBrowserLocale(): Locale {
  if (typeof navigator === 'undefined') {
    return 'zh-CN';
  }
  const candidates: string[] = [];
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
    candidates.push(...navigator.languages);
  }
  if (typeof navigator.language === 'string' && navigator.language.trim()) {
    candidates.push(navigator.language);
  }
  for (const raw of candidates) {
    const normalized = raw.trim().toLowerCase();
    if (!normalized) {
      continue;
    }
    if (normalized === 'zh' || normalized.startsWith('zh-')) {
      return 'zh-CN';
    }
    return 'en';
  }
  return 'zh-CN';
}

/** Reads persisted locale preference, falling back to `'auto'`. */
export function readStoredLocalePreference(): LocalePreference {
  if (typeof window === 'undefined') {
    return 'auto';
  }
  try {
    const raw = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (raw === 'zh-CN' || raw === 'en' || raw === 'auto') {
      return raw;
    }
    return 'auto';
  } catch {
    return 'auto';
  }
}

function writeStoredLocalePreference(pref: LocalePreference): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    if (pref === 'auto') {
      window.localStorage.removeItem(LOCALE_STORAGE_KEY);
    } else {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, pref);
    }
  } catch {
    // Ignore storage errors in private mode.
  }
}

function applyDocumentLang(loc: Locale): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = loc;
  }
}

const preference = ref<LocalePreference>('auto');
const browserLocale = ref<Locale>('zh-CN');

/** Initializes reactive locale state from storage and browser settings. */
export function initLocalePreference(): Locale {
  browserLocale.value = detectBrowserLocale();
  preference.value = readStoredLocalePreference();
  const resolved: Locale =
    preference.value === 'auto' ? browserLocale.value : preference.value;
  applyDocumentLang(resolved);
  return resolved;
}

const locale: ComputedRef<Locale> = computed<Locale>(() =>
  preference.value === 'auto' ? browserLocale.value : preference.value,
);

/** Translates a typed message key with optional `{placeholder}` interpolation. */
export function translate(
  key: MessageKey,
  params?: Record<string, string | number>,
): string {
  const dict = MESSAGES[locale.value] ?? MESSAGES['zh-CN'];
  let text: string = dict[key];
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}

/** Translates a theme preference into the active UI locale. */
export function translateThemeLabel(pref: ThemePreference): string {
  if (pref === 'light') {
    return translate('theme.light');
  }
  if (pref === 'dark') {
    return translate('theme.dark');
  }
  return translate('theme.system');
}

/** Controller returned by `useI18n()`. */
export interface I18nController {
  preference: Ref<LocalePreference>;
  locale: ComputedRef<Locale>;
  t: (key: MessageKey, params?: Record<string, string | number>) => string;
  setLocale: (next: LocalePreference) => void;
  toggleLocale: () => void;
}

/** Sets the explicit locale preference and persists it to `localStorage`. */
export function setLocale(next: LocalePreference): void {
  preference.value = next;
  writeStoredLocalePreference(next);
  applyDocumentLang(locale.value);
}

/** Toggles between `'zh-CN'` and `'en'`. */
export function toggleLocale(): void {
  setLocale(locale.value === 'zh-CN' ? 'en' : 'zh-CN');
}

/** Accesses the shared reactive i18n controller. */
export function useI18n(): I18nController {
  return {
    preference,
    locale,
    t: translate,
    setLocale,
    toggleLocale,
  };
}

// Initialize once on module load in browser environments.
initLocalePreference();
