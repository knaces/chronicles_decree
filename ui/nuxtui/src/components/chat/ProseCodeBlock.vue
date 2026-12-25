<script setup lang="ts">
// Fenced code block of the markdown owner: language label and copy.
import { onBeforeUnmount, ref, type VNode } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { icons } from '@/design/icons';
import HighlightedCode from './HighlightedCode.vue';
import { codeText } from './code-text';

const props = defineProps<{ language?: string }>();
defineSlots<{ default?: () => VNode[] }>();

const block = ref<HTMLElement | null>(null);
const feedback = ref('');
let timer: ReturnType<typeof setTimeout> | undefined;

async function copy(): Promise<void> {
  try {
    await navigator.clipboard.writeText(block.value?.textContent ?? '');
    feedback.value = 'Copied';
  } catch {
    feedback.value = 'Copy failed';
  }
  clearTimeout(timer);
  timer = setTimeout(() => (feedback.value = ''), 2000);
}

onBeforeUnmount(() => clearTimeout(timer));
</script>

<template>
  <div class="markdown-code" data-code-block>
    <div class="flex items-center justify-between gap-2 text-meta text-muted">
      <span data-code-language class="min-w-0 truncate">{{ props.language || 'text' }}</span>
      <span class="flex items-center gap-1">
        <span role="status">{{ feedback }}</span>
        <UButton
          data-code-copy
          type="button"
          :icon="icons.copy"
          size="xs"
          color="neutral"
          variant="ghost"
          class="touch-target touch-square"
          aria-label="Copy code"
          title="Copy code"
          @click="copy"
        />
      </span>
    </div>
    <pre ref="block" :data-language="props.language"><HighlightedCode
        v-if="props.language && codeText($slots.default?.()) !== null"
        :code="codeText($slots.default?.()) ?? ''"
        :language="props.language"
      /><slot v-else /></pre>
  </div>
</template>
