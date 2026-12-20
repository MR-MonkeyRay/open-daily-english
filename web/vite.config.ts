/**
 * @fileoverview Vite & Vitest configuration for the Open Daily English SPA.
 * Sequential ports: 10620 (web) -> 10621 (api).
 * Note: Vite requires a default export for vite.config.ts (framework exception
 * per Google TypeScript Style Guide).
 */

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import vue from '@vitejs/plugin-vue';
import type {Plugin} from 'vite';
import {defineConfig} from 'vitest/config';
import {parse as parseYaml} from 'yaml';
import {buildPageShellSpecs, renderPageShell} from './build-tools/page_shells.ts';

const OPENAPI_SPEC_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../api/openapi.yaml',
);

function serveOpenApiSpec(): Plugin {
  return {
    name: 'ode-serve-openapi-spec',
    configureServer(server) {
      server.middlewares.use('/openapi.yaml', (req, res, next) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          next();
          return;
        }
        try {
          const body = fs.readFileSync(OPENAPI_SPEC_PATH);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/yaml; charset=utf-8');
          res.end(req.method === 'HEAD' ? undefined : body);
        } catch {
          next();
        }
      });
    },
  };
}

function prerenderPageShells(): Plugin {
  let outDir = '';
  return {
    name: 'ode-page-shells',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const shellPath = path.join(outDir, 'index.html');
      const shellHtml = fs.readFileSync(shellPath, 'utf8');
      const openapiDoc: unknown = parseYaml(fs.readFileSync(OPENAPI_SPEC_PATH, 'utf8'));
      for (const spec of buildPageShellSpecs(openapiDoc)) {
        const subDir = path.join(outDir, spec.path.replace(/^\/+/, ''));
        fs.mkdirSync(subDir, {recursive: true});
        fs.writeFileSync(path.join(subDir, 'index.html'), renderPageShell(shellHtml, spec), 'utf8');
      }
    },
  };
}

export default defineConfig({
  plugins: [vue(), serveOpenApiSpec(), prerenderPageShells()],
  server: {
    port: 10620,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:10621',
        changeOrigin: true,
      },
      '/livez': {
        target: 'http://127.0.0.1:10621',
        changeOrigin: true,
      },
      '/readyz': {
        target: 'http://127.0.0.1:10621',
        changeOrigin: true,
      },
      '/healthz': {
        target: 'http://127.0.0.1:10621',
        changeOrigin: true,
      },
    },
  },
  build: {
    target: 'es2022',
  },
  test: {
    environment: 'jsdom',
    pool: 'vmThreads',
    include: ['src/**/*.test.ts', 'build-tools/**/*.test.ts'],
  },
});
