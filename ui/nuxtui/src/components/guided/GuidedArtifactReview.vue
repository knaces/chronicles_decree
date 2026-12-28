<script setup lang="ts">
// Readable view of a guided result, so it can be checked before it is kept. Read-only; the JSON below it stays the editor.
import { computed } from 'vue';
import { scopeSummary } from '@/shared/instruction-scope';
import { guidedLoreEntries, guidedLoreEntry, parseGuidedArtifactDraft } from '@/stores/guided-helpers';

const props = defineProps<{ kind: string; json: string }>();

const artifact = computed(() => parseGuidedArtifactDraft(props.json).value);

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function words(value: unknown): string {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string').join(', ') : '';
}

function loreNote(keywords: string): string {
  return keywords ? `Keywords: ${keywords}` : 'Always in the prompt';
}

/** The rules of a universe or character: named instruction sets, and the late ones. */
const rules = computed(() => {
  if (!['universe', 'character'].includes(props.kind) || !artifact.value) return [];
  return [artifact.value.instructions, artifact.value.post_instructions].flatMap((list, late) =>
    (Array.isArray(list) ? list : []).map((entry) => ({
      key: text(record(entry).name),
      text: text(record(entry).instructions),
      note: [late ? 'Near the end of the prompt' : 'At the start of the prompt', scopeSummary(record(entry).scope as string[])]
        .filter(Boolean)
        .join(' - '),
    })),
  );
});
const greetings = computed(() => {
  const list = props.kind === 'greeting' ? artifact.value?.greetings : null;
  return (Array.isArray(list) ? list : []).map((entry, index) => ({
    key: `Greeting ${index + 1}`,
    text: text(entry),
    note: '',
  }));
});

const lore = computed(() => {
  if (!artifact.value) return null;
  if (props.kind === 'lorebook') return guidedLoreEntries(artifact.value);
  return props.kind === 'lore_entry' ? [guidedLoreEntry(artifact.value)].filter((entry) => entry !== null) : null;
});
const entries = computed(() =>
  lore.value
    ? lore.value.map((entry) => ({
        key: entry.key,
        text: text(entry.spec.description),
        note: loreNote(words(record(record(entry.spec.match).keyword).list)),
      }))
    : [...rules.value, ...greetings.value],
);

const fields = computed(() => {
  const value = artifact.value;
  if (!value) return [];
  if (props.kind === 'universe') {
    return [
      { label: "Creator's notes", text: text(value.note) },
      { label: 'Example', text: text(value.example) },
    ].filter((field) => field.text);
  }
  if (props.kind === 'scenario') {
    return [
      { label: "Creator's notes", text: text(value.note) },
      { label: 'Instruction', text: text(value.instruction) },
      { label: 'Post instruction', text: text(value.post_instruction) },
      { label: 'Image style', text: text(value.image_style) },
    ].filter((field) => field.text);
  }
  if (props.kind === 'lorebook') {
    return [{ label: "Creator's notes", text: text(value.note) }].filter((field) => field.text);
  }
  if (props.kind !== 'character') return [];
  return [
    { label: "Creator's notes", text: text(value.note) },
    { label: 'Played by', text: value.persona === true ? 'You (persona)' : 'The model' },
    { label: 'Description', text: text(value.description) },
    { label: 'Reminders', text: text(value.notes) },
    { label: 'Appearance', text: text(value.appearance) },
    { label: 'Personality', text: text(value.personality) },
    { label: 'Example', text: text(value.example) },
  ].filter((field) => field.text);
});
</script>

<template>
  <div v-if="artifact" data-guided-review class="flex min-w-0 flex-col gap-2 wrap-anywhere">
    <div class="flex min-w-0 flex-wrap items-baseline gap-x-2">
      <strong class="text-sm text-highlighted">{{ text(artifact.name) }}</strong>
      <span class="text-meta text-muted">{{ words(artifact.tags) }}</span>
    </div>
    <ul v-if="entries.length > 0" class="m-0 flex list-none flex-col gap-2 p-0">
      <li
        v-for="(entry, index) in entries"
        :key="index"
        data-guided-review-entry
        class="rounded-md border border-default p-2"
      >
        <p class="m-0 text-meta font-semibold text-highlighted">{{ entry.key }}</p>
        <p v-if="entry.note" class="m-0 text-meta text-muted">{{ entry.note }}</p>
        <p class="m-0 mt-1 whitespace-pre-wrap text-meta text-toned">{{ entry.text }}</p>
      </li>
    </ul>
    <dl v-if="fields.length > 0" class="m-0 flex flex-col gap-2">
      <div v-for="field in fields" :key="field.label">
        <dt class="text-meta font-semibold text-highlighted">{{ field.label }}</dt>
        <dd class="m-0 whitespace-pre-wrap text-meta text-toned">{{ field.text }}</dd>
      </div>
    </dl>
  </div>
</template>
