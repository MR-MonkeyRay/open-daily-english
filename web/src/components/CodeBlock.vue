<template>
  <!-- eslint-disable-next-line vue/no-v-html -->
  <pre class="code-viewer" :class="[viewerClass, {'code-viewer-numbered': showLineNumbers}]"><span v-if="showLineNumbers" class="code-line-gutter tabular-nums" aria-hidden="true">{{ lineNumbersText }}</span><code class="hljs" :class="`language-${language}`" v-html="highlightedHtml" /></pre>
</template>

<script lang="ts">
import hljs from 'highlight.js/lib/core';
import bash from 'highlight.js/lib/languages/bash';
import go from 'highlight.js/lib/languages/go';
import http from 'highlight.js/lib/languages/http';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import python from 'highlight.js/lib/languages/python';

hljs.registerLanguage('bash', bash);
hljs.registerLanguage('go', go);
hljs.registerLanguage('http', http);
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('json', json);
hljs.registerLanguage('python', python);

export type CodeLanguage = 'bash' | 'javascript' | 'python' | 'go' | 'json' | 'http';
</script>

<script setup lang="ts">
import {computed} from 'vue';

const props = withDefaults(
  defineProps<{
    code: string;
    language: CodeLanguage;
    viewerClass?: string;
    showLineNumbers?: boolean;
  }>(),
  {
    viewerClass: 'code-viewer-card',
    showLineNumbers: true,
  },
);

const lineNumbersText = computed<string>(() => {
  const count = Math.max(1, props.code.split('\n').length);
  const lines: string[] = [];
  for (let i = 1; i <= count; i += 1) {
    lines.push(String(i));
  }
  return lines.join('\n');
});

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
