/**
 * @fileoverview Entrypoint mounting the Open Daily English Vue 3 SPA.
 */

import './styles.css';

import {createApp} from 'vue';
import App from './App.vue';
import {initLocalePreference} from './composables/i18n';
import {initThemePreference} from './composables/theme';

// Resolve theme and locale before the first render so neither flips after mount.
initThemePreference();
initLocalePreference();
createApp(App).mount('#app');
