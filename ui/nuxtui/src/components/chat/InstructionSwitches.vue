<script setup lang="ts">
// The instructions a card leaves to the chat, folded: each to read and to switch
// for the chat being made. `model` holds only what differs from the card. Shows
// nothing without any; required instructions are not listed.
import { computed, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import ReadingRow from '@/components/library/ReadingRow.vue';
import { withToggles } from '@/components/settings/chat-settings-helpers';
import type { InstructionToggle } from '@/components/settings/chat-settings-helpers';
import { icons } from '@/design/icons';
import { scenarioLabel } from '@/stores/chat-list-core';

const props = withDefaults(defineProps<{ sets: InstructionToggle[]; title: string; disabled?: boolean }>(), {
  disabled: false,
});
const model = defineModel<Record<string, boolean>>({ required: true });

const open = ref(false);
const openTexts = ref<Record<string, boolean>>({});
const isOn = (set: InstructionToggle): boolean => model.value[set.name] ?? set.initial;
const onCount = computed(() => props.sets.filter(isOn).length);
</script>

<template>
  <UCollapsible
    v-if="props.sets.length > 0"
    v-model:open="open"
    data-instruction-switches
    class="flex min-w-0 flex-col gap-1"
  >
    <UButton
      data-instruction-switches-toggle
      :icon="open ? icons.chevronDown : icons.chevronRight"
      :label="`${props.title}: ${onCount} of ${props.sets.length} on`"
      size="sm"
      color="neutral"
      variant="ghost"
      class="touch-target self-start"
    />
    <template #content>
      <p class="m-0 px-1.5 text-xs text-muted">The switches count for this chat only; the card stays as it is.</p>
      <ReadingRow
        v-for="set in props.sets"
        :key="set.name"
        :data-instruction-switch="set.name"
        :name="set.label ?? scenarioLabel(set.name)"
        :text="set.text ?? ''"
        :off="!isOn(set)"
        switchable
        :disabled="props.disabled"
        :open="openTexts[set.name] === true"
        @update:open="openTexts[set.name] = $event"
        @switch="model = withToggles(model, [set], $event)"
      />
    </template>
  </UCollapsible>
</template>
