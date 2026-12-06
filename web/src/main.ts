/**
 * @fileoverview Entrypoint mounting the Open Daily English Vue 3 SPA.
 */

import './styles.css';

import {createApp} from 'vue';
import App from './App.vue';
import {initThemePreference} from './composables/theme';

initThemePreference();
createApp(App).mount('#app');
