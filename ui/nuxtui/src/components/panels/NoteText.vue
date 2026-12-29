<script setup lang="ts">
// Name and text of one note, typed in place and saved as it
// is typed. Every keystroke goes to the store, which keeps it in this browser at
// once. While the user types here nothing replaces the text; on leaving, the
// field shows the stored one again.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import TokenCount from '@/components/tokens/TokenCount.vue';
import { icons } from '@/design/icons';
import { useChatLoreStore } from '@/stores';
import type { ChatNote } from '@/stores';

const props = defineProps<{
  note: ChatNote;
  /** The name can be typed too; a lorebook entry is renamed in its editor. */
  named?: boolean;
  /** A library entry is shown as it is there. */
  readonly?: boolean;
  /** Start with the cursor in the text. */
  autofocus?: boolean;
  /** In a dialog of its own, where the text takes all the height there is. */
  large?: boolean;
}>();

const SAVED_SHOWN_MS = 2000;
const EMPTY_HINT = 'A note needs some text, so the last text is back. Switch the note off or delete it instead.';

const lore = useChatLoreStore();

type Field = 'title' | 'text';
const typed = ref<Partial<Record<Field, string>>>({});
const hint = ref('');
let before = { title: '', text: '' };
let written: Promise<unknown> = Promise.resolve();

const shown = (field: Field): string => typed.value[field] ?? props.note[field];

function focus(field: Field): void {
  before = { title: shown('title'), text: shown('text') };
  hint.value = '';
  typed.value = { ...typed.value, [field]: shown(field) };
}
function write(field: Field, value: string): void {
  // Without any text there is nothing to save yet; the name goes along with it.
  if (!shown('text').trim() && !props.note.text.trim()) return;
  const title = props.note.text.trim() ? undefined : typed.value.title?.trim();
  written = lore.writeNote(props.note.id, { ...(title && { title }), [field]: value }, props.note.about);
}
function type(field: Field, value: unknown): void {
  const next = String(value ?? '');
  typed.value = { ...typed.value, [field]: next };
  if (next.trim()) write(field, next);
}
async function leave(field: Field): Promise<void> {
  if (!typed.value[field]?.trim() && before[field].trim()) {
    if (props.note[field] !== before[field]) write(field, before[field]);
    if (field === 'text') hint.value = EMPTY_HINT;
  }
  const last = typed.value[field];
  await written;
  if (typed.value[field] !== last || last === undefined) return;
  // A new note has no stored text yet; what was typed stays in the field.
  if (!props.note.text.trim() && last.trim()) return;
  const { [field]: _, ...rest } = typed.value;
  typed.value = rest;
}

// --- State ---------------------------------------------------------------------

const saved = ref(false);
let savedTimer = 0;
watch(
  () => props.note.edit,
  (edit, previous) => {
    window.clearTimeout(savedTimer);
    saved.value = !edit && previous !== undefined;
    if (saved.value) savedTimer = window.setTimeout(() => (saved.value = false), SAVED_SHOWN_MS);
  },
);
onBeforeUnmount(() => window.clearTimeout(savedTimer));

const state = computed(() => {
  const edit = props.note.edit;
  if (edit?.failed) return '';
  if (edit?.offline) return 'Waiting for the connection';
  if (edit) return 'Saving';
  return saved.value ? 'Saved' : '';
});

const largeOpen = ref(false);

const textField = ref<{ textareaRef?: HTMLTextAreaElement | null } | null>(null);
onMounted(() => {
  const field = props.autofocus ? textField.value?.textareaRef : null;
  field?.focus();
  // Browsers differ on where the cursor starts: a long text is read from its top.
  if (props.large) field?.setSelectionRange(0, 0);
  if (props.large && field) field.scrollTop = 0;
});
</script>

<template>
  <div class="flex min-w-0 flex-col" :class="large && 'min-h-0 flex-1 p-3'">
    <div class="flex min-w-0 items-center gap-1">
      <slot name="before" />
      <UInput
        v-if="named"
        data-note-title
        :model-value="shown('title')"
        placeholder="Name (optional)"
        aria-label="Name of the note"
        variant="ghost"
        size="sm"
        class="min-w-0 flex-1 font-medium"
        @focus="focus('title')"
        @blur="leave('title')"
        @update:model-value="type('title', $event)"
      />
      <h3
        v-else
        class="m-0 min-w-0 flex-1 truncate px-2.5 text-sm font-medium"
        :class="note.enabled ? 'text-highlighted' : 'text-muted'"
        :title="note.title"
      >
        {{ note.title }}
      </h3>
      <span data-note-state class="shrink-0 text-xs text-muted" role="status">{{ state }}</span>
      <slot name="after" />
    </div>
    <UTextarea
      ref="textField"
      :readonly="readonly"
      data-note-text
      :model-value="shown('text')"
      :rows="1"
      :maxrows="large ? 0 : 14"
      :autoresize="!large"
      variant="ghost"
      placeholder="What the AI should keep in mind"
      :aria-label="`Text of ${note.title || 'the new note'}`"
      class="w-full"
      :class="large && 'min-h-0 flex-1'"
      :ui="{ base: [large ? 'h-full min-h-[50dvh] resize-none' : 'field-sizing-content max-h-80', note.enabled ? 'text-default' : 'text-muted'] }"
      @focus="!readonly && focus('text')"
      @blur="!readonly && leave('text')"
      @update:model-value="type('text', $event)"
    />
    <div class="flex min-w-0 items-center gap-2 px-2.5">
      <TokenCount data-note-tokens :text="shown('text')" />
      <UButton
        v-if="!large"
        data-note-large
        :icon="icons.maximize"
        label="Open large"
        size="xs"
        color="neutral"
        variant="ghost"
        class="touch-target ms-auto"
        @click="largeOpen = true"
      />
    </div>
    <DialogContainer
      v-if="largeOpen"
      open
      page
      :title="note.title || 'New note'"
      @update:open="largeOpen = false"
    >
      <template #body>
        <NoteText :note="note" :named="named" :readonly="readonly" large autofocus />
      </template>
    </DialogContainer>
    <p v-if="hint" data-note-hint class="m-0 px-2.5 text-xs text-muted" role="status">{{ hint }}</p>
    <div v-if="note.edit?.failed" data-note-error class="flex flex-wrap items-center gap-2 px-2.5 text-xs text-error" role="alert">
      <span class="min-w-0 flex-1 basis-40 break-words">Not saved: {{ note.edit.message }}</span>
      <UButton
        label="Try again"
        size="xs"
        color="neutral"
        variant="outline"
        class="touch-target"
        @click="lore.writeNote(note.id, {})"
      />
    </div>
  </div>
</template>
