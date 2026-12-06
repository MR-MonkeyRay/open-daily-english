<template>
  <div class="docs-layout">
    <aside class="docs-toc" aria-label="文档目录">
      <nav class="toc-nav">
        <a
          v-for="item in TOC_ITEMS"
          :key="item.id"
          :href="`#${item.id}`"
          class="toc-link"
          :class="{'toc-link-active': activeSection === item.id}"
          @click.prevent="scrollToSection(item.id)"
        >
          {{ item.label }}
        </a>
      </nav>
    </aside>

    <div class="docs-main">
      <!-- 1. 快速上手 -->
      <section id="quickstart" class="doc-section" aria-labelledby="doc-quickstart-title">
        <div class="doc-section-head">
          <div>
            <h2 id="doc-quickstart-title" class="doc-section-title">快速上手</h2>
            <p class="doc-lead">免鉴权、只读 CORS，支持 8 种内容协商输出。</p>
          </div>
          <div class="doc-pills">
            <span class="doc-pill">免鉴权</span>
            <span class="doc-pill">CORS</span>
            <span class="doc-pill">8 格式</span>
          </div>
        </div>

        <div class="baseurl-bar">
          <span class="baseurl-label">Base URL</span>
          <code class="baseurl-value">{{ apiOrigin }}</code>
          <button
            type="button"
            class="btn btn-ghost btn-sm copy-btn"
            :aria-label="copiedKey === 'base' ? '已复制 Base URL' : '复制 Base URL'"
            @click="copyText('base', apiOrigin)"
          >
            <Transition name="icon-swap" mode="out-in">
              <AppIcon v-if="copiedKey === 'base'" key="ok" name="check" :size="14" class="icon-success" />
              <AppIcon v-else key="copy" name="copy" :size="14" />
            </Transition>
            <span>{{ copiedKey === 'base' ? '已复制' : '复制' }}</span>
          </button>
        </div>

        <div class="code-card">
          <div class="code-card-head">
            <div class="code-tabs" role="tablist" aria-label="示例代码语言">
              <button
                v-for="(tab, idx) in QUICKSTART_TABS"
                :key="tab.id"
                :ref="(el) => setQuickTabRef(tab.id, el)"
                type="button"
                role="tab"
                class="code-tab"
                :class="{'code-tab-active': quickLang === tab.id}"
                :aria-selected="quickLang === tab.id"
                :tabindex="quickLang === tab.id ? 0 : -1"
                @click="quickLang = tab.id"
                @keydown="onQuickTabKeydown($event, idx)"
              >
                {{ tab.label }}
              </button>
            </div>
            <button
              type="button"
              class="btn-code-copy"
              :aria-label="copiedKey === 'quick' ? '已复制示例代码' : '复制示例代码'"
              @click="copyText('quick', quickstartCode)"
            >
              <Transition name="icon-swap" mode="out-in">
                <AppIcon v-if="copiedKey === 'quick'" key="ok" name="check" :size="14" class="icon-success" />
                <AppIcon v-else key="copy" name="copy" :size="14" />
              </Transition>
              <span>{{ copiedKey === 'quick' ? '已复制' : '复制' }}</span>
            </button>
          </div>
          <pre class="code-viewer code-viewer-card"><code>{{ quickstartCode }}</code></pre>
        </div>
      </section>

      <!-- 2. 端点速查 -->
      <section id="endpoints" class="doc-section" aria-labelledby="doc-endpoints-title">
        <div class="doc-section-head">
          <div>
            <h2 id="doc-endpoints-title" class="doc-section-title">端点速查</h2>
            <p class="doc-lead">点击行内「调试」自动载入下方实时调试台。</p>
          </div>
        </div>

        <div class="table-wrap">
          <table class="doc-table">
            <thead>
              <tr>
                <th>端点</th>
                <th>说明</th>
                <th>常用参数</th>
                <th>格式</th>
                <th class="col-action">操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="ep in ENDPOINTS" :key="ep.path">
                <td class="col-endpoint">
                  <span class="method-badge">GET</span>
                  <code class="mono-path">{{ ep.path }}</code>
                </td>
                <td>{{ ep.summary }}</td>
                <td class="col-params">
                  <code v-for="p in ep.params" :key="p" class="param-chip">{{ p }}</code>
                </td>
                <td class="col-formats">{{ ep.formatsLabel }}</td>
                <td class="col-action">
                  <button
                    v-if="ep.playgroundEndpoint"
                    type="button"
                    class="btn-link"
                    :aria-label="`调试 ${ep.path}`"
                    @click="tryInPlayground(ep.playgroundEndpoint)"
                  >
                    调试
                  </button>
                  <span v-else class="muted-dash">—</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- 3. 输出格式与内容协商 -->
      <section id="formats" class="doc-section" aria-labelledby="doc-formats-title">
        <div class="doc-section-head">
          <div>
            <h2 id="doc-formats-title" class="doc-section-title">输出格式</h2>
            <p class="doc-lead">优先级：路径后缀 → 查询参数 → Accept 头 → 默认 JSON。</p>
          </div>
        </div>

        <ol class="negotiation-chain" aria-label="内容协商优先级">
          <li><span class="step-idx">1</span><code>.ext</code> <span class="step-eg">/daily.svg</span></li>
          <li class="chain-sep" aria-hidden="true">→</li>
          <li><span class="step-idx">2</span><code>?format=</code> <span class="step-eg">md / yml / txt</span></li>
          <li class="chain-sep" aria-hidden="true">→</li>
          <li><span class="step-idx">3</span><code>Accept</code> <span class="step-eg">RFC 9110</span></li>
          <li class="chain-sep" aria-hidden="true">→</li>
          <li><span class="step-idx">4</span><code>json</code> <span class="step-eg">默认信封</span></li>
        </ol>

        <div class="format-grid">
          <article v-for="item in FORMAT_SPECS" :key="item.name" class="format-card">
            <div class="format-card-top">
              <code class="format-name">{{ item.name }}</code>
              <span class="format-mime">{{ item.mime }}</span>
            </div>
            <p class="format-desc">{{ item.note }}</p>
          </article>
        </div>
      </section>

      <!-- 4. README 徽章与网页挂件 -->
      <section id="embed" class="doc-section" aria-labelledby="doc-embed-title">
        <div class="doc-section-head">
          <div>
            <h2 id="doc-embed-title" class="doc-section-title">徽章与挂件</h2>
            <p class="doc-lead">可直接嵌入 GitHub README 或静态网页。</p>
          </div>
          <div class="embed-controls">
            <div class="segmented-control" role="group" aria-label="SVG 预览主题">
              <button
                type="button"
                class="seg-btn"
                :class="{'seg-btn-active': svgTheme === 'light'}"
                @click="svgTheme = 'light'"
              >
                浅色
              </button>
              <button
                type="button"
                class="seg-btn"
                :class="{'seg-btn-active': svgTheme === 'dark'}"
                @click="svgTheme = 'dark'"
              >
                深色
              </button>
            </div>
            <select v-model="embedSource" class="control-select" aria-label="选择 SVG 数据源">
              <option value="/api/v1/daily.svg">今日精选</option>
              <option value="/api/v1/dictionary/serendipity.svg">固定词卡</option>
              <option value="/api/v1/quotes/random.svg">随机名言</option>
            </select>
          </div>
        </div>

        <div class="embed-grid">
          <div class="svg-stage" :class="{'svg-stage-dark': svgTheme === 'dark'}">
            <div v-if="svgError" class="embed-fallback" role="status">
              <span>预览暂不可用</span>
              <button type="button" class="btn-link" @click="reloadSvgPreview">重试</button>
            </div>
            <img
              v-else
              :key="svgPreviewSrc"
              :src="svgPreviewSrc"
              alt="Open Daily English SVG 实时词卡预览"
              class="svg-live-img"
              width="560"
              height="210"
              @error="svgError = true"
            >
          </div>

          <div class="embed-snippets">
            <div class="code-card">
              <div class="code-card-head">
                <span class="code-card-label">Markdown (README)</span>
                <button
                  type="button"
                  class="btn-code-copy"
                  :aria-label="copiedKey === 'md' ? '已复制 Markdown 代码' : '复制 Markdown 代码'"
                  @click="copyText('md', markdownEmbed)"
                >
                  <Transition name="icon-swap" mode="out-in">
                    <AppIcon v-if="copiedKey === 'md'" key="ok" name="check" :size="14" class="icon-success" />
                    <AppIcon v-else key="copy" name="copy" :size="14" />
                  </Transition>
                  <span>{{ copiedKey === 'md' ? '已复制' : '复制' }}</span>
                </button>
              </div>
              <pre class="code-viewer code-viewer-card"><code>{{ markdownEmbed }}</code></pre>
            </div>

            <div class="code-card">
              <div class="code-card-head">
                <span class="code-card-label">HTML / JS 挂件</span>
                <button
                  type="button"
                  class="btn-code-copy"
                  :aria-label="copiedKey === 'js' ? '已复制 JS 挂件代码' : '复制 JS 挂件代码'"
                  @click="copyText('js', jsWidgetEmbed)"
                >
                  <Transition name="icon-swap" mode="out-in">
                    <AppIcon v-if="copiedKey === 'js'" key="ok" name="check" :size="14" class="icon-success" />
                    <AppIcon v-else key="copy" name="copy" :size="14" />
                  </Transition>
                  <span>{{ copiedKey === 'js' ? '已复制' : '复制' }}</span>
                </button>
              </div>
              <pre class="code-viewer code-viewer-card"><code>{{ jsWidgetEmbed }}</code></pre>
            </div>
          </div>
        </div>
      </section>

      <!-- 5. 实时调试台 -->
      <section id="playground" class="doc-section" aria-label="实时调试台">
        <ApiPlayground
          :effective-theme="effectiveTheme"
          :initial-endpoint="selectedPlaygroundEndpoint"
        />
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import {computed, onUnmounted, ref, watch, type ComponentPublicInstance} from 'vue';
import type {EffectiveTheme} from '../composables/theme';
import ApiPlayground from './ApiPlayground.vue';
import AppIcon from './AppIcon.vue';

const props = withDefaults(
  defineProps<{
    effectiveTheme?: EffectiveTheme;
  }>(),
  {
    effectiveTheme: 'light',
  },
);

const TOC_ITEMS = [
  {id: 'quickstart', label: '快速上手'},
  {id: 'endpoints', label: '端点速查'},
  {id: 'formats', label: '输出格式'},
  {id: 'embed', label: '徽章与挂件'},
  {id: 'playground', label: '实时调试'},
] as const;

const QUICKSTART_TABS = [
  {id: 'curl', label: 'cURL'},
  {id: 'fetch', label: 'Fetch'},
  {id: 'python', label: 'Python'},
] as const;

type QuickLang = (typeof QUICKSTART_TABS)[number]['id'];

const ENDPOINTS = [
  {
    path: '/api/v1/daily',
    summary: '当日或历史双语一词与名言',
    params: ['date', 'examples', 'ipa_variant', 'theme'],
    formatsLabel: '8 种',
    playgroundEndpoint: '/api/v1/daily',
  },
  {
    path: '/api/v1/daily/history',
    summary: '近期每日刊期列表',
    params: ['days', 'before'],
    formatsLabel: '5 种',
    playgroundEndpoint: '/api/v1/daily/history',
  },
  {
    path: '/api/v1/words/random',
    summary: '按等级/词性/词表随机抽词',
    params: ['count', 'cefr', 'pos', 'tag', 'seed'],
    formatsLabel: '8 种',
    playgroundEndpoint: '/api/v1/words/random',
  },
  {
    path: '/api/v1/quotes/random',
    summary: '随机双语名言',
    params: ['count', 'category', 'seed'],
    formatsLabel: '8 种',
    playgroundEndpoint: '/api/v1/quotes/random',
  },
  {
    path: '/api/v1/dictionary/{word}',
    summary: '精准查词（支持词形回退）',
    params: ['examples', 'ipa_variant', 'theme'],
    formatsLabel: '6 种',
    playgroundEndpoint: '/api/v1/dictionary/serendipity',
  },
  {
    path: '/api/v1/meta',
    summary: '版本、词库规模与标签分布',
    params: ['format'],
    formatsLabel: '2 种',
    playgroundEndpoint: '/api/v1/meta',
  },
  {
    path: '/healthz',
    summary: '健康检查探针',
    params: ['—'],
    formatsLabel: 'json',
    playgroundEndpoint: '',
  },
] as const;

const FORMAT_SPECS = [
  {name: 'json', mime: 'application/json', note: '默认 {data, meta} 信封，不转义音标字符。'},
  {name: 'text', mime: 'text/plain', note: '终端纯文本，适合 curl 与 Shell 启动提示。'},
  {name: 'csv', mime: 'text/csv', note: 'RFC 4180 带表头，内置公式注入转义。'},
  {name: 'xml', mime: 'application/xml', note: '标准 <response> 结构输出。'},
  {name: 'yaml', mime: 'application/yaml', note: '与 JSON 一致的 YAML 序列化（别名 yml）。'},
  {name: 'markdown', mime: 'text/markdown', note: '适配 Obsidian、Notion 与静态文档（别名 md）。'},
  {name: 'svg', mime: 'image/svg+xml', note: '560×210 矢量词卡，支持 ?theme=light|dark。'},
  {name: 'js', mime: 'application/javascript', note: '零依赖脚本，纯文本安全注入页面容器。'},
] as const;

const apiOrigin = computed<string>(() =>
  typeof window !== 'undefined' && window.location.origin && window.location.origin !== 'null' ? window.location.origin : 'http://localhost:10620',
);

const activeSection = ref<string>('quickstart');
const quickLang = ref<QuickLang>('curl');
const copiedKey = ref<string>('');
const svgTheme = ref<EffectiveTheme>(props.effectiveTheme);
const embedSource = ref<string>('/api/v1/daily.svg');
const svgError = ref<boolean>(false);
const svgReloadNonce = ref<number>(0);
const selectedPlaygroundEndpoint = ref<string>('/api/v1/daily');

const quickTabButtons = new Map<QuickLang, HTMLButtonElement>();
let copyTimer: number | null = null;

const quickstartCode = computed<string>(() => {
  const base = apiOrigin.value;
  if (quickLang.value === 'fetch') {
    return `const res = await fetch('${base}/api/v1/daily');\nconst { data } = await res.json();\nconsole.log(data.word.word, data.word.senses[0]?.zh);`;
  }
  if (quickLang.value === 'python') {
    return `import json, urllib.request\n\nwith urllib.request.urlopen('${base}/api/v1/daily') as r:\n    data = json.load(r)['data']\nprint(data['word']['word'])`;
  }
  return `curl -sS '${base}/api/v1/daily'\ncurl -sS '${base}/api/v1/daily.md'`;
});

const svgPreviewSrc = computed<string>(() => {
  const nonce = svgReloadNonce.value > 0 ? `&_${svgReloadNonce.value}` : '';
  return `${embedSource.value}?theme=${svgTheme.value}${nonce}`;
});

const markdownEmbed = computed<string>(
  () => `![Open Daily English](${apiOrigin.value}${embedSource.value}?theme=${svgTheme.value})`,
);

const jsWidgetEmbed = computed<string>(
  () =>
    `<div id="daily-english"></div>\n<script src="${apiOrigin.value}/api/v1/daily.js?select=%23daily-english" defer><\/script>`,
);

watch(
  () => props.effectiveTheme,
  (next) => {
    svgTheme.value = next;
  },
);

watch([embedSource, svgTheme], () => {
  svgError.value = false;
});

function setQuickTabRef(
  id: QuickLang,
  el: Element | ComponentPublicInstance | null,
): void {
  if (el instanceof HTMLButtonElement) {
    quickTabButtons.set(id, el);
  } else {
    quickTabButtons.delete(id);
  }
}

function onQuickTabKeydown(event: KeyboardEvent, idx: number): void {
  const len = QUICKSTART_TABS.length;
  let nextIdx: number | null = null;
  if (event.key === 'ArrowRight') {
    nextIdx = (idx + 1) % len;
  } else if (event.key === 'ArrowLeft') {
    nextIdx = (idx - 1 + len) % len;
  } else if (event.key === 'Home') {
    nextIdx = 0;
  } else if (event.key === 'End') {
    nextIdx = len - 1;
  }
  if (nextIdx === null) {
    return;
  }
  event.preventDefault();
  const next = QUICKSTART_TABS[nextIdx];
  if (next) {
    quickLang.value = next.id;
    quickTabButtons.get(next.id)?.focus();
  }
}

async function copyText(key: string, text: string): Promise<void> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.clipboard ||
    typeof navigator.clipboard.writeText !== 'function'
  ) {
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    copiedKey.value = key;
    if (copyTimer !== null) {
      window.clearTimeout(copyTimer);
    }
    copyTimer = window.setTimeout(() => {
      copiedKey.value = '';
      copyTimer = null;
    }, 1600);
  } catch {
    // Ignore clipboard rejection.
  }
}

function scrollToSection(id: string): void {
  activeSection.value = id;
  const el = document.getElementById(id);
  if (el && typeof el.scrollIntoView === 'function') {
    el.scrollIntoView({behavior: 'smooth', block: 'start'});
  }
}

function tryInPlayground(ep: string): void {
  selectedPlaygroundEndpoint.value = ep;
  scrollToSection('playground');
}

function reloadSvgPreview(): void {
  svgError.value = false;
  svgReloadNonce.value += 1;
}

onUnmounted(() => {
  if (copyTimer !== null) {
    window.clearTimeout(copyTimer);
    copyTimer = null;
  }
});
</script>
