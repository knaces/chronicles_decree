<script setup lang="ts">
// Under a shipped rule: the instruction that makes the AI write what the rule
// takes out, and whether new chats have it. Other rules show nothing.
import { computed, onMounted } from 'vue';
import ULink from '@nuxt/ui/components/Link.vue';
import { useSettingsStore } from '@/stores';
import { getByPath } from '@/stores/helpers';
import { COT_RULE_ID, TRIGGER_ENTRIES } from '../regex-core';

const props = defineProps<{ ruleId?: string | undefined }>();
const settings = useSettingsStore();

const trigger = computed(() => TRIGGER_ENTRIES[props.ruleId ?? '']);
const source = computed(() => {
  if (props.ruleId === COT_RULE_ID) {
    return {
      label: 'COT instruction',
      to: '/settings/prompts?field=prompting.scene.cot_instruction',
      state: 'It is sent while COT is on in the context split.',
    };
  }
  const entry = trigger.value;
  if (!entry) return null;
  const attached = getByPath(settings.effectiveValues, 'prompting.promptbook');
  return {
    label: entry.label,
    to: `/library/promptbook/${entry.id}`,
    state:
      Array.isArray(attached) && attached.includes(entry.id)
        ? 'This promptbook entry is attached to new chats.'
        : `This promptbook entry is not attached to new chats, so the AI writes no ${entry.tag} tag by itself.`,
  };
});

onMounted(() => {
  if (trigger.value) void settings.ensureLoaded();
});
</script>

<template>
  <p v-if="source" data-regex-row-source class="m-0 text-xs text-muted">
    The instruction for this rule:
    <ULink :to="source.to" :active="true" class="underline">{{ source.label }}</ULink>.
    {{ source.state }}
  </p>
</template>
