/**
 * @fileoverview ESLint flat configuration for the Open Daily English Vue 3 + TypeScript SPA.
 * Note: ESLint flat config requires a default export (framework exception per Google TypeScript Style Guide).
 */

import {defineConfig, globalIgnores} from 'eslint/config';
import pluginVue from 'eslint-plugin-vue';
import tseslint from 'typescript-eslint';

export default defineConfig([
  globalIgnores(['dist/**', 'coverage/**', 'node_modules/**']),
  ...tseslint.configs.recommended,
  ...pluginVue.configs['flat/recommended'],
  {
    files: ['**/*.vue'],
    languageOptions: {
      parserOptions: {
        parser: tseslint.parser,
      },
    },
    rules: {
      // Disabled to avoid large cosmetic line-wrapping rewrites in compact single-line templates.
      'vue/max-attributes-per-line': 'off',
      // Disabled to allow concise single-line text elements like <p>{{ text }}</p>.
      'vue/singleline-html-element-content-newline': 'off',
    },
  },
]);
