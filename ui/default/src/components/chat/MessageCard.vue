<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { Avatar, Badge, Button, Checkbox, Popover, Textarea } from 'openvue';
import { useChatStore, type Row } from '@/stores';
import { renderMarkdown } from './markdown';
import {
  formatTimestamp,
  initials,
  rowBadges,
  speakerName,
  splitBadges,
} from './chatHelpers';
import RowActions from './RowActions.vue';

const props = defineProps<{
  row: Row;
  selectionMode?: boolean;
  selected?: boolean;
  highlight?: boolean;
  variantInfo?: { index: number; total: number } | null;
}>();

const emit = defineEmits<{
  (e: 'toggle-select'): void;
  (e: 'step-variant', delta: -1 | 1): void;
  (e: 'remove-variant'): void;
}>();

const chat = useChatStore();

const speaker = computed(() => speakerName(props.row));
const badgeParts = computed(() => splitBadges(rowBadges(props.row)));
const bodyHtml = computed(() => renderMarkdown(props.row.text));
const saving = computed(() => chat.saving[`row:${props.row.id}`] === true);
const busy = computed(() => chat.isGenerating);
const rowError = computed(() => chat.rowErrors[props.row.id] ?? '');

const overflowPanel = ref<{ toggle: (event: Event) => void } | null>(null);

function showOverflow(event: MouseEvent): void {
  overflowPanel.value?.toggle(event);
}

// --- Inline edit ------------------------------------------------------------

const editing = ref(false);
const editText = ref('');
const editError = ref('');
const textareaRef = ref<{ $el?: HTMLElement; focus?: () => void } | null>(null);

async function startEdit(): Promise<void> {
  editText.value = props.row.text;
  editError.value = '';
  editing.value = true;
  await nextTick();
  const el = textareaRef.value?.$el as HTMLTextAreaElement | undefined;
  el?.focus?.();
  const len = editText.value.length;
  try {
    el?.setSelectionRange?.(len, len);
  } catch {
    // selection range may be unsupported before mount; ignore
  }
}

function cancelEdit(): void {
  if (saving.value) return;
  editing.value = false;
  editText.value = '';
  editError.value = '';
}

async function saveEdit(): Promise<void> {
  if (saving.value || busy.value) return;
  if (editText.value === props.row.text) {
    editing.value = false;
    return;
  }
  editError.value = '';
  const updated = await chat.updateRow(props.row.id, editText.value, props.row.revision);
  if (updated) {
    editing.value = false;
    editText.value = '';
  } else {
    editError.value = chat.rowErrors[props.row.id] ?? 'Could not save changes';
  }
}

function onEditInput(value: string | null | undefined): void {
  editText.value = value ?? '';
}

function onEditKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault();
    cancelEdit();
  } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    void saveEdit();
  }
}
</script>

<template>
  <article
    class="message-card u-col u-gap-1"
    :class="{
      'message-card--highlight': props.highlight,
      'message-card--selected': props.selected,
      'message-card--party': props.row.origin === 'party',
      'message-card--universe': props.row.origin === 'universe',
      'message-card--user': props.row.role === 'user',
    }"
    :data-row-id="props.row.id"
    :aria-label="`Message from ${speaker}`"
  >
    <div class="u-flex u-gap-2 message-card__header">
      <Checkbox
        v-if="props.selectionMode"
        :model-value="props.selected === true"
        binary
        :aria-label="`Select message from ${speaker}`"
        @update:model-value="() => emit('toggle-select')"
      />
      <Avatar :label="initials(speaker)" shape="circle" class="message-card__avatar" />
      <div class="u-col u-gap-1 u-grow">
        <div class="u-flex u-gap-2 message-card__title">
          <span class="message-card__speaker">{{ speaker }}</span>
          <Badge
            v-for="badge in badgeParts.visible"
            :key="badge.label"
            :value="badge.label"
            :severity="badge.severity"
            size="small"
          />
          <button
            v-if="badgeParts.hidden.length > 0"
            type="button"
            class="message-card__more-badges"
            :aria-label="`Show ${badgeParts.hidden.length} more badges`"
            @click="showOverflow"
          >
            +{{ badgeParts.hidden.length }}
          </button>
        </div>
        <div class="u-flex u-gap-2 u-muted message-card__meta">
          <span>{{ formatTimestamp(props.row.created_at) }}</span>
          <span class="u-truncate message-card__id" :title="props.row.id">#{{ props.row.id }}</span>
        </div>
      </div>
    </div>

    <Popover ref="overflowPanel">
      <div class="u-col u-gap-2 message-card__badge-details" aria-label="More badges">
        <Badge
          v-for="badge in badgeParts.hidden"
          :key="badge.label"
          :value="badge.label"
          :severity="badge.severity"
        />
      </div>
    </Popover>

    <div v-if="editing" class="u-col u-gap-2 message-card__edit">
      <Textarea
        ref="textareaRef"
        :model-value="editText"
        auto-resize
        rows="2"
        fluid
        aria-label="Edit message text"
        :disabled="saving || busy"
        @update:model-value="onEditInput"
        @keydown="onEditKeydown"
      />
      <div class="u-flex u-gap-2 message-card__edit-actions">
        <Button
          size="small"
          label="Save"
          :loading="saving"
          :disabled="saving || busy"
          @click="saveEdit"
        />
        <Button
          size="small"
          label="Cancel"
          text
          severity="secondary"
          :disabled="saving"
          @click="cancelEdit"
        />
        <span class="u-muted message-card__edit-hint">Ctrl+Enter saves, Esc cancels</span>
      </div>
      <p v-if="editError || rowError" class="message-card__error" role="alert">
        {{ editError || rowError }}
      </p>
    </div>
    <div v-else class="chat-md message-card__body" v-html="bodyHtml" />

    <div v-if="props.selectionMode" class="message-card__select-hint u-muted">
      {{ props.selected ? 'Selected' : 'Click checkbox to select' }}
    </div>

    <RowActions
      v-if="!editing"
      :row="props.row"
      :variant-info="props.variantInfo ?? null"
      @edit="startEdit"
      @step-variant="(delta: -1 | 1) => emit('step-variant', delta)"
      @remove-variant="() => emit('remove-variant')"
    />
    <p v-if="!editing && rowError" class="message-card__error" role="alert">{{ rowError }}</p>
  </article>
</template>

<style scoped>
.message-card {
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  border-radius: 8px;
  background: var(--p-content-background, transparent);
}
.message-card--user {
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.04));
}
.message-card--party {
  border-left: 3px solid var(--p-teal-400, #2dd4bf);
}
.message-card--universe {
  border-left: 3px solid var(--p-violet-400, #a78bfa);
}
.message-card--highlight {
  outline: 2px solid var(--p-primary-color, #3b82f6);
  outline-offset: 1px;
}
.message-card--selected {
  background: var(--p-highlight-background, rgba(59, 130, 246, 0.12));
}
.message-card__header {
  align-items: center;
}
.message-card__avatar {
  flex: none;
}
.message-card__title {
  align-items: center;
  flex-wrap: wrap;
}
.message-card__speaker {
  font-weight: 600;
}
.message-card__meta {
  font-size: 0.75rem;
  align-items: center;
  min-width: 0;
}
.message-card__id {
  max-width: 12rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.message-card__more-badges {
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.3));
  border-radius: 999px;
  background: none;
  color: inherit;
  font: inherit;
  font-size: 0.7rem;
  line-height: 1.2;
  padding: 0.05rem 0.4rem;
  cursor: pointer;
}
.message-card__badge-details {
  min-width: 8rem;
  padding: 0.25rem;
}
.message-card__edit-actions {
  align-items: center;
  flex-wrap: wrap;
}
.message-card__edit-hint {
  font-size: 0.72rem;
}
.message-card__error {
  margin: 0;
  color: var(--p-message-error-color, #b91c1c);
  font-size: 0.82rem;
}
.message-card__select-hint {
  font-size: 0.72rem;
}
</style>
