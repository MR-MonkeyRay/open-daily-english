import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';
import {parse as parseYaml} from 'yaml';
import {buildPageShellSpecs, renderDocsBody, renderPageShell} from './page_shells';

const SAMPLE_SHELL = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8">
    <!--ode:head-->
    <title>Open Daily English</title>
    <!--/ode:head-->
    <script type="module" src="/assets/index-123.js"></script>
  </head>
  <body>
    <div id="app"><!--ode:body--></div>
  </body>
</html>`;

describe('page_shells', () => {
  it('injects escaped head metadata, canonical link, and body while preserving asset links', () => {
    const html = renderPageShell(SAMPLE_SHELL, {
      path: '/docs',
      title: 'API <Docs> & "Spec"',
      description: `Line with 'quotes' & <tags>`,
      bodyHtml: '<article class="ode-ssr">Body</article>',
    });

    expect(html).toContain('<title>API &lt;Docs&gt; &amp; &quot;Spec&quot;</title>');
    expect(html).toContain('content="Line with &#39;quotes&#39; &amp; &lt;tags&gt;"');
    expect(html).toContain('<link rel="canonical" href="/docs">');
    expect(html).toContain('<meta name="twitter:card" content="summary">');
    expect(html).toContain('<script type="module" src="/assets/index-123.js"></script>');
    expect(html).toContain('<div id="app"><article class="ode-ssr">Body</article></div>');
    expect(html).not.toContain('<!--ode:head-->');
    expect(html).not.toContain('<!--ode:body-->');
  });

  it('renders against web/index.html with single twitter:card and applicable-device meta', () => {
    const indexPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../index.html');
    const indexHtml = fs.readFileSync(indexPath, 'utf8');
    const rendered = renderPageShell(indexHtml, {
      path: '/explore',
      title: '探索',
      description: '探索词库',
      bodyHtml: '<article class="ode-ssr">Explore</article>',
    });
    expect(rendered.match(/name="twitter:card"/g)).toHaveLength(1);
    expect(rendered).toContain('<meta name="applicable-device" content="pc,mobile">');
  });

  it('throws when required shell markers are missing', () => {
    const spec = {path: '/docs', title: 'T', description: 'D', bodyHtml: '<p>B</p>'};
    expect(() => renderPageShell('<html><body><!--ode:body--></body></html>', spec)).toThrow(
      /ode:head/,
    );
    expect(() =>
      renderPageShell('<html><head><!--ode:head--><!--/ode:head--></head></html>', spec),
    ).toThrow(/ode:body/);
  });

  it('renders escaped OpenAPI summary and lists every GET endpoint from api/openapi.yaml', () => {
    const escaped = renderDocsBody({
      info: {title: 'Test <API>', description: 'First <para> & more\n\nSecond para'},
      paths: {
        '/api/v1/test': {get: {summary: 'Get <item> & info'}},
        '/api/v1/post-only': {post: {summary: 'Ignored'}},
      },
    });
    expect(escaped).toContain('<h1>Test &lt;API&gt;</h1>');
    expect(escaped).toContain('<p>First &lt;para&gt; &amp; more</p>');
    expect(escaped).not.toContain('Second para');
    expect(escaped).toContain('<code>GET /api/v1/test</code> — Get &lt;item&gt; &amp; info');
    expect(escaped).not.toContain('/api/v1/post-only');
    expect(escaped).toContain('href="/openapi.yaml"');

    const openapiPath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../api/openapi.yaml',
    );
    const parsed = parseYaml(fs.readFileSync(openapiPath, 'utf8')) as {
      paths: Record<string, {get?: unknown}>;
    };
    const expectedGetPaths = Object.entries(parsed.paths)
      .filter(([, item]) => Boolean(item?.get))
      .map(([p]) => p);

    const specs = buildPageShellSpecs(parsed);
    expect(specs.map((s) => s.path)).toEqual(['/explore', '/quiz', '/stats', '/docs']);
    const docsSpec = specs.find((s) => s.path === '/docs')!;
    for (const routePath of expectedGetPaths) {
      expect(docsSpec.bodyHtml).toContain(`GET ${routePath}`);
    }
  });
});
