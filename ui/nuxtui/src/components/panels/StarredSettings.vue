<script setup lang="ts">
// "Advanced" of one starred entry: the settings of the entry editor without the
// name, text and switch, which the card above has. Saved as they are changed,
// like the text; a change that is not valid yet waits. Only what changed is
// written, over the entry as it is stored by then, so text typed meanwhile stays.
import { onBeforeUnmount, ref } from 'vue';
import { useEventListener } from '@vueuse/core';
import UButton from '@nuxt/ui/components/Button.vue';
import EntryEditor from './EntryEditor.vue';
import { validateEntryForm } from '@/composables/entry-form';
import type { EntryEditorOutput, LoreSpecValue } from '@/composables/entry-form';
import { patchBetween } from '@/composables/lore-changes';
import { useLoreRows } from '@/composables/lore-rows';
import type { LoreRow } from '@/composables/lore-rows';

const props = defineProps<{ row: LoreRow }>();

const SAVE_DELAY_MS = 400;

const { patchSettings } = useLoreRows();
const { ref: entryRef, key, own, source } = props.row;
/** The form starts here and is never replaced under its user. The card shows the switch. */
const opened = { key, spec: { ...props.row.spec, enabled: true } };

const STATE_TEXT = {
  '': '',
  saving: 'Saving',
  saved: 'Saved',
  invalid: 'Not saved yet: check the marked field',
  failed: 'Not saved',
} as const;
const state = ref<keyof typeof STATE_TEXT>('');
let stored: LoreSpecValue = opened.spec;
let wanted: LoreSpecValue | null = null;
let saving = false;
let timer = 0;

const fields = (spec: LoreSpecValue) => spec as unknown as Record<string, unknown>;

function change({ spec }: EntryEditorOutput): void {
  window.clearTimeout(timer);
  const valid = Object.keys(validateEntryForm({ key, spec }, 'lorebook')).length === 0;
  wanted = valid ? spec : null;
  state.value = valid ? 'saving' : 'invalid';
  if (valid) timer = window.setTimeout(save, SAVE_DELAY_MS);
}

async function save(): Promise<void> {
  window.clearTimeout(timer);
  if (saving) return;
  saving = true;
  while (wanted) {
    const spec = wanted;
    wanted = null;
    const patch = patchBetween(fields(stored), fields(spec));
    if (Object.keys(patch).length === 0 || (await patchSettings(entryRef, patch))) {
      stored = spec;
      if (!wanted && state.value === 'saving') state.value = 'saved';
    } else {
      // Newer input is on its own timer; this one waits for the user.
      if (!wanted && state.value === 'saving') {
        wanted = spec;
        state.value = 'failed';
      }
      break;
    }
  }
  saving = false;
}

function retry(): void {
  state.value = 'saving';
  void save();
}

useEventListener(window, 'pagehide', () => void save());
onBeforeUnmount(() => void save());
</script>

<template>
  <div data-starred-settings class="flex min-w-0 flex-col gap-3 border-t border-default pt-2">
    <div class="flex min-h-6 min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted">
      <p class="m-0 min-w-0 flex-1 basis-40">
        Saved as you change them<template v-if="!own">, for this chat only. {{ source.name }} keeps its own version</template>.
      </p>
      <span data-starred-settings-state role="status" :class="(state === 'invalid' || state === 'failed') && 'text-error'">
        {{ STATE_TEXT[state] }}
      </span>
      <UButton
        v-if="state === 'failed'"
        data-starred-settings-retry
        label="Try again"
        size="xs"
        color="neutral"
        variant="outline"
        class="touch-target"
        @click="retry"
      />
    </div>
    <EntryEditor :value="opened" variant="lorebook" :of-character="row.character !== undefined" settings-only embedded @change="change" />
  </div>
</template>
