<template>
  <section class="playground-card" aria-labelledby="playground-heading">
    <div class="playground-head">
      <div class="playground-title-wrap">
        <h3 id="playground-heading" class="doc-section-title">{{ t('pg.title') }}</h3>
      </div>

      <div class="playground-request-bar">
        <span class="method-badge">GET</span>
        <select
          id="pg-endpoint"
          v-model="endpoint"
          class="control-select pg-endpoint-select"
          :aria-label="t('pg.endpointAria')"
          @change="onEndpointChange"
        >
          <option value="/api/v1/daily">{{ t('pg.ep.daily') }}</option>
          <option value="/api/v1/dictionary/serendipity">{{ t('pg.ep.dictionary') }}</option>
          <option value="/api/v1/words/random">{{ t('pg.ep.words') }}</option>
          <option value="/api/v1/quotes/random">{{ t('pg.ep.quotes') }}</option>
          <option value="/api/v1/daily/history">{{ t('pg.ep.history') }}</option>
          <option value="/api/v1/meta">{{ t('pg.ep.meta') }}</option>
        </select>

        <input
          v-if="isDictionaryEndpoint"
          v-model.trim="dictionaryWord"
          type="text"
          class="control-input pg-word-input"
          placeholder="serendipity"
          :aria-label="t('pg.wordAria')"
          @keydown.enter.prevent="runRequest"
        >

        <button
          type="button"
          class="btn btn-primary pg-send-btn"
          :disabled="loading"
          @click="runRequest"
        >
          {{ loading ? t('pg.sending') : t('pg.send') }}
        </button>
      </div>
    </div>

    <div class="format-tabs" role="tablist" :aria-label="t('pg.formatTabsAria')">
      <button
        v-for="(fmt, idx) in supportedFormats"
        :id="`pg-tab-${fmt}`"
        :key="fmt"
        :ref="(el) => setTabButtonRef(fmt, el)"
        type="button"
        role="tab"
        class="format-tab"
        :class="{'format-tab-active': format === fmt}"
        :aria-selected="format === fmt"
        aria-controls="pg-response-panel"
        :tabindex="format === fmt ? 0 : -1"
        @click="selectFormat(fmt)"
        @keydown="onTabKeydown($event, idx)"
      >
        {{ fmt.toUpperCase() }}
      </button>
    </div>

    <div class="curl-bar">
      <code class="curl-text">{{ curlPreview }}</code>
      <button
        type="button"
        class="btn btn-ghost btn-sm copy-btn"
        :aria-label="copiedCurl ? t('pg.copiedCurlAria') : t('pg.copyCurlAria')"
        @click="copyCurlCommand"
      >
        <Transition name="icon-swap" mode="out-in">
          <AppIcon v-if="copiedCurl" key="ok" name="check" :size="14" class="icon-success" />
          <AppIcon v-else key="copy" name="copy" :size="14" />
        </Transition>
        <span>{{ copiedCurl ? t('docs.copied') : t('docs.copy') }}</span>
      </button>
    </div>

    <div v-if="copyError" class="alert-banner" role="alert">
      <AppIcon name="alert" :size="15" />
      <span>{{ copyError }}</span>
    </div>

    <div
      id="pg-response-panel"
      class="playground-response"
      role="tabpanel"
      :aria-labelledby="`pg-tab-${format}`"
      tabindex="0"
    >
      <div v-if="statusBadge || contentTypeHeader || extraHeaders.length > 0" class="response-meta-bar">
        <div class="response-meta-primary">
          <span
            v-if="statusBadge"
            class="status-pill tabular-nums"
            :class="isErrorStatus ? 'status-pill-danger' : 'status-pill-success'"
          >
            {{ statusBadge }}
          </span>
          <span v-if="contentTypeHeader" class="response-mime">
            {{ contentTypeHeader }}
          </span>
        </div>

        <button
          v-if="extraHeaders.length > 0"
          type="button"
          class="btn-link headers-toggle"
          :aria-expanded="headersExpanded"
          @click="headersExpanded = !headersExpanded"
        >
          <span>Headers ({{ extraHeaders.length }})</span>
          <AppIcon
            name="chevron-down"
            :size="14"
            class="toggle-chevron"
            :class="{'is-rotated': headersExpanded}"
          />
        </button>
      </div>

      <Transition name="drawer-slide">
        <div v-if="headersExpanded && extraHeaders.length > 0" class="headers-drawer">
          <span v-for="hdr in extraHeaders" :key="hdr" class="header-chip">
            {{ hdr }}
          </span>
        </div>
      </Transition>

      <div v-if="loading && !output" class="skeleton-code" aria-busy="true" :aria-label="t('pg.loadingAria')">
        <div class="skeleton-line skeleton-w-45" />
        <div class="skeleton-line skeleton-w-85" />
        <div class="skeleton-line skeleton-w-70" />
        <div class="skeleton-line skeleton-w-55" />
      </div>

      <template v-else>
        <div v-if="format === 'svg' && svgPreviewUrl" class="svg-preview-box">
          <img
            :src="svgPreviewUrl"
            :alt="t('docs.embed.imgAlt')"
            class="svg-preview-img"
          >
        </div>

        <pre class="code-viewer"><code>{{ output }}</code></pre>
      </template>
    </div>
  </section>
</template>

<script setup lang="ts">
import {computed, onMounted, onUnmounted, ref, watch, type ComponentPublicInstance} from 'vue';
import {useI18n} from '../composables/i18n';
import type {EffectiveTheme} from '../composables/theme';
import type {OutputFormat} from '../types';
import AppIcon from './AppIcon.vue';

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

const DICTIONARY_FORMATS: readonly OutputFormat[] = [
  'json',
  'text',
  'xml',
  'yaml',
  'markdown',
  'svg',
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

const INTERESTING_HEADERS: readonly string[] = [
  'content-type',
  'vary',
  'cache-control',
  'ratelimit-remaining',
  'x-service-version',
  'x-dataset-version',
  'x-server-timezone',
];

const props = withDefaults(
  defineProps<{
    effectiveTheme?: EffectiveTheme;
    initialEndpoint?: string;
  }>(),
  {
    effectiveTheme: 'light',
    initialEndpoint: '/api/v1/daily',
  },
);

const {t} = useI18n();
const endpoint = ref<string>(props.initialEndpoint || '/api/v1/daily');
const dictionaryWord = ref<string>('serendipity');
const format = ref<OutputFormat>('json');
const output = ref<string>('');
const statusCode = ref<number | null>(null);
const contentTypeHeader = ref<string>('');
const extraHeaders = ref<string[]>([]);
const headersExpanded = ref<boolean>(false);
const svgPreviewUrl = ref<string>('');
const loading = ref<boolean>(false);
const copiedCurl = ref<boolean>(false);
const copyError = ref<string>('');

const tabButtons = new Map<OutputFormat, HTMLButtonElement>();
let requestSeq = 0;
let activeController: AbortController | null = null;
let copiedResetTimer: number | null = null;
let isUnmounted = false;

const isDictionaryEndpoint = computed<boolean>(() =>
  endpoint.value.startsWith('/api/v1/dictionary/'),
);

const statusBadge = computed<string>(() =>
  statusCode.value !== null ? `HTTP ${statusCode.value}` : '',
);

const isErrorStatus = computed<boolean>(
  () => statusCode.value !== null && statusCode.value >= 400,
);

const supportedFormats = computed<readonly OutputFormat[]>(() => {
  if (endpoint.value === '/api/v1/meta') {
    return META_FORMATS;
  }
  if (endpoint.value === '/api/v1/daily/history') {
    return HISTORY_FORMATS;
  }
  if (isDictionaryEndpoint.value) {
    return DICTIONARY_FORMATS;
  }
  return ALL_FORMATS;
});

const resolvedEndpointPath = computed<string>(() => {
  if (isDictionaryEndpoint.value) {
    const word = dictionaryWord.value.trim() || 'serendipity';
    return `/api/v1/dictionary/${encodeURIComponent(word)}`;
  }
  return endpoint.value;
});

const requestUrl = computed<string>(() => {
  const params = new URLSearchParams();
  params.set('format', format.value);
  if (endpoint.value === '/api/v1/words/random') {
    params.set('count', '2');
  } else if (endpoint.value === '/api/v1/daily/history') {
    params.set('days', '5');
  }
  if (format.value === 'svg' && props.effectiveTheme === 'dark') {
    params.set('theme', 'dark');
  }
  return `${resolvedEndpointPath.value}?${params.toString()}`;
});

const curlPreview = computed<string>(() => {
  const origin =
    typeof window !== 'undefined' && window.location.origin && window.location.origin !== 'null'
      ? window.location.origin
      : 'http://localhost:10620';
  const accept = FORMAT_ACCEPT_MAP[format.value];
  return `curl -i -H 'Accept: ${accept}' '${origin}${requestUrl.value}'`;
});

function revokeSvgPreviewUrl(): void {
  if (svgPreviewUrl.value && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(svgPreviewUrl.value);
  }
  svgPreviewUrl.value = '';
}

async function runRequest(): Promise<void> {
  const reqSeq = ++requestSeq;
  activeController?.abort();
  const controller = new AbortController();
  activeController = controller;
  const reqFormat = format.value;
  const reqUrl = requestUrl.value;
  if (reqFormat !== 'svg') {
    revokeSvgPreviewUrl();
  }
  loading.value = true;
  try {
    const resp = await fetch(reqUrl, {
      headers: {Accept: FORMAT_ACCEPT_MAP[reqFormat]},
      signal: controller.signal,
    });
    if (reqSeq !== requestSeq) {
      return;
    }
    const text = await resp.text();
    if (reqSeq !== requestSeq) {
      return;
    }
    if (reqFormat === 'json') {
      try {
        output.value = JSON.stringify(JSON.parse(text), null, 2);
      } catch {
        output.value = text;
      }
    } else {
      output.value = text;
    }

    if (reqFormat === 'svg') {
      revokeSvgPreviewUrl();
      if (
        resp.ok &&
        text.trim().length > 0 &&
        typeof URL.createObjectURL === 'function'
      ) {
        svgPreviewUrl.value = URL.createObjectURL(
          new Blob([text], {type: 'image/svg+xml'}),
        );
      }
    } else {
      revokeSvgPreviewUrl();
    }

    statusCode.value = resp.status;
    contentTypeHeader.value = resp.headers.get('content-type') ?? '';
    const collected: string[] = [];
    for (const h of INTERESTING_HEADERS) {
      if (h === 'content-type') {
        continue;
      }
      const val = resp.headers.get(h);
      if (val !== null) {
        collected.push(`${h}: ${val}`);
      }
    }
    extraHeaders.value = collected;
  } catch (err: unknown) {
    if (reqSeq !== requestSeq) {
      return;
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      return;
    }
    revokeSvgPreviewUrl();
    statusCode.value = null;
    contentTypeHeader.value = '';
    extraHeaders.value = [];
    output.value = err instanceof Error ? err.message : t('pg.requestError');
  } finally {
    if (reqSeq === requestSeq) {
      loading.value = false;
      if (activeController === controller) {
        activeController = null;
      }
    }
  }
}

function setTabButtonRef(
  fmt: OutputFormat,
  el: Element | ComponentPublicInstance | null,
): void {
  if (el instanceof HTMLButtonElement) {
    tabButtons.set(fmt, el);
  } else {
    tabButtons.delete(fmt);
  }
}

function clearCopiedResetTimer(): void {
  if (copiedResetTimer !== null) {
    window.clearTimeout(copiedResetTimer);
    copiedResetTimer = null;
  }
}

function onEndpointChange(): void {
  copyError.value = '';
  if (!supportedFormats.value.includes(format.value)) {
    format.value = 'json';
  }
  void runRequest();
}

function selectFormat(fmt: OutputFormat): void {
  copyError.value = '';
  format.value = fmt;
  void runRequest();
}

function onTabKeydown(event: KeyboardEvent, currentIndex: number): void {
  const formats = supportedFormats.value;
  if (formats.length === 0) {
    return;
  }
  let nextIndex: number | null = null;
  switch (event.key) {
    case 'ArrowRight':
      nextIndex = (currentIndex + 1) % formats.length;
      break;
    case 'ArrowLeft':
      nextIndex = (currentIndex - 1 + formats.length) % formats.length;
      break;
    case 'Home':
      nextIndex = 0;
      break;
    case 'End':
      nextIndex = formats.length - 1;
      break;
    default:
      return;
  }
  event.preventDefault();
  const nextFormat = formats[nextIndex];
  if (nextFormat === undefined) {
    return;
  }
  selectFormat(nextFormat);
  tabButtons.get(nextFormat)?.focus();
}

async function copyCurlCommand(): Promise<void> {
  copyError.value = '';
  clearCopiedResetTimer();
  if (
    typeof navigator === 'undefined' ||
    !navigator.clipboard ||
    typeof navigator.clipboard.writeText !== 'function'
  ) {
    copiedCurl.value = false;
    copyError.value = t('pg.copyError');
    return;
  }
  try {
    await navigator.clipboard.writeText(curlPreview.value);
    if (isUnmounted) {
      return;
    }
    copiedCurl.value = true;
    copiedResetTimer = window.setTimeout(() => {
      copiedCurl.value = false;
      copiedResetTimer = null;
    }, 1600);
  } catch {
    if (isUnmounted) {
      return;
    }
    copiedCurl.value = false;
    copyError.value = t('pg.copyError');
  }
}

watch(
  () => props.effectiveTheme,
  () => {
    if (format.value === 'svg') {
      void runRequest();
    }
  },
);

watch(
  () => props.initialEndpoint,
  (next) => {
    if (next && next !== endpoint.value) {
      endpoint.value = next;
      onEndpointChange();
    }
  },
);

onMounted(() => {
  void runRequest();
});

onUnmounted(() => {
  isUnmounted = true;
  requestSeq += 1;
  activeController?.abort();
  activeController = null;
  clearCopiedResetTimer();
  revokeSvgPreviewUrl();
});
</script>
