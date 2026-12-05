<template>
  <div class="page-shell">
    <header class="topbar">
      <div class="brand-group">
        <h1 class="brand-title">Open Daily English · 开放每日英语</h1>
        <p class="brand-subtitle">
          免鉴权中英双语每日一词、0ms 随机探索与 8 格式公共开放 API
        </p>
      </div>
      <div class="status-strip">
        <span class="status-pill status-pill-accent">
          {{ serviceMeta?.version ?? 'v0.1.1' }} · Dataset v{{ serviceMeta?.dataset_version ?? dailyMeta?.dataset_version ?? 1 }}
        </span>
        <span v-if="serviceMeta" class="status-pill">
          词条 {{ serviceMeta.word_count }} · 例句 {{ serviceMeta.example_count }} · 名言 {{ serviceMeta.quote_count }}
        </span>
        <span class="status-pill">
          {{ serverDateLabel }} ({{ serverTimezoneLabel }})
        </span>
        <span class="status-pill">
          距零点更新 {{ formattedRollover }}
        </span>
      </div>
    </header>

    <main class="main-grid">
      <!-- Left Column: Authoritative Daily Edition -->
      <section class="surface-panel" aria-labelledby="daily-heading">
        <div class="panel-header">
          <div class="panel-title-group">
            <p class="panel-kicker">Daily English · 服务端本地零点切换</p>
            <h2 id="daily-heading" class="panel-title">今日双语精选</h2>
          </div>
          <div class="date-controls">
            <label class="field-label" for="daily-date-input">日期回溯</label>
            <input
              id="daily-date-input"
              v-model="selectedDate"
              class="control-input"
              type="date"
              :max="maxSelectableDate"
              @change="loadDailyEdition(selectedDate)"
            >
            <button
              type="button"
              class="btn btn-secondary"
              @click="resetToToday"
            >
              回到今日
            </button>
          </div>
        </div>

        <div v-if="historyDates.length > 0" class="history-strip">
          <span class="history-label">近期刊期:</span>
          <button
            v-for="d in historyDates"
            :key="d"
            type="button"
            class="chip-btn"
            :class="{'chip-btn-active': selectedDate === d}"
            @click="selectHistoryDate(d)"
          >
            {{ d }}
          </button>
        </div>

        <div v-if="dailyError" class="alert-banner" role="alert">
          {{ dailyError }}
        </div>

        <div
          v-if="dailyMeta?.fallback_from_date"
          class="notice-banner"
          role="status"
        >
          <template
            v-if="dailyEdition && dailyEdition.date !== dailyMeta.fallback_from_date"
          >
            历史日期 {{ dailyMeta.fallback_from_date }} 未留存独立刊期，已为您回退至最近一期已发布刊期（{{ dailyEdition.date }}）。
          </template>
          <template v-else>
            历史日期 {{ dailyMeta.fallback_from_date }} 未留存独立刊期，已为您呈现回退刊期。
          </template>
        </div>

        <article v-if="dailyEdition" class="word-card">
          <div class="word-headline-row">
            <h3 class="headword">{{ dailyEdition.word.word }}</h3>
            <div class="badge-row">
              <span
                v-if="dailyEdition.word.cefr"
                class="meta-badge meta-badge-cefr"
              >
                CEFR {{ dailyEdition.word.cefr }}
              </span>
              <span
                v-if="dailyEdition.word.oxford_3000"
                class="meta-badge meta-badge-oxford"
              >
                Oxford 3000
              </span>
              <span v-if="dailyEdition.word.collins" class="meta-badge">
                Collins {{ dailyEdition.word.collins }}★
              </span>
              <span v-if="dailyEdition.word.ngsl_tier" class="meta-badge">
                {{ dailyEdition.word.ngsl_tier }}
              </span>
            </div>
          </div>

          <div v-if="dailyEdition.word.ipa" class="ipa-row">
            <button
              v-if="dailyEdition.word.ipa.uk"
              type="button"
              class="ipa-btn"
              @click="speakWord(dailyEdition.word.word, 'en-GB')"
            >
              <span>UK {{ dailyEdition.word.ipa.uk }}</span>
              <span aria-hidden="true">🔊</span>
            </button>
            <button
              v-if="dailyEdition.word.ipa.us"
              type="button"
              class="ipa-btn"
              @click="speakWord(dailyEdition.word.word, 'en-US')"
            >
              <span>US {{ dailyEdition.word.ipa.us }}</span>
              <span aria-hidden="true">🔊</span>
            </button>
          </div>

          <ul v-if="dailyEdition.word.senses?.length" class="sense-list">
            <li
              v-for="(sense, idx) in dailyEdition.word.senses"
              :key="idx"
              class="sense-item"
            >
              <span class="sense-pos">{{ sense.pos }}</span>
              <span v-if="sense.zh" class="sense-zh">{{ sense.zh }}</span>
              <span v-if="sense.en" class="sense-en">{{ sense.en }}</span>
            </li>
          </ul>

          <div v-if="dailyEdition.word.exchange" class="exchange-row">
            <span>词形变化:</span>
            <span
              v-for="(val, key) in dailyEdition.word.exchange"
              :key="key"
            >
              {{ formatExchangeLabel(String(key)) }}: {{ val }}
            </span>
          </div>

          <template v-if="dailyEdition.word.examples?.length">
            <p class="section-subhead">双语例句 · Attributed Examples</p>
            <ul class="example-list">
              <li
                v-for="(ex, idx) in dailyEdition.word.examples"
                :key="idx"
                class="example-item"
              >
                <p class="example-en">{{ ex.en }}</p>
                <p class="example-zh">{{ ex.zh }}</p>
                <p class="attribution-line">
                  {{ formatExampleAttribution(ex) }}
                </p>
              </li>
            </ul>
          </template>

          <div class="quote-box">
            <p class="quote-en">“{{ dailyEdition.quote.en }}”</p>
            <p class="quote-zh">{{ dailyEdition.quote.zh }}</p>
            <div class="quote-meta-row">
              <span>— {{ dailyEdition.quote.author }} · {{ dailyEdition.quote.category }}</span>
              <span>{{ formatQuoteAttribution(dailyEdition.quote) }}</span>
            </div>
          </div>
        </article>
      </section>

      <!-- Right Column: 0ms Prefetch Random Explorer -->
      <section class="surface-panel" aria-labelledby="random-heading">
        <div class="panel-header">
          <div class="panel-title-group">
            <p class="panel-kicker">Random Explorer · 内存分桶采样 + 滑动预取</p>
            <h2 id="random-heading" class="panel-title">随机词卡与词典检索</h2>
          </div>
          <span class="queue-indicator">
            预取队列缓存: {{ prefetch.bufferedCount.value }} 词
          </span>
        </div>

        <div class="filter-grid">
          <div class="field-group">
            <label class="field-label" for="filter-cefr">CEFR 等级</label>
            <select
              id="filter-cefr"
              v-model="filters.cefr"
              class="control-select"
              @change="applyRandomFilters"
            >
              <option value="">全部 (A1–C2)</option>
              <option value="A1">A1 入门</option>
              <option value="A2">A2 基础</option>
              <option value="B1">B1 进阶</option>
              <option value="B2">B2 高阶</option>
              <option value="C1">C1 流利</option>
              <option value="C2">C2 精通</option>
            </select>
          </div>

          <div class="field-group">
            <label class="field-label" for="filter-pos">词性 (POS)</label>
            <select
              id="filter-pos"
              v-model="filters.pos"
              class="control-select"
              @change="applyRandomFilters"
            >
              <option value="">全部词性</option>
              <option value="n">名词 (n)</option>
              <option value="v">动词 (v)</option>
              <option value="adj">形容词 (adj)</option>
              <option value="adv">副词 (adv)</option>
            </select>
          </div>

          <div class="field-group">
            <label class="field-label" for="filter-tag">考试 / 核心词表</label>
            <select
              id="filter-tag"
              v-model="filters.tag"
              class="control-select"
              @change="applyRandomFilters"
            >
              <option value="">全部词库</option>
              <option
                v-for="tagItem in availableTags"
                :key="tagItem.name"
                :value="tagItem.name"
              >
                {{ tagItem.name }} ({{ tagItem.count }})
              </option>
            </select>
          </div>

          <div class="field-group">
            <label class="field-label" for="filter-ipa">音标偏好</label>
            <select
              id="filter-ipa"
              v-model="filters.ipaVariant"
              class="control-select"
              @change="applyRandomFilters"
            >
              <option value="both">英美双音标</option>
              <option value="us">仅美式 (US)</option>
              <option value="uk">仅英式 (UK)</option>
            </select>
          </div>
        </div>

        <form class="lookup-bar" @submit.prevent="lookupExactWord">
          <input
            v-model.trim="lookupQuery"
            class="control-input lookup-input"
            type="search"
            placeholder="输入英文单词精准查询 (如 serendipity, resilience)..."
            aria-label="精准查词输入"
          >
          <button type="submit" class="btn btn-secondary">精准查词</button>
        </form>

        <div class="action-toolbar">
          <div class="btn-group">
            <button
              type="button"
              class="btn btn-secondary"
              :disabled="!canGoBackRandom"
              @click="showPreviousRandomWord"
            >
              ← 上一词
            </button>
            <button
              type="button"
              class="btn btn-primary"
              :disabled="prefetch.isLoading.value"
              @click="showNextRandomWord"
            >
              换一词 (0ms) →
            </button>
          </div>
          <button
            type="button"
            class="btn btn-secondary"
            @click="loadRandomQuote"
          >
            随机双语名言
          </button>
        </div>

        <div
          v-if="prefetch.errorMessage.value || lookupError"
          class="alert-banner"
          role="alert"
        >
          {{ lookupError || prefetch.errorMessage.value }}
        </div>

        <article v-if="displayedRandomWord" class="word-card">
          <div class="word-headline-row">
            <h3 class="headword">{{ displayedRandomWord.word }}</h3>
            <div class="badge-row">
              <span
                v-if="displayedRandomWord.cefr"
                class="meta-badge meta-badge-cefr"
              >
                CEFR {{ displayedRandomWord.cefr }}
              </span>
              <span
                v-if="displayedRandomWord.oxford_3000"
                class="meta-badge meta-badge-oxford"
              >
                Oxford 3000
              </span>
              <span
                v-for="tag in displayedRandomWord.tags ?? []"
                :key="tag"
                class="meta-badge"
              >
                {{ tag }}
              </span>
            </div>
          </div>

          <div v-if="displayedRandomWord.ipa" class="ipa-row">
            <button
              v-if="displayedRandomWord.ipa.uk"
              type="button"
              class="ipa-btn"
              @click="speakWord(displayedRandomWord.word, 'en-GB')"
            >
              <span>UK {{ displayedRandomWord.ipa.uk }}</span>
              <span aria-hidden="true">🔊</span>
            </button>
            <button
              v-if="displayedRandomWord.ipa.us"
              type="button"
              class="ipa-btn"
              @click="speakWord(displayedRandomWord.word, 'en-US')"
            >
              <span>US {{ displayedRandomWord.ipa.us }}</span>
              <span aria-hidden="true">🔊</span>
            </button>
          </div>

          <ul v-if="displayedRandomWord.senses?.length" class="sense-list">
            <li
              v-for="(sense, idx) in displayedRandomWord.senses"
              :key="idx"
              class="sense-item"
            >
              <span class="sense-pos">{{ sense.pos }}</span>
              <span v-if="sense.zh" class="sense-zh">{{ sense.zh }}</span>
              <span v-if="sense.en" class="sense-en">{{ sense.en }}</span>
            </li>
          </ul>

          <template v-if="displayedRandomWord.examples?.length">
            <p class="section-subhead">双语例句 · Attributed Examples</p>
            <ul class="example-list">
              <li
                v-for="(ex, idx) in displayedRandomWord.examples"
                :key="idx"
                class="example-item"
              >
                <p class="example-en">{{ ex.en }}</p>
                <p class="example-zh">{{ ex.zh }}</p>
                <p class="attribution-line">
                  {{ formatExampleAttribution(ex) }}
                </p>
              </li>
            </ul>
          </template>
        </article>

        <div v-if="randomQuote" class="quote-box">
          <p class="quote-en">“{{ randomQuote.en }}”</p>
          <p class="quote-zh">{{ randomQuote.zh }}</p>
          <div class="quote-meta-row">
            <span>— {{ randomQuote.author }} · {{ randomQuote.category }}</span>
            <span>{{ formatQuoteAttribution(randomQuote) }}</span>
          </div>
        </div>
      </section>
    </main>

    <!-- Live Multi-Format API Playground -->
    <section class="surface-panel" aria-labelledby="playground-heading">
      <div class="panel-header">
        <div class="panel-title-group">
          <p class="panel-kicker">Dual-Track Content Negotiation · 8 种输出格式</p>
          <h2 id="playground-heading" class="panel-title">
            多格式公共 API 实时调试台
          </h2>
        </div>
        <div class="playground-controls">
          <div class="field-group">
            <label class="field-label" for="pg-endpoint">API 端点</label>
            <select
              id="pg-endpoint"
              v-model="playgroundEndpoint"
              class="control-select"
              @change="onEndpointChange"
            >
              <option value="/api/v1/daily">GET /api/v1/daily (今日英语)</option>
              <option value="/api/v1/words/random">GET /api/v1/words/random (随机单词)</option>
              <option value="/api/v1/quotes/random">GET /api/v1/quotes/random (随机名言)</option>
              <option value="/api/v1/daily/history">GET /api/v1/daily/history (历史刊期)</option>
              <option value="/api/v1/meta">GET /api/v1/meta (数据集元数据)</option>
            </select>
          </div>
          <button
            type="button"
            class="btn btn-primary"
            :disabled="playgroundLoading"
            @click="runPlaygroundRequest"
          >
            {{ playgroundLoading ? '请求中...' : '发送实时请求' }}
          </button>
        </div>
      </div>

      <div class="format-tabs" role="tablist" aria-label="输出格式切换">
        <button
          v-for="fmt in supportedPlaygroundFormats"
          :key="fmt"
          type="button"
          class="chip-btn"
          :class="{'chip-btn-active': playgroundFormat === fmt}"
          @click="selectPlaygroundFormat(fmt)"
        >
          {{ fmt.toUpperCase() }}
        </button>
      </div>

      <div class="curl-bar">
        <code class="curl-text">{{ curlPreview }}</code>
        <button
          type="button"
          class="btn btn-secondary"
          @click="copyCurlCommand"
        >
          {{ copiedCurl ? '已复制' : '复制 cURL' }}
        </button>
      </div>

      <div v-if="playgroundHeaders.length > 0" class="headers-bar">
        <span
          v-for="hdr in playgroundHeaders"
          :key="hdr"
          class="status-pill"
        >
          {{ hdr }}
        </span>
      </div>

      <div v-if="playgroundFormat === 'svg'" class="svg-preview-box">
        <img
          :src="playgroundRequestUrl"
          alt="Open Daily English SVG Card Preview"
          class="svg-preview-img"
        >
      </div>

      <pre class="code-viewer"><code>{{ playgroundOutput }}</code></pre>
    </section>

    <footer class="site-footer">
      <div>
        <strong>开源语料署名 (Open Corpus Attribution):</strong>
        <template v-if="footerAttributions.length > 0">
          {{ footerAttributions.join('；') }}
        </template>
        <template v-else>
          开源语料署名清单暂时无法加载，请参阅项目 README 的<a
            class="footer-link"
            href="https://github.com/MR-MonkeyRay/open-daily-english#引用数据与合规说明"
            target="_blank"
            rel="noopener noreferrer"
          >「引用数据与合规说明」</a>。
        </template>
      </div>
      <div class="footer-links">
        <a class="footer-link" href="/api/v1/meta" target="_blank" rel="noopener noreferrer">
          /api/v1/meta
        </a>
        <a class="footer-link" href="/api/v1/daily.svg" target="_blank" rel="noopener noreferrer">
          /api/v1/daily.svg (README 徽章卡片)
        </a>
        <a
          class="footer-link"
          href="https://github.com/MR-MonkeyRay/open-daily-english"
          target="_blank"
          rel="noopener noreferrer"
        >
          GitHub: MR-MonkeyRay/open-daily-english (GPL-3.0)
        </a>
      </div>
    </footer>
  </div>
</template>

<script setup lang="ts">
import {computed, onMounted, onUnmounted, reactive, ref} from 'vue';
import {useWordPrefetchQueue} from './composables/prefetch_queue';
import type {
  ApiEnvelope,
  BilingualQuote,
  DailyEdition,
  ExampleSentence,
  LexicalWord,
  OutputFormat,
  RandomFilterOptions,
  ResponseMeta,
  ServiceMeta,
  TagStat,
} from './types';

const ALL_FORMATS: readonly OutputFormat[] = [
  'json',
  'text',
  'csv',
  'xml',
  'yaml',
  'markdown',
  'svg',
  'js',
];

const HISTORY_FORMATS: readonly OutputFormat[] = [
  'json',
  'csv',
  'xml',
  'yaml',
  'markdown',
];

const META_FORMATS: readonly OutputFormat[] = ['json', 'yaml'];

const FORMAT_ACCEPT_MAP: Record<OutputFormat, string> = {
  json: 'application/json',
  text: 'text/plain',
  csv: 'text/csv',
  xml: 'application/xml',
  yaml: 'application/yaml',
  markdown: 'text/markdown',
  svg: 'image/svg+xml',
  js: 'application/javascript',
};

const EXCHANGE_LABELS: Record<string, string> = {
  p: '过去式',
  d: '过去分词',
  i: '现在分词',
  '3': '三单',
  r: '比较级',
  t: '最高级',
  s: '复数',
  '0': '词干',
};

const serviceMeta = ref<ServiceMeta | null>(null);
const dailyEdition = ref<DailyEdition | null>(null);
const dailyMeta = ref<ResponseMeta | null>(null);
const dailyError = ref<string>('');
const selectedDate = ref<string>('');
const historyDates = ref<string[]>([]);
const rolloverRemainingSec = ref<number>(0);

const filters = reactive<RandomFilterOptions>({
  cefr: '',
  pos: '',
  tag: '',
  ipaVariant: 'both',
});

const prefetch = useWordPrefetchQueue(filters);
const lookedUpWord = ref<LexicalWord | null>(null);
const lookupQuery = ref<string>('');
const lookupError = ref<string>('');
const randomQuote = ref<BilingualQuote | null>(null);

const playgroundEndpoint = ref<string>('/api/v1/daily');
const playgroundFormat = ref<OutputFormat>('json');
const playgroundOutput = ref<string>('');
const playgroundHeaders = ref<string[]>([]);
const playgroundLoading = ref<boolean>(false);
const copiedCurl = ref<boolean>(false);

let countdownTimer: number | null = null;
let rolloverDeadlineMs: number | null = null;
let rolloverRefreshInFlight = false;
let rolloverRefreshPending = false;
let lookupSeq = 0;

const serverDateLabel = computed<string>(
  () =>
    dailyMeta.value?.server_date ??
    serviceMeta.value?.server_date ??
    '加载中',
);

const serverTimezoneLabel = computed<string>(
  () =>
    dailyMeta.value?.server_timezone ??
    serviceMeta.value?.server_timezone ??
    'Local',
);

const maxSelectableDate = computed<string>(
  () => dailyMeta.value?.server_date ?? serviceMeta.value?.server_date ?? '',
);

const availableTags = computed<TagStat[]>(
  () => serviceMeta.value?.tags ?? [],
);

const footerAttributions = computed<string[]>(() => {
  const items = serviceMeta.value?.attributions;
  if (!Array.isArray(items)) {
    return [];
  }
  return items.map((item) => item.trim()).filter((item) => item.length > 0);
});

const displayedRandomWord = computed<LexicalWord | null>(
  () => lookedUpWord.value ?? prefetch.currentWord.value,
);

const canGoBackRandom = computed<boolean>(
  () =>
    prefetch.canGoBack.value ||
    (lookedUpWord.value !== null && prefetch.currentWord.value !== null),
);

const formattedRollover = computed<string>(() => {
  const total = Math.max(0, rolloverRemainingSec.value);
  const hrs = String(Math.floor(total / 3600)).padStart(2, '0');
  const mins = String(Math.floor((total % 3600) / 60)).padStart(2, '0');
  const secs = String(total % 60).padStart(2, '0');
  return `${hrs}:${mins}:${secs}`;
});

const supportedPlaygroundFormats = computed<readonly OutputFormat[]>(() => {
  if (playgroundEndpoint.value === '/api/v1/meta') {
    return META_FORMATS;
  }
  if (playgroundEndpoint.value === '/api/v1/daily/history') {
    return HISTORY_FORMATS;
  }
  return ALL_FORMATS;
});

const playgroundRequestUrl = computed<string>(() => {
  const params = new URLSearchParams();
  params.set('format', playgroundFormat.value);
  if (playgroundEndpoint.value === '/api/v1/words/random') {
    params.set('count', '2');
  } else if (playgroundEndpoint.value === '/api/v1/daily/history') {
    params.set('days', '5');
  }
  return `${playgroundEndpoint.value}?${params.toString()}`;
});

const curlPreview = computed<string>(() => {
  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:10620';
  const accept = FORMAT_ACCEPT_MAP[playgroundFormat.value];
  return `curl -i -H 'Accept: ${accept}' '${origin}${playgroundRequestUrl.value}'`;
});

function formatExchangeLabel(code: string): string {
  return EXCHANGE_LABELS[code] ?? code;
}

function formatExampleAttribution(ex: ExampleSentence): string {
  const base = `来源: ${ex.source} · ${ex.license}`;
  const attr = ex.attribution?.trim();
  return attr ? `${base} (${attr})` : base;
}

function formatQuoteAttribution(quote: BilingualQuote): string {
  const base = `${quote.source} (${quote.license})`;
  const attr = quote.attribution?.trim();
  return attr ? `${base} · ${attr}` : base;
}

function speakWord(text: string, lang: 'en-GB' | 'en-US'): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return;
  }
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = lang;
  utterance.rate = 0.94;
  window.speechSynthesis.speak(utterance);
}

async function loadServiceMeta(): Promise<void> {
  try {
    const resp = await fetch('/api/v1/meta', {
      headers: {Accept: 'application/json'},
    });
    if (!resp.ok) {
      return;
    }
    const env = (await resp.json()) as ApiEnvelope<ServiceMeta>;
    serviceMeta.value = env.data;
  } catch {
    // Non-blocking metadata enrichment.
  }
}

async function loadDailyHistory(): Promise<void> {
  try {
    const resp = await fetch('/api/v1/daily/history?days=5', {
      headers: {Accept: 'application/json'},
    });
    if (!resp.ok) {
      return;
    }
    const env = (await resp.json()) as ApiEnvelope<DailyEdition[]>;
    if (Array.isArray(env.data)) {
      historyDates.value = env.data.map((item) => item.date);
    }
  } catch {
    // Ignore history load errors.
  }
}

async function loadDailyEdition(dateParam = ''): Promise<void> {
  dailyError.value = '';
  const query = dateParam ? `?date=${encodeURIComponent(dateParam)}` : '';
  try {
    const resp = await fetch(`/api/v1/daily${query}`, {
      headers: {Accept: 'application/json'},
    });
    if (!resp.ok) {
      const errBody = (await resp.json().catch(() => null)) as {detail?: string} | null;
      dailyError.value = errBody?.detail ?? `加载每日英语失败 (HTTP ${resp.status})`;
      return;
    }
    const env = (await resp.json()) as ApiEnvelope<DailyEdition>;
    dailyEdition.value = env.data;
    dailyMeta.value = env.meta;
    selectedDate.value = env.data.date;
    if (
      typeof env.meta.next_rollover_in_sec === 'number' &&
      Number.isFinite(env.meta.next_rollover_in_sec)
    ) {
      const remaining = Math.max(1, Math.floor(env.meta.next_rollover_in_sec));
      rolloverDeadlineMs = Date.now() + remaining * 1000;
      rolloverRemainingSec.value = remaining;
      rolloverRefreshPending = false;
    }
  } catch (err: unknown) {
    dailyError.value =
      err instanceof Error ? err.message : '无法连接至后端 API 服务';
  }
}

function selectHistoryDate(dateStr: string): void {
  selectedDate.value = dateStr;
  void loadDailyEdition(dateStr);
}

function resetToToday(): void {
  selectedDate.value = maxSelectableDate.value;
  void loadDailyEdition('');
}

function isLexicalWord(value: unknown): value is LexicalWord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return typeof candidate.word === 'string' && candidate.word.trim().length > 0;
}

async function applyRandomFilters(): Promise<void> {
  lookupSeq += 1;
  lookedUpWord.value = null;
  lookupError.value = '';
  await prefetch.resetWithFilters(filters);
}

function showPreviousRandomWord(): void {
  lookupSeq += 1;
  lookupError.value = '';
  if (lookedUpWord.value !== null && prefetch.currentWord.value !== null) {
    lookedUpWord.value = null;
    return;
  }
  lookedUpWord.value = null;
  prefetch.previousWord();
}

async function showNextRandomWord(): Promise<void> {
  lookupSeq += 1;
  lookedUpWord.value = null;
  lookupError.value = '';
  await prefetch.nextWord();
}

async function lookupExactWord(): Promise<void> {
  const reqSeq = ++lookupSeq;
  const query = lookupQuery.value;
  lookupError.value = '';
  if (!query) {
    lookedUpWord.value = null;
    return;
  }
  try {
    // Keep the original case: the API matches case-exact headwords first
    // (e.g. Polish vs polish) and falls back to the lowercase stripword.
    const encoded = encodeURIComponent(query);
    const resp = await fetch(`/api/v1/words/${encoded}`, {
      headers: {Accept: 'application/json'},
    });
    if (reqSeq !== lookupSeq) {
      return;
    }
    if (!resp.ok) {
      if (resp.status === 404) {
        lookupError.value = `未在词库中找到 “${query}”`;
        return;
      }
      const errBody = (await resp.json().catch(() => null)) as {
        detail?: string;
      } | null;
      if (reqSeq !== lookupSeq) {
        return;
      }
      lookupError.value =
        errBody?.detail ?? `查词请求失败 (HTTP ${resp.status})`;
      return;
    }
    const parsed = (await resp.json().catch(() => null)) as {
      data?: unknown;
    } | null;
    if (reqSeq !== lookupSeq) {
      return;
    }
    if (parsed === null || !isLexicalWord(parsed.data)) {
      lookupError.value = `暂无法精准查询 “${query}”（接口返回格式异常）。`;
      return;
    }
    lookedUpWord.value = parsed.data;
  } catch (err: unknown) {
    if (reqSeq === lookupSeq) {
      lookupError.value = err instanceof Error ? err.message : '查词请求异常';
    }
  }
}

async function loadRandomQuote(): Promise<void> {
  try {
    const resp = await fetch('/api/v1/quotes/random?count=1', {
      headers: {Accept: 'application/json'},
    });
    if (!resp.ok) {
      return;
    }
    const env = (await resp.json()) as ApiEnvelope<BilingualQuote[]>;
    randomQuote.value = env.data[0] ?? null;
  } catch {
    // Keep existing quote if transient network error occurs.
  }
}

async function runPlaygroundRequest(): Promise<void> {
  playgroundLoading.value = true;
  try {
    const resp = await fetch(playgroundRequestUrl.value, {
      headers: {Accept: FORMAT_ACCEPT_MAP[playgroundFormat.value]},
    });
    const text = await resp.text();
    if (playgroundFormat.value === 'json') {
      try {
        playgroundOutput.value = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        playgroundOutput.value = text;
      }
    } else {
      playgroundOutput.value = text;
    }

    const interestingHeaders = [
      'content-type',
      'vary',
      'cache-control',
      'ratelimit-remaining',
      'x-service-version',
      'x-dataset-version',
      'x-server-timezone',
    ];
    const collected: string[] = [`HTTP ${resp.status}`];
    for (const h of interestingHeaders) {
      const val = resp.headers.get(h);
      if (val !== null) {
        collected.push(`${h}: ${val}`);
      }
    }
    playgroundHeaders.value = collected;
  } catch (err: unknown) {
    playgroundOutput.value =
      err instanceof Error ? err.message : '请求调试接口失败';
  } finally {
    playgroundLoading.value = false;
  }
}

function onEndpointChange(): void {
  if (!supportedPlaygroundFormats.value.includes(playgroundFormat.value)) {
    playgroundFormat.value = 'json';
  }
  void runPlaygroundRequest();
}

function selectPlaygroundFormat(fmt: OutputFormat): void {
  playgroundFormat.value = fmt;
  void runPlaygroundRequest();
}

async function copyCurlCommand(): Promise<void> {
  if (typeof navigator === 'undefined' || !navigator.clipboard) {
    return;
  }
  await navigator.clipboard.writeText(curlPreview.value);
  copiedCurl.value = true;
  window.setTimeout(() => {
    copiedCurl.value = false;
  }, 1600);
}

function triggerRolloverRefresh(): void {
  if (rolloverRefreshInFlight) {
    return;
  }
  rolloverDeadlineMs = null;
  rolloverRemainingSec.value = 0;
  rolloverRefreshInFlight = true;
  rolloverRefreshPending = false;
  void Promise.all([loadDailyEdition(''), loadDailyHistory()]).finally(() => {
    rolloverRefreshInFlight = false;
    if (rolloverDeadlineMs === null) {
      // Retry on the next visibilitychange if the midnight refresh failed.
      rolloverRefreshPending = true;
    }
  });
}

function syncRolloverCountdown(): void {
  if (rolloverDeadlineMs === null) {
    return;
  }
  const remaining = Math.ceil((rolloverDeadlineMs - Date.now()) / 1000);
  if (remaining > 0) {
    rolloverRemainingSec.value = remaining;
  } else {
    triggerRolloverRefresh();
  }
}

function handleVisibilityChange(): void {
  if (typeof document === 'undefined' || document.visibilityState !== 'visible') {
    return;
  }
  if (rolloverDeadlineMs !== null) {
    syncRolloverCountdown();
  } else if (rolloverRefreshPending) {
    triggerRolloverRefresh();
  }
}

onMounted(() => {
  void Promise.all([
    loadServiceMeta(),
    loadDailyEdition(''),
    loadDailyHistory(),
    prefetch.resetWithFilters(filters),
    loadRandomQuote(),
    runPlaygroundRequest(),
  ]);

  countdownTimer = window.setInterval(syncRolloverCountdown, 1000);
  document.addEventListener('visibilitychange', handleVisibilityChange);
});

onUnmounted(() => {
  if (countdownTimer !== null) {
    window.clearInterval(countdownTimer);
    countdownTimer = null;
  }
  document.removeEventListener('visibilitychange', handleVisibilityChange);
});
</script>
