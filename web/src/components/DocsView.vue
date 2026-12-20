<template>
  <div class="docs-layout api-workbench">
    <!-- Left Pane: Live Route Filter + Vertical Gliding Endpoint Rail -->
    <aside class="docs-toc api-sidebar" :aria-label="t('docs.tocAria')">
      <div class="api-filter-box">
        <AppIcon name="search" :size="14" />
        <input
          ref="routeFilterInputRef"
          v-model.trim="routeFilterQuery"
          type="search"
          class="api-filter-input"
          autocomplete="off"
          :placeholder="t('docs.filterPlaceholder')"
          :aria-label="t('docs.filterAria')"
        >
        <button
          v-if="routeFilterQuery"
          type="button"
          class="search-clear-btn"
          :aria-label="t('explore.clearSearchAria')"
          @click="clearRouteFilter"
        >
          <AppIcon name="x" :size="12" />
        </button>
      </div>

      <nav ref="routeTrackRef" class="toc-nav api-route-track">
        <span ref="routeGliderRef" class="fx-rail-glider" aria-hidden="true" />

        <template v-if="filteredGuideItems.length > 0">
          <div class="api-guide-heading">
            <span class="api-cat-title">{{ t('docs.navGuideGroup') }}</span>
            <span class="api-cat-count tabular-nums">{{ filteredGuideItems.length }}</span>
          </div>

          <button
            v-for="guide in filteredGuideItems"
            :id="`nav-${guide.id}`"
            :key="guide.id"
            :ref="(el) => setRouteBtnRef(guide.id, el)"
            type="button"
            class="api-route-btn"
            :class="{'is-active': activePane === guide.id}"
            :data-guide-id="guide.id"
            :aria-current="activePane === guide.id ? 'page' : undefined"
            @click="selectPane(guide.id)"
          >
            <component
              :is="guide.icon"
              class="app-icon"
              :size="14"
              :stroke-width="1.85"
              aria-hidden="true"
            />
            <span class="api-route-label">{{ t(guide.labelKey) }}</span>
          </button>
        </template>

        <template v-for="group in filteredEndpointGroups" :key="group.id">
          <div class="api-cat-heading" :data-category="group.id">
            <span class="api-cat-title">{{ t(group.labelKey) }}</span>
            <span class="api-cat-count tabular-nums">{{ group.endpoints.length }}</span>
          </div>

          <button
            v-for="ep in group.endpoints"
            :id="`nav-${ep.id}`"
            :key="ep.id"
            :ref="(el) => setRouteBtnRef(ep.id, el)"
            type="button"
            class="api-route-btn"
            :class="{'is-active': activePane === ep.id}"
            :data-route-id="ep.id"
            :data-route-category="ep.category"
            :aria-current="activePane === ep.id ? 'page' : undefined"
            @click="selectPane(ep.id)"
          >
            <span class="api-route-method">GET</span>
            <span class="api-route-path">{{ shortRoutePath(ep.path) }}</span>
          </button>
        </template>

        <p v-if="filteredEndpoints.length === 0 && filteredGuideItems.length === 0" class="endpoint-note api-filter-empty">
          {{ t('docs.filterEmpty') }}
        </p>
      </nav>

      <div class="api-sidebar-foot">
        <a
          class="toc-spec-link"
          href="/openapi.yaml"
          target="_blank"
          rel="noopener noreferrer"
          :title="t('docs.openapiLink')"
        >
          <span class="toc-spec-link-label">
            <AppIcon name="file-code" :size="13" />
            <span>OpenAPI 3.1</span>
          </span>
          <span class="toc-spec-link-meta">
            <span class="toc-spec-ext">YAML</span>
            <ExternalLink class="app-icon" :size="11" :stroke-width="1.85" aria-hidden="true" />
          </span>
        </a>
      </div>
    </aside>

    <!-- Right Pane: Single-Focus Developer Workbench with 155ms Optical Cross-Fade -->
    <div class="docs-main api-pane">
      <Transition
        name="api-optical-fade"
        mode="out-in"
        @after-leave="onPaneAfterLeave"
        @enter="onPaneEnter"
      >
        <!-- Mode A: Focused Endpoint Studio -->
        <article
          v-if="activeEndpoint"
          :id="activeEndpoint.id"
          :key="activeEndpoint.id"
          class="api-pane api-pane-endpoint"
        >
          <!-- Command Bar: Method + Highlighted Path + RPS Quota Pill + Copyable URL -->
          <header class="api-cmd-card">
            <div class="doc-section-head">
              <div class="endpoint-head-main">
                <div class="endpoint-route-line">
                  <span class="method-badge">GET</span>
                  <code class="endpoint-path">
                    <span class="path-prefix">/api/v1</span><template v-for="(seg, sIdx) in splitEndpointPath(activeEndpoint.path)" :key="sIdx"><span v-if="seg.param" class="path-param">{{ seg.text }}</span><template v-else>{{ seg.text }}</template></template>
                  </code>
                </div>
                <p class="endpoint-summary">{{ t(activeEndpoint.summaryKey) }}</p>
              </div>
              <div class="endpoint-head-meta">
                <span class="api-cat-badge">{{ getCategoryLabel(activeEndpoint.category) }}</span>
                <span class="api-quota-pill tabular-nums">
                  <AppIcon name="clock" :size="12" />
                  <span>{{ endpointQuotaText(activeEndpoint) }}</span>
                </span>
                <span class="endpoint-param-badge tabular-nums">
                  {{ formatParamCount(activeEndpoint) }}
                </span>
              </div>
            </div>

            <div class="api-cmd-urlbar">
              <code class="api-url-mono">{{ apiOrigin }}{{ activeEndpoint.path }}</code>
              <CopyMorphButton
                class="copy-btn"
                :status="copyStatus(`url-${activeEndpoint.id}`)"
                :aria-label="copyAriaLabel(`url-${activeEndpoint.id}`, 'base')"
                :idle-text="t('docs.copy')"
                :copied-text="t('docs.copied')"
                :failed-text="t('docs.copyFailed')"
                @copy="copyText(`url-${activeEndpoint.id}`, `${apiOrigin}${activeEndpoint.path}`)"
              />
            </div>

            <p v-if="activeEndpoint.noteKey" class="endpoint-note">
              {{ t(activeEndpoint.noteKey) }}
            </p>
          </header>

          <!-- Untruncated Parameter Schema Cards -->
          <section class="api-cmd-card" :aria-label="t('docs.ref.colParam')">
            <div class="doc-section-head param-card-head">
              <span class="filter-field-label">{{ t('docs.ref.colParam') }}</span>
              <span class="param-whitelist-hint">{{ t('docs.ref.whitelistNote') }}</span>
            </div>

            <div class="api-param-list">
              <div
                v-for="p in activeEndpoint.params"
                :key="p.name"
                class="api-param-row"
              >
                <div class="api-param-head">
                  <code class="param-code">{{ p.name }}</code>
                  <span v-if="p.location" class="param-loc-tag">{{ p.location }}</span>
                  <span v-if="p.required" class="param-req-tag">{{ t('docs.ref.required') }}</span>
                  <code class="type-code">{{ p.type }}</code>
                  <code v-if="p.defaultVal !== '—'" class="default-code">= {{ p.defaultVal }}</code>
                </div>
                <p class="api-param-desc">{{ t(p.descKey) }}</p>
              </div>
            </div>

            <details v-if="activeEndpoint.commonParams.length > 0" class="common-params-details">
              <summary class="common-params-summary">
                <span>{{ t('docs.ref.commonParamsToggle', {n: activeEndpoint.commonParams.length}) }}</span>
                <AppIcon name="chevron-down" :size="14" class="disclosure-chevron" />
              </summary>
              <div class="api-param-list">
                <div
                  v-for="p in activeEndpoint.commonParams"
                  :key="p.name"
                  class="api-param-row"
                >
                  <div class="api-param-head">
                    <code class="param-code">{{ p.name }}</code>
                    <span v-if="p.location" class="param-loc-tag">{{ p.location }}</span>
                    <code class="type-code">{{ p.type }}</code>
                    <code v-if="p.defaultVal !== '—'" class="default-code">= {{ p.defaultVal }}</code>
                  </div>
                  <p class="api-param-desc">{{ t(p.descKey) }}</p>
                </div>
              </div>
            </details>
          </section>

          <!-- Multi-Language Request & Status-Code Response IDE -->
          <section class="sample-section">
            <div class="sample-switch-bar" role="tablist" :aria-label="t('docs.ref.sampleTabsAria')">
              <button
                :id="`${activeEndpoint.id}-tab-request`"
                :ref="(el) => activeEndpoint && setSampleTabRef(activeEndpoint.id, 'request', el)"
                type="button"
                role="tab"
                class="sample-switch-btn sample-switch-btn-request"
                :class="{'is-active': getSampleTab(activeEndpoint.id) === 'request'}"
                :aria-selected="getSampleTab(activeEndpoint.id) === 'request'"
                :aria-controls="`${activeEndpoint.id}-sample-panel`"
                :tabindex="getSampleTab(activeEndpoint.id) === 'request' ? 0 : -1"
                @click="selectSampleTab(activeEndpoint.id, 'request')"
                @keydown="onSampleTabKeydown($event, activeEndpoint.id, 0)"
              >
                <Send class="app-icon" :size="14" :stroke-width="1.85" aria-hidden="true" />
                <span>{{ t('docs.ref.tabRequest') }}</span>
              </button>
              <button
                :id="`${activeEndpoint.id}-tab-response`"
                :ref="(el) => activeEndpoint && setSampleTabRef(activeEndpoint.id, 'response', el)"
                type="button"
                role="tab"
                class="sample-switch-btn sample-switch-btn-response"
                :class="{'is-active': getSampleTab(activeEndpoint.id) === 'response'}"
                :aria-selected="getSampleTab(activeEndpoint.id) === 'response'"
                :aria-controls="`${activeEndpoint.id}-sample-panel`"
                :tabindex="getSampleTab(activeEndpoint.id) === 'response' ? 0 : -1"
                @click="selectSampleTab(activeEndpoint.id, 'response')"
                @keydown="onSampleTabKeydown($event, activeEndpoint.id, 1)"
              >
                <Braces class="app-icon" :size="14" :stroke-width="1.85" aria-hidden="true" />
                <span>{{ t('docs.ref.tabResponse') }}</span>
              </button>
            </div>

            <div
              :id="`${activeEndpoint.id}-sample-panel`"
              role="tabpanel"
              :aria-labelledby="`${activeEndpoint.id}-tab-${getSampleTab(activeEndpoint.id)}`"
              class="api-ide-card sample-code-card"
              :class="getSampleTab(activeEndpoint.id) === 'response' ? 'sample-code-response' : 'sample-code-request'"
            >
              <div class="api-ide-head">
                <!-- Request Mode: Horizontal Glider across cURL | Fetch | Python | Go -->
                <div
                  v-if="getSampleTab(activeEndpoint.id) === 'request'"
                  ref="ideLangTrackRef"
                  class="seg-track ide-lang-tabs"
                  role="group"
                  :aria-label="t('docs.codeTabsAria')"
                >
                  <span ref="ideLangGliderRef" class="fx-glider" aria-hidden="true" />
                  <button
                    v-for="tab in CODE_LANG_TABS"
                    :key="tab.id"
                    :ref="(el) => setIdeLangBtnRef(tab.id, el)"
                    type="button"
                    class="seg-btn code-tab"
                    :class="{'is-active': getEndpointRequestLang(activeEndpoint.id) === tab.id}"
                    :data-sample-lang="tab.id"
                    :aria-pressed="getEndpointRequestLang(activeEndpoint.id) === tab.id"
                    @click="selectEndpointRequestLang(activeEndpoint.id, tab.id)"
                  >
                    {{ tab.label }}
                  </button>
                </div>

                <!-- Response Mode: Clickable 200 Variants + RFC 9457 Status Previews -->
                <div
                  v-else
                  class="status-pill-row"
                  role="group"
                  :aria-label="t('docs.statusPreviewAria')"
                >
                  <template v-if="activeEndpoint.responseVariants">
                    <button
                      v-for="variant in activeEndpoint.responseVariants"
                      :key="variant.id"
                      type="button"
                      class="status-tab-btn"
                      :class="{'is-active': getEndpointStatusTab(activeEndpoint) === variant.id}"
                      :data-response-variant="variant.id"
                      :aria-pressed="getEndpointStatusTab(activeEndpoint) === variant.id"
                      @click="selectEndpointStatusTab(activeEndpoint.id, variant.id)"
                    >
                      <span class="code-status-dot dot-emerald" aria-hidden="true" />
                      <span>200 · {{ t(variant.labelKey) }}</span>
                    </button>
                  </template>
                  <button
                    v-else
                    type="button"
                    class="status-tab-btn"
                    :class="{'is-active': getEndpointStatusTab(activeEndpoint) === '200'}"
                    data-status-code="200"
                    :aria-pressed="getEndpointStatusTab(activeEndpoint) === '200'"
                    @click="selectEndpointStatusTab(activeEndpoint.id, '200')"
                  >
                    <span class="code-status-dot dot-emerald" aria-hidden="true" />
                    <span>200 OK</span>
                  </button>

                  <button
                    v-for="errTab in getEndpointErrorTabs(activeEndpoint)"
                    :key="errTab.id"
                    type="button"
                    class="status-tab-btn"
                    :class="{'is-active': getEndpointStatusTab(activeEndpoint) === errTab.id}"
                    :data-status-code="errTab.id"
                    :aria-pressed="getEndpointStatusTab(activeEndpoint) === errTab.id"
                    @click="selectEndpointStatusTab(activeEndpoint.id, errTab.id)"
                  >
                    <span>{{ errTab.label }}</span>
                  </button>
                </div>

                <CopyMorphButton
                  class="btn-code-copy"
                  :status="copyStatus(`ep-${activeEndpoint.id}`)"
                  :aria-label="copyAriaLabel(`ep-${activeEndpoint.id}`, 'code')"
                  :idle-text="t('docs.copy')"
                  :copied-text="t('docs.copied')"
                  :failed-text="t('docs.copyFailed')"
                  @copy="copyText(`ep-${activeEndpoint.id}`, getActiveSampleCode(activeEndpoint))"
                />
              </div>

              <Transition name="api-optical-fade" mode="out-in">
                <CodeBlock
                  :key="getActiveSampleKey(activeEndpoint)"
                  :code="getActiveSampleCode(activeEndpoint)"
                  :language="getActiveSampleLanguage(activeEndpoint)"
                  viewer-class="code-viewer-sample"
                />
              </Transition>
            </div>
          </section>
        </article>

        <!-- Mode B1: Quickstart & Categorized API Directory -->
        <div
          v-else-if="activePane === 'quickstart'"
          id="quickstart"
          key="quickstart"
          class="api-pane api-pane-guide"
        >
          <section id="overview" class="api-cmd-card" aria-labelledby="doc-overview-title">
            <div class="doc-section-head">
              <h2 id="doc-overview-title" class="doc-section-title">{{ t('docs.overview.title') }}</h2>
              <div class="doc-pills">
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

            <div class="api-cmd-urlbar baseurl-bar">
              <code class="api-url-mono baseurl-value">{{ apiOrigin }}</code>
              <CopyMorphButton
                class="copy-btn"
                :status="copyStatus('base')"
                :aria-label="copyAriaLabel('base', 'base')"
                :idle-text="t('docs.copy')"
                :copied-text="t('docs.copied')"
                :failed-text="t('docs.copyFailed')"
                @copy="copyText('base', apiOrigin)"
              />
            </div>

            <div class="api-ide-card">
              <div class="api-ide-head">
                <div
                  ref="quickTrackRef"
                  class="seg-track code-tabs"
                  role="tablist"
                  :aria-label="t('docs.codeTabsAria')"
                >
                  <span ref="quickGliderRef" class="fx-glider" aria-hidden="true" />
                  <button
                    v-for="(tab, idx) in CODE_LANG_TABS"
                    :id="`quickstart-tab-${tab.id}`"
                    :key="tab.id"
                    :ref="(el) => setQuickTabRef(tab.id, el)"
                    type="button"
                    role="tab"
                    class="seg-btn code-tab"
                    :class="{'is-active': quickLang === tab.id}"
                    aria-controls="quickstart-code-panel"
                    :aria-selected="quickLang === tab.id"
                    :tabindex="quickLang === tab.id ? 0 : -1"
                    @click="selectQuickLang(tab.id)"
                    @keydown="onQuickTabKeydown($event, idx)"
                  >
                    {{ tab.label }}
                  </button>
                </div>
                <CopyMorphButton
                  class="btn-code-copy"
                  :status="copyStatus('quick')"
                  :aria-label="copyAriaLabel('quick', 'code')"
                  :idle-text="t('docs.copy')"
                  :copied-text="t('docs.copied')"
                  :failed-text="t('docs.copyFailed')"
                  @copy="copyText('quick', quickstartCode)"
                />
              </div>
              <Transition name="api-optical-fade" mode="out-in">
                <CodeBlock
                  id="quickstart-code-panel"
                  :key="quickLang"
                  role="tabpanel"
                  tabindex="0"
                  :aria-labelledby="`quickstart-tab-${quickLang}`"
                  :code="quickstartCode"
                  :language="langToHighlight(quickLang)"
                  viewer-class="code-viewer-card"
                />
              </Transition>
            </div>
          </section>

          <section id="catalog" class="api-cmd-card" aria-labelledby="doc-catalog-title">
            <div class="doc-section-head">
              <h2 id="doc-catalog-title" class="doc-section-title">{{ t('docs.catalog.title') }}</h2>
            </div>

            <div class="api-catalog-grid">
              <div
                v-for="group in allEndpointGroups"
                :key="group.id"
                class="api-catalog-card"
                :data-catalog-group="group.id"
              >
                <div class="api-catalog-card-head">
                  <span class="api-catalog-card-title">{{ t(group.labelKey) }}</span>
                  <span class="api-cat-count tabular-nums">{{ group.endpoints.length }}</span>
                </div>
                <div class="api-catalog-list">
                  <button
                    v-for="ep in group.endpoints"
                    :key="ep.id"
                    type="button"
                    class="api-catalog-item"
                    :data-catalog-route="ep.id"
                    @click="selectPane(ep.id)"
                  >
                    <span class="api-catalog-item-route">
                      <span class="api-route-method">GET</span>
                      <code class="api-catalog-path">{{ shortRoutePath(ep.path) }}</code>
                    </span>
                    <span class="api-catalog-desc">{{ t(ep.summaryKey) }}</span>
                  </button>
                </div>
              </div>
            </div>
          </section>
        </div>

        <!-- Mode B2: Rate Limiting -->
        <section
          v-else-if="activePane === 'limits'"
          id="limits"
          key="limits"
          class="api-pane api-pane-guide"
          aria-labelledby="doc-limits-title"
        >
          <div class="api-cmd-card">
            <div class="doc-section-head">
              <h2 id="doc-limits-title" class="doc-section-title">{{ t('docs.limits.title') }}</h2>
            </div>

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
          </div>

          <div class="api-ide-card guide-code-card">
            <div class="api-ide-head">
              <span class="code-card-label">HTTP/1.1 429 Too Many Requests</span>
              <CopyMorphButton
                class="btn-code-copy"
                :status="copyStatus('429')"
                :aria-label="copyAriaLabel('429', 'code')"
                :idle-text="t('docs.copy')"
                :copied-text="t('docs.copied')"
                :failed-text="t('docs.copyFailed')"
                @copy="copyText('429', RATE_LIMIT_429_SAMPLE)"
              />
            </div>
            <CodeBlock
              :code="RATE_LIMIT_429_SAMPLE"
              language="http"
              viewer-class="code-viewer-card guide-code-viewer"
            />
          </div>
        </section>

        <!-- Mode B3: Error Status Codes -->
        <section
          v-else
          id="errors"
          key="errors"
          class="api-pane api-pane-guide"
          aria-labelledby="doc-errors-title"
        >
          <div class="api-cmd-card">
            <div class="doc-section-head">
              <h2 id="doc-errors-title" class="doc-section-title">{{ t('docs.errors.title') }}</h2>
            </div>

            <div class="table-wrap">
              <table class="doc-table api-error-table" role="table" aria-labelledby="doc-errors-title">
                <thead role="rowgroup">
                  <tr role="row">
                    <th role="columnheader">{{ t('docs.errors.colCode') }}</th>
                    <th role="columnheader">{{ t('docs.errors.colTitle') }}</th>
                    <th role="columnheader">{{ t('docs.errors.colTrigger') }}</th>
                    <th role="columnheader">{{ t('docs.errors.colAction') }}</th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  <tr v-for="err in ERROR_ROWS" :key="err.code" role="row">
                    <td role="cell">
                      <span class="http-code-badge tabular-nums" :class="`http-code-${err.tone}`">
                        {{ err.code }}
                      </span>
                    </td>
                    <td role="cell"><code class="type-code">{{ err.title }}</code></td>
                    <td role="cell" :data-label="t('docs.errors.colTrigger')">{{ t(err.triggerKey) }}</td>
                    <td role="cell" :data-label="t('docs.errors.colAction')">{{ t(err.actionKey) }}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          <div class="api-ide-card guide-code-card">
            <div class="api-ide-head">
              <span class="code-card-label">{{ t('docs.errors.sampleLabel') }}</span>
              <CopyMorphButton
                class="btn-code-copy"
                :status="copyStatus('err400')"
                :aria-label="copyAriaLabel('err400', 'code')"
                :idle-text="t('docs.copy')"
                :copied-text="t('docs.copied')"
                :failed-text="t('docs.copyFailed')"
                @copy="copyText('err400', PROBLEM_DETAILS_SAMPLE)"
              />
            </div>
            <CodeBlock
              :code="PROBLEM_DETAILS_SAMPLE"
              language="json"
              viewer-class="code-viewer-card guide-code-viewer"
            />
          </div>
        </section>
      </Transition>
    </div>
  </div>
</template>

<script setup lang="ts">
import {
  AlertCircle,
  Braces,
  ExternalLink,
  Gauge,
  Send,
  Terminal,
} from '@lucide/vue';
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  reactive,
  ref,
  watch,
  type Component,
  type ComponentPublicInstance,
} from 'vue';
import {useI18n, type MessageKey} from '../composables/i18n';
import {syncGliderTrack} from '../composables/motion';
import AppIcon from './AppIcon.vue';
import CodeBlock, {type CodeLanguage} from './CodeBlock.vue';
import CopyMorphButton from './CopyMorphButton.vue';

const i18n = useI18n();
const {t} = i18n;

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

const CODE_LANG_TABS = [
  {id: 'curl', label: 'cURL'},
  {id: 'fetch', label: 'Fetch'},
  {id: 'python', label: 'Python'},
  {id: 'go', label: 'Go'},
] as const;

type QuickLang = (typeof CODE_LANG_TABS)[number]['id'];

const SAMPLE_TABS = ['request', 'response'] as const;
type SampleTab = (typeof SAMPLE_TABS)[number];

type GuidePaneId = 'quickstart' | 'limits' | 'errors';

interface GuideNavSpec {
  id: GuidePaneId;
  labelKey: MessageKey;
  icon: Component;
  keywords: readonly string[];
}

const GUIDE_ITEMS: readonly GuideNavSpec[] = [
  {
    id: 'quickstart',
    labelKey: 'docs.navQuickstart',
    icon: Terminal,
    keywords: ['quickstart', 'overview', 'base url', 'curl', 'fetch', 'python', 'go', '快速上手', '概览'],
  },
  {
    id: 'limits',
    labelKey: 'docs.navLimits',
    icon: Gauge,
    keywords: ['rate', 'limit', '429', 'retry-after', 'quota', '限流', '限速', '频率'],
  },
  {
    id: 'errors',
    labelKey: 'docs.navErrors',
    icon: AlertCircle,
    keywords: ['error', 'status', '400', '404', '405', '406', '409', '500', '503', '错误', '状态码', '报错'],
  },
];

const GUIDE_PANE_IDS = new Set<string>(GUIDE_ITEMS.map((g) => g.id));

type EndpointCategoryId = 'daily' | 'practice' | 'dictionary' | 'system';

interface EndpointCategorySpec {
  id: EndpointCategoryId;
  labelKey: MessageKey;
}

interface EndpointCategoryGroup extends EndpointCategorySpec {
  endpoints: readonly EndpointSpec[];
}

const ENDPOINT_CATEGORIES: readonly EndpointCategorySpec[] = [
  {id: 'daily', labelKey: 'docs.cat.daily'},
  {id: 'practice', labelKey: 'docs.cat.practice'},
  {id: 'dictionary', labelKey: 'docs.cat.dictionary'},
  {id: 'system', labelKey: 'docs.cat.system'},
];

const CATEGORY_LABEL_MAP: Readonly<Record<EndpointCategoryId, MessageKey>> = {
  daily: 'docs.cat.daily',
  practice: 'docs.cat.practice',
  dictionary: 'docs.cat.dictionary',
  system: 'docs.cat.system',
};

interface EndpointSpec {
  id: string;
  category: EndpointCategoryId;
  path: string;
  sampleUrlPath: string;
  summaryKey: MessageKey;
  noteKey?: MessageKey;
  quotaTier: 'standard' | 'search';
  params: readonly ParamSpec[];
  commonParams: readonly ParamSpec[];
  requestTemplate: (base: string) => string;
  requestExamples?: Readonly<Record<QuickLang, (base: string) => string>>;
  responseJson: string;
  responseVariants?: readonly EndpointResponseVariant[];
  errorSamples: Readonly<Record<string, string>>;
}

function problemJson(status: number, title: string, detail: string): string {
  return JSON.stringify(
    {
      type: 'about:blank',
      title,
      status,
      detail,
    },
    null,
    2,
  );
}

const PROBLEM_DETAILS_SAMPLE = problemJson(
  400,
  'Future Date Forbidden',
  'requested date 2099-01-01 exceeds server local date 2026-12-06 (Asia/Shanghai)',
);

const PROBLEM_404_WORD_SAMPLE = problemJson(
  404,
  'Word Not Found',
  'no entry matched "nonexistent"',
);

const PROBLEM_409_SAMPLE = problemJson(
  409,
  'Quiz Revision Changed',
  'the requested quiz revision does not match the current dataset',
);

const PROBLEM_429_JSON_SAMPLE = problemJson(
  429,
  'Too Many Requests',
  'rate limit exceeded at gateway; respect Retry-After',
);

const PROBLEM_503_DATASET_SAMPLE = problemJson(
  503,
  'Dataset Not Ready',
  'The service is temporarily unavailable.',
);

const PROBLEM_503_SNAPSHOT_SAMPLE = problemJson(
  503,
  'Snapshot Not Ready',
  'lexical snapshot is not initialized',
);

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
    category: 'daily',
    path: '/api/v1/daily',
    sampleUrlPath: '/api/v1/daily.json',
    summaryKey: 'docs.ep.daily',
    quotaTier: 'standard',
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
      `# Today's word (explicit .json is CDN-cacheable)\ncurl -sS "${base}/api/v1/daily.json"\n\n# Historical date in Markdown (or negotiate via Accept header)\ncurl -sS "${base}/api/v1/daily.md?date=2026-12-01"\ncurl -sS -H "Accept: text/markdown" "${base}/api/v1/daily?date=2026-12-01"`,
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
    "next_rollover_at": "2026-12-07T00:00:00+08:00",
    "count": 1,
    "license_notice": "ECDICT (MIT); Kaikki.org/Wiktionary (CC BY-SA 4.0); Open English WordNet (CC BY 4.0); CEFR-J Vocabulary Profile v1.5 (Tono Lab, attribution required); Octanove C1/C2 (CC BY-SA 4.0); NGSL 1.2 (CC BY-SA 4.0); Tatoeba/ManyThings.org (CC BY 2.0 FR); CC-CEDICT (CC BY-SA 4.0); chinese-poetry (MIT); Legge's Analects via Standard Ebooks (public domain/CC0); Wikiquote (CC BY-SA 4.0); curated CC0/public-domain entries. Per-record license and attribution fields take precedence."
  }
}`,
    errorSamples: {
      '400': PROBLEM_DETAILS_SAMPLE,
      '429': PROBLEM_429_JSON_SAMPLE,
      '503': PROBLEM_503_DATASET_SAMPLE,
    },
  },
  {
    id: 'ep-history',
    category: 'daily',
    path: '/api/v1/daily/history',
    sampleUrlPath: '/api/v1/daily/history.json?days=7',
    summaryKey: 'docs.ep.history',
    quotaTier: 'standard',
    params: [
      {name: 'days', type: 'int 1–30', defaultVal: '7', descKey: 'docs.p.days'},
      {name: 'before', type: 'YYYY-MM-DD', defaultVal: 'today', descKey: 'docs.p.before'},
      {name: 'format', type: 'json|csv|xml|yaml|markdown', defaultVal: 'json', descKey: 'docs.p.formatHistory'},
    ],
    commonParams: [],
    requestTemplate: (base) =>
      `curl -sS "${base}/api/v1/daily/history.json?days=1"\ncurl -sS "${base}/api/v1/daily/history.csv?days=7"`,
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
    errorSamples: {
      '400': problemJson(400, 'Invalid Before Parameter', 'before must be YYYY-MM-DD not exceeding server local date'),
      '429': PROBLEM_429_JSON_SAMPLE,
      '503': PROBLEM_503_DATASET_SAMPLE,
    },
  },
  {
    id: 'ep-calendar',
    category: 'daily',
    path: '/api/v1/daily/calendar',
    sampleUrlPath: '/api/v1/daily/calendar.json?month=2026-12',
    summaryKey: 'docs.ep.calendar',
    quotaTier: 'standard',
    params: [
      {name: 'month', type: 'YYYY-MM', defaultVal: 'current', descKey: 'docs.p.month'},
      {name: 'format', type: 'json|csv|yaml', defaultVal: 'json', descKey: 'docs.p.formatCalendar'},
    ],
    commonParams: [],
    requestTemplate: (base) =>
      `curl -sS "${base}/api/v1/daily/calendar.json?month=2026-12"\ncurl -sS "${base}/api/v1/daily/calendar.csv?month=2026-11"`,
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
    errorSamples: {
      '400': problemJson(400, 'Invalid Month Parameter', 'month must be YYYY-MM not exceeding server local month'),
      '429': PROBLEM_429_JSON_SAMPLE,
      '503': PROBLEM_503_DATASET_SAMPLE,
    },
  },
  {
    id: 'ep-words-random',
    category: 'practice',
    path: '/api/v1/words/random',
    sampleUrlPath: '/api/v1/words/random?count=1&cefr=C1,C2&pos=n,adj&tag=ielts&seed=study-01',
    summaryKey: 'docs.ep.randomWords',
    quotaTier: 'standard',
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
    errorSamples: {
      '400': problemJson(400, 'Invalid Count Parameter', 'parameter count must be an integer between 1 and 50'),
      '429': PROBLEM_429_JSON_SAMPLE,
      '503': PROBLEM_503_DATASET_SAMPLE,
    },
  },
  {
    id: 'ep-quiz',
    category: 'practice',
    path: '/api/v1/quiz',
    sampleUrlPath: '/api/v1/quiz?seed=0123456789abcdef0123456789abcdef&diff=3&tag=cet4,cet6&count=3',
    summaryKey: 'docs.ep.quiz',
    noteKey: 'docs.ref.quizNote',
    quotaTier: 'standard',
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
      go: (base) =>
        `package main\n\nimport (\n\t"io"\n\t"net/http"\n\t"net/url"\n)\n\nfunc main() {\n\t// Random mode (JSON only)\n\trandomResp, _ := http.Get("${base}/api/v1/quiz?seed=0123456789abcdef0123456789abcdef&diff=3&tag=cet4,cet6&count=3")\n\tdefer randomResp.Body.Close()\n\t_, _ = io.ReadAll(randomResp.Body)\n\n\t// Review mode (verbatim word= params)\n\tq := url.Values{"seed": {"0123456789abcdef0123456789abcdef"}, "word": {"harbor", "Xerox", "zyzzyvas", "the"}}\n\treviewResp, _ := http.Get("${base}/api/v1/quiz?" + q.Encode())\n\tdefer reviewResp.Body.Close()\n}`,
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
    errorSamples: {
      '400': problemJson(400, 'Invalid Query Parameter', 'seed must be 32 lowercase hexadecimal digits'),
      '409': PROBLEM_409_SAMPLE,
      '429': PROBLEM_429_JSON_SAMPLE,
      '503': PROBLEM_503_DATASET_SAMPLE,
    },
  },
  {
    id: 'ep-quotes-random',
    category: 'practice',
    path: '/api/v1/quotes/random',
    sampleUrlPath: '/api/v1/quotes/random?count=1&category=quote',
    summaryKey: 'docs.ep.randomQuotes',
    quotaTier: 'standard',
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
    errorSamples: {
      '400': problemJson(400, 'Invalid Count Parameter', 'parameter count must be an integer between 1 and 20'),
      '429': PROBLEM_429_JSON_SAMPLE,
      '503': PROBLEM_503_DATASET_SAMPLE,
    },
  },
  {
    id: 'ep-dictionary-search',
    category: 'dictionary',
    path: '/api/v1/dictionary',
    sampleUrlPath: '/api/v1/dictionary?q=ser&limit=5',
    summaryKey: 'docs.ep.dictionarySearch',
    noteKey: 'docs.ref.searchNote',
    quotaTier: 'search',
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
    errorSamples: {
      '400': problemJson(400, 'Invalid Query Parameter', 'q must contain at least 3 letters'),
      '429': PROBLEM_429_JSON_SAMPLE,
      '503': PROBLEM_503_DATASET_SAMPLE,
    },
  },
  {
    id: 'ep-dictionary',
    category: 'dictionary',
    path: '/api/v1/dictionary/{word}',
    sampleUrlPath: '/api/v1/dictionary/serendipity.json',
    summaryKey: 'docs.ep.dictionary',
    noteKey: 'docs.ref.deprecatedAlias',
    quotaTier: 'standard',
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
      `curl -sS "${base}/api/v1/dictionary/serendipity.json"\ncurl -sS "${base}/api/v1/dictionary/serendipity.yaml"`,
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
    errorSamples: {
      '400': problemJson(400, 'Unsupported Format', 'unsupported format parameter: "csv"'),
      '404': PROBLEM_404_WORD_SAMPLE,
      '429': PROBLEM_429_JSON_SAMPLE,
      '503': PROBLEM_503_DATASET_SAMPLE,
    },
  },
  {
    id: 'ep-meta',
    category: 'system',
    path: '/api/v1/meta',
    sampleUrlPath: '/api/v1/meta.json',
    summaryKey: 'docs.ep.meta',
    quotaTier: 'standard',
    params: [
      {name: 'format', type: 'json | yaml', defaultVal: 'json', descKey: 'docs.p.formatMeta'},
    ],
    commonParams: [],
    requestTemplate: (base) =>
      `curl -sS "${base}/api/v1/meta.json"\ncurl -sS "${base}/api/v1/meta.yaml"`,
    responseJson: `{
  "data": {
    "service": "open-daily-english",
    "version": "v0.2.5",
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
    errorSamples: {
      '400': problemJson(400, 'Unsupported Format', 'unsupported format parameter: "csv"'),
      '429': PROBLEM_429_JSON_SAMPLE,
      '503': PROBLEM_503_SNAPSHOT_SAMPLE,
    },
  },
  {
    id: 'ep-stats',
    category: 'system',
    path: '/api/v1/stats',
    sampleUrlPath: '/api/v1/stats.json?range=7d',
    summaryKey: 'docs.ep.stats',
    noteKey: 'docs.ref.statsNote',
    quotaTier: 'standard',
    params: [
      {name: 'range', type: '24h..1y | today..year', defaultVal: '7d', descKey: 'docs.p.range'},
      {name: 'format', type: 'json | yaml', defaultVal: 'json', descKey: 'docs.p.formatStats'},
    ],
    commonParams: [],
    requestTemplate: (base) =>
      `# Default 7-day rolling window (JSON)\ncurl -sS "${base}/api/v1/stats.json"\n\n# 30-day window in YAML\ncurl -sS "${base}/api/v1/stats.yaml?range=30d"`,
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
    errorSamples: {
      '400': problemJson(
        400,
        'Invalid Range Parameter',
        'range must be one of: 24h, 3d, 7d, 14d, 30d, 90d, 180d, 1y, year, today, week, month',
      ),
      '429': PROBLEM_429_JSON_SAMPLE,
      '503': PROBLEM_503_SNAPSHOT_SAMPLE,
    },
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

${PROBLEM_429_JSON_SAMPLE}`;

const apiOrigin = computed<string>(() =>
  typeof window !== 'undefined' && /^https?:\/\//.test(window.location.origin)
    ? window.location.origin
    : 'http://localhost:10620',
);

const routeFilterQuery = ref<string>('');
const activePane = ref<string>('ep-daily');
const quickLang = ref<QuickLang>('curl');
const copiedKey = ref<string>('');
const copyFailedKey = ref<string>('');

const sampleTabs = reactive<Record<string, SampleTab>>({});
const endpointRequestLangs = reactive<Record<string, QuickLang>>({});
const endpointStatusTabs = reactive<Record<string, string>>({});

const routeFilterInputRef = ref<HTMLInputElement | null>(null);
const routeTrackRef = ref<HTMLElement | null>(null);
const routeGliderRef = ref<HTMLElement | null>(null);
const ideLangTrackRef = ref<HTMLElement | null>(null);
const ideLangGliderRef = ref<HTMLElement | null>(null);
const quickTrackRef = ref<HTMLElement | null>(null);
const quickGliderRef = ref<HTMLElement | null>(null);

const routeBtnMap = new Map<string, HTMLButtonElement>();
const ideLangBtnMap = new Map<QuickLang, HTMLButtonElement>();
const quickTabButtons = new Map<QuickLang, HTMLButtonElement>();
const sampleTabButtons = new Map<string, HTMLButtonElement>();
let copyTimer: number | null = null;
let routeResizeObserver: ResizeObserver | null = null;

function clearRouteFilter(): void {
  routeFilterQuery.value = '';
  // Return focus to the filter input when the clear button removes itself.
  void nextTick(() => routeFilterInputRef.value?.focus());
}

function getCategoryLabel(category: EndpointCategoryId): string {
  return t(CATEGORY_LABEL_MAP[category]);
}

function groupEndpointsByCategory(endpoints: readonly EndpointSpec[]): EndpointCategoryGroup[] {
  const groups: EndpointCategoryGroup[] = [];
  for (const cat of ENDPOINT_CATEGORIES) {
    const matched = endpoints.filter((ep) => ep.category === cat.id);
    if (matched.length > 0) {
      groups.push({
        id: cat.id,
        labelKey: cat.labelKey,
        endpoints: matched,
      });
    }
  }
  return groups;
}

const allEndpointGroups = computed<readonly EndpointCategoryGroup[]>(() =>
  groupEndpointsByCategory(ENDPOINT_SPECS),
);

const filteredEndpoints = computed<readonly EndpointSpec[]>(() => {
  const q = routeFilterQuery.value.trim().toLowerCase();
  if (!q) {
    return ENDPOINT_SPECS;
  }
  return ENDPOINT_SPECS.filter((ep) => {
    if (
      ep.path.toLowerCase().includes(q) ||
      t(ep.summaryKey).toLowerCase().includes(q) ||
      getCategoryLabel(ep.category).toLowerCase().includes(q)
    ) {
      return true;
    }
    return [...ep.params, ...ep.commonParams].some((p) => p.name.toLowerCase().includes(q));
  });
});

const filteredGuideItems = computed<readonly GuideNavSpec[]>(() => {
  const q = routeFilterQuery.value.trim().toLowerCase();
  if (!q) {
    return GUIDE_ITEMS;
  }
  return GUIDE_ITEMS.filter(
    (g) =>
      t(g.labelKey).toLowerCase().includes(q) ||
      g.keywords.some((kw) => kw.includes(q)),
  );
});

const filteredEndpointGroups = computed<readonly EndpointCategoryGroup[]>(() =>
  groupEndpointsByCategory(filteredEndpoints.value),
);

const activeEndpoint = computed<EndpointSpec | null>(() => {
  if (GUIDE_PANE_IDS.has(activePane.value)) {
    return null;
  }
  return ENDPOINT_SPECS.find((ep) => ep.id === activePane.value) ?? null;
});

function shortRoutePath(fullPath: string): string {
  return fullPath.startsWith('/api/v1') ? fullPath.slice('/api/v1'.length) : fullPath;
}

function endpointQuotaText(ep: EndpointSpec): string {
  return ep.quotaTier === 'search' ? '5/s · 10' : '25/s · 50';
}

function setRouteBtnRef(id: string, el: Element | ComponentPublicInstance | null): void {
  if (el instanceof HTMLButtonElement) {
    routeBtnMap.set(id, el);
  } else {
    routeBtnMap.delete(id);
  }
}

function setIdeLangBtnRef(id: QuickLang, el: Element | ComponentPublicInstance | null): void {
  if (el instanceof HTMLButtonElement) {
    ideLangBtnMap.set(id, el);
  } else {
    ideLangBtnMap.delete(id);
  }
}

function syncRouteRailGlider(animate = true): void {
  const activeBtn = routeBtnMap.get(activePane.value) ?? null;
  syncGliderTrack(routeTrackRef.value, routeGliderRef.value, activeBtn, 'y', {animate});
}

function syncIdeLangGlider(animate = true): void {
  const ep = activeEndpoint.value;
  if (!ep || getSampleTab(ep.id) !== 'request') {
    return;
  }
  const activeBtn = ideLangBtnMap.get(getEndpointRequestLang(ep.id)) ?? null;
  syncGliderTrack(ideLangTrackRef.value, ideLangGliderRef.value, activeBtn, 'x', {animate});
}

function syncQuickGlider(animate = true): void {
  if (activePane.value !== 'quickstart') {
    return;
  }
  const activeBtn = quickTabButtons.get(quickLang.value) ?? null;
  syncGliderTrack(quickTrackRef.value, quickGliderRef.value, activeBtn, 'x', {animate});
}

function resetWindowScrollIfNeeded(): void {
  if (
    typeof window !== 'undefined' &&
    window.scrollY > 0 &&
    typeof window.scrollTo === 'function'
  ) {
    window.scrollTo({top: 0, behavior: 'instant'});
  }
}

function onPaneAfterLeave(): void {
  resetWindowScrollIfNeeded();
}

function onPaneEnter(): void {
  void nextTick(() => {
    syncIdeLangGlider(false);
    syncQuickGlider(false);
  });
}

function scrollActiveRoutePillIntoTrack(): void {
  const track = routeTrackRef.value;
  if (!track || track.scrollWidth <= track.clientWidth + 2) {
    return;
  }
  const activeBtn = track.querySelector<HTMLElement>('.api-route-btn.is-active');
  if (!activeBtn) {
    return;
  }
  const targetLeft =
    activeBtn.offsetLeft - Math.max(0, (track.clientWidth - activeBtn.offsetWidth) / 2);
  track.scrollTo({left: Math.max(0, targetLeft), behavior: 'smooth'});
}

function selectPane(paneId: string): void {
  if (activePane.value === paneId) {
    return;
  }
  resetWindowScrollIfNeeded();
  activePane.value = paneId;
  void nextTick(() => {
    syncRouteRailGlider(true);
    scrollActiveRoutePillIntoTrack();
    syncIdeLangGlider(false);
    syncQuickGlider(false);
  });
}

function langToHighlight(lang: QuickLang): CodeLanguage {
  if (lang === 'fetch') return 'javascript';
  if (lang === 'python') return 'python';
  if (lang === 'go') return 'go';
  return 'bash';
}

const quickstartCode = computed<string>(() => {
  const base = apiOrigin.value;
  if (quickLang.value === 'fetch') {
    return `const res = await fetch('${base}/api/v1/daily.json');\nconst { data } = await res.json();\nconsole.log(data.word.word, data.word.senses[0]?.zh);`;
  }
  if (quickLang.value === 'python') {
    return `import json, urllib.request\n\nwith urllib.request.urlopen('${base}/api/v1/daily.json') as r:\n    data = json.load(r)['data']\nprint(data['word']['word'])`;
  }
  if (quickLang.value === 'go') {
    return `package main\n\nimport (\n\t"fmt"\n\t"io"\n\t"net/http"\n)\n\nfunc main() {\n\tresp, err := http.Get("${base}/api/v1/daily.json")\n\tif err != nil {\n\t\tpanic(err)\n\t}\n\tdefer resp.Body.Close()\n\tbody, _ := io.ReadAll(resp.Body)\n\tfmt.Println(string(body))\n}`;
  }
  return `curl -sS "${base}/api/v1/daily.json"\ncurl -sS "${base}/api/v1/daily.md"`;
});

function selectQuickLang(lang: QuickLang): void {
  quickLang.value = lang;
  void nextTick(() => syncQuickGlider(true));
}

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

function getSampleTab(epId: string): SampleTab {
  return sampleTabs[epId] ?? 'request';
}

function selectSampleTab(epId: string, tab: SampleTab): void {
  sampleTabs[epId] = tab;
  if (tab === 'request') {
    void nextTick(() => syncIdeLangGlider(false));
  }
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

function resolveTabKeyIndex(event: KeyboardEvent, idx: number, len: number): number | null {
  // Ignore modified keys so browser shortcuts such as Alt+ArrowLeft (Back) pass through.
  if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return null;
  }
  if (event.key === 'ArrowRight') return (idx + 1) % len;
  if (event.key === 'ArrowLeft') return (idx - 1 + len) % len;
  if (event.key === 'Home') return 0;
  if (event.key === 'End') return len - 1;
  return null;
}

function onSampleTabKeydown(event: KeyboardEvent, epId: string, idx: number): void {
  const nextIdx = resolveTabKeyIndex(event, idx, SAMPLE_TABS.length);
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
  void nextTick(() => syncIdeLangGlider(true));
}

function getEndpointErrorTabs(ep: EndpointSpec): Array<{id: string; label: string}> {
  return Object.keys(ep.errorSamples).map((code) => ({id: code, label: code}));
}

function getEndpointStatusTab(ep: EndpointSpec): string {
  return endpointStatusTabs[ep.id] ?? ep.responseVariants?.[0]?.id ?? '200';
}

function selectEndpointStatusTab(epId: string, statusId: string): void {
  endpointStatusTabs[epId] = statusId;
}

function buildGenericRequestSnippet(ep: EndpointSpec, lang: QuickLang, base: string): string {
  if (ep.requestExamples) {
    return ep.requestExamples[lang](base);
  }
  if (lang === 'curl') {
    return ep.requestTemplate(base);
  }
  const url = `${base}${ep.sampleUrlPath}`;
  if (lang === 'fetch') {
    return `const res = await fetch('${url}', {\n  headers: { Accept: 'application/json' },\n});\nif (!res.ok) throw new Error(\`HTTP \${res.status}\`);\nconst payload = await res.json();\nconsole.log(payload.data);`;
  }
  if (lang === 'python') {
    return `import json, urllib.request\n\nreq = urllib.request.Request(\n    '${url}',\n    headers={'Accept': 'application/json'},\n)\nwith urllib.request.urlopen(req) as resp:\n    payload = json.load(resp)\nprint(payload['data'])`;
  }
  return `package main\n\nimport (\n\t"fmt"\n\t"io"\n\t"net/http"\n)\n\nfunc main() {\n\treq, _ := http.NewRequest(http.MethodGet, "${url}", nil)\n\treq.Header.Set("Accept", "application/json")\n\tresp, err := http.DefaultClient.Do(req)\n\tif err != nil {\n\t\tpanic(err)\n\t}\n\tdefer resp.Body.Close()\n\tbody, _ := io.ReadAll(resp.Body)\n\tfmt.Println(string(body))\n}`;
}

function getActiveSampleKey(ep: EndpointSpec): string {
  const tab = getSampleTab(ep.id);
  if (tab === 'request') {
    return `${ep.id}-request-${getEndpointRequestLang(ep.id)}`;
  }
  return `${ep.id}-response-${getEndpointStatusTab(ep)}`;
}

function getActiveSampleLanguage(ep: EndpointSpec): CodeLanguage {
  if (getSampleTab(ep.id) === 'response') {
    return 'json';
  }
  return langToHighlight(getEndpointRequestLang(ep.id));
}

function getActiveSampleCode(ep: EndpointSpec): string {
  if (getSampleTab(ep.id) === 'response') {
    const statusId = getEndpointStatusTab(ep);
    const errSample = ep.errorSamples[statusId];
    if (errSample !== undefined) {
      return errSample;
    }
    if (ep.responseVariants) {
      const matched = ep.responseVariants.find((v) => v.id === statusId);
      if (matched) {
        return matched.json;
      }
    }
    return ep.responseJson;
  }
  return buildGenericRequestSnippet(ep, getEndpointRequestLang(ep.id), apiOrigin.value);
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
  const nextIdx = resolveTabKeyIndex(event, idx, CODE_LANG_TABS.length);
  if (nextIdx === null) {
    return;
  }
  event.preventDefault();
  const next = CODE_LANG_TABS[nextIdx];
  if (next) {
    selectQuickLang(next.id);
    quickTabButtons.get(next.id)?.focus();
  }
}

function copyStatus(key: string): 'idle' | 'copied' | 'failed' {
  if (copiedKey.value === key) {
    return 'copied';
  }
  if (copyFailedKey.value === key) {
    return 'failed';
  }
  return 'idle';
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

watch(
  [() => routeFilterQuery.value, () => i18n.locale.value],
  () => {
    void nextTick(() => {
      syncRouteRailGlider(false);
      syncIdeLangGlider(false);
      syncQuickGlider(false);
    });
  },
);

onMounted(() => {
  void nextTick(() => {
    syncRouteRailGlider(false);
    syncIdeLangGlider(false);
    if (typeof ResizeObserver === 'function' && routeTrackRef.value) {
      let lastHeight = Math.round(routeTrackRef.value.getBoundingClientRect().height);
      routeResizeObserver = new ResizeObserver((entries) => {
        const nextHeight = Math.round(
          entries[0]?.contentRect.height ?? routeTrackRef.value?.getBoundingClientRect().height ?? 0,
        );
        if (nextHeight !== lastHeight) {
          lastHeight = nextHeight;
          syncRouteRailGlider(false);
        }
      });
      routeResizeObserver.observe(routeTrackRef.value);
    }
  });
});

onUnmounted(() => {
  routeResizeObserver?.disconnect();
  routeResizeObserver = null;
  if (copyTimer !== null) {
    window.clearTimeout(copyTimer);
  }
});
</script>
