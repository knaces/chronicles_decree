<script setup lang="ts">
// What a character is like: its lore (description with appearance and
// personality, its lorebook), then the example dialogue that only the AI
// playing it gets. Used by the character editor and for the characters of a
// universe; the owner applies each `update` to its draft.
import TokenCount from '@/components/tokens/TokenCount.vue';
import { computed, useId } from 'vue';
import FieldHelp from '@/components/container/FieldHelp.vue';
import FormField from '@/components/container/FormField.vue';
import FormSection from '@/components/container/FormSection.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import EntryEditor from '@/components/panels/EntryEditor.vue';
import EmbeddedLoreEntries from './EmbeddedLoreEntries.vue';
import LoreKind from './LoreKind.vue';
import type { CharacterEntry, LoreEntry, SheetData } from '@/contracts/wire.generated';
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

function setDescription(output: EntryEditorOutput): void {
  updateData((data) => ({ ...data, description: output.spec as unknown as CharacterEntry }));
}

function setOptionalDataText(field: 'appearance' | 'personality' | 'example', next: unknown): void {
  const text = asText(next);
  updateData((data) => {
    if (text.length === 0 && data[field] === undefined) return data;
    return { ...data, [field]: text };
  });
}

const lorebook = computed<LoreEntry[]>(() => props.value.data.entries ?? []);

function setLorebook(entries: LoreEntry[]): void {
  updateData((data) => ({ ...data, entries }));
}
</script>

<template>
  <div class="flex min-w-0 flex-col gap-6">
    <section class="flex min-w-0 flex-col gap-3" :aria-labelledby="`${ids}-lore`" data-sheet-group="lore">
      <h3 :id="`${ids}-lore`" class="m-0 flex items-center gap-1 text-sm font-semibold text-highlighted">
        Lore
        <FieldHelp label="Lore" text="Works like the entries of a lorebook, in every chat this character is in." />
      </h3>
      <FormSection
        title="Description"
        data-character-block="description"
        help="What everyone can know about this character. Appearance and Personality are sent with it as one lore entry, under the same triggers, so there is no need to repeat them here. The AI gets all three while it plays them too, even when the entry is not sent just then."
        :summary="firstLine(descriptionBlock().description)"
      >
        <template #actions>
          <LoreKind :spec="descriptionBlock()" variant="character-block" entry-key="description" />
        </template>
        <EntryEditor
          :value="{ key: 'description', spec: descriptionBlock() }"
          variant="character-block"
          embedded
          unnamed
          enabled-help="Off: nothing triggers the Description, so it never joins the story, and neither do Appearance and Personality, which go with it. The AI still gets those two when it plays the character or the universe reacts to them, and pictures still use Appearance."
          @change="setDescription"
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

      <EmbeddedLoreEntries
        :model-value="lorebook"
        variant="lorebook"
        :list-key="props.listKey"
        title="Lorebook"
        help="Facts about this character, in every chat they are in. A chat can change them for itself."
        ids
        of-character
        :card-regex="value.data.regex"
        @update:model-value="setLorebook"
      />
    </section>

    <section class="flex min-w-0 flex-col gap-3" :aria-labelledby="`${ids}-playing`" data-sheet-group="playing">
      <h3 :id="`${ids}-playing`" class="m-0 flex items-center gap-1 text-sm font-semibold text-highlighted">
        When the AI plays this character
        <FieldHelp label="When the AI plays this character" text="Not lore. The AI gets it only as part of the character it writes, together with Appearance and Personality from above." />
      </h3>
      <div class="long-text-grid">
        <FormField
          label="Example dialogue"
          name="example"
          help="A few lines in their voice. Sent before their first reply when the AI plays them as a party member; Settings > Scroll says how long it stays."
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
