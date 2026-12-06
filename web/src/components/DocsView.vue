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
      <!-- 1. Overview & Quickstart -->
      <section id="overview" class="doc-section" aria-labelledby="doc-overview-title">
        <div class="doc-section-head">
          <div>
            <h2 id="doc-overview-title" class="doc-section-title">{{ t('docs.overview.title') }}</h2>
            <p class="doc-lead">{{ t('docs.overview.lead') }}</p>
          </div>
          <div class="doc-pills">
            <span class="doc-pill">{{ t('docs.pill.noAuth') }}</span>
            <span class="doc-pill">{{ t('docs.pill.cors') }}</span>
            <span class="doc-pill">{{ t('docs.pill.formats') }}</span>
            <a
              class="doc-pill doc-pill-link"
              href="/openapi.yaml"
              target="_blank"
              rel="noopener noreferrer"
              :title="t('docs.openapiLink')"
            >
              <span>{{ t('docs.pill.openapi') }}</span>
              <AppIcon name="external" :size="12" />
            </a>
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
          <Transition name="code-swap" mode="out-in">
            <pre :key="quickLang" class="code-viewer code-viewer-card"><code>{{ quickstartCode }}</code></pre>
          </Transition>
        </div>
      </section>

      <!-- 2. Endpoint Summary -->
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
                <th>{{ t('docs.table.formats') }}</th>
                <th>{{ t('docs.table.cache') }}</th>
                <th class="col-action">{{ t('docs.table.action') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="ep in ENDPOINT_SPECS" :key="ep.id">
                <td class="col-endpoint">
                  <div class="endpoint-cell">
                    <span class="method-badge">GET</span>
                    <code class="mono-path">{{ ep.path }}</code>
                  </div>
                </td>
                <td class="col-desc">{{ t(ep.summaryKey) }}</td>
                <td class="col-formats tabular-nums">
                  {{ ep.formatsCount > 0 ? t('docs.formatsCount', {n: ep.formatsCount}) : 'JSON' }}
                </td>
                <td class="col-cache">
                  <code class="cache-pill">{{ ep.cacheBadge }}</code>
                </td>
                <td class="col-action">
                  <a
                    :href="`#${ep.id}`"
                    class="btn-link"
                    @click.prevent="jumpToEndpoint(ep.id)"
                  >
                    {{ t('docs.table.jump') }}
                  </a>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- 3. Detailed Endpoint Reference -->
      <section id="reference" class="doc-section" aria-labelledby="doc-ref-title">
        <div class="doc-section-head">
          <div>
            <h2 id="doc-ref-title" class="doc-section-title">{{ t('docs.ref.title') }}</h2>
            <p class="doc-lead">{{ t('docs.ref.lead') }}</p>
          </div>
        </div>

        <div class="doc-callout doc-callout-neutral">
          <AppIcon name="shield" :size="15" class="callout-icon" />
          <span>{{ t('docs.ref.whitelistNote') }}</span>
        </div>

        <div class="endpoint-cards">
          <article
            v-for="ep in ENDPOINT_SPECS"
            :id="ep.id"
            :key="ep.id"
            class="endpoint-card"
          >
            <header class="endpoint-card-head">
              <div class="endpoint-head-main">
                <div class="endpoint-route-line">
                  <span class="method-badge">GET</span>
                  <code class="endpoint-path">{{ ep.path }}</code>
                </div>
                <p class="endpoint-summary">{{ t(ep.summaryKey) }}</p>
              </div>
              <div class="endpoint-head-meta">
                <span class="meta-pill">
                  {{ ep.supportsExt ? t('docs.ref.extSuffix') : t('docs.ref.noExtSuffix') }}
                </span>
                <code class="cache-pill">{{ ep.cacheBadge }}</code>
              </div>
            </header>

            <div class="endpoint-card-body">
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
              <p v-else-if="ep.commonParams.length === 0" class="endpoint-empty-params">
                {{ t('docs.ref.noParams') }}
              </p>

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

              <!-- Request & Response Example Panel -->
              <div class="sample-panel">
                <div class="sample-panel-bar">
                  <div class="sample-tabs" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      class="code-tab"
                      :class="{'code-tab-active': getSampleTab(ep.id) === 'request'}"
                      :aria-selected="getSampleTab(ep.id) === 'request'"
                      @click="selectSampleTab(ep.id, 'request')"
                    >
                      {{ t('docs.ref.tabRequest') }}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      class="code-tab"
                      :class="{'code-tab-active': getSampleTab(ep.id) === 'response'}"
                      :aria-selected="getSampleTab(ep.id) === 'response'"
                      @click="selectSampleTab(ep.id, 'response')"
                    >
                      {{ t('docs.ref.tabResponse') }}
                    </button>
                  </div>

                  <div class="sample-actions">
                    <button
                      type="button"
                      class="btn-code-copy"
                      :aria-label="copiedKey === `ep-${ep.id}` ? t('docs.copiedCodeAria') : t('docs.copyCodeAria')"
                      @click="copyText(`ep-${ep.id}`, getActiveSampleCode(ep))"
                    >
                      <Transition name="icon-swap" mode="out-in">
                        <AppIcon v-if="copiedKey === `ep-${ep.id}`" key="ok" name="check" :size="13" class="icon-success" />
                        <AppIcon v-else key="copy" name="copy" :size="13" />
                      </Transition>
                      <span>{{ copiedKey === `ep-${ep.id}` ? t('docs.copied') : t('docs.copy') }}</span>
                    </button>
                    <button
                      type="button"
                      class="btn-code-toggle"
                      :aria-expanded="isSampleOpen(ep.id)"
                      @click="toggleSampleOpen(ep.id)"
                    >
                      <span>{{ isSampleOpen(ep.id) ? t('docs.ref.hideExamples') : t('docs.ref.showExamples') }}</span>
                      <AppIcon
                        name="chevron-down"
                        :size="13"
                        class="sample-chevron"
                        :class="{'is-open': isSampleOpen(ep.id)}"
                      />
                    </button>
                  </div>
                </div>

                <Transition name="code-swap" mode="out-in">
                  <pre
                    v-if="isSampleOpen(ep.id)"
                    :key="`${ep.id}-${getSampleTab(ep.id)}`"
                    class="code-viewer code-viewer-sample"
                  ><code>{{ getActiveSampleCode(ep) }}</code></pre>
                  <div
                    v-else
                    :key="`${ep.id}-collapsed`"
                    class="sample-collapsed-line"
                    @click="toggleSampleOpen(ep.id)"
                  >
                    <code>{{ formatCompactRequest(ep) }}</code>
                  </div>
                </Transition>
              </div>
            </div>
          </article>
        </div>
      </section>

      <!-- 4. Content Negotiation & 8 Output Formats -->
      <section id="negotiation" class="doc-section" aria-labelledby="doc-neg-title">
        <div class="doc-section-head">
          <div>
            <h2 id="doc-neg-title" class="doc-section-title">{{ t('docs.negotiation.title') }}</h2>
            <p class="doc-lead">{{ t('docs.negotiation.lead') }}</p>
          </div>
        </div>

        <ol class="negotiation-chain" :aria-label="t('docs.negotiation.chainAria')">
          <li><span class="step-idx">1</span><code>.ext</code> <span class="step-eg">/daily.svg</span></li>
          <li class="chain-sep" aria-hidden="true">→</li>
          <li><span class="step-idx">2</span><code>?format=</code> <span class="step-eg">md / yml / txt</span></li>
          <li class="chain-sep" aria-hidden="true">→</li>
          <li><span class="step-idx">3</span><code>Accept</code> <span class="step-eg">RFC 9110 q=</span></li>
          <li class="chain-sep" aria-hidden="true">→</li>
          <li><span class="step-idx">4</span><code>json</code> <span class="step-eg">{{ t('docs.negotiation.defaultEnvelope') }}</span></li>
        </ol>

        <div class="table-wrap">
          <table class="doc-table">
            <thead>
              <tr>
                <th>{{ t('docs.fmt.colName') }}</th>
                <th>{{ t('docs.fmt.colAccept') }}</th>
                <th>{{ t('docs.fmt.colContentType') }}</th>
                <th>{{ t('docs.fmt.colNotes') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="item in FORMAT_SPECS" :key="item.name">
                <td>
                  <code class="format-name">{{ item.name }}</code>
                  <span v-if="item.aliases" class="format-aliases">{{ item.aliases }}</span>
                </td>
                <td><code class="type-code">{{ item.accept }}</code></td>
                <td><code class="type-code">{{ item.mime }}</code></td>
                <td>{{ t(item.noteKey) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- 5. Server Rate Limiting & Caching -->
      <section id="limits" class="doc-section" aria-labelledby="doc-limits-title">
        <div class="doc-section-head">
          <div>
            <h2 id="doc-limits-title" class="doc-section-title">{{ t('docs.limits.title') }}</h2>
            <p class="doc-lead">{{ t('docs.limits.lead') }}</p>
          </div>
        </div>

        <div class="limits-grid">
          <article class="limit-card">
            <div class="limit-card-head">
              <h3 class="limit-card-title">{{ t('docs.limits.gwTitle') }}</h3>
              <span class="status-pill status-pill-active">{{ t('docs.limits.gwBadge') }}</span>
            </div>
            <dl class="limit-metrics">
              <div class="limit-metric">
                <dt>{{ t('docs.limits.gwRateLabel') }}</dt>
                <dd class="tabular-nums">25 req/s</dd>
              </div>
              <div class="limit-metric">
                <dt>{{ t('docs.limits.gwBurstLabel') }}</dt>
                <dd class="tabular-nums">burst=50 nodelay</dd>
              </div>
              <div class="limit-metric">
                <dt>{{ t('docs.limits.gwZoneLabel') }}</dt>
                <dd class="tabular-nums">{{ t('docs.limits.gwZoneVal') }}</dd>
              </div>
            </dl>
            <p class="limit-card-desc">{{ t('docs.limits.gwDesc') }}</p>
          </article>

          <article class="limit-card">
            <div class="limit-card-head">
              <h3 class="limit-card-title">{{ t('docs.limits.appTitle') }}</h3>
              <span class="status-pill status-pill-optional">{{ t('docs.limits.appBadge') }}</span>
            </div>
            <dl class="limit-metrics">
              <div class="limit-metric">
                <dt>{{ t('docs.limits.appRateLabel') }}</dt>
                <dd class="tabular-nums">25 r/s · burst 50</dd>
              </div>
              <div class="limit-metric">
                <dt>{{ t('docs.limits.appCapLabel') }}</dt>
                <dd class="tabular-nums">{{ t('docs.limits.appCapVal') }}</dd>
              </div>
              <div class="limit-metric">
                <dt>{{ t('docs.limits.appHeaderLabel') }}</dt>
                <dd class="tabular-nums">RateLimit-*</dd>
              </div>
            </dl>
            <p class="limit-card-desc">{{ t('docs.limits.appDesc') }}</p>
          </article>
        </div>

        <div class="doc-callout doc-callout-warning">
          <AppIcon name="alert" :size="15" class="callout-icon" />
          <span>{{ t('docs.limits.probeCallout') }}</span>
        </div>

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
                :aria-label="copiedKey === '429' ? t('docs.copiedCodeAria') : t('docs.copyCodeAria')"
                @click="copyText('429', RATE_LIMIT_429_SAMPLE)"
              >
                <Transition name="icon-swap" mode="out-in">
                  <AppIcon v-if="copiedKey === '429'" key="ok" name="check" :size="14" class="icon-success" />
                  <AppIcon v-else key="copy" name="copy" :size="14" />
                </Transition>
                <span>{{ copiedKey === '429' ? t('docs.copied') : t('docs.copy') }}</span>
              </button>
            </div>
            <pre class="code-viewer code-viewer-card"><code>{{ RATE_LIMIT_429_SAMPLE }}</code></pre>
          </div>
        </details>

        <h3 class="doc-sub-heading">{{ t('docs.cache.heading') }}</h3>
        <div class="table-wrap">
          <table class="doc-table">
            <thead>
              <tr>
                <th>{{ t('docs.cache.colScene') }}</th>
                <th>{{ t('docs.cache.colPolicy') }}</th>
                <th>{{ t('docs.cache.colNote') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in CACHE_ROWS" :key="row.sceneKey">
                <td>{{ t(row.sceneKey) }}</td>
                <td><code class="cache-pill">{{ row.policy }}</code></td>
                <td>{{ t(row.noteKey) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="doc-footnote">{{ t('docs.cache.etagFoot') }}</p>
      </section>

      <!-- 6. Errors & Status Codes -->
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
              :aria-label="copiedKey === 'err400' ? t('docs.copiedCodeAria') : t('docs.copyCodeAria')"
              @click="copyText('err400', PROBLEM_DETAILS_SAMPLE)"
            >
              <Transition name="icon-swap" mode="out-in">
                <AppIcon v-if="copiedKey === 'err400'" key="ok" name="check" :size="14" class="icon-success" />
                <AppIcon v-else key="copy" name="copy" :size="14" />
              </Transition>
              <span>{{ copiedKey === 'err400' ? t('docs.copied') : t('docs.copy') }}</span>
            </button>
          </div>
          <pre class="code-viewer code-viewer-card"><code>{{ PROBLEM_DETAILS_SAMPLE }}</code></pre>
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
import {computed, onMounted, onUnmounted, reactive, ref, type ComponentPublicInstance} from 'vue';
import {useI18n, type MessageKey} from '../composables/i18n';
import AppIcon from './AppIcon.vue';

const {t} = useI18n();

interface ParamSpec {
  name: string;
  type: string;
  defaultVal: string;
  descKey: MessageKey;
  required?: boolean;
  location?: 'path' | 'header';
}

interface EndpointSpec {
  id: string;
  path: string;
  summaryKey: MessageKey;
  formatsCount: number;
  supportsExt: boolean;
  cacheBadge: string;
  noteKey?: MessageKey;
  params: readonly ParamSpec[];
  commonParams: readonly ParamSpec[];
  requestTemplate: (base: string) => string;
  compactPath: string;
  responseJson: string;
}

const TOC_ITEMS: ReadonlyArray<{id: string; labelKey: MessageKey}> = [
  {id: 'overview', labelKey: 'docs.toc.overview'},
  {id: 'endpoints', labelKey: 'docs.toc.endpoints'},
  {id: 'reference', labelKey: 'docs.toc.reference'},
  {id: 'negotiation', labelKey: 'docs.toc.negotiation'},
  {id: 'limits', labelKey: 'docs.toc.limits'},
  {id: 'errors', labelKey: 'docs.toc.errors'},
];

const QUICKSTART_TABS = [
  {id: 'curl', label: 'cURL'},
  {id: 'fetch', label: 'Fetch'},
  {id: 'python', label: 'Python'},
] as const;

type QuickLang = (typeof QUICKSTART_TABS)[number]['id'];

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

const SHARED_IF_NONE_MATCH: ParamSpec = {
  name: 'If-None-Match',
  type: 'ETag',
  defaultVal: '—',
  descKey: 'docs.p.ifNoneMatch',
  location: 'header',
};

const ENDPOINT_SPECS: readonly EndpointSpec[] = [
  {
    id: 'ep-daily',
    path: '/api/v1/daily',
    summaryKey: 'docs.ep.daily',
    formatsCount: 8,
    supportsExt: true,
    cacheBadge: 'midnight / 24h',
    params: [
      {name: 'date', type: 'YYYY-MM-DD', defaultVal: 'today', descKey: 'docs.p.date'},
      SHARED_FORMAT_PARAM,
      SHARED_IPA_PARAM,
      SHARED_EXAMPLES_PARAM,
    ],
    commonParams: [
      SHARED_INCLUDE_PARAM,
      SHARED_THEME_PARAM,
      SHARED_SELECT_PARAM,
      SHARED_IF_NONE_MATCH,
    ],
    compactPath: '/api/v1/daily',
    requestTemplate: (base) =>
      `# Today's edition (JSON)\ncurl -sS "${base}/api/v1/daily"\n\n# Historical date in Markdown\ncurl -sS "${base}/api/v1/daily.md?date=2026-12-01"`,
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
      "tags": ["ielts", "toefl", "gre"],
      "senses": [{ "pos": "n", "zh": "机缘巧合；意外发现珍奇事物的本领", "en": "happy chance discovery" }],
      "examples": [{ "en": "Finding that bookstore was pure serendipity.", "zh": "找到那家书店纯属机缘巧合。", "source": "curated_cc0", "license": "CC0-1.0" }]
    },
    "quote": {
      "en": "Fortune favors the prepared mind.",
      "zh": "机遇偏爱有准备的头脑。",
      "author": "Louis Pasteur",
      "category": "wisdom"
    }
  },
  "meta": {
    "dataset_version": 1,
    "server_date": "2026-12-06",
    "server_timezone": "Asia/Shanghai",
    "next_rollover_in_sec": 39600,
    "count": 1
  }
}`,
  },
  {
    id: 'ep-history',
    path: '/api/v1/daily/history',
    summaryKey: 'docs.ep.history',
    formatsCount: 5,
    supportsExt: true,
    cacheBadge: 'max-age=300',
    params: [
      {name: 'days', type: 'int 1–30', defaultVal: '7', descKey: 'docs.p.days'},
      {name: 'before', type: 'YYYY-MM-DD', defaultVal: 'today', descKey: 'docs.p.before'},
      {name: 'format', type: 'json|csv|xml|yaml|md', defaultVal: 'json', descKey: 'docs.p.formatHistory'},
      SHARED_IF_NONE_MATCH,
    ],
    commonParams: [],
    compactPath: '/api/v1/daily/history?days=5',
    requestTemplate: (base) =>
      `curl -sS "${base}/api/v1/daily/history?days=5"\ncurl -sS "${base}/api/v1/daily/history.csv?days=7"`,
    responseJson: `{
  "data": [
    { "date": "2026-12-06", "word": { "id": 1, "word": "serendipity", "cefr": "C1" }, "quote": { "author": "Louis Pasteur" } },
    { "date": "2026-12-05", "word": { "id": 2, "word": "ephemeral", "cefr": "C2" }, "quote": { "author": "Seneca" } }
  ],
  "meta": { "dataset_version": 1, "server_date": "2026-12-06", "count": 2 }
}`,
  },
  {
    id: 'ep-words-random',
    path: '/api/v1/words/random',
    summaryKey: 'docs.ep.randomWords',
    formatsCount: 8,
    supportsExt: true,
    cacheBadge: 'no-store / 24h',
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
      SHARED_IF_NONE_MATCH,
    ],
    compactPath: '/api/v1/words/random?count=3&cefr=C1,C2',
    requestTemplate: (base) =>
      `curl -sS "${base}/api/v1/words/random?count=3&cefr=C1,C2&pos=n,adj&tag=ielts&seed=study-01"`,
    responseJson: `{
  "data": [
    {
      "id": 4,
      "word": "pragmatic",
      "ipa": { "uk": "/præɡˈmæt.ɪk/", "us": "/præɡˈmæt̬.ɪk/" },
      "cefr": "C1",
      "senses": [{ "pos": "adj", "zh": "务实的；实用的", "en": "dealing with things sensibly and realistically" }]
    }
  ],
  "meta": { "dataset_version": 1, "seed": "study-01", "count": 1 }
}`,
  },
  {
    id: 'ep-quotes-random',
    path: '/api/v1/quotes/random',
    summaryKey: 'docs.ep.randomQuotes',
    formatsCount: 8,
    supportsExt: true,
    cacheBadge: 'no-store / 24h',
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
      SHARED_IF_NONE_MATCH,
    ],
    compactPath: '/api/v1/quotes/random?count=2&category=wisdom',
    requestTemplate: (base) =>
      `curl -sS "${base}/api/v1/quotes/random?count=2&category=wisdom&format=text"`,
    responseJson: `{
  "data": [
    {
      "en": "Simplicity is the ultimate sophistication.",
      "zh": "至繁归于至简。",
      "author": "Clare Boothe Luce",
      "category": "wisdom",
      "source": "wikiquote",
      "license": "CC-BY-SA-4.0"
    }
  ],
  "meta": { "dataset_version": 1, "count": 1 }
}`,
  },
  {
    id: 'ep-dictionary',
    path: '/api/v1/dictionary/{word}',
    summaryKey: 'docs.ep.dictionary',
    formatsCount: 6,
    supportsExt: true,
    cacheBadge: 'max-age=86400',
    noteKey: 'docs.ref.deprecatedAlias',
    params: [
      {name: 'word', type: 'string', defaultVal: '—', descKey: 'docs.p.wordPath', required: true, location: 'path'},
      {name: 'format', type: 'json|text|md|xml|yaml|svg', defaultVal: 'json', descKey: 'docs.p.formatDict'},
      SHARED_IPA_PARAM,
      SHARED_EXAMPLES_PARAM,
    ],
    commonParams: [
      SHARED_INCLUDE_PARAM,
      SHARED_THEME_PARAM,
      SHARED_IF_NONE_MATCH,
    ],
    compactPath: '/api/v1/dictionary/serendipity',
    requestTemplate: (base) =>
      `curl -sS "${base}/api/v1/dictionary/serendipity"\ncurl -sS "${base}/api/v1/dictionary/serendipity.yaml"`,
    responseJson: `{
  "data": {
    "id": 1,
    "word": "serendipity",
    "ipa": { "uk": "/ˌser.ənˈdɪp.ə.ti/", "us": "/ˌser.ənˈdɪp.ə.t̬i/" },
    "cefr": "C1",
    "cefr_source": "curated",
    "senses": [{ "pos": "n", "zh": "机缘巧合；意外发现珍奇事物的本领", "en": "happy chance discovery" }]
  },
  "meta": { "dataset_version": 1, "count": 1 }
}`,
  },
  {
    id: 'ep-meta',
    path: '/api/v1/meta',
    summaryKey: 'docs.ep.meta',
    formatsCount: 2,
    supportsExt: true,
    cacheBadge: 'max-age=60',
    params: [
      {name: 'format', type: 'json | yaml', defaultVal: 'json', descKey: 'docs.p.formatMeta'},
      SHARED_IF_NONE_MATCH,
    ],
    commonParams: [],
    compactPath: '/api/v1/meta',
    requestTemplate: (base) =>
      `curl -sS "${base}/api/v1/meta"\ncurl -sS "${base}/api/v1/meta.yaml"`,
    responseJson: `{
  "data": {
    "version": "v0.1.3",
    "dataset_version": 1,
    "server_date": "2026-12-06",
    "server_timezone": "Asia/Shanghai",
    "word_count": 3240,
    "example_count": 6480,
    "quote_count": 240,
    "supported_formats": ["json", "text", "csv", "xml", "yaml", "markdown", "svg", "js"]
  },
  "meta": { "dataset_version": 1, "server_date": "2026-12-06" }
}`,
  },
  {
    id: 'ep-probes',
    path: '/livez · /readyz',
    summaryKey: 'docs.ep.probes',
    formatsCount: 0,
    supportsExt: false,
    cacheBadge: 'no-store',
    noteKey: 'docs.ref.probesNote',
    params: [],
    commonParams: [],
    compactPath: '/readyz',
    requestTemplate: (base) =>
      `curl -sS "${base}/livez"\ncurl -sS "${base}/readyz"`,
    responseJson: `{
  "status": "ok",
  "version": "v0.1.3",
  "dataset_version": 1,
  "server_timezone": "Asia/Shanghai"
}`,
  },
];

const FORMAT_SPECS: ReadonlyArray<{
  name: string;
  aliases: string;
  accept: string;
  mime: string;
  noteKey: MessageKey;
}> = [
  {name: 'json', aliases: '', accept: 'application/json, text/html, */*', mime: 'application/json', noteKey: 'docs.fmt.json'},
  {name: 'text', aliases: 'txt, plain', accept: 'text/plain', mime: 'text/plain', noteKey: 'docs.fmt.text'},
  {name: 'csv', aliases: '', accept: 'text/csv', mime: 'text/csv', noteKey: 'docs.fmt.csv'},
  {name: 'xml', aliases: '', accept: 'application/xml, text/xml', mime: 'application/xml', noteKey: 'docs.fmt.xml'},
  {name: 'yaml', aliases: 'yml', accept: 'application/yaml, text/yaml', mime: 'application/yaml', noteKey: 'docs.fmt.yaml'},
  {name: 'markdown', aliases: 'md', accept: 'text/markdown', mime: 'text/markdown', noteKey: 'docs.fmt.markdown'},
  {name: 'svg', aliases: '', accept: 'image/svg+xml', mime: 'image/svg+xml', noteKey: 'docs.fmt.svg'},
  {name: 'js', aliases: 'javascript', accept: 'application/javascript', mime: 'application/javascript', noteKey: 'docs.fmt.js'},
];

const CACHE_ROWS: ReadonlyArray<{
  sceneKey: MessageKey;
  policy: string;
  noteKey: MessageKey;
}> = [
  {sceneKey: 'docs.cache.s1', policy: 'no-store', noteKey: 'docs.cache.n1'},
  {sceneKey: 'docs.cache.s2', policy: 'public, max-age=60', noteKey: 'docs.cache.n2'},
  {sceneKey: 'docs.cache.s3', policy: 'public, max-age=<rollover>', noteKey: 'docs.cache.n3'},
  {sceneKey: 'docs.cache.s4', policy: 'public, max-age=86400, immutable', noteKey: 'docs.cache.n4'},
  {sceneKey: 'docs.cache.s5', policy: 'public, max-age=60', noteKey: 'docs.cache.n5'},
  {sceneKey: 'docs.cache.s6', policy: 'public, max-age=300', noteKey: 'docs.cache.n6'},
  {sceneKey: 'docs.cache.s7', policy: 'no-store', noteKey: 'docs.cache.n7'},
  {sceneKey: 'docs.cache.s8', policy: 'public, max-age=86400', noteKey: 'docs.cache.n8'},
  {sceneKey: 'docs.cache.s9', policy: 'public, max-age=86400', noteKey: 'docs.cache.n9'},
];

const ERROR_ROWS: ReadonlyArray<{
  code: number;
  tone: 'warn' | 'danger';
  title: string;
  triggerKey: MessageKey;
  actionKey: MessageKey;
}> = [
  {code: 400, tone: 'warn', title: 'Invalid Query Parameter / Future Date Forbidden', triggerKey: 'docs.err.400.trigger', actionKey: 'docs.err.400.action'},
  {code: 404, tone: 'warn', title: 'Word Not Found', triggerKey: 'docs.err.404.trigger', actionKey: 'docs.err.404.action'},
  {code: 405, tone: 'warn', title: 'Method Not Allowed', triggerKey: 'docs.err.405.trigger', actionKey: 'docs.err.405.action'},
  {code: 406, tone: 'warn', title: 'Not Acceptable', triggerKey: 'docs.err.406.trigger', actionKey: 'docs.err.406.action'},
  {code: 429, tone: 'danger', title: 'Too Many Requests', triggerKey: 'docs.err.429.trigger', actionKey: 'docs.err.429.action'},
  {code: 500, tone: 'danger', title: 'Daily Resolution / Lookup Error', triggerKey: 'docs.err.500.trigger', actionKey: 'docs.err.500.action'},
  {code: 503, tone: 'danger', title: 'Database Unavailable / Snapshot Not Ready', triggerKey: 'docs.err.503.trigger', actionKey: 'docs.err.503.action'},
];

const RATE_LIMIT_429_SAMPLE = `HTTP/1.1 429 Too Many Requests
Content-Type: application/problem+json
Retry-After: 1
X-Request-ID: 8f3b2c9a1d4e7f0a
Access-Control-Allow-Origin: *
Access-Control-Expose-Headers: Retry-After, X-Request-ID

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

const sampleTabs = reactive<Record<string, 'request' | 'response'>>({});
const sampleOpen = reactive<Record<string, boolean>>({
  'ep-daily': true,
});

const quickTabButtons = new Map<QuickLang, HTMLButtonElement>();
let copyTimer: number | null = null;
let sectionObserver: IntersectionObserver | null = null;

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

function getSampleTab(epId: string): 'request' | 'response' {
  return sampleTabs[epId] ?? 'request';
}

function selectSampleTab(epId: string, tab: 'request' | 'response'): void {
  sampleTabs[epId] = tab;
  sampleOpen[epId] = true;
}

function isSampleOpen(epId: string): boolean {
  return Boolean(sampleOpen[epId]);
}

function toggleSampleOpen(epId: string): void {
  sampleOpen[epId] = !sampleOpen[epId];
}

function getActiveSampleCode(ep: EndpointSpec): string {
  return getSampleTab(ep.id) === 'response'
    ? ep.responseJson
    : ep.requestTemplate(apiOrigin.value);
}

function formatCompactRequest(ep: EndpointSpec): string {
  return `curl -sS "${apiOrigin.value}${ep.compactPath}"`;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function scrollToSection(id: string): void {
  activeSection.value = id;
  const el = document.getElementById(id);
  if (el && typeof el.scrollIntoView === 'function') {
    el.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'start',
    });
  }
}

function jumpToEndpoint(epId: string): void {
  activeSection.value = 'reference';
  sampleOpen[epId] = true;
  const el = document.getElementById(epId);
  if (el && typeof el.scrollIntoView === 'function') {
    el.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'start',
    });
  }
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

onMounted(() => {
  if (typeof IntersectionObserver === 'undefined') {
    return;
  }
  sectionObserver = new IntersectionObserver(
    (entries) => {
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
  if (copyTimer !== null) {
    window.clearTimeout(copyTimer);
  }
  if (sectionObserver) {
    sectionObserver.disconnect();
    sectionObserver = null;
  }
});
</script>
