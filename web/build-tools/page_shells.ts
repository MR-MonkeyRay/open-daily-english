/**
 * @fileoverview Build-time HTML page shell generator for `/explore`, `/quiz`,
 * `/stats`, and `/docs`. Injects per-page `<head>` metadata and semantic
 * pre-mount body content into the built Vite `index.html`.
 */

const HEAD_START = '<!--ode:head-->';
const HEAD_END = '<!--/ode:head-->';
const BODY_MARKER = '<!--ode:body-->';

/** Metadata and pre-mount HTML body for one prerendered static route shell. */
export interface PageShellSpec {
  /** Canonical path starting with `/` (e.g. `/docs`). */
  path: string;
  title: string;
  description: string;
  bodyHtml: string;
}

/** Escapes special HTML characters for text nodes and quoted attribute values. */
export function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Injects `page`'s `<head>` block and `#app` fallback body into `shellHtml`. */
export function renderPageShell(shellHtml: string, page: PageShellSpec): string {
  const hs = shellHtml.indexOf(HEAD_START);
  if (hs < 0) {
    throw new Error(`Missing ${HEAD_START} marker in shell HTML`);
  }
  const he = shellHtml.indexOf(HEAD_END, hs + HEAD_START.length);
  if (he < 0) {
    throw new Error(`Missing ${HEAD_END} marker in shell HTML`);
  }
  const heEnd = he + HEAD_END.length;

  const bm = shellHtml.indexOf(BODY_MARKER);
  if (bm < 0 || (bm >= hs && bm < heEnd)) {
    throw new Error(`Missing or misplaced ${BODY_MARKER} marker in shell HTML`);
  }

  const headHtml = [
    `<title>${escapeHtml(page.title)}</title>`,
    `    <meta name="description" content="${escapeHtml(page.description)}">`,
    `    <link rel="canonical" href="${escapeHtml(page.path)}">`,
    `    <meta property="og:title" content="${escapeHtml(page.title)}">`,
    `    <meta property="og:description" content="${escapeHtml(page.description)}">`,
    `    <meta property="og:type" content="website">`,
    `    <meta name="twitter:card" content="summary">`,
  ].join('\n');

  if (bm > hs) {
    return (
      shellHtml.slice(0, hs) +
      headHtml +
      shellHtml.slice(heEnd, bm) +
      page.bodyHtml +
      shellHtml.slice(bm + BODY_MARKER.length)
    );
  }
  return (
    shellHtml.slice(0, bm) +
    page.bodyHtml +
    shellHtml.slice(bm + BODY_MARKER.length, hs) +
    headHtml +
    shellHtml.slice(heEnd)
  );
}

interface OpenApiLike {
  info?: {
    title?: unknown;
    description?: unknown;
  };
  paths?: Record<string, Record<string, {summary?: unknown} | undefined> | undefined>;
}

/** Builds semantic HTML summarizing all GET endpoints from a parsed OpenAPI document. */
export function renderDocsBody(openapi: unknown): string {
  const doc = (openapi && typeof openapi === 'object' ? openapi : {}) as OpenApiLike;
  const title =
    typeof doc.info?.title === 'string' && doc.info.title.trim().length > 0
      ? doc.info.title.trim()
      : 'Open Daily English API';
  const rawDesc = typeof doc.info?.description === 'string' ? doc.info.description.trim() : '';
  const intro =
    rawDesc
      .split(/\r?\n\s*\r?\n/)
      .map((p) => p.trim())
      .find((p) => p.length > 0) ?? '';

  const endpoints: Array<{path: string; summary: string}> = [];
  if (doc.paths && typeof doc.paths === 'object') {
    for (const [routePath, methods] of Object.entries(doc.paths)) {
      const getOp = methods?.get;
      if (!getOp || typeof getOp !== 'object') {
        continue;
      }
      const summary = typeof getOp.summary === 'string' ? getOp.summary.trim() : '';
      endpoints.push({path: routePath, summary});
    }
  }

  const lines: string[] = [
    '<article class="ode-ssr ode-ssr-page ode-ssr-docs" lang="en">',
    `  <h1>${escapeHtml(title)}</h1>`,
  ];
  if (intro) {
    lines.push(`  <p>${escapeHtml(intro)}</p>`);
  }
  if (endpoints.length > 0) {
    lines.push('  <ul class="ode-ssr-endpoints">');
    for (const ep of endpoints) {
      const suffix = ep.summary ? ` — ${escapeHtml(ep.summary)}` : '';
      lines.push(`    <li><code>GET ${escapeHtml(ep.path)}</code>${suffix}</li>`);
    }
    lines.push('  </ul>');
  }
  lines.push(
    '  <nav class="ode-ssr-nav" lang="zh-CN">',
    '    <a href="/openapi.yaml">OpenAPI 3.1 规范</a>',
    '    <a href="/">每日一词</a>',
    '  </nav>',
    '</article>',
  );
  return lines.join('\n');
}

function renderSimplePageBody(heading: string, description: string): string {
  return [
    '<article class="ode-ssr ode-ssr-page" lang="zh-CN">',
    `  <h1>${escapeHtml(heading)}</h1>`,
    `  <p>${escapeHtml(description)}</p>`,
    '  <nav class="ode-ssr-nav">',
    '    <a href="/">每日一词</a>',
    '  </nav>',
    '</article>',
  ].join('\n');
}

/** Returns all static route shell specifications built from the parsed OpenAPI document. */
export function buildPageShellSpecs(openapi: unknown): PageShellSpec[] {
  return [
    {
      path: '/explore',
      title: '探索与查词 | Open Daily English',
      description:
        '按 CEFR 等级、词性和考试词表随机抽词，联想搜索并精确查询中英双语释义、音标与例句。',
      bodyHtml: renderSimplePageBody(
        '探索与查词',
        '按 CEFR 等级、词性和考试词表随机抽词，联想搜索并精确查询中英双语释义、音标与例句。',
      ),
    },
    {
      path: '/quiz',
      title: '词汇测验 | Open Daily English',
      description:
        '按难度和考试词表（CET-4/6、IELTS 等）出题的英语词汇自测，支持错题本与听音选义，记录只保存在浏览器本地。',
      bodyHtml: renderSimplePageBody(
        '词汇测验',
        '按难度和考试词表（CET-4/6、IELTS 等）出题的英语词汇自测，支持错题本与听音选义，记录只保存在浏览器本地。',
      ),
    },
    {
      path: '/stats',
      title: '公开统计 | Open Daily English',
      description: 'Open Daily English 公共 API 的匿名调用统计、热门单词与词库年鉴。',
      bodyHtml: renderSimplePageBody(
        '公开统计',
        'Open Daily English 公共 API 的匿名调用统计、热门单词与词库年鉴。',
      ),
    },
    {
      path: '/docs',
      title: 'API 文档 | Open Daily English',
      description:
        '零鉴权的开源英语单词 API：每日一词、随机抽词、词典查询与测验，支持 JSON、Markdown、SVG 等 8 种输出格式。',
      bodyHtml: renderDocsBody(openapi),
    },
  ];
}
