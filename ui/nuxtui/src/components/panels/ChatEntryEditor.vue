<script setup lang="ts">
// Editor of one lorebook entry in the open chat. An entry of the chat's own
// lorebook is saved over the revision it was opened with; one of the universe or
// the library keeps its original, and only this chat's changes are saved.
// Without an entry it adds one to the chat's lorebook. The draft takes part in
// the leave guard.
import { computed, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { useOpenInApp } from '@/app/open-in-app';
import EntryEditor from './EntryEditor.vue';
import StarToggle from './StarToggle.vue';
import { useEntryLeaveGuard } from '@/composables/use-entry-leave-guard';
import { variantDefaults } from '@/composables/entry-form';
import type { EntryEditorOutput, EntryEditorValue } from '@/composables/entry-form';
import { useLoreRows } from '@/composables/lore-rows';
import type { LoreRow } from '@/composables/lore-rows';
import { icons } from '@/design/icons';
import { useChatLoreStore } from '@/stores';
import { ENTRY_CONFLICT_MESSAGE, nextEntryPosition } from './lore-helpers';

const props = defineProps<{ row?: LoreRow | null }>();
/** `close`: nothing is open any more; `saved`: the entry by its ref, stored. */
const emit = defineEmits<{ close: []; saved: [ref: string] }>();

const lore = useChatLoreStore();
const { rowOf, saveChange, reset, libraryPath } = useLoreRows();
const openInApp = useOpenInApp();

/** The entry as it was opened; `current` follows what is stored. */
const opened = props.row ?? null;
const current = computed(() => (opened ? rowOf(opened.ref) : undefined));
const inherited = opened !== null && !opened.own;
const value: EntryEditorValue = opened
  ? { key: opened.key, spec: opened.spec }
  : { key: '', spec: variantDefaults('lorebook') };
/** Revision the editor opened with; null once its user chose to replace a newer one. */
let revision: number | null = opened?.own?.revision ?? null;

const footerTarget = ref<HTMLElement | null>(null);
let storedRef = opened?.ref ?? '';
const saving = ref(false);
const error = ref<string | null>(null);

const leaveGuard = useEntryLeaveGuard('lorebook', () => emit('close'));
leaveGuard.track(opened?.ref ?? 'new:chat', value, save);

async function write({ key, spec }: EntryEditorOutput): Promise<string | null> {
  if (!opened) {
    const created = await lore.createEntry({ key, position: nextEntryPosition(lore.entries), spec });
    if (!created) return lore.error?.message ?? 'The entry could not be added';
    storedRef = `chat:${created.id}`;
    return null;
  }
  if (inherited) return (await saveChange(opened, spec)) ? null : 'The change could not be saved';
  const entry = current.value?.own;
  if (!entry) return 'This entry was deleted';
  const updated = await lore.updateEntry(entry.id, {
    expected_revision: revision ?? entry.revision,
    key,
    position: entry.position,
    character_id: entry.character_id,
    spec,
  });
  if (updated) return null;
  if (lore.error?.code !== 'conflict') return lore.error?.message ?? 'The entry could not be saved';
  lore.clearError();
  revision = null; // the next save knows about the other change
  return ENTRY_CONFLICT_MESSAGE;
}

/** Rejects when nothing was saved, as the leave guard expects. */
async function save(output: EntryEditorOutput): Promise<void> {
  if (saving.value) return;
  saving.value = true;
  try {
    error.value = await write(output);
  } finally {
    saving.value = false;
  }
  if (error.value) throw { message: error.value, code: 'save_failed' };
  emit('saved', storedRef);
}

async function toOriginal(): Promise<void> {
  if (!current.value) return;
  await reset(current.value);
  if (opened?.gone) emit('close');
  else emit('saved', storedRef);
}
</script>

<template>
  <div data-chat-entry-editor class="flex min-h-0 min-w-0 flex-1 flex-col">
    <div class="min-h-0 flex-1 overflow-y-auto p-3">
      <div class="flex min-w-0 max-w-3xl flex-col gap-3">
        <div class="flex min-w-0 items-center gap-2">
          <h2 class="m-0 min-w-0 flex-1 line-clamp-2 wrap-anywhere text-sm font-semibold text-highlighted">
            {{ opened ? opened.key : 'New entry for this chat' }}
          </h2>
          <StarToggle v-if="current" :row="current" />
        </div>
        <div v-if="opened && inherited" data-chat-entry-inherited class="flex min-w-0 flex-wrap items-center gap-2 rounded-md bg-elevated p-2 text-xs text-muted">
          <p class="m-0 min-w-0 flex-1 basis-48">
            <template v-if="opened.gone">{{ opened.source.name }} no longer has this entry. This chat keeps it as you changed it.</template>
            <template v-else>Changes count <strong class="font-medium text-default">for this chat only</strong>. {{ opened.source.name }} keeps its own version.</template>
          </p>
          <UButton
            v-if="current?.change"
            data-chat-entry-reset
            :icon="icons.rotateCcw"
            label="Reset"
            :title="opened.gone ? 'Drop this chat\'s version; nothing is left of the entry' : `Use it as ${opened.source.name} has it`"
            size="xs"
            color="neutral"
            variant="outline"
            class="touch-target"
            @click="toOriginal"
          />
          <UButton
            v-if="!opened.gone"
            data-chat-entry-library
            label="Edit in library"
            title="Edit the original, for every chat that uses it"
            size="xs"
            color="neutral"
            variant="link"
            class="touch-target"
            @click="openInApp(libraryPath(opened.source))"
          />
        </div>
        <UAlert
          v-if="error"
          data-chat-entry-error
          color="error"
          variant="subtle"
          :title="error"
          role="alert"
        />
        <EntryEditor
          :value="value"
          variant="lorebook"
          :unnamed="inherited"
          :of-character="opened?.character !== undefined"
          :saving="saving"
          :footer-target="footerTarget"
          @save="leaveGuard.save"
          @change="leaveGuard.change"
          @cancel="emit('close')"
        />
      </div>
    </div>
    <div ref="footerTarget" class="shrink-0" />
  </div>
</template>
