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

export default defineConfig({
  plugins: [vue(), serveOpenApiSpec()],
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
    include: ['src/**/*.test.ts'],
  },
});
