/**
 * @fileoverview Vite build configuration for the Open Daily English SPA.
 * Note: Vite requires a default export for vite.config.ts (framework exception
 * per Google TypeScript Style Guide).
 */

import vue from '@vitejs/plugin-vue';
import {defineConfig} from 'vite';

export default defineConfig({
  plugins: [vue()],
  server: {
    port: 10630,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:10620',
        changeOrigin: true,
      },
      '/healthz': {
        target: 'http://127.0.0.1:10620',
        changeOrigin: true,
      },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
