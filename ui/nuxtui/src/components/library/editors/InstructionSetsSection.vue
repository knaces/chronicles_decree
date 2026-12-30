<script setup lang="ts">
// The instruction sets and post instructions of a universe card or a character.
// The owner applies each `update` to its draft.
import FormField from '@/components/container/FormField.vue';
import WithHelp from '@/components/container/WithHelp.vue';
import TagReaders from '@/components/panels/TagReaders.vue';
import TokenCount from '@/components/tokens/TokenCount.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import type { InstructionSet } from '@/contracts/wire.generated';
import { scopeSummary } from '@/shared/instruction-scope';
import NestedList from './NestedList.vue';
import ScopeField from './ScopeField.vue';
import {
  LONG_TEXT_PROPS,
  NOTE_PROPS,
  duplicateArrayItem,
  firstLine,
  moveArrayItem,
  uniqueName,
} from './editor-helpers';
import type { CardInstructions } from './editor-helpers';

type Section = 'instructions' | 'post_instructions';
const INSTRUCTION_SECTIONS: readonly Section[] = ['instructions', 'post_instructions'];

const props = defineProps<{
  data: CardInstructions;
  saving?: boolean;
  hints?: { instructions: string };
}>();
const emit = defineEmits<{ update: [change: <T extends CardInstructions>(data: T) => T] }>();

function asText(next: unknown): string {
  return next === null || next === undefined ? '' : String(next);
}

function updateInstructionList(
  section: Section,
  mutator: (list: InstructionSet[]) => InstructionSet[],
): void {
  emit('update', (data) => ({ ...data, [section]: mutator([...(data[section] ?? [])]) }));
}

function addInstruction(section: Section): void {
  const list = props.data[section] ?? [];
  const entry: InstructionSet = {
    name: uniqueName(
      section === 'instructions' ? 'Instruction' : 'Post instruction',
      list.map((item) => item.name),
    ),
    instructions: '',
    // The server omits sets with neither default_toggle nor required.
    default_toggle: true,
  };
  updateInstructionList(section, (current) => [...current, entry]);
}

function removeInstruction(section: Section, index: number): void {
  updateInstructionList(section, (list) => list.filter((_, current) => current !== index));
}

function moveInstruction(
  section: Section,
  from: number,
  to: number,
): void {
  updateInstructionList(section, (list) => moveArrayItem(list, from, to));
}

function mutateInstruction(
  section: Section,
  index: number,
  mutator: (item: InstructionSet) => InstructionSet,
): void {
  updateInstructionList(section, (list) =>
    list.map((item, current) => (current === index ? mutator(item) : item)),
  );
}

function setInstructionField(
  section: Section,
  index: number,
  field: 'name' | 'instructions' | 'note',
  next: unknown,
): void {
  const text = asText(next);
  mutateInstruction(section, index, (item) => {
    if (field === 'note' && text.length === 0 && item.note === undefined) return item;
    return { ...item, [field]: text };
  });
}

function setInstructionBool(
  section: Section,
  index: number,
  field: 'default_toggle' | 'required',
  checked: unknown,
): void {
  mutateInstruction(section, index, (item) => ({ ...item, [field]: checked === true }));
}

function setInstructionScope(section: Section, index: number, scope: string[]): void {
  mutateInstruction(section, index, (item) => {
    const { scope: _, ...rest } = item;
    return scope.length > 0 ? { ...rest, scope } : rest;
  });
}
</script>

<template>
  <div class="flex min-w-0 flex-col gap-5">
      <div
        v-for="section in INSTRUCTION_SECTIONS"
        :key="section"
        class="flex min-w-0 flex-col gap-3"
        :data-universe-instruction-section="section"
      >
        <NestedList
          name="universe-instruction"
          :list-key="section"
          :title="section === 'instructions' ? 'Instruction sets' : 'Post instructions'"
          :noun="section === 'instructions' ? 'instruction set' : 'post instruction'"
          :hint="
            section === 'instructions'
              ? (hints?.instructions ?? 'Rules at the start of the prompt.')
              : 'Rules near the end of the prompt, where the model minds them most.'
          "
          :items="data[section] ?? []"
          :title-of="(item) => item.name || 'Unnamed'"
          :summary-of="(item) => [scopeSummary(item.scope), item.note || firstLine(item.instructions)].filter(Boolean).join(' - ')"
          :text-of="(item) => item.instructions"
          :disabled="saving"
          @add="addInstruction(section)"
          @move="(from, to) => moveInstruction(section, from, to)"
          @duplicate="(index) => updateInstructionList(section, (list) => duplicateArrayItem(list, index, 'name'))"
          @remove="(index) => removeInstruction(section, index)"
        >
          <template #status="{ item, index }">
            <span
              v-if="item.default_toggle !== true && item.required !== true"
              :data-universe-instruction-off="`${section}:${index}`"
              class="text-xs text-warning"
              role="status"
            >Off: not sent</span>
          </template>
          <template #default="{ item, index }">
          <div class="@container">
          <div class="grid min-w-0 grid-cols-1 items-start gap-3 @2xl:grid-cols-[1fr_2fr]">
            <FormField label="Name" help="Shown in this list." name="instruction_name">
              <UInput
                :data-universe-instruction-name="`${section}:${index}`"
                :model-value="item.name"
                
                class="w-full"
                @update:model-value="setInstructionField(section, index, 'name', $event)"
              />
            </FormField>
            <FormField label="Creator's notes" help="What it is for, so you know without reading it. Never sent to the AI." name="instruction_note">
              <UTextarea
                :data-universe-instruction-note="`${section}:${index}`"
                :model-value="item.note ?? ''"
                v-bind="NOTE_PROPS"
                class="w-full"
                @update:model-value="setInstructionField(section, index, 'note', $event)"
              />
            </FormField>
          </div>
          </div>

          <FormField label="Instructions" help="Sent as written, every turn." name="instruction_text">
            <UTextarea
              :data-universe-instruction-text="`${section}:${index}`"
              :model-value="item.instructions"
              :rows="4"
              v-bind="LONG_TEXT_PROPS"
              class="w-full"
              @update:model-value="
                setInstructionField(section, index, 'instructions', $event)
              "
            />
            <TokenCount :text="item.instructions" />
            <TagReaders :text="item.instructions" :card-regex="data.regex ?? null" />
          </FormField>

          <div class="flex flex-wrap items-center gap-4">
            <WithHelp label="On by default" text="Whether new chats start with this instruction on. Each chat can switch it.">
              <USwitch
                :data-universe-instruction-default-toggle="`${section}:${index}`"
                label="On by default"
                :model-value="item.default_toggle === true"
              
                @update:model-value="
                  setInstructionBool(section, index, 'default_toggle', $event)
                "
              />
            </WithHelp>
            <WithHelp label="Required" text="Always sent. A chat cannot switch it off.">
              <USwitch
                :data-universe-instruction-required="`${section}:${index}`"
                label="Required"
                :model-value="item.required === true"
              
                @update:model-value="setInstructionBool(section, index, 'required', $event)"
              />
            </WithHelp>
          </div>

          <ScopeField
            :data-universe-instruction-scope="`${section}:${index}`"
            :scope="item.scope"
            :disabled="saving"
            @update="setInstructionScope(section, index, $event)"
          />
          </template>
        </NestedList>
      </div>
  </div>
</template>
