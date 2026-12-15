<template>
  <div class="docs-layout">
    <aside class="docs-toc" :aria-label="t('docs.tocAria')">
      <p class="toc-heading">{{ t('docs.tocAria') }}</p>
      <nav class="toc-nav">
        <a
          v-for="(item, idx) in TOC_ITEMS"
          :key="item.id"
          :href="`#${item.id}`"
          class="toc-link"
          :class="{'toc-link-active': activeSection === item.id}"
          :aria-current="activeSection === item.id ? 'location' : undefined"
          @click.prevent="scrollToSection(item.id)"
        >
          <span class="toc-index tabular-nums" aria-hidden="true">{{ String(idx + 1).padStart(2, '0') }}</span>
          <span>{{ t(item.labelKey) }}</span>
        </a>
      </nav>
      <div class="toc-footer">
        <a
          class="toc-spec-link"
          href="/openapi.yaml"
          target="_blank"
          rel="noopener noreferrer"
          :title="t('docs.openapiLink')"
        >
          <AppIcon name="file-code" :size="13" />
          <span>OpenAPI 3.1</span>
          <ExternalLink class="app-icon" :size="11" :stroke-width="1.85" aria-hidden="true" />
        </a>
      </div>
    </aside>

    <div class="docs-main">
      <!-- 1. Overview & Quickstart -->
      <section id="overview" class="doc-section" aria-labelledby="doc-overview-title">
        <div class="docs-hero-card">
          <div class="doc-section-head">
            <div>
              <h2 id="doc-overview-title" class="doc-section-title doc-hero-title">{{ t('docs.overview.title') }}</h2>
              <p class="doc-lead">{{ t('docs.overview.lead') }}</p>
            </div>
            <div class="doc-pills">
              <span class="doc-pill">
                <ShieldCheck class="app-icon" :size="12" :stroke-width="1.85" aria-hidden="true" />
                <span>{{ t('docs.pill.noAuth') }}</span>
              </span>
              <span class="doc-pill">
                <AppIcon name="compass" :size="12" />
                <span>{{ t('docs.pill.cors') }}</span>
              </span>
              <a
                class="doc-pill doc-pill-link"
                href="/openapi.yaml"
                target="_blank"
                rel="noopener noreferrer"
                :title="t('docs.openapiLink')"
              >
                <span>{{ t('docs.pill.openapi') }}</span>
                <ExternalLink class="app-icon" :size="12" :stroke-width="1.85" aria-hidden="true" />
              </a>
            </div>
          </div>

          <div class="baseurl-bar">
            <span class="baseurl-label">
              <span class="baseurl-dot" aria-hidden="true" />
              <span>Base URL</span>
            </span>
            <code class="baseurl-value">{{ apiOrigin }}</code>
            <button
              type="button"
              class="btn btn-ghost btn-sm copy-btn"
              :aria-label="copyAriaLabel('base', 'base')"
              @click="copyText('base', apiOrigin)"
            >
              <Transition name="icon-swap" mode="out-in">
                <Check v-if="copiedKey === 'base'" key="ok" class="app-icon icon-success" :size="14" :stroke-width="1.85" aria-hidden="true" />
                <AppIcon v-else-if="copyFailedKey === 'base'" key="err" name="alert" :size="14" class="icon-danger" />
                <Copy v-else key="copy" class="app-icon" :size="14" :stroke-width="1.85" aria-hidden="true" />
              </Transition>
              <span>{{ copyLabel('base') }}</span>
            </button>
          </div>
        </div>

        <div class="code-card">
          <div class="code-card-head">
            <div class="code-tabs" role="tablist" :aria-label="t('docs.codeTabsAria')">
              <button
                v-for="(tab, idx) in QUICKSTART_TABS"
                :id="`quickstart-tab-${tab.id}`"
                :key="tab.id"
                :ref="(el) => setQuickTabRef(tab.id, el)"
                type="button"
                role="tab"
                class="code-tab"
                :class="{'code-tab-active': quickLang === tab.id}"
                aria-controls="quickstart-code-panel"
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
              :aria-label="copyAriaLabel('quick', 'code')"
              @click="copyText('quick', quickstartCode)"
            >
              <Transition name="icon-swap" mode="out-in">
                <Check v-if="copiedKey === 'quick'" key="ok" class="app-icon icon-success" :size="14" :stroke-width="1.85" aria-hidden="true" />
                <AppIcon v-else-if="copyFailedKey === 'quick'" key="err" name="alert" :size="14" class="icon-danger" />
                <Copy v-else key="copy" class="app-icon" :size="14" :stroke-width="1.85" aria-hidden="true" />
              </Transition>
              <span>{{ copyLabel('quick') }}</span>
            </button>
          </div>
          <Transition name="code-swap" mode="out-in">
            <CodeBlock
              id="quickstart-code-panel"
              :key="quickLang"
              role="tabpanel"
              tabindex="0"
              :aria-labelledby="`quickstart-tab-${quickLang}`"
              :code="quickstartCode"
              :language="quickHighlightLang"
              viewer-class="code-viewer-card"
            />
          </Transition>
        </div>
      </section>

      <!-- 2. Endpoints, Parameters & Examples (Collapsed by default under each API) -->
      <section id="endpoints" class="doc-section" aria-labelledby="doc-endpoints-title">
        <div class="doc-section-head">
          <div>
            <h2 id="doc-endpoints-title" class="doc-section-title">{{ t('docs.endpoints.title') }}</h2>
            <p class="doc-lead">{{ t('docs.endpoints.lead') }}</p>
          </div>
          <button
            type="button"
            class="btn btn-ghost btn-sm"
            @click="toggleAllEndpoints"
          >
            {{ allEndpointsOpen ? t('docs.ref.collapseAll') : t('docs.ref.expandAll') }}
          </button>
        </div>

        <div class="doc-callout doc-callout-neutral">
          <ShieldCheck class="app-icon callout-icon" :size="15" :stroke-width="1.85" aria-hidden="true" />
          <span>{{ t('docs.ref.whitelistNote') }}</span>
        </div>

        <div class="endpoint-cards">
          <article
            v-for="ep in ENDPOINT_SPECS"
            :id="ep.id"
            :key="ep.id"
            class="endpoint-card"
            :class="{'is-open': isEndpointOpen(ep.id)}"
          >
            <button
              type="button"
              class="endpoint-card-trigger"
              :aria-expanded="isEndpointOpen(ep.id)"
              :aria-controls="`${ep.id}-panel`"
              @click="toggleEndpoint(ep.id)"
            >
              <div class="endpoint-head-main">
                <div class="endpoint-route-line">
                  <span class="method-badge">GET</span>
                  <code class="endpoint-path">
                    <span class="path-prefix">/api/v1</span><template v-for="(seg, sIdx) in splitEndpointPath(ep.path)" :key="sIdx"><span v-if="seg.param" class="path-param">{{ seg.text }}</span><template v-else>{{ seg.text }}</template></template>
                  </code>
                </div>
                <p class="endpoint-summary">{{ t(ep.summaryKey) }}</p>
              </div>
              <div class="endpoint-head-meta">
                <span class="endpoint-param-badge tabular-nums">
                  {{ formatParamCount(ep) }}
                </span>
                <span class="endpoint-toggle-hint">
                  {{ isEndpointOpen(ep.id) ? t('docs.ref.hideDetails') : t('docs.ref.showDetails') }}
                </span>
                <AppIcon
                  name="chevron-down"
                  :size="15"
                  class="endpoint-chevron"
                  :class="{'is-open': isEndpointOpen(ep.id)}"
                />
              </div>
            </button>

            <Transition name="view-fade">
              <div
                v-if="isEndpointOpen(ep.id)"
                :id="`${ep.id}-panel`"
                class="endpoint-card-body"
              >
                <p v-if="ep.noteKey" class="endpoint-note">
                  {{ t(ep.noteKey) }}
                </p>

                <!-- Primary parameters -->
                <div v-if="ep.params.length > 0" class="table-wrap table-wrap-nested">
                  <table class="doc-table param-table">
                    <thead>
                      <tr>
                        <th>{{ t('docs.ref.colParam') }}</th>
                        <th>{{ t('docs.ref.colType') }}</th>
                        <th>{{ t('docs.ref.colDefault') }}</th>
                        <th>{{ t('docs.ref.colDesc') }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="p in ep.params" :key="p.name">
                        <td class="col-param-name">
                          <div class="param-name-cell">
                            <code class="param-code">{{ p.name }}</code>
                            <span v-if="p.location" class="param-loc-tag">{{ p.location }}</span>
                            <span v-if="p.required" class="param-req-tag">{{ t('docs.ref.required') }}</span>
                          </div>
                        </td>
                        <td class="col-param-type">
                          <code class="type-code">{{ p.type }}</code>
                        </td>
                        <td class="col-param-default">
                          <code v-if="p.defaultVal !== '—'" class="default-code">{{ p.defaultVal }}</code>
                          <span v-else class="muted-dash">—</span>
                        </td>
                        <td class="col-param-desc">{{ t(p.descKey) }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <!-- Collapsible common parameters -->
                <details v-if="ep.commonParams.length > 0" class="common-params-details">
                  <summary class="common-params-summary">
                    <span>{{ t('docs.ref.commonParamsToggle', {n: ep.commonParams.length}) }}</span>
                    <AppIcon name="chevron-down" :size="14" class="disclosure-chevron" />
                  </summary>
                  <div class="table-wrap table-wrap-nested">
                    <table class="doc-table param-table">
                      <thead>
                        <tr>
                          <th>{{ t('docs.ref.colParam') }}</th>
                          <th>{{ t('docs.ref.colType') }}</th>
                          <th>{{ t('docs.ref.colDefault') }}</th>
                          <th>{{ t('docs.ref.colDesc') }}</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr v-for="p in ep.commonParams" :key="p.name">
                          <td class="col-param-name">
                            <div class="param-name-cell">
                              <code class="param-code">{{ p.name }}</code>
                              <span v-if="p.location" class="param-loc-tag">{{ p.location }}</span>
                            </div>
                          </td>
                          <td class="col-param-type">
                            <code class="type-code">{{ p.type }}</code>
                          </td>
                          <td class="col-param-default">
                            <code v-if="p.defaultVal !== '—'" class="default-code">{{ p.defaultVal }}</code>
                            <span v-else class="muted-dash">—</span>
                          </td>
                          <td class="col-param-desc">{{ t(p.descKey) }}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </details>

                <!-- Separated Request & Response Switcher + Code Block -->
                <div class="sample-section">
                  <div class="sample-switch-bar" role="tablist" :aria-label="t('docs.ref.sampleTabsAria')">
                    <button
                      :id="`${ep.id}-tab-request`"
                      :ref="(el) => setSampleTabRef(ep.id, 'request', el)"
                      type="button"
                      role="tab"
                      class="sample-switch-btn sample-switch-btn-request"
                      :class="{'is-active': getSampleTab(ep.id) === 'request'}"
                      :aria-selected="getSampleTab(ep.id) === 'request'"
                      :aria-controls="`${ep.id}-sample-panel`"
                      :tabindex="getSampleTab(ep.id) === 'request' ? 0 : -1"
                      @click="selectSampleTab(ep.id, 'request')"
                      @keydown="onSampleTabKeydown($event, ep.id, 0)"
                    >
                      <Send class="app-icon" :size="14" :stroke-width="1.85" aria-hidden="true" />
                      <span>{{ t('docs.ref.tabRequest') }}</span>
                    </button>
                    <button
                      :id="`${ep.id}-tab-response`"
                      :ref="(el) => setSampleTabRef(ep.id, 'response', el)"
                      type="button"
                      role="tab"
                      class="sample-switch-btn sample-switch-btn-response"
                      :class="{'is-active': getSampleTab(ep.id) === 'response'}"
                      :aria-selected="getSampleTab(ep.id) === 'response'"
                      :aria-controls="`${ep.id}-sample-panel`"
                      :tabindex="getSampleTab(ep.id) === 'response' ? 0 : -1"
                      @click="selectSampleTab(ep.id, 'response')"
                      @keydown="onSampleTabKeydown($event, ep.id, 1)"
                    >
                      <Braces class="app-icon" :size="14" :stroke-width="1.85" aria-hidden="true" />
                      <span>{{ t('docs.ref.tabResponse') }}</span>
                    </button>
                  </div>

                  <div
                    :id="`${ep.id}-sample-panel`"
                    role="tabpanel"
                    :aria-labelledby="`${ep.id}-tab-${getSampleTab(ep.id)}`"
                    class="code-card sample-code-card"
                    :class="getSampleTab(ep.id) === 'response' ? 'sample-code-response' : 'sample-code-request'"
                  >
                    <div class="code-card-head">
                      <div
                        v-if="getSampleTab(ep.id) === 'request' && ep.requestExamples"
                        class="code-tabs"
                        role="group"
                        :aria-label="t('docs.codeTabsAria')"
                      >
                        <button
                          v-for="tab in QUICKSTART_TABS"
                          :key="tab.id"
                          type="button"
                          class="code-tab"
                          :class="{'code-tab-active': getEndpointRequestLang(ep.id) === tab.id}"
                          :data-sample-lang="tab.id"
                          :aria-pressed="getEndpointRequestLang(ep.id) === tab.id"
                          @click="selectEndpointRequestLang(ep.id, tab.id)"
                        >
                          {{ tab.label }}
                        </button>
                      </div>
                      <div
                        v-else-if="getSampleTab(ep.id) === 'response' && ep.responseVariants"
                        class="code-tabs"
                        role="group"
                        :aria-label="t('docs.ref.tabResponse')"
                      >
                        <button
                          v-for="variant in ep.responseVariants"
                          :key="variant.id"
                          type="button"
                          class="code-tab"
                          :class="{'code-tab-active': getEndpointResponseVariant(ep) === variant.id}"
                          :data-response-variant="variant.id"
                          :aria-pressed="getEndpointResponseVariant(ep) === variant.id"
                          @click="selectEndpointResponseVariant(ep.id, variant.id)"
                        >
                          {{ t(variant.labelKey) }}
                        </button>
                      </div>
                      <span v-else class="code-card-label">
                        <span
                          class="code-status-dot"
                          :class="getSampleTab(ep.id) === 'response' ? 'dot-emerald' : 'dot-blue'"
                          aria-hidden="true"
                        />
                        <span>{{ getSampleTab(ep.id) === 'request' ? 'cURL · Request' : 'HTTP 200 · JSON Response' }}</span>
                      </span>
                      <button
                        type="button"
                        class="btn-code-copy"
                        :aria-label="copyAriaLabel(`ep-${ep.id}`, 'code')"
                        @click="copyText(`ep-${ep.id}`, getActiveSampleCode(ep))"
                      >
                        <Transition name="icon-swap" mode="out-in">
                          <Check v-if="copiedKey === `ep-${ep.id}`" key="ok" class="app-icon icon-success" :size="13" :stroke-width="1.85" aria-hidden="true" />
                          <AppIcon v-else-if="copyFailedKey === `ep-${ep.id}`" key="err" name="alert" :size="13" class="icon-danger" />
                          <Copy v-else key="copy" class="app-icon" :size="13" :stroke-width="1.85" aria-hidden="true" />
                        </Transition>
                        <span>{{ copyLabel(`ep-${ep.id}`) }}</span>
                      </button>
                    </div>

                    <Transition name="code-swap" mode="out-in">
                      <CodeBlock
                        :key="getActiveSampleKey(ep)"
                        :code="getActiveSampleCode(ep)"
                        :language="getActiveSampleLanguage(ep)"
                        viewer-class="code-viewer-sample"
                      />
                    </Transition>
                  </div>
                </div>
              </div>
            </Transition>
          </article>
        </div>
      </section>

      <!-- 3. Rate Limiting (Consumer-focused) -->
      <section id="limits" class="doc-section" aria-labelledby="doc-limits-title">
        <div class="doc-section-head">
          <div>
            <h2 id="doc-limits-title" class="doc-section-title">{{ t('docs.limits.title') }}</h2>
            <p class="doc-lead">{{ t('docs.limits.lead') }}</p>
          </div>
        </div>

        <article class="limit-card">
          <dl class="limit-metrics limit-metrics-four">
            <div class="limit-metric">
              <dt><AppIcon name="clock" :size="13" /><span>{{ t('docs.limits.rateLabel') }}</span></dt>
              <dd class="tabular-nums">25/s · 50</dd>
            </div>
            <div class="limit-metric">
              <dt><AppIcon name="search" :size="13" /><span>{{ t('docs.limits.searchRateLabel') }}</span></dt>
              <dd class="tabular-nums">5/s · 10</dd>
            </div>
            <div class="limit-metric">
              <dt><AppIcon name="alert" :size="13" /><span>{{ t('docs.limits.statusLabel') }}</span></dt>
              <dd class="tabular-nums metric-danger">HTTP 429</dd>
            </div>
            <div class="limit-metric">
              <dt><AppIcon name="refresh" :size="13" /><span>{{ t('docs.limits.headerLabel') }}</span></dt>
              <dd class="tabular-nums metric-accent">Retry-After</dd>
            </div>
          </dl>
          <p class="limit-card-desc">{{ t('docs.limits.desc') }}</p>
        </article>

        <details class="limit-sample-details">
          <summary class="common-params-summary">
            <span>{{ t('docs.limits.sampleToggle') }}</span>
            <AppIcon name="chevron-down" :size="14" class="disclosure-chevron" />
          </summary>
          <div class="code-card code-card-spaced">
            <div class="code-card-head">
              <span class="code-card-label">HTTP/1.1 429 Too Many Requests</span>
              <button
                type="button"
                class="btn-code-copy"
                :aria-label="copyAriaLabel('429', 'code')"
                @click="copyText('429', RATE_LIMIT_429_SAMPLE)"
              >
                <Transition name="icon-swap" mode="out-in">
                  <Check v-if="copiedKey === '429'" key="ok" class="app-icon icon-success" :size="14" :stroke-width="1.85" aria-hidden="true" />
                  <AppIcon v-else-if="copyFailedKey === '429'" key="err" name="alert" :size="14" class="icon-danger" />
                  <Copy v-else key="copy" class="app-icon" :size="14" :stroke-width="1.85" aria-hidden="true" />
                </Transition>
                <span>{{ copyLabel('429') }}</span>
              </button>
            </div>
            <CodeBlock :code="RATE_LIMIT_429_SAMPLE" language="http" viewer-class="code-viewer-card" />
          </div>
        </details>
      </section>

      <!-- 4. Errors & Status Codes -->
      <section id="errors" class="doc-section" aria-labelledby="doc-errors-title">
        <div class="doc-section-head">
          <div>
            <h2 id="doc-errors-title" class="doc-section-title">{{ t('docs.errors.title') }}</h2>
            <p class="doc-lead">{{ t('docs.errors.lead') }}</p>
          </div>
        </div>

        <div class="code-card">
          <div class="code-card-head">
            <span class="code-card-label">{{ t('docs.errors.sampleLabel') }}</span>
            <button
              type="button"
              class="btn-code-copy"
              :aria-label="copyAriaLabel('err400', 'code')"
              @click="copyText('err400', PROBLEM_DETAILS_SAMPLE)"
            >
              <Transition name="icon-swap" mode="out-in">
                <Check v-if="copiedKey === 'err400'" key="ok" class="app-icon icon-success" :size="14" :stroke-width="1.85" aria-hidden="true" />
                <AppIcon v-else-if="copyFailedKey === 'err400'" key="err" name="alert" :size="14" class="icon-danger" />
                <Copy v-else key="copy" class="app-icon" :size="14" :stroke-width="1.85" aria-hidden="true" />
              </Transition>
              <span>{{ copyLabel('err400') }}</span>
            </button>
          </div>
          <CodeBlock :code="PROBLEM_DETAILS_SAMPLE" language="json" viewer-class="code-viewer-card" />
        </div>

        <div class="table-wrap">
          <table class="doc-table">
            <thead>
              <tr>
                <th>{{ t('docs.errors.colCode') }}</th>
                <th>{{ t('docs.errors.colTitle') }}</th>
                <th>{{ t('docs.errors.colTrigger') }}</th>
                <th>{{ t('docs.errors.colAction') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="err in ERROR_ROWS" :key="err.code">
                <td>
                  <span class="http-code-badge tabular-nums" :class="`http-code-${err.tone}`">
                    {{ err.code }}
                  </span>
                </td>
                <td><code class="type-code">{{ err.title }}</code></td>
                <td>{{ t(err.triggerKey) }}</td>
                <td>{{ t(err.actionKey) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import {
  Braces,
  Check,
  Copy,
  ExternalLink,
  Send,
  ShieldCheck,
} from '@lucide/vue';
import {computed, onMounted, onUnmounted, reactive, ref, type ComponentPublicInstance} from 'vue';
import {useI18n, type MessageKey} from '../composables/i18n';
import {scrollToElementById} from '../composables/motion';
import AppIcon from './AppIcon.vue';
import CodeBlock, {type CodeLanguage} from './CodeBlock.vue';

const {t} = useI18n();

interface ParamSpec {
  name: string;
  type: string;
  defaultVal: string;
  descKey: MessageKey;
  required?: boolean;
  location?: 'path' | 'header';
}

interface EndpointResponseVariant {
  id: string;
  labelKey: MessageKey;
  json: string;
}

interface EndpointSpec {
  id: string;
  path: string;
  summaryKey: MessageKey;
  noteKey?: MessageKey;
  params: readonly ParamSpec[];
  commonParams: readonly ParamSpec[];
  requestTemplate: (base: string) => string;
  requestExamples?: Readonly<Record<QuickLang, (base: string) => string>>;
  responseJson: string;
  responseVariants?: readonly EndpointResponseVariant[];
}

const TOC_ITEMS: ReadonlyArray<{id: string; labelKey: MessageKey}> = [
  {id: 'overview', labelKey: 'docs.toc.overview'},
  {id: 'endpoints', labelKey: 'docs.toc.endpoints'},
  {id: 'limits', labelKey: 'docs.toc.limits'},
  {id: 'errors', labelKey: 'docs.toc.errors'},
];

const QUICKSTART_TABS = [
  {id: 'curl', label: 'cURL'},
  {id: 'fetch', label: 'Fetch'},
  {id: 'python', label: 'Python'},
] as const;

type QuickLang = (typeof QUICKSTART_TABS)[number]['id'];

const SAMPLE_TABS = ['request', 'response'] as const;
type SampleTab = (typeof SAMPLE_TABS)[number];

const SHARED_FORMAT_PARAM: ParamSpec = {
  name: 'format',
  type: 'string',
  defaultVal: 'json',
  descKey: 'docs.p.format',
};

const SHARED_INCLUDE_PARAM: ParamSpec = {
  name: 'include',
  type: 'csv fields',
  defaultVal: 'all',
  descKey: 'docs.p.include',
};

const SHARED_EXAMPLES_PARAM: ParamSpec = {
  name: 'examples',
  type: 'bool | 0 | 1',
  defaultVal: 'true',
  descKey: 'docs.p.examples',
};

const SHARED_IPA_PARAM: ParamSpec = {
  name: 'ipa_variant',
  type: 'both | us | uk',
  defaultVal: 'both',
  descKey: 'docs.p.ipaVariant',
};

const SHARED_THEME_PARAM: ParamSpec = {
  name: 'theme',
  type: 'light | dark',
  defaultVal: 'light',
  descKey: 'docs.p.theme',
};

const SHARED_SELECT_PARAM: ParamSpec = {
  name: 'select',
  type: 'CSS selector',
  defaultVal: '.open-daily-english',
  descKey: 'docs.p.select',
};

const ENDPOINT_SPECS: readonly EndpointSpec[] = [
  {
    id: 'ep-daily',
    path: '/api/v1/daily',
    summaryKey: 'docs.ep.daily',
    params: [
      {name: 'date', type: 'YYYY-MM-DD', defaultVal: 'today', descKey: 'docs.p.date'},
    ],
    commonParams: [
      SHARED_FORMAT_PARAM,
      SHARED_INCLUDE_PARAM,
      SHARED_EXAMPLES_PARAM,
      SHARED_IPA_PARAM,
      SHARED_THEME_PARAM,
      SHARED_SELECT_PARAM,
    ],
    requestTemplate: (base) =>
      `# Today's word (JSON)\ncurl -sS "${base}/api/v1/daily"\n\n# Historical date in Markdown\ncurl -sS "${base}/api/v1/daily.md?date=2026-12-01"`,
    responseJson: `{
  "data": {
    "date": "2026-12-06",
    "server_tz": "Asia/Shanghai",
    "word": {
      "id": 1,
      "word": "serendipity",
      "ipa": { "uk": "/ˌser.ənˈdɪp.ə.ti/", "us": "/ˌser.ənˈdɪp.ə.t̬i/" },
      "cefr": "C1",
      "cefr_source": "curated",
      "collins": 2,
      "tags": ["ielts", "toefl", "gre"],
      "exchange": { "s": "serendipities" },
      "senses": [{ "pos": "n", "zh": "意外发现珍奇事物的本领；机缘巧合", "en": "the occurrence and development of events by chance in a happy or beneficial way", "source": "kaikki+oewn" }],
      "examples": [{ "en": "Finding that rare bilingual edition in a tiny bookstore was pure serendipity.", "zh": "在一家小书店里淘到那本罕见的双语版纯属机缘巧合。", "source": "curated_cc0", "attribution": "Open Daily English Curated Bilingual Corpus · CC0 1.0", "license": "CC0-1.0" }]
    },
    "quote": {
      "id": 1,
      "en": "Fortune favors the prepared mind.",
      "zh": "机遇偏爱有准备的头脑。",
      "author": "Louis Pasteur",
      "category": "quote",
      "source": "wikiquote",
      "attribution": "Variant of Louis Pasteur, lecture at the University of Lille (1854) / Wikiquote · CC BY-SA 4.0",
      "license": "CC-BY-SA-4.0"
    }
  },
  "meta": {
    "dataset_version": 1,
    "server_date": "2026-12-06",
    "server_timezone": "Asia/Shanghai",
    "utc_offset": "+08:00",
    "next_rollover_in_sec": 39600,
    "count": 1,
    "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); CC-CEDICT (CC BY-SA 4.0); chinese-poetry (MIT); Legge's Analects via Standard Ebooks (public domain/CC0); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence."
  }
}`,
  },
  {
    id: 'ep-history',
    path: '/api/v1/daily/history',
    summaryKey: 'docs.ep.history',
    params: [
      {name: 'days', type: 'int 1–30', defaultVal: '7', descKey: 'docs.p.days'},
      {name: 'before', type: 'YYYY-MM-DD', defaultVal: 'today', descKey: 'docs.p.before'},
      {name: 'format', type: 'json|csv|xml|yaml|markdown', defaultVal: 'json', descKey: 'docs.p.formatHistory'},
    ],
    commonParams: [],
    requestTemplate: (base) =>
      `curl -sS "${base}/api/v1/daily/history?days=1"\ncurl -sS "${base}/api/v1/daily/history.csv?days=7"`,
    responseJson: `{
  "data": [
    {
      "date": "2026-12-06",
      "server_tz": "Asia/Shanghai",
      "word": {
        "id": 1,
        "word": "serendipity",
        "ipa": { "uk": "/ˌser.ənˈdɪp.ə.ti/", "us": "/ˌser.ənˈdɪp.ə.t̬i/" },
        "cefr": "C1",
        "cefr_source": "curated",
        "collins": 2,
        "tags": ["ielts", "toefl", "gre"],
        "exchange": { "s": "serendipities" },
        "senses": [{ "pos": "n", "zh": "意外发现珍奇事物的本领；机缘巧合", "en": "the occurrence and development of events by chance in a happy or beneficial way", "source": "kaikki+oewn" }],
        "examples": [{ "en": "Finding that rare bilingual edition in a tiny bookstore was pure serendipity.", "zh": "在一家小书店里淘到那本罕见的双语版纯属机缘巧合。", "source": "curated_cc0", "attribution": "Open Daily English Curated Bilingual Corpus · CC0 1.0", "license": "CC0-1.0" }]
      },
      "quote": { "id": 1, "en": "Fortune favors the prepared mind.", "zh": "机遇偏爱有准备的头脑。", "author": "Louis Pasteur", "category": "quote", "source": "wikiquote", "attribution": "Variant of Louis Pasteur, lecture at the University of Lille (1854) / Wikiquote · CC BY-SA 4.0", "license": "CC-BY-SA-4.0" }
    }
  ],
  "meta": { "dataset_version": 1, "server_date": "2026-12-06", "server_timezone": "Asia/Shanghai", "utc_offset": "+08:00", "count": 1, "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); CC-CEDICT (CC BY-SA 4.0); chinese-poetry (MIT); Legge's Analects via Standard Ebooks (public domain/CC0); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence." }
}`,
  },
  {
    id: 'ep-calendar',
    path: '/api/v1/daily/calendar',
    summaryKey: 'docs.ep.calendar',
    params: [
      {name: 'month', type: 'YYYY-MM', defaultVal: 'current', descKey: 'docs.p.month'},
      {name: 'format', type: 'json|csv|yaml', defaultVal: 'json', descKey: 'docs.p.formatCalendar'},
    ],
    commonParams: [],
    requestTemplate: (base) =>
      `curl -sS "${base}/api/v1/daily/calendar?month=2026-12"\ncurl -sS "${base}/api/v1/daily/calendar.csv?month=2026-11"`,
    responseJson: `{
  "data": {
    "month": "2026-12",
    "first_date": "2026-11-20",
    "last_date": "2026-12-06",
    "days": [
      { "date": "2026-12-05", "word": "ephemeral", "cefr": "C2", "zh": "短暂的；朝生暮死的；转瞬即逝的" },
      { "date": "2026-12-06", "word": "serendipity", "cefr": "C1", "zh": "意外发现珍奇事物的本领；机缘巧合" }
    ]
  },
  "meta": { "dataset_version": 1, "server_date": "2026-12-06", "server_timezone": "Asia/Shanghai", "utc_offset": "+08:00", "count": 2, "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); CC-CEDICT (CC BY-SA 4.0); chinese-poetry (MIT); Legge's Analects via Standard Ebooks (public domain/CC0); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence." }
}`,
  },
  {
    id: 'ep-words-random',
    path: '/api/v1/words/random',
    summaryKey: 'docs.ep.randomWords',
    params: [
      {name: 'pool', type: 'core | all', defaultVal: 'core', descKey: 'docs.p.pool'},
      {name: 'count', type: 'int 1–50', defaultVal: '1', descKey: 'docs.p.countWords'},
      {name: 'seed', type: 'string', defaultVal: '—', descKey: 'docs.p.seed'},
      {name: 'cefr', type: 'csv A1–C2', defaultVal: '—', descKey: 'docs.p.cefr'},
      {name: 'pos', type: 'csv enum', defaultVal: '—', descKey: 'docs.p.pos'},
      {name: 'tag', type: 'csv string', defaultVal: '—', descKey: 'docs.p.tag'},
      {name: 'diff', type: 'int 0–5', defaultVal: '0', descKey: 'docs.p.diff'},
      {name: 'min_len', type: 'int 0–64', defaultVal: '0', descKey: 'docs.p.minLenWord'},
      {name: 'max_len', type: 'int 0–64', defaultVal: '0', descKey: 'docs.p.maxLenWord'},
    ],
    commonParams: [
      SHARED_FORMAT_PARAM,
      SHARED_INCLUDE_PARAM,
      SHARED_EXAMPLES_PARAM,
      SHARED_IPA_PARAM,
      SHARED_THEME_PARAM,
      SHARED_SELECT_PARAM,
    ],
    requestTemplate: (base) =>
      `curl -sS "${base}/api/v1/words/random?count=1&cefr=C1,C2&pos=n,adj&tag=ielts&seed=study-01"`,
    responseJson: `{
  "data": [
    {
      "id": 5,
      "word": "pragmatic",
      "ipa": { "uk": "/præɡˈmæt.ɪk/", "us": "/præɡˈmæt̬.ɪk/" },
      "cefr": "C1",
      "cefr_source": "curated",
      "ngsl_tier": "NAWL",
      "collins": 3,
      "tags": ["cet6", "kaoyan", "ielts", "toefl", "gre"],
      "senses": [{ "pos": "adj", "zh": "务实的；讲究实效的；实用主义的", "en": "dealing with things sensibly and realistically based on practical considerations", "source": "kaikki+oewn" }]
    }
  ],
  "meta": { "dataset_version": 1, "server_date": "2026-12-06", "server_timezone": "Asia/Shanghai", "utc_offset": "+08:00", "seed": "study-01", "count": 1, "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); CC-CEDICT (CC BY-SA 4.0); chinese-poetry (MIT); Legge's Analects via Standard Ebooks (public domain/CC0); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence." }
}`,
  },
  {
    id: 'ep-quiz',
    path: '/api/v1/quiz',
    summaryKey: 'docs.ep.quiz',
    noteKey: 'docs.ref.quizNote',
    params: [
      {name: 'seed', type: 'string (32 hex)', defaultVal: '—', descKey: 'docs.p.quizSeed', required: true},
      {name: 'revision', type: 'q1.<1–20 digits>', defaultVal: '—', descKey: 'docs.p.quizRevision'},
      {name: 'diff', type: 'int 0–5', defaultVal: '0', descKey: 'docs.p.quizDiff'},
      {name: 'tag', type: 'string (exam CSV)', defaultVal: '—', descKey: 'docs.p.quizTag'},
      {name: 'offset', type: 'int 0–2147483647', defaultVal: '0', descKey: 'docs.p.quizOffset'},
      {name: 'count', type: 'int 1–10', defaultVal: '10', descKey: 'docs.p.quizCount'},
      {name: 'word', type: 'string[] (1–5)', defaultVal: '—', descKey: 'docs.p.quizWord'},
      {name: 'format', type: 'json', defaultVal: 'json', descKey: 'docs.p.formatQuiz'},
    ],
    commonParams: [],
    requestTemplate: (base) =>
      `# Random mode: filter by difficulty & exam word lists (JSON only)\ncurl -sS "${base}/api/v1/quiz.json?seed=0123456789abcdef0123456789abcdef&diff=3&tag=cet4,cet6&count=3"\n\n# Review mode: exact verbatim headwords\ncurl -sS -G "${base}/api/v1/quiz" \\\n  --data-urlencode "seed=0123456789abcdef0123456789abcdef" \\\n  --data-urlencode "word=harbor" \\\n  --data-urlencode "word=Xerox" \\\n  --data-urlencode "word=zyzzyvas" \\\n  --data-urlencode "word=the"`,
    requestExamples: {
      curl: (base) =>
        `# Random mode: filter by difficulty & exam word lists (JSON only)\ncurl -sS "${base}/api/v1/quiz.json?seed=0123456789abcdef0123456789abcdef&diff=3&tag=cet4,cet6&count=3"\n\n# Review mode: exact verbatim headwords\ncurl -sS -G "${base}/api/v1/quiz" \\\n  --data-urlencode "seed=0123456789abcdef0123456789abcdef" \\\n  --data-urlencode "word=harbor" \\\n  --data-urlencode "word=Xerox" \\\n  --data-urlencode "word=zyzzyvas" \\\n  --data-urlencode "word=the"`,
      fetch: (base) =>
        `// Random mode (JSON only, filtered by exam word lists)\nconst randomRes = await fetch(\n  '${base}/api/v1/quiz?seed=0123456789abcdef0123456789abcdef&diff=3&tag=cet4,cet6&count=3',\n  { headers: { Accept: 'application/json' } },\n);\nconst randomData = await randomRes.json();\n\n// Review mode (verbatim word= params)\nconst params = new URLSearchParams({ seed: '0123456789abcdef0123456789abcdef' });\nfor (const w of ['harbor', 'Xerox', 'zyzzyvas', 'the']) params.append('word', w);\nconst reviewRes = await fetch('${base}/api/v1/quiz?' + params, {\n  headers: { Accept: 'application/json' },\n});\nconst reviewData = await reviewRes.json();`,
      python: (base) =>
        `import json, urllib.parse, urllib.request\n\n# Random mode (JSON only, filtered by exam word lists)\nwith urllib.request.urlopen(\n    '${base}/api/v1/quiz.json?seed=0123456789abcdef0123456789abcdef&diff=3&tag=cet4,cet6&count=3'\n) as r:\n    random_data = json.load(r)\n\n# Review mode (verbatim word= params)\nqs = urllib.parse.urlencode([\n    ('seed', '0123456789abcdef0123456789abcdef'),\n    ('word', 'harbor'),\n    ('word', 'Xerox'),\n    ('word', 'zyzzyvas'),\n    ('word', 'the'),\n])\nwith urllib.request.urlopen(f'${base}/api/v1/quiz?{qs}') as r:\n    review_data = json.load(r)`,
    },
    responseJson: `{
  "data": {
    "questions": [
      {
        "prompt": {
          "id": 10421,
          "word": "harbor",
          "pos": "n",
          "diff": 3,
          "cefr": "B1",
          "cefr_source": "cefrj",
          "ipa": { "uk": "/ˈhɑː.bə/", "us": "/ˈhɑːr.bɚ/" }
        },
        "options": [
          { "id": 22507, "word": "meadow", "label": "草地；牧场", "label_pos": "n", "label_sense_index": 0, "diff": 3, "cefr": "B1", "cefr_source": "cefrj", "ipa": { "uk": "/ˈmed.əʊ/", "us": "/ˈmed.oʊ/" }, "senses": [{ "pos": "n", "zh": "草地；牧场", "en": "a field covered in grass", "source": "ecdict" }] },
          { "id": 10421, "word": "harbor", "label": "港口；港湾", "label_pos": "n", "label_sense_index": 0, "diff": 3, "cefr": "B1", "cefr_source": "cefrj", "ipa": { "uk": "/ˈhɑː.bə/", "us": "/ˈhɑːr.bɚ/" }, "senses": [{ "pos": "n", "zh": "港口；港湾", "en": "a sheltered area of water where ships can stay safely", "source": "ecdict" }, { "pos": "v", "zh": "庇护；怀有（想法）", "en": "to keep a thought or feeling in your mind for a long time", "source": "ecdict" }] },
          { "id": 7316, "word": "corridor", "label": "走廊；通道", "label_pos": "n", "label_sense_index": 0, "diff": 3, "cefr": "B1", "cefr_source": "cefrj", "ipa": { "uk": "/ˈkɒr.ɪ.dɔː/", "us": "/ˈkɔːr.ə.dɚ/" }, "senses": [{ "pos": "n", "zh": "走廊；通道", "en": "a long passage in a building", "source": "ecdict" }] },
          { "id": 24980, "word": "orchard", "label": "果园", "label_pos": "n", "label_sense_index": 0, "diff": 3, "cefr": "B1", "cefr_source": "inferred", "senses": [{ "pos": "n", "zh": "果园", "en": "a piece of land planted with fruit trees", "source": "ecdict" }] }
        ],
        "answer_id": 10421
      }
    ],
    "page": { "offset": 0, "next_offset": 3, "candidate_total": 1420, "skipped": 2 }
  },
  "meta": {
    "dataset_version": 42,
    "server_date": "2026-12-14",
    "server_timezone": "Asia/Shanghai",
    "utc_offset": "+08:00",
    "count": 1,
    "revision": "q1.42",
    "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); CC-CEDICT (CC BY-SA 4.0); chinese-poetry (MIT); Legge's Analects via Standard Ebooks (public domain/CC0); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence."
  }
}`,
    responseVariants: [
      {
        id: 'random',
        labelKey: 'docs.ref.quizRespRandom',
        json: `{
  "data": {
    "questions": [
      {
        "prompt": {
          "id": 10421,
          "word": "harbor",
          "pos": "n",
          "diff": 3,
          "cefr": "B1",
          "cefr_source": "cefrj",
          "ipa": { "uk": "/ˈhɑː.bə/", "us": "/ˈhɑːr.bɚ/" }
        },
        "options": [
          { "id": 22507, "word": "meadow", "label": "草地；牧场", "label_pos": "n", "label_sense_index": 0, "diff": 3, "cefr": "B1", "cefr_source": "cefrj", "ipa": { "uk": "/ˈmed.əʊ/", "us": "/ˈmed.oʊ/" }, "senses": [{ "pos": "n", "zh": "草地；牧场", "en": "a field covered in grass", "source": "ecdict" }] },
          { "id": 10421, "word": "harbor", "label": "港口；港湾", "label_pos": "n", "label_sense_index": 0, "diff": 3, "cefr": "B1", "cefr_source": "cefrj", "ipa": { "uk": "/ˈhɑː.bə/", "us": "/ˈhɑːr.bɚ/" }, "senses": [{ "pos": "n", "zh": "港口；港湾", "en": "a sheltered area of water where ships can stay safely", "source": "ecdict" }, { "pos": "v", "zh": "庇护；怀有（想法）", "en": "to keep a thought or feeling in your mind for a long time", "source": "ecdict" }] },
          { "id": 7316, "word": "corridor", "label": "走廊；通道", "label_pos": "n", "label_sense_index": 0, "diff": 3, "cefr": "B1", "cefr_source": "cefrj", "ipa": { "uk": "/ˈkɒr.ɪ.dɔː/", "us": "/ˈkɔːr.ə.dɚ/" }, "senses": [{ "pos": "n", "zh": "走廊；通道", "en": "a long passage in a building", "source": "ecdict" }] },
          { "id": 24980, "word": "orchard", "label": "果园", "label_pos": "n", "label_sense_index": 0, "diff": 3, "cefr": "B1", "cefr_source": "inferred", "senses": [{ "pos": "n", "zh": "果园", "en": "a piece of land planted with fruit trees", "source": "ecdict" }] }
        ],
        "answer_id": 10421
      }
    ],
    "page": { "offset": 0, "next_offset": 3, "candidate_total": 1420, "skipped": 2 }
  },
  "meta": {
    "dataset_version": 42,
    "server_date": "2026-12-14",
    "server_timezone": "Asia/Shanghai",
    "utc_offset": "+08:00",
    "count": 1,
    "revision": "q1.42",
    "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); CC-CEDICT (CC BY-SA 4.0); chinese-poetry (MIT); Legge's Analects via Standard Ebooks (public domain/CC0); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence."
  }
}`,
      },
      {
        id: 'review',
        labelKey: 'docs.ref.quizRespReview',
        json: `{
  "data": {
    "questions": [
      {
        "prompt": {
          "id": 10421,
          "word": "harbor",
          "pos": "n",
          "diff": 3,
          "cefr": "B1",
          "cefr_source": "cefrj",
          "ipa": { "uk": "/ˈhɑː.bə/", "us": "/ˈhɑːr.bɚ/" }
        },
        "options": [
          { "id": 7316, "word": "corridor", "label": "走廊；通道", "label_pos": "n", "label_sense_index": 0, "diff": 3, "cefr": "B1", "cefr_source": "cefrj", "ipa": { "uk": "/ˈkɒr.ɪ.dɔː/", "us": "/ˈkɔːr.ə.dɚ/" }, "senses": [{ "pos": "n", "zh": "走廊；通道", "en": "a long passage in a building", "source": "ecdict" }] },
          { "id": 24980, "word": "orchard", "label": "果园", "label_pos": "n", "label_sense_index": 0, "diff": 3, "cefr": "B1", "cefr_source": "inferred", "senses": [{ "pos": "n", "zh": "果园", "en": "a piece of land planted with fruit trees", "source": "ecdict" }] },
          { "id": 22507, "word": "meadow", "label": "草地；牧场", "label_pos": "n", "label_sense_index": 0, "diff": 3, "cefr": "B1", "cefr_source": "cefrj", "ipa": { "uk": "/ˈmed.əʊ/", "us": "/ˈmed.oʊ/" }, "senses": [{ "pos": "n", "zh": "草地；牧场", "en": "a field covered in grass", "source": "ecdict" }] },
          { "id": 10421, "word": "harbor", "label": "港口；港湾", "label_pos": "n", "label_sense_index": 0, "diff": 3, "cefr": "B1", "cefr_source": "cefrj", "ipa": { "uk": "/ˈhɑː.bə/", "us": "/ˈhɑːr.bɚ/" }, "senses": [{ "pos": "n", "zh": "港口；港湾", "en": "a sheltered area of water where ships can stay safely", "source": "ecdict" }, { "pos": "v", "zh": "庇护；怀有（想法）", "en": "to keep a thought or feeling in your mind for a long time", "source": "ecdict" }] }
        ],
        "answer_id": 10421
      }
    ],
    "unavailable": [
      { "word": "Xerox", "reason": "not_in_core" },
      { "word": "zyzzyvas", "reason": "word_not_found" },
      { "word": "the", "reason": "not_enough_options" }
    ]
  },
  "meta": {
    "dataset_version": 42,
    "server_date": "2026-12-14",
    "server_timezone": "Asia/Shanghai",
    "utc_offset": "+08:00",
    "count": 1,
    "revision": "q1.42",
    "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); CC-CEDICT (CC BY-SA 4.0); chinese-poetry (MIT); Legge's Analects via Standard Ebooks (public domain/CC0); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence."
  }
}`,
      },
    ],
  },
  {
    id: 'ep-quotes-random',
    path: '/api/v1/quotes/random',
    summaryKey: 'docs.ep.randomQuotes',
    params: [
      {name: 'count', type: 'int 1–20', defaultVal: '1', descKey: 'docs.p.countQuotes'},
      {name: 'seed', type: 'string', defaultVal: '—', descKey: 'docs.p.seed'},
      {name: 'category', type: 'csv string', defaultVal: '—', descKey: 'docs.p.category'},
      {name: 'min_len', type: 'int 0–1000', defaultVal: '0', descKey: 'docs.p.minLenQuote'},
      {name: 'max_len', type: 'int 0–1000', defaultVal: '0', descKey: 'docs.p.maxLenQuote'},
    ],
    commonParams: [
      SHARED_FORMAT_PARAM,
      SHARED_THEME_PARAM,
      SHARED_SELECT_PARAM,
    ],
    requestTemplate: (base) =>
      `curl -sS "${base}/api/v1/quotes/random?count=1&category=quote"`,
    responseJson: `{
  "data": [
    {
      "id": 3,
      "en": "Simplicity is prerequisite for reliability.",
      "zh": "简洁是可靠的先决条件。",
      "author": "Edsger W. Dijkstra",
      "category": "quote",
      "source": "wikiquote",
      "attribution": "How do we tell truths that might hurt? (EWD498, 1975) / Wikiquote · CC BY-SA 4.0",
      "license": "CC-BY-SA-4.0"
    }
  ],
  "meta": { "dataset_version": 1, "server_date": "2026-12-06", "server_timezone": "Asia/Shanghai", "utc_offset": "+08:00", "count": 1, "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); CC-CEDICT (CC BY-SA 4.0); chinese-poetry (MIT); Legge's Analects via Standard Ebooks (public domain/CC0); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence." }
}`,
  },
  {
    id: 'ep-dictionary-search',
    path: '/api/v1/dictionary',
    summaryKey: 'docs.ep.dictionarySearch',
    noteKey: 'docs.ref.searchNote',
    params: [
      {name: 'q', type: 'string (≥3 ASCII letters, ≤64 code points)', defaultVal: '—', descKey: 'docs.p.q', required: true},
      {name: 'limit', type: 'int 1–20', defaultVal: '8', descKey: 'docs.p.limit'},
      SHARED_IPA_PARAM,
    ],
    commonParams: [],
    requestTemplate: (base) =>
      `curl -sS "${base}/api/v1/dictionary?q=ser&limit=5"`,
    responseJson: `{
  "data": [
    {
      "id": 1,
      "word": "serendipity",
      "ipa": { "uk": "/ˌser.ənˈdɪp.ə.ti/", "us": "/ˌser.ənˈdɪp.ə.t̬i/" },
      "cefr": "C1",
      "cefr_source": "curated",
      "senses": [{ "pos": "n", "zh": "意外发现珍奇事物的本领；机缘巧合", "en": "the occurrence and development of events by chance in a happy or beneficial way", "source": "kaikki+oewn" }]
    },
    {
      "id": 2,
      "word": "serene",
      "ipa": { "uk": "/səˈriːn/", "us": "/səˈriːn/" },
      "cefr": "C1",
      "senses": [{ "pos": "adj", "zh": "宁静的；安详的", "en": "calm, peaceful, and untroubled" }]
    }
  ],
  "meta": { "dataset_version": 1, "server_date": "2026-12-06", "server_timezone": "Asia/Shanghai", "utc_offset": "+08:00", "count": 2, "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); CC-CEDICT (CC BY-SA 4.0); chinese-poetry (MIT); Legge's Analects via Standard Ebooks (public domain/CC0); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence." }
}`,
  },
  {
    id: 'ep-dictionary',
    path: '/api/v1/dictionary/{word}',
    summaryKey: 'docs.ep.dictionary',
    noteKey: 'docs.ref.deprecatedAlias',
    params: [
      {name: 'word', type: 'string', defaultVal: '—', descKey: 'docs.p.wordPath', required: true, location: 'path'},
    ],
    commonParams: [
      {name: 'format', type: 'json|text|markdown|xml|yaml|svg', defaultVal: 'json', descKey: 'docs.p.formatDict'},
      SHARED_INCLUDE_PARAM,
      SHARED_EXAMPLES_PARAM,
      SHARED_IPA_PARAM,
      SHARED_THEME_PARAM,
    ],
    requestTemplate: (base) =>
      `curl -sS "${base}/api/v1/dictionary/serendipity"\ncurl -sS "${base}/api/v1/dictionary/serendipity.yaml"`,
    responseJson: `{
  "data": {
    "id": 1,
    "word": "serendipity",
    "ipa": { "uk": "/ˌser.ənˈdɪp.ə.ti/", "us": "/ˌser.ənˈdɪp.ə.t̬i/" },
    "cefr": "C1",
    "cefr_source": "curated",
    "collins": 2,
    "tags": ["ielts", "toefl", "gre"],
    "exchange": { "s": "serendipities" },
    "senses": [{ "pos": "n", "zh": "意外发现珍奇事物的本领；机缘巧合", "en": "the occurrence and development of events by chance in a happy or beneficial way", "source": "kaikki+oewn" }],
    "examples": [{ "en": "Finding that rare bilingual edition in a tiny bookstore was pure serendipity.", "zh": "在一家小书店里淘到那本罕见的双语版纯属机缘巧合。", "source": "curated_cc0", "attribution": "Open Daily English Curated Bilingual Corpus · CC0 1.0", "license": "CC0-1.0" }]
  },
  "meta": { "dataset_version": 1, "server_date": "2026-12-06", "server_timezone": "Asia/Shanghai", "utc_offset": "+08:00", "count": 1, "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); CC-CEDICT (CC BY-SA 4.0); chinese-poetry (MIT); Legge's Analects via Standard Ebooks (public domain/CC0); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence." }
}`,
  },
  {
    id: 'ep-meta',
    path: '/api/v1/meta',
    summaryKey: 'docs.ep.meta',
    params: [
      {name: 'format', type: 'json | yaml', defaultVal: 'json', descKey: 'docs.p.formatMeta'},
    ],
    commonParams: [],
    requestTemplate: (base) =>
      `curl -sS "${base}/api/v1/meta"\ncurl -sS "${base}/api/v1/meta.yaml"`,
    responseJson: `{
  "data": {
    "service": "open-daily-english",
    "version": "v0.2.2",
    "dataset_version": 1,
    "word_count": 3240,
    "example_count": 6480,
    "quote_count": 240,
    "updated_at": "2026-12-06T00:00:00Z",
    "server_date": "2026-12-06",
    "server_timezone": "Asia/Shanghai",
    "utc_offset": "+08:00",
    "formats": ["json", "text", "csv", "xml", "yaml", "markdown", "svg", "js"],
    "cefr_levels": [{ "name": "B2", "count": 620 }, { "name": "C1", "count": 480 }],
    "pos_list": [{ "name": "n", "count": 1420 }, { "name": "v", "count": 860 }],
    "tags": [{ "name": "ielts", "count": 980 }, { "name": "gre", "count": 540 }],
    "quote_categories": [{ "name": "quote", "count": 150 }, { "name": "proverb", "count": 60 }, { "name": "idiom", "count": 30 }],
    "attributions": [
      "skywind3000/ECDICT (MIT License)", "Kaikki.org / Wiktionary via Wiktextract (CC BY-SA 4.0)", "Open English WordNet (CC BY 4.0)",
      "CEFR-J Vocabulary Profile v1.5 (Tono Lab, TUFS; attribution required)", "Octanove Vocabulary Profile C1/C2 v1.0 (CC BY-SA 4.0)", "New General Service List 1.2 (CC BY-SA 4.0)",
      "Tatoeba & ManyThings.org bilingual sentences (CC BY 2.0 FR)", "CC-CEDICT, MDBG (CC BY-SA 4.0)", "chinese-poetry/chinese-poetry Analects text (MIT License)",
      "The Analects, tr. James Legge (public domain), Standard Ebooks edition (CC0 1.0)", "English Wikiquote (CC BY-SA 4.0)", "Open Daily English curated entries (CC0 1.0 / public domain where marked)"
    ]
  },
  "meta": {
    "dataset_version": 1,
    "server_date": "2026-12-06",
    "server_timezone": "Asia/Shanghai",
    "utc_offset": "+08:00",
    "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); CC-CEDICT (CC BY-SA 4.0); chinese-poetry (MIT); Legge's Analects via Standard Ebooks (public domain/CC0); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence."
  }
}`,
  },
  {
    id: 'ep-stats',
    path: '/api/v1/stats',
    summaryKey: 'docs.ep.stats',
    noteKey: 'docs.ref.statsNote',
    params: [
      {name: 'range', type: '24h..1y | today..year', defaultVal: '7d', descKey: 'docs.p.range'},
      {name: 'format', type: 'json | yaml', defaultVal: 'json', descKey: 'docs.p.formatStats'},
    ],
    commonParams: [],
    requestTemplate: (base) =>
      `# Default 7-day rolling window (JSON)\ncurl -sS "${base}/api/v1/stats"\n\n# 30-day window in YAML\ncurl -sS "${base}/api/v1/stats.yaml?range=30d"`,
    responseJson: `{
  "data": {
    "corpus": {
      "dataset_version": 42,
      "updated_at": "2026-12-04T09:00:00Z",
      "word_count": 770609,
      "example_count": 27616,
      "quote_count": 6361,
      "daily_pool_word_count": 8056,
      "cefr_levels": [{ "name": "C2", "count": 18400 }, { "name": "C1", "count": 12600 }, { "name": "B2", "count": 7800 }, { "name": "B1", "count": 4900 }, { "name": "A2", "count": 2400 }, { "name": "A1", "count": 1200 }],
      "pos_list": [{ "name": "n", "count": 412500 }, { "name": "adj", "count": 168200 }, { "name": "v", "count": 124800 }, { "name": "adv", "count": 38400 }],
      "tags": [{ "name": "gre", "count": 7490 }, { "name": "toefl", "count": 6980 }, { "name": "ielts", "count": 5040 }, { "name": "cet6", "count": 4520 }, { "name": "cet4", "count": 3860 }],
      "quote_categories": [{ "name": "idiom", "count": 4861 }, { "name": "proverb", "count": 1278 }, { "name": "quote", "count": 222 }],
      "ngsl_tiers": [{ "name": "unlisted", "count": 765458 }, { "name": "NGSL", "count": 2801 }, { "name": "NAWL", "count": 963 }, { "name": "TSL", "count": 680 }, { "name": "BSL", "count": 520 }, { "name": "NGSL_SPOKEN", "count": 187 }],
      "collins_stars": [{ "name": "0", "count": 741289 }, { "name": "1", "count": 13620 }, { "name": "2", "count": 7240 }, { "name": "3", "count": 4810 }, { "name": "4", "count": 2290 }, { "name": "5", "count": 1360 }],
      "word_length_buckets": [{ "name": "9-12", "count": 312400 }, { "name": "5-8", "count": 289500 }, { "name": "13+", "count": 134209 }, { "name": "1-4", "count": 34500 }]
    },
    "editions": {
      "total": 186,
      "first_date": "2026-06-04",
      "latest_date": "2026-12-06",
      "recent": [{ "date": "2026-12-06", "word": "serendipity", "cefr": "C1" }]
    },
    "usage": {
      "enabled": true,
      "generated_at": "2026-12-06T10:30:00+08:00",
      "refresh_interval_seconds": 600,
      "persistence": "file",
      "since": "2026-11-20T15:00:00+08:00",
      "today_requests": 82,
      "summary": {
        "range": "7d",
        "timezone": "Asia/Shanghai",
        "granularity": "day",
        "start": "2026-11-30T00:00:00+08:00",
        "end": "2026-12-06T10:30:00+08:00",
        "total_requests": 1240,
        "previous_total_requests": 1080,
        "previous_start": "2026-11-23T00:00:00+08:00",
        "previous_end": "2026-11-29T10:30:00+08:00",
        "series": [
          { "t": "2026-11-30", "count": 160 },
          { "t": "2026-12-01", "count": 180 },
          { "t": "2026-12-02", "count": 210 },
          { "t": "2026-12-03", "count": 190 },
          { "t": "2026-12-04", "count": 220 },
          { "t": "2026-12-05", "count": 198 },
          { "t": "2026-12-06", "count": 82 }
        ],
        "hour_of_day": [10, 8, 5, 4, 4, 6, 14, 32, 68, 96, 92, 84, 78, 86, 82, 80, 74, 68, 62, 72, 76, 66, 48, 25],
        "by_endpoint": [
          { "name": "random_words", "count": 560 },
          { "name": "daily", "count": 410 },
          { "name": "dictionary_lookup", "count": 170 },
          { "name": "dictionary_search", "count": 100 }
        ],
        "by_format": [
          { "name": "json", "count": 1020 },
          { "name": "markdown", "count": 140 },
          { "name": "svg", "count": 80 }
        ],
        "hot_filters": {
          "cefr": [{ "name": "B1", "count": 150 }, { "name": "C1", "count": 85 }],
          "tags": [{ "name": "cet4", "count": 90 }, { "name": "ielts", "count": 64 }]
        },
        "hot_words": [
          { "name": "serendipity", "count": 57, "cefr": "C1" },
          { "name": "pragmatic", "count": 28, "cefr": "C1" }
        ]
      }
    }
  },
  "meta": {
    "dataset_version": 42,
    "server_date": "2026-12-06",
    "server_timezone": "Asia/Shanghai",
    "utc_offset": "+08:00",
    "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); CC-CEDICT (CC BY-SA 4.0); chinese-poetry (MIT); Legge's Analects via Standard Ebooks (public domain/CC0); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence."
  }
}`,
  },
];

const ERROR_ROWS: ReadonlyArray<{
  code: number;
  tone: 'warn' | 'danger';
  title: string;
  triggerKey: MessageKey;
  actionKey: MessageKey;
}> = [
  {code: 400, tone: 'warn', title: 'Invalid Query Parameter / Unsupported Format / Invalid Diff Parameter / Invalid Count Parameter / Invalid Range Parameter / Future Date Forbidden', triggerKey: 'docs.err.400.trigger', actionKey: 'docs.err.400.action'},
  {code: 404, tone: 'warn', title: 'Word Not Found', triggerKey: 'docs.err.404.trigger', actionKey: 'docs.err.404.action'},
  {code: 405, tone: 'warn', title: 'Method Not Allowed', triggerKey: 'docs.err.405.trigger', actionKey: 'docs.err.405.action'},
  {code: 406, tone: 'warn', title: 'Not Acceptable', triggerKey: 'docs.err.406.trigger', actionKey: 'docs.err.406.action'},
  {code: 409, tone: 'warn', title: 'Quiz Revision Changed', triggerKey: 'docs.err.409.trigger', actionKey: 'docs.err.409.action'},
  {code: 429, tone: 'danger', title: 'Too Many Requests', triggerKey: 'docs.err.429.trigger', actionKey: 'docs.err.429.action'},
  {code: 500, tone: 'danger', title: 'Daily Resolution Error / Lookup Error / Word Query Error / Response Encoding Error', triggerKey: 'docs.err.500.trigger', actionKey: 'docs.err.500.action'},
  {code: 503, tone: 'danger', title: 'Database Unavailable / Dataset Not Ready / Snapshot Not Ready', triggerKey: 'docs.err.503.trigger', actionKey: 'docs.err.503.action'},
];

const RATE_LIMIT_429_SAMPLE = `HTTP/1.1 429 Too Many Requests
Content-Type: application/problem+json
Retry-After: 1
X-Request-ID: 8f3b2c9a1d4e7f0a

{
  "type": "about:blank",
  "title": "Too Many Requests",
  "status": 429,
  "detail": "rate limit exceeded at gateway; respect Retry-After"
}`;

const PROBLEM_DETAILS_SAMPLE = `{
  "type": "about:blank",
  "title": "Future Date Forbidden",
  "status": 400,
  "detail": "requested date 2099-01-01 exceeds server local date 2026-12-06 (Asia/Shanghai)"
}`;

const apiOrigin = computed<string>(() =>
  typeof window !== 'undefined' && window.location.origin && window.location.origin !== 'null'
    ? window.location.origin
    : 'http://localhost:10620',
);

const activeSection = ref<string>('overview');
const quickLang = ref<QuickLang>('curl');
const copiedKey = ref<string>('');
const copyFailedKey = ref<string>('');

const expandedEndpoints = reactive<Record<string, boolean>>({});
const sampleTabs = reactive<Record<string, SampleTab>>({});
const endpointRequestLangs = reactive<Record<string, QuickLang>>({});
const endpointResponseVariants = reactive<Record<string, string>>({});

const quickTabButtons = new Map<QuickLang, HTMLButtonElement>();
const sampleTabButtons = new Map<string, HTMLButtonElement>();
let copyTimer: number | null = null;
let sectionObserver: IntersectionObserver | null = null;
let wasAtPageBottom = false;

const allEndpointsOpen = computed<boolean>(() =>
  ENDPOINT_SPECS.every((ep) => Boolean(expandedEndpoints[ep.id])),
);

const quickHighlightLang = computed<CodeLanguage>(() => {
  if (quickLang.value === 'fetch') return 'javascript';
  if (quickLang.value === 'python') return 'python';
  return 'bash';
});

const quickstartCode = computed<string>(() => {
  const base = apiOrigin.value;
  if (quickLang.value === 'fetch') {
    return `const res = await fetch('${base}/api/v1/daily');\nconst { data } = await res.json();\nconsole.log(data.word.word, data.word.senses[0]?.zh);`;
  }
  if (quickLang.value === 'python') {
    return `import json, urllib.request\n\nwith urllib.request.urlopen('${base}/api/v1/daily') as r:\n    data = json.load(r)['data']\nprint(data['word']['word'])`;
  }
  return `curl -sS "${base}/api/v1/daily"\ncurl -sS "${base}/api/v1/daily.md"`;
});

function splitEndpointPath(fullPath: string): Array<{text: string; param: boolean}> {
  const rest = fullPath.startsWith('/api/v1') ? fullPath.slice('/api/v1'.length) : fullPath;
  const parts: Array<{text: string; param: boolean}> = [];
  let cursor = 0;
  for (const m of rest.matchAll(/\{[^}]+\}/g)) {
    const idx = m.index ?? 0;
    if (idx > cursor) {
      parts.push({text: rest.slice(cursor, idx), param: false});
    }
    parts.push({text: m[0], param: true});
    cursor = idx + m[0].length;
  }
  if (cursor < rest.length) {
    parts.push({text: rest.slice(cursor), param: false});
  }
  return parts;
}

function formatParamCount(ep: EndpointSpec): string {
  const total = ep.params.length + ep.commonParams.length;
  return t('docs.ref.paramCount', {n: total});
}

function isEndpointOpen(epId: string): boolean {
  return Boolean(expandedEndpoints[epId]);
}

function toggleEndpoint(epId: string): void {
  expandedEndpoints[epId] = !expandedEndpoints[epId];
}

function toggleAllEndpoints(): void {
  const next = !allEndpointsOpen.value;
  for (const ep of ENDPOINT_SPECS) {
    expandedEndpoints[ep.id] = next;
  }
}

function getSampleTab(epId: string): SampleTab {
  return sampleTabs[epId] ?? 'request';
}

function selectSampleTab(epId: string, tab: SampleTab): void {
  sampleTabs[epId] = tab;
}

function setSampleTabRef(
  epId: string,
  tab: SampleTab,
  el: Element | ComponentPublicInstance | null,
): void {
  const key = `${epId}:${tab}`;
  if (el instanceof HTMLButtonElement) {
    sampleTabButtons.set(key, el);
  } else {
    sampleTabButtons.delete(key);
  }
}

function onSampleTabKeydown(event: KeyboardEvent, epId: string, idx: number): void {
  const len = SAMPLE_TABS.length;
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
  const next = SAMPLE_TABS[nextIdx];
  if (next) {
    selectSampleTab(epId, next);
    sampleTabButtons.get(`${epId}:${next}`)?.focus();
  }
}

function getEndpointRequestLang(epId: string): QuickLang {
  return endpointRequestLangs[epId] ?? 'curl';
}

function selectEndpointRequestLang(epId: string, lang: QuickLang): void {
  endpointRequestLangs[epId] = lang;
}

function getEndpointResponseVariant(ep: EndpointSpec): string {
  return endpointResponseVariants[ep.id] ?? ep.responseVariants?.[0]?.id ?? 'default';
}

function selectEndpointResponseVariant(epId: string, variantId: string): void {
  endpointResponseVariants[epId] = variantId;
}

function getActiveSampleKey(ep: EndpointSpec): string {
  const tab = getSampleTab(ep.id);
  if (tab === 'request' && ep.requestExamples) {
    return `${ep.id}-request-${getEndpointRequestLang(ep.id)}`;
  }
  if (tab === 'response' && ep.responseVariants) {
    return `${ep.id}-response-${getEndpointResponseVariant(ep)}`;
  }
  return `${ep.id}-${tab}`;
}

function getActiveSampleLanguage(ep: EndpointSpec): CodeLanguage {
  if (getSampleTab(ep.id) === 'response') {
    return 'json';
  }
  if (ep.requestExamples) {
    const lang = getEndpointRequestLang(ep.id);
    if (lang === 'fetch') return 'javascript';
    if (lang === 'python') return 'python';
  }
  return 'bash';
}

function getActiveSampleCode(ep: EndpointSpec): string {
  if (getSampleTab(ep.id) === 'response') {
    if (ep.responseVariants) {
      const activeId = getEndpointResponseVariant(ep);
      const matched = ep.responseVariants.find((v) => v.id === activeId);
      if (matched) {
        return matched.json;
      }
    }
    return ep.responseJson;
  }
  if (ep.requestExamples) {
    return ep.requestExamples[getEndpointRequestLang(ep.id)](apiOrigin.value);
  }
  return ep.requestTemplate(apiOrigin.value);
}

function scrollToSection(id: string): void {
  activeSection.value = id;
  scrollToElementById(id, {block: 'start'});
}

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

function copyLabel(key: string): string {
  if (copiedKey.value === key) {
    return t('docs.copied');
  }
  if (copyFailedKey.value === key) {
    return t('docs.copyFailed');
  }
  return t('docs.copy');
}

function copyAriaLabel(key: string, kind: 'base' | 'code'): string {
  if (copyFailedKey.value === key) {
    return t('docs.copyFailedAria');
  }
  if (copiedKey.value === key) {
    return kind === 'base' ? t('docs.copiedBaseAria') : t('docs.copiedCodeAria');
  }
  return kind === 'base' ? t('docs.copyBaseAria') : t('docs.copyCodeAria');
}

function fallbackCopyText(text: string): boolean {
  if (typeof document === 'undefined' || !document.body || typeof document.execCommand !== 'function') {
    return false;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '0';
  textarea.style.left = '-9999px';
  textarea.style.opacity = '0';
  const prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  document.body.appendChild(textarea);
  try {
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    document.body.removeChild(textarea);
    if (prevFocus && document.contains(prevFocus)) {
      prevFocus.focus();
    }
  }
}

async function copyText(key: string, text: string): Promise<void> {
  let ok = false;
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      ok = false;
    }
  }
  if (!ok) {
    ok = fallbackCopyText(text);
  }
  copiedKey.value = ok ? key : '';
  copyFailedKey.value = ok ? '' : key;
  if (copyTimer !== null) {
    window.clearTimeout(copyTimer);
  }
  copyTimer = window.setTimeout(() => {
    copiedKey.value = '';
    copyFailedKey.value = '';
    copyTimer = null;
  }, 1600);
}

function onWindowScroll(): void {
  const lastItem = TOC_ITEMS[TOC_ITEMS.length - 1];
  if (!lastItem) {
    return;
  }
  const docEl = document.documentElement;
  const scrollTop = window.scrollY ?? docEl.scrollTop;
  const viewportHeight = window.innerHeight || docEl.clientHeight;
  const scrollHeight = docEl.scrollHeight;
  const atBottom =
    scrollTop > 0 &&
    scrollHeight > viewportHeight &&
    scrollTop + viewportHeight >= scrollHeight - 24;

  if (atBottom) {
    wasAtPageBottom = true;
    activeSection.value = lastItem.id;
    return;
  }
  if (wasAtPageBottom) {
    wasAtPageBottom = false;
    const threshold = viewportHeight * 0.35;
    let current = TOC_ITEMS[0]?.id ?? 'overview';
    for (const item of TOC_ITEMS) {
      const el = document.getElementById(item.id);
      if (el && el.getBoundingClientRect().top <= threshold) {
        current = item.id;
      }
    }
    activeSection.value = current;
  }
}

onMounted(() => {
  window.addEventListener('scroll', onWindowScroll, {passive: true});
  if (typeof IntersectionObserver === 'undefined') {
    return;
  }
  sectionObserver = new IntersectionObserver(
    (entries) => {
      // At the page bottom the last (short) section can never reach the trigger
      // band; onWindowScroll owns the active item there.
      if (wasAtPageBottom) {
        return;
      }
      for (const entry of entries) {
        if (entry.isIntersecting && entry.target.id) {
          activeSection.value = entry.target.id;
        }
      }
    },
    {rootMargin: '-20% 0px -65% 0px'},
  );
  for (const item of TOC_ITEMS) {
    const el = document.getElementById(item.id);
    if (el) {
      sectionObserver.observe(el);
    }
  }
});

onUnmounted(() => {
  window.removeEventListener('scroll', onWindowScroll);
  if (copyTimer !== null) {
    window.clearTimeout(copyTimer);
  }
  if (sectionObserver) {
    sectionObserver.disconnect();
    sectionObserver = null;
  }
});
</script>
