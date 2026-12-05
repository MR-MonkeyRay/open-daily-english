<template>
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
            v-model="endpoint"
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
          :disabled="loading"
          @click="runRequest"
        >
          {{ loading ? '请求中...' : '发送实时请求' }}
        </button>
      </div>
    </div>

    <div class="format-tabs" role="tablist" aria-label="输出格式切换">
      <button
        v-for="fmt in supportedFormats"
        :key="fmt"
        type="button"
        class="chip-btn"
        :class="{'chip-btn-active': format === fmt}"
        @click="selectFormat(fmt)"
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

    <div v-if="headers.length > 0" class="headers-bar">
      <span v-for="hdr in headers" :key="hdr" class="status-pill">
        {{ hdr }}
      </span>
    </div>

    <div v-if="format === 'svg' && svgPreviewUrl" class="svg-preview-box">
      <img
        :src="svgPreviewUrl"
        alt="Open Daily English SVG Card Preview"
        class="svg-preview-img"
      >
    </div>

    <pre class="code-viewer"><code>{{ output }}</code></pre>
  </section>
</template>

<script setup lang="ts">
import {computed, onMounted, onUnmounted, ref} from 'vue';
import type {OutputFormat} from '../types';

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

const INTERESTING_HEADERS: readonly string[] = [
  'content-type',
  'vary',
  'cache-control',
  'ratelimit-remaining',
  'x-service-version',
  'x-dataset-version',
  'x-server-timezone',
];

const endpoint = ref<string>('/api/v1/daily');
const format = ref<OutputFormat>('json');
const output = ref<string>('');
const headers = ref<string[]>([]);
const svgPreviewUrl = ref<string>('');
const loading = ref<boolean>(false);
const copiedCurl = ref<boolean>(false);

let requestSeq = 0;
let activeController: AbortController | null = null;

const supportedFormats = computed<readonly OutputFormat[]>(() => {
  if (endpoint.value === '/api/v1/meta') {
    return META_FORMATS;
  }
  if (endpoint.value === '/api/v1/daily/history') {
    return HISTORY_FORMATS;
  }
  return ALL_FORMATS;
});

const requestUrl = computed<string>(() => {
  const params = new URLSearchParams();
  params.set('format', format.value);
  if (endpoint.value === '/api/v1/words/random') {
    params.set('count', '2');
  } else if (endpoint.value === '/api/v1/daily/history') {
    params.set('days', '5');
  }
  return `${endpoint.value}?${params.toString()}`;
});

const curlPreview = computed<string>(() => {
  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:10620';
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

    const collected: string[] = [`HTTP ${resp.status}`];
    for (const h of INTERESTING_HEADERS) {
      const val = resp.headers.get(h);
      if (val !== null) {
        collected.push(`${h}: ${val}`);
      }
    }
    headers.value = collected;
  } catch (err: unknown) {
    if (reqSeq !== requestSeq) {
      return;
    }
    if (err instanceof DOMException && err.name === 'AbortError') {
      return;
    }
    revokeSvgPreviewUrl();
    output.value = err instanceof Error ? err.message : '请求调试接口失败';
  } finally {
    if (reqSeq === requestSeq) {
      loading.value = false;
      if (activeController === controller) {
        activeController = null;
      }
    }
  }
}

function onEndpointChange(): void {
  if (!supportedFormats.value.includes(format.value)) {
    format.value = 'json';
  }
  void runRequest();
}

function selectFormat(fmt: OutputFormat): void {
  format.value = fmt;
  void runRequest();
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

onMounted(() => {
  void runRequest();
});

onUnmounted(() => {
  requestSeq += 1;
  activeController?.abort();
  activeController = null;
  revokeSvgPreviewUrl();
});
</script>
