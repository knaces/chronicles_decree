<script setup lang="ts">
// What a character is like: its lore (description with appearance and
// personality, notes, extra entries), then the example dialogue that only the AI
// playing it gets. Used by the character editor and for the characters of a
// universe; the owner applies each `update` to its draft.
import TokenCount from '@/components/tokens/TokenCount.vue';
import { computed, useId } from 'vue';
import FormField from '@/components/container/FormField.vue';
import FormSection from '@/components/container/FormSection.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import EntryEditor from '@/components/panels/EntryEditor.vue';
import EmbeddedLoreEntries from './EmbeddedLoreEntries.vue';
import LoreKind from './LoreKind.vue';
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

const ids = useId();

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
  <div class="flex min-w-0 max-w-[64rem] flex-col gap-6">
    <section class="flex min-w-0 flex-col gap-3" :aria-labelledby="`${ids}-lore`" data-sheet-group="lore">
      <div>
        <h3 :id="`${ids}-lore`" class="m-0 text-sm font-semibold text-highlighted">Lore</h3>
        <p class="m-0 text-xs text-muted">Works like the entries of a lorebook, in every chat this character is in.</p>
      </div>
      <FormSection
        title="Description"
        data-character-block="description"
        :summary="firstLine(descriptionBlock().description)"
      >
        <template #actions>
          <LoreKind :spec="descriptionBlock()" variant="character-block" entry-key="description" />
        </template>
        <p class="m-0 mb-3 text-xs text-muted">What everyone can know about this character. Appearance and Personality are sent with it as one lore entry, under the same triggers, so there is no need to repeat them here. The AI gets all three while it plays them too, even when the entry is not sent just then.</p>
        <EntryEditor
          :value="{ key: 'description', spec: descriptionBlock() }"
          variant="character-block"
          embedded
          unnamed
          enabled-help="Off: nothing triggers the Description, so it never joins the story, and neither do Appearance and Personality, which go with it. The AI still gets those two when it plays the character or the universe reacts to them, and pictures still use Appearance."
          @change="handleBlockChange('description', $event)"
        >
          <template #more-text>
            <div class="long-text-grid">
              <FormField
                label="Appearance"
                name="appearance"
                help="What a picture of them shows: face, hair, build, clothes. Joins the story with the Description. Also used for pictures they are in and, with the Description off too, when the AI plays them or the universe reacts to them."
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
                help="How they think and act. Joins the story with the Description. Also sent, with the Description off too, when the AI plays them or the universe reacts to them."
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
            </div>
          </template>
        </EntryEditor>
      </FormSection>

      <FormSection
        title="Notes"
        data-character-block="notes"
        :summary="firstLine(notesBlock().description)"
        closed
      >
        <template #actions>
          <LoreKind :spec="notesBlock()" variant="character-block" entry-key="notes" />
        </template>
        <p class="m-0 mb-3 text-xs text-muted">Reminders for when the character is involved. Unless you change the triggers, they join when the name comes up.</p>
        <EntryEditor
          :value="{ key: 'notes', spec: notesBlock() }"
          variant="character-block"
          embedded
          unnamed
          @change="handleBlockChange('notes', $event)"
        />
      </FormSection>

      <EmbeddedLoreEntries
        :model-value="extraEntries"
        variant="character-block"
        :list-key="props.listKey"
        title="Extra entries"
        hint="More lore about this character, each entry with its own triggers. Normal lore unless you set it to transient."
        @update:model-value="setExtraEntries"
      />
    </section>

    <section class="flex min-w-0 flex-col gap-3" :aria-labelledby="`${ids}-playing`" data-sheet-group="playing">
      <div>
        <h3 :id="`${ids}-playing`" class="m-0 text-sm font-semibold text-highlighted">When the AI plays this character</h3>
        <p class="m-0 text-xs text-muted">Not lore. The AI gets it only as part of the character it writes, together with Appearance and Personality from above.</p>
      </div>
      <div class="long-text-grid">
        <FormField
          label="Example dialogue"
          name="example"
          help="A few lines in their voice. Sent only when the AI plays them as a party member."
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
    </section>
  </div>
</template>
