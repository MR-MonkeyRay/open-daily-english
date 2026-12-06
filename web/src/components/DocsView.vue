<template>
  <div class="docs-layout">
    <aside class="docs-toc" :aria-label="t('docs.tocAria')">
      <nav class="toc-nav">
        <a
          v-for="item in TOC_ITEMS"
          :key="item.id"
          :href="`#${item.id}`"
          class="toc-link"
          :class="{'toc-link-active': activeSection === item.id}"
          @click.prevent="scrollToSection(item.id)"
        >
          {{ t(item.labelKey) }}
        </a>
      </nav>
    </aside>

    <div class="docs-main">
      <!-- 1. Quickstart -->
      <section id="quickstart" class="doc-section" aria-labelledby="doc-quickstart-title">
        <div class="doc-section-head">
          <div>
            <h2 id="doc-quickstart-title" class="doc-section-title">{{ t('docs.quickstart.title') }}</h2>
            <p class="doc-lead">{{ t('docs.quickstart.lead') }}</p>
          </div>
          <div class="doc-pills">
            <span class="doc-pill">{{ t('docs.pill.noAuth') }}</span>
            <span class="doc-pill">{{ t('docs.pill.cors') }}</span>
            <span class="doc-pill">{{ t('docs.pill.formats') }}</span>
          </div>
        </div>

        <div class="baseurl-bar">
          <span class="baseurl-label">Base URL</span>
          <code class="baseurl-value">{{ apiOrigin }}</code>
          <button
            type="button"
            class="btn btn-ghost btn-sm copy-btn"
            :aria-label="copiedKey === 'base' ? t('docs.copiedBaseAria') : t('docs.copyBaseAria')"
            @click="copyText('base', apiOrigin)"
          >
            <Transition name="icon-swap" mode="out-in">
              <AppIcon v-if="copiedKey === 'base'" key="ok" name="check" :size="14" class="icon-success" />
              <AppIcon v-else key="copy" name="copy" :size="14" />
            </Transition>
            <span>{{ copiedKey === 'base' ? t('docs.copied') : t('docs.copy') }}</span>
          </button>
        </div>

        <div class="code-card">
          <div class="code-card-head">
            <div class="code-tabs" role="tablist" :aria-label="t('docs.codeTabsAria')">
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
              :aria-label="copiedKey === 'quick' ? t('docs.copiedCodeAria') : t('docs.copyCodeAria')"
              @click="copyText('quick', quickstartCode)"
            >
              <Transition name="icon-swap" mode="out-in">
                <AppIcon v-if="copiedKey === 'quick'" key="ok" name="check" :size="14" class="icon-success" />
                <AppIcon v-else key="copy" name="copy" :size="14" />
              </Transition>
              <span>{{ copiedKey === 'quick' ? t('docs.copied') : t('docs.copy') }}</span>
            </button>
          </div>
          <pre class="code-viewer code-viewer-card"><code>{{ quickstartCode }}</code></pre>
        </div>
      </section>

      <!-- 2. Endpoints -->
      <section id="endpoints" class="doc-section" aria-labelledby="doc-endpoints-title">
        <div class="doc-section-head">
          <div>
            <h2 id="doc-endpoints-title" class="doc-section-title">{{ t('docs.endpoints.title') }}</h2>
            <p class="doc-lead">{{ t('docs.endpoints.lead') }}</p>
          </div>
        </div>

        <div class="table-wrap">
          <table class="doc-table">
            <thead>
              <tr>
                <th>{{ t('docs.table.endpoint') }}</th>
                <th>{{ t('docs.table.desc') }}</th>
                <th>{{ t('docs.table.params') }}</th>
                <th>{{ t('docs.table.formats') }}</th>
                <th class="col-action">{{ t('docs.table.action') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="ep in ENDPOINTS" :key="ep.path">
                <td class="col-endpoint">
                  <span class="method-badge">GET</span>
                  <code class="mono-path">{{ ep.path }}</code>
                </td>
                <td>{{ t(ep.summaryKey) }}</td>
                <td class="col-params">
                  <code v-for="p in ep.params" :key="p" class="param-chip">{{ p }}</code>
                </td>
                <td class="col-formats">
                  {{ ep.formatsCount ? t('docs.formatsCount', {n: ep.formatsCount}) : 'json' }}
                </td>
                <td class="col-action">
                  <button
                    v-if="ep.playgroundEndpoint"
                    type="button"
                    class="btn-link"
                    :aria-label="t('docs.table.tryAria', {path: ep.path})"
                    @click="tryInPlayground(ep.playgroundEndpoint)"
                  >
                    {{ t('docs.table.try') }}
                  </button>
                  <span v-else class="muted-dash">—</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- 3. Output Formats -->
      <section id="formats" class="doc-section" aria-labelledby="doc-formats-title">
        <div class="doc-section-head">
          <div>
            <h2 id="doc-formats-title" class="doc-section-title">{{ t('docs.formats.title') }}</h2>
            <p class="doc-lead">{{ t('docs.formats.lead') }}</p>
          </div>
        </div>

        <ol class="negotiation-chain" :aria-label="t('docs.formats.chainAria')">
          <li><span class="step-idx">1</span><code>.ext</code> <span class="step-eg">/daily.svg</span></li>
          <li class="chain-sep" aria-hidden="true">→</li>
          <li><span class="step-idx">2</span><code>?format=</code> <span class="step-eg">md / yml / txt</span></li>
          <li class="chain-sep" aria-hidden="true">→</li>
          <li><span class="step-idx">3</span><code>Accept</code> <span class="step-eg">RFC 9110</span></li>
          <li class="chain-sep" aria-hidden="true">→</li>
          <li><span class="step-idx">4</span><code>json</code> <span class="step-eg">{{ t('docs.formats.defaultEnvelope') }}</span></li>
        </ol>

        <div class="format-grid">
          <article v-for="item in FORMAT_SPECS" :key="item.name" class="format-card">
            <div class="format-card-top">
              <code class="format-name">{{ item.name }}</code>
              <span class="format-mime">{{ item.mime }}</span>
            </div>
            <p class="format-desc">{{ t(item.noteKey) }}</p>
          </article>
        </div>
      </section>

      <!-- 4. Badges & Widgets -->
      <section id="embed" class="doc-section" aria-labelledby="doc-embed-title">
        <div class="doc-section-head">
          <div>
            <h2 id="doc-embed-title" class="doc-section-title">{{ t('docs.embed.title') }}</h2>
            <p class="doc-lead">{{ t('docs.embed.lead') }}</p>
          </div>
          <div class="embed-controls">
            <div class="segmented-control" role="group" :aria-label="t('docs.embed.themeAria')">
              <button
                type="button"
                class="seg-btn"
                :class="{'seg-btn-active': svgTheme === 'light'}"
                @click="svgTheme = 'light'"
              >
                {{ t('docs.embed.light') }}
              </button>
              <button
                type="button"
                class="seg-btn"
                :class="{'seg-btn-active': svgTheme === 'dark'}"
                @click="svgTheme = 'dark'"
              >
                {{ t('docs.embed.dark') }}
              </button>
            </div>
            <select v-model="embedSource" class="control-select" :aria-label="t('docs.embed.sourceAria')">
              <option value="/api/v1/daily.svg">{{ t('docs.embed.srcDaily') }}</option>
              <option value="/api/v1/dictionary/serendipity.svg">{{ t('docs.embed.srcWord') }}</option>
              <option value="/api/v1/quotes/random.svg">{{ t('docs.embed.srcQuote') }}</option>
            </select>
          </div>
        </div>

        <div class="embed-grid">
          <div class="svg-stage" :class="{'svg-stage-dark': svgTheme === 'dark'}">
            <div v-if="svgError" class="embed-fallback" role="status">
              <span>{{ t('docs.embed.unavailable') }}</span>
              <button type="button" class="btn-link" @click="reloadSvgPreview">
                {{ t('today.retry') }}
              </button>
            </div>
            <img
              v-else
              :key="svgPreviewSrc"
              :src="svgPreviewSrc"
              :alt="t('docs.embed.imgAlt')"
              class="svg-live-img"
              width="560"
              height="210"
              @error="svgError = true"
            >
          </div>

          <div class="embed-snippets">
            <div class="code-card">
              <div class="code-card-head">
                <span class="code-card-label">{{ t('docs.embed.mdLabel') }}</span>
                <button
                  type="button"
                  class="btn-code-copy"
                  :aria-label="copiedKey === 'md' ? t('docs.embed.copiedMdAria') : t('docs.embed.copyMdAria')"
                  @click="copyText('md', markdownEmbed)"
                >
                  <Transition name="icon-swap" mode="out-in">
                    <AppIcon v-if="copiedKey === 'md'" key="ok" name="check" :size="14" class="icon-success" />
                    <AppIcon v-else key="copy" name="copy" :size="14" />
                  </Transition>
                  <span>{{ copiedKey === 'md' ? t('docs.copied') : t('docs.copy') }}</span>
                </button>
              </div>
              <pre class="code-viewer code-viewer-card"><code>{{ markdownEmbed }}</code></pre>
            </div>

            <div class="code-card">
              <div class="code-card-head">
                <span class="code-card-label">{{ t('docs.embed.jsLabel') }}</span>
                <button
                  type="button"
                  class="btn-code-copy"
                  :aria-label="copiedKey === 'js' ? t('docs.embed.copiedJsAria') : t('docs.embed.copyJsAria')"
                  @click="copyText('js', jsWidgetEmbed)"
                >
                  <Transition name="icon-swap" mode="out-in">
                    <AppIcon v-if="copiedKey === 'js'" key="ok" name="check" :size="14" class="icon-success" />
                    <AppIcon v-else key="copy" name="copy" :size="14" />
                  </Transition>
                  <span>{{ copiedKey === 'js' ? t('docs.copied') : t('docs.copy') }}</span>
                </button>
              </div>
              <pre class="code-viewer code-viewer-card"><code>{{ jsWidgetEmbed }}</code></pre>
            </div>
          </div>
        </div>
      </section>

      <!-- 5. Live Playground -->
      <section id="playground" class="doc-section" :aria-label="t('pg.title')">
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
import {useI18n, type MessageKey} from '../composables/i18n';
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

const {t} = useI18n();

const TOC_ITEMS: ReadonlyArray<{id: string; labelKey: MessageKey}> = [
  {id: 'quickstart', labelKey: 'docs.toc.quickstart'},
  {id: 'endpoints', labelKey: 'docs.toc.endpoints'},
  {id: 'formats', labelKey: 'docs.toc.formats'},
  {id: 'embed', labelKey: 'docs.toc.embed'},
  {id: 'playground', labelKey: 'docs.toc.playground'},
];

const QUICKSTART_TABS = [
  {id: 'curl', label: 'cURL'},
  {id: 'fetch', label: 'Fetch'},
  {id: 'python', label: 'Python'},
] as const;

type QuickLang = (typeof QUICKSTART_TABS)[number]['id'];

const ENDPOINTS: ReadonlyArray<{
  path: string;
  summaryKey: MessageKey;
  params: readonly string[];
  formatsCount: number;
  playgroundEndpoint: string;
}> = [
  {
    path: '/api/v1/daily',
    summaryKey: 'docs.ep.daily',
    params: ['date', 'examples', 'ipa_variant', 'theme'],
    formatsCount: 8,
    playgroundEndpoint: '/api/v1/daily',
  },
  {
    path: '/api/v1/daily/history',
    summaryKey: 'docs.ep.history',
    params: ['days', 'before'],
    formatsCount: 5,
    playgroundEndpoint: '/api/v1/daily/history',
  },
  {
    path: '/api/v1/words/random',
    summaryKey: 'docs.ep.randomWords',
    params: ['count', 'cefr', 'pos', 'tag', 'seed'],
    formatsCount: 8,
    playgroundEndpoint: '/api/v1/words/random',
  },
  {
    path: '/api/v1/quotes/random',
    summaryKey: 'docs.ep.randomQuotes',
    params: ['count', 'category', 'seed'],
    formatsCount: 8,
    playgroundEndpoint: '/api/v1/quotes/random',
  },
  {
    path: '/api/v1/dictionary/{word}',
    summaryKey: 'docs.ep.dictionary',
    params: ['examples', 'ipa_variant', 'theme'],
    formatsCount: 6,
    playgroundEndpoint: '/api/v1/dictionary/serendipity',
  },
  {
    path: '/api/v1/meta',
    summaryKey: 'docs.ep.meta',
    params: ['format'],
    formatsCount: 2,
    playgroundEndpoint: '/api/v1/meta',
  },
  {
    path: '/healthz',
    summaryKey: 'docs.ep.healthz',
    params: ['—'],
    formatsCount: 0,
    playgroundEndpoint: '',
  },
];

const FORMAT_SPECS: ReadonlyArray<{
  name: string;
  mime: string;
  noteKey: MessageKey;
}> = [
  {name: 'json', mime: 'application/json', noteKey: 'docs.fmt.json'},
  {name: 'text', mime: 'text/plain', noteKey: 'docs.fmt.text'},
  {name: 'csv', mime: 'text/csv', noteKey: 'docs.fmt.csv'},
  {name: 'xml', mime: 'application/xml', noteKey: 'docs.fmt.xml'},
  {name: 'yaml', mime: 'application/yaml', noteKey: 'docs.fmt.yaml'},
  {name: 'markdown', mime: 'text/markdown', noteKey: 'docs.fmt.markdown'},
  {name: 'svg', mime: 'image/svg+xml', noteKey: 'docs.fmt.svg'},
  {name: 'js', mime: 'application/javascript', noteKey: 'docs.fmt.js'},
];

const apiOrigin = computed<string>(() =>
  typeof window !== 'undefined' && window.location.origin && window.location.origin !== 'null'
    ? window.location.origin
    : 'http://localhost:10620',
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
