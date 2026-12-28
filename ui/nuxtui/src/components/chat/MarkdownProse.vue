<script setup lang="ts">
// Single markdown owner for prose surfaces (TurnCard, later editor previews).
// Everything it adds (macro names, line breaks, code block chrome) is display
// only; the text it is given is never rewritten.
// Backed by @comark/vue; raw HTML never renders through the policy module
// (HTML/component plugins off; security plugin on; text rendered by Vue, no
// v-html). Table + caret behavior and prose CSS live here.
import { computed, defineComponent, h } from 'vue';
import { Markdown } from '@comark/vue';
import {
  markdownEffects,
  markdownParserOptions,
  markdownParserPlugins,
} from './markdown-policy';
import ProseCodeBlock from './ProseCodeBlock.vue';
import ProseImage from './ProseImage.vue';
import { macroEffect, speechEffect, type ViewMacros } from './view-transforms';

const props = withDefaults(
  defineProps<{
    text: string;
    streaming?: boolean;
    macros?: ViewMacros;
  }>(),
  { streaming: false, macros: undefined },
);

// Keeps native table semantics while allowing wide tables to scroll
// horizontally inside the prose column (never a nested vertical scroll).
const MarkdownTable = defineComponent({
  name: 'MarkdownTable',
  inheritAttrs: false,
  setup(_, { attrs, slots }) {
    return () =>
      h('div', { class: 'markdown-table-scroll' }, [
        h('table', attrs, slots.default?.() ?? []),
      ]);
  },
});

const markdownComponents = { table: MarkdownTable, pre: ProseCodeBlock, img: ProseImage };
const effects = computed(() => [
  ...(props.macros && props.text.includes('{{') ? [macroEffect(props.macros)] : []),
  speechEffect,
  ...markdownEffects,
]);
const hasContent = computed(() => (props.text ?? '').trim().length > 0);
</script>

<template>
  <div
    data-markdown-prose
    :data-streaming="props.streaming ? 'true' : 'false'"
    class="markdown-prose text-chat text-default"
  >
    <!-- @comark/vue's renderer has async setup; Suspense is required to mount it. -->
    <Suspense v-if="hasContent">
      <Markdown
        :value="props.text"
        :streaming="props.streaming"
        :options="markdownParserOptions"
        :plugins="markdownParserPlugins"
        :components="markdownComponents"
        :effects="effects"
      />
    </Suspense>
  </div>
</template>

<style scoped>
.markdown-prose {
  position: relative;
  min-width: 0;
  overflow-wrap: break-word;
  color: var(--ui-text);
  font-family: var(--font-chat);
}

.markdown-prose :deep(.comark-content) {
  display: flex;
  flex-direction: column;
  gap: var(--chat-gap, 0.75em);
  min-width: 0;
}

.markdown-prose :deep(.comark-content :is(p, h1, h2, h3, h4, h5, h6, ul, ol, blockquote, pre, table, hr)) {
  margin: 0;
}

.markdown-prose :deep(.comark-content > :is(h1, h2, h3, h4, h5, h6)) {
  margin-top: 0.5em;
  color: var(--ui-text-highlighted);
  font-weight: 600;
  line-height: 1.25;
}

.markdown-prose :deep(.comark-content > :is(h1, h2, h3, h4, h5, h6):first-child) {
  margin-top: 0;
}

/* Text beside a picture (TurnMessage.vue) is a plain flow, which wraps around it;
   boxes with an edge or marks of their own stand next to it instead. */
[data-beside-picture] .markdown-prose :deep(.comark-content) {
  display: block;
}

[data-beside-picture] .markdown-prose :deep(.comark-content > * + *) {
  margin-top: var(--chat-gap, 0.75em);
}

[data-beside-picture] .markdown-prose :deep(.comark-content > :is(ul, ol, blockquote, .markdown-code)) {
  display: flow-root;
}

.markdown-prose :deep(.comark-content h1) {
  font-size: 2em;
}

.markdown-prose :deep(.comark-content h2) {
  font-size: 1.5em;
}

.markdown-prose :deep(.comark-content h3) {
  font-size: 1.25em;
}

.markdown-prose :deep(.comark-content h4),
.markdown-prose :deep(.comark-content h5),
.markdown-prose :deep(.comark-content h6) {
  font-size: 1em;
}

.markdown-prose :deep(.comark-content strong) {
  color: var(--ui-text-highlighted);
  font-weight: 600;
}

.markdown-prose :deep(.comark-content em) {
  color: var(--chat-action, inherit);
  font-style: italic;
}

.markdown-prose :deep(.chat-speech) {
  color: var(--chat-speech, inherit);
}

.markdown-prose :deep(.comark-content del),
.markdown-prose :deep(.comark-content s) {
  color: var(--ui-text-muted);
  text-decoration: line-through;
}

.markdown-prose :deep(.comark-content a) {
  color: var(--ui-primary);
  text-decoration: underline;
  text-underline-offset: 0.125em;
}

.markdown-prose :deep(.comark-content a:hover) {
  text-decoration-thickness: 0.125em;
}

.markdown-prose :deep(.comark-content a:focus-visible) {
  border-radius: 0.125rem;
  outline: 0.125rem solid var(--ui-primary);
  outline-offset: 0.125rem;
}

.markdown-prose :deep(.comark-content img) {
  max-width: 100%;
  height: auto;
  border-radius: var(--ui-radius);
}

.markdown-prose :deep(.comark-content ul) {
  padding-left: 1.25em;
  list-style: disc;
}

.markdown-prose :deep(.comark-content ol) {
  padding-left: 1.25em;
  list-style: decimal;
}

.markdown-prose :deep(.comark-content ul ul) {
  list-style: circle;
}

.markdown-prose :deep(.comark-content li + li) {
  margin-top: 0.25rem;
}

.markdown-prose :deep(.comark-content li > * + *) {
  margin-top: 0.25rem;
}

.markdown-prose :deep(.comark-content li::marker) {
  color: var(--ui-text-muted);
}

.markdown-prose :deep(.comark-content blockquote) {
  padding-left: 0.75rem;
  border-left: 0.1875rem solid var(--ui-border-accented);
  color: var(--ui-text-muted);
}

.markdown-prose :deep(.comark-content blockquote > * + *) {
  margin-top: 0.5rem;
}

.markdown-prose :deep(.comark-content :not(pre) > code) {
  padding: 0.125rem 0.35rem;
  border: 1px solid var(--ui-border-muted);
  border-radius: var(--ui-radius);
  background-color: var(--ui-bg-muted);
  color: var(--ui-text-highlighted);
  font-family: var(--font-mono);
  font-size: 0.875em;
  overflow-wrap: anywhere;
}

.markdown-prose :deep(.comark-content pre) {
  max-width: 100%;
  overflow-x: auto;
  padding: 0.75rem 0.875rem;
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius);
  background-color: var(--ui-bg-muted);
  font-family: var(--font-mono);
  font-size: 0.875em;
  line-height: 1.5;
  tab-size: 2;
}

.markdown-prose :deep(.comark-content pre code) {
  padding: 0;
  border: 0;
  border-radius: 0;
  background-color: transparent;
  color: var(--ui-text-highlighted);
  font-family: inherit;
  font-size: inherit;
  white-space: pre;
}

.markdown-prose :deep(.markdown-code) {
  min-width: 0;
}

/* Highlighting: semantic text colours, which hold contrast in both themes. */
.markdown-prose :deep(:is(.hljs-comment, .hljs-quote)) {
  color: var(--ui-text-muted);
  font-style: italic;
}

.markdown-prose :deep(:is(.hljs-keyword, .hljs-selector-tag, .hljs-built_in, .hljs-name)) {
  color: var(--ui-primary);
}

.markdown-prose :deep(:is(.hljs-string, .hljs-regexp, .hljs-addition, .hljs-attribute)) {
  color: var(--ui-success);
}

.markdown-prose :deep(:is(.hljs-number, .hljs-literal, .hljs-symbol, .hljs-bullet)) {
  color: var(--ui-warning);
}

.markdown-prose :deep(:is(.hljs-title, .hljs-section, .hljs-type, .hljs-attr, .hljs-variable)) {
  color: var(--ui-info);
}

.markdown-prose :deep(.hljs-deletion) {
  color: var(--ui-error);
}

.markdown-prose :deep(.markdown-table-scroll) {
  max-width: 100%;
  overflow-x: auto;
}

.markdown-prose :deep(.markdown-table-scroll > table) {
  width: max-content;
  min-width: 100%;
  border-collapse: collapse;
}

.markdown-prose :deep(.comark-content th),
.markdown-prose :deep(.comark-content td) {
  padding: 0.375rem 0.625rem;
  border: 1px solid var(--ui-border);
  text-align: left;
  vertical-align: top;
}

.markdown-prose :deep(.comark-content th) {
  background-color: var(--ui-bg-muted);
  color: var(--ui-text-highlighted);
  font-weight: 600;
}

.markdown-prose :deep(.comark-content hr) {
  border: 0;
  border-top: 1px solid var(--ui-border);
}

/* Streaming caret: absolute so appending it never changes line wrapping or
   block height (zero layout shift). Animation respects reduced motion. */
.markdown-prose :deep(.markdown-stream-caret) {
  position: absolute;
  display: inline-block;
  width: 0.35em;
  height: 1em;
  margin-left: 0.125em;
  border-radius: 0.125rem;
  background-color: var(--ui-primary);
  pointer-events: none;
  animation: markdown-prose-caret-blink 1s steps(1, end) infinite;
}

@keyframes markdown-prose-caret-blink {
  0%,
  50% {
    opacity: 0.9;
  }
  51%,
  100% {
    opacity: 0.2;
  }
}

@media (prefers-reduced-motion: reduce) {
  .markdown-prose :deep(.markdown-stream-caret) {
    animation: none;
    opacity: 0.75;
  }
}
</style>
