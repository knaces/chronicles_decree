<script setup lang="ts">
// Instructions, regex rules and stored data of a character inside a universe,
// each closed until it is wanted. The character editor has a tab for each.
import { computed } from 'vue';
import FormSection from '@/components/container/FormSection.vue';
import { cardRuleSet, ruleSetSummary, validateRegexDraft } from '@/components/settings/regex-core';
import type { StorageCard } from '@/composables/use-picture-galleries';
import type { SheetData } from '@/contracts/wire.generated';
import CardRegexSection from './CardRegexSection.vue';
import CardStorageSection from './CardStorageSection.vue';
import InstructionSetsSection from './InstructionSetsSection.vue';
import { CHARACTER_INSTRUCTION_HINTS, withPart } from './editor-helpers';
import type { CharacterDraftValue } from './editor-helpers';
import { cardStorages, tablesOf } from './storage/storage-core';

const props = defineProps<{ value: CharacterDraftValue; card: StorageCard }>();
const emit = defineEmits<{ update: [mutator: (prev: CharacterDraftValue) => CharacterDraftValue] }>();

const data = computed(() => props.value.data);
const rules = computed(() => cardRuleSet(data.value.regex));
const issues = computed(() => validateRegexDraft(rules.value));

function count(number: number, noun: string): string {
  return number === 0 ? 'None' : `${number} ${noun}${number === 1 ? '' : 's'}`;
}
const instructions = computed(() =>
  count((data.value.instructions?.length ?? 0) + (data.value.post_instructions?.length ?? 0), 'instruction'));
const tables = computed(() =>
  count((cardStorages(data.value.extensions) ?? []).reduce((sum, item) => sum + tablesOf(item).length, 0), 'table'));

function updateData(change: (prev: SheetData) => SheetData): void {
  emit('update', (prev) => ({ ...prev, data: change(prev.data) }));
}
</script>

<template>
  <div class="flex min-w-0 flex-col gap-3" data-character-behavior>
    <FormSection title="Instructions" :summary="instructions" closed>
      <InstructionSetsSection :data="data" :hints="CHARACTER_INSTRUCTION_HINTS" @update="updateData" />
    </FormSection>
    <FormSection title="Regex" :summary="rules ? ruleSetSummary(rules) : 'Not readable'" closed>
      <CardRegexSection character :regex="data.regex" :issues="issues" @update="(regex) => updateData((prev) => withPart(prev, 'regex', regex))" />
    </FormSection>
    <FormSection title="Stored data" :summary="tables" closed>
      <CardStorageSection
        :extensions="data.extensions"
        :card-name="value.name"
        :card="card"
        @update="(extensions) => updateData((prev) => withPart(prev, 'extensions', extensions))"
      />
    </FormSection>
  </div>
</template>
