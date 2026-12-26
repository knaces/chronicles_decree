<script setup lang="ts">
// What a character is like: description, notes, appearance, personality, example dialogue
// and extra entries. Used by the character editor and for the characters of a
// universe; the owner applies each `update` to its draft.
import TokenCount from '@/components/tokens/TokenCount.vue';
import { computed } from 'vue';
import FormField from '@/components/container/FormField.vue';
import FormSection from '@/components/container/FormSection.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import EntryEditor from '@/components/panels/EntryEditor.vue';
import EmbeddedLoreEntries from './EmbeddedLoreEntries.vue';
import type { CharacterEntry, CharacterLoreEntry, SheetData } from '@/contracts/wire.generated';
import type { EntryEditorOutput } from '@/composables/entry-form';
import { LONG_TEXT_PROPS, firstLine } from './editor-helpers';
import type { CharacterDraftValue } from './editor-helpers';

const props = withDefaults(defineProps<{ value: CharacterDraftValue; listKey?: string }>(), {
  listKey: 'character',
});
const emit = defineEmits<{
  update: [mutator: (prev: CharacterDraftValue) => CharacterDraftValue];
}>();

function asText(next: unknown): string {
  return next === null || next === undefined ? '' : String(next);
}

function updateData(mutator: (data: SheetData) => SheetData): void {
  emit('update', (prev) => ({ ...prev, data: mutator(prev.data) }));
}

function descriptionBlock(): CharacterEntry {
  return props.value.data.description ?? { description: '' };
}

function notesBlock(): CharacterEntry {
  return props.value.data.notes ?? { description: '' };
}

function handleBlockChange(section: 'description' | 'notes', output: EntryEditorOutput): void {
  updateData((data) => ({
    ...data,
    [section]: output.spec as unknown as CharacterEntry,
  }));
}

function setOptionalDataText(field: 'appearance' | 'personality' | 'example', next: unknown): void {
  const text = asText(next);
  updateData((data) => {
    if (text.length === 0 && data[field] === undefined) return data;
    return { ...data, [field]: text };
  });
}

const extraEntries = computed<CharacterLoreEntry[]>(() => props.value.data.entries ?? []);

function setExtraEntries(entries: CharacterLoreEntry[]): void {
  updateData((data) => ({ ...data, entries }));
}
</script>

<template>
  <div class="flex min-w-0 flex-col gap-4">
    <FormSection
      title="Description"
      data-character-block="description"
      :summary="firstLine(descriptionBlock().description)"
    >
      <p class="m-0 mb-3 text-xs text-muted">What everyone can know about this character.</p>
      <EntryEditor
        :value="{ key: 'description', spec: descriptionBlock() }"
        variant="character-block"
        embedded
        unnamed
        @change="handleBlockChange('description', $event)"
      />
    </FormSection>

    <FormSection
      title="Notes"
      data-character-block="notes"
      :summary="firstLine(notesBlock().description)"
      closed
    >
      <p class="m-0 mb-3 text-xs text-muted">Reminders the AI gets only when the character is involved.</p>
      <EntryEditor
        :value="{ key: 'notes', spec: notesBlock() }"
        variant="character-block"
        embedded
        unnamed
        @change="handleBlockChange('notes', $event)"
      />
    </FormSection>

    <div class="long-text-grid">
      <FormField
        label="Appearance"
        name="appearance"
        help="What a picture of them shows: face, hair, build, clothes. Used for pictures they are in, and when the AI plays them as a party member. The main reply does not get it."
      >
        <UTextarea
          data-character-appearance
          :model-value="value.data.appearance ?? ''"
          :rows="3"
          v-bind="LONG_TEXT_PROPS"
          class="w-full"
          @update:model-value="setOptionalDataText('appearance', $event)"
        />
        <TokenCount :text="value.data.appearance ?? ''" />
      </FormField>
      <FormField
        label="Personality"
        name="personality"
        help="How they think and act. Used when the AI plays them as a party member."
      >
        <UTextarea
          data-character-personality
          :model-value="value.data.personality ?? ''"
          :rows="3"
          v-bind="LONG_TEXT_PROPS"
          class="w-full"
          @update:model-value="setOptionalDataText('personality', $event)"
        />
        <TokenCount :text="value.data.personality ?? ''" />
      </FormField>
      <FormField
        label="Example dialogue"
        name="example"
        help="A few lines in their voice. Used when the AI plays them as a party member."
      >
        <UTextarea
          data-character-example
          :model-value="value.data.example ?? ''"
          :rows="3"
          v-bind="LONG_TEXT_PROPS"
          class="w-full"
          @update:model-value="setOptionalDataText('example', $event)"
        />
        <TokenCount :text="value.data.example ?? ''" />
      </FormField>
    </div>

    <EmbeddedLoreEntries
      :model-value="extraEntries"
      variant="character-block"
      :list-key="props.listKey"
      title="Extra entries"
      hint="More facts about this character, each with its own rules for when it joins the prompt."
      @update:model-value="setExtraEntries"
    />
  </div>
</template>
