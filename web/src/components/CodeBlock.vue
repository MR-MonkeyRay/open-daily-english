<template>
  <!-- eslint-disable-next-line vue/no-v-html -->
  <pre class="code-viewer" :class="viewerClass"><code class="hljs" :class="`language-${language}`" v-html="highlightedHtml" /></pre>
</template>

<script lang="ts">
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import http from 'highlight.js/lib/languages/http';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import python from 'highlight.js/lib/languages/python';

hljs.registerLanguage('bash', bash);
hljs.registerLanguage('http', http);
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('json', json);
hljs.registerLanguage('python', python);

export type CodeLanguage = 'bash' | 'javascript' | 'python' | 'json' | 'http';
</script>

<script setup lang="ts">
import {computed} from 'vue';

const props = withDefaults(
  defineProps<{
    code: string;
    language: CodeLanguage;
    viewerClass?: string;
  }>(),
  {
    viewerClass: 'code-viewer-card',
  },
);

const highlightedHtml = computed<string>(() => {
  try {
    return hljs.highlight(props.code, {language: props.language}).value;
  } catch {
    return props.code
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }
});
</script>
