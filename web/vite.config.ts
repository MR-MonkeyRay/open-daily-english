/**
 * @fileoverview Vite & Vitest configuration for the Open Daily English SPA.
 * Sequential ports: 10620 (web) -> 10621 (api).
 * Note: Vite requires a default export for vite.config.ts (framework exception
 * per Google TypeScript Style Guide).
 */

import vue from '@vitejs/plugin-vue';
import {defineConfig} from 'vitest/config';

export default defineConfig({
  plugins: [vue()],
  server: {
    port: 10620,
    proxy: {
      '/api': {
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
    include: ['src/**/*.test.ts'],
  },
});
