<script setup lang="ts">
// Under a shipped rule: the instruction that makes the AI write what the rule
// takes out, and whether new chats have it. Other rules show nothing.
import { computed, onMounted } from 'vue';
import ULink from '@nuxt/ui/components/Link.vue';
import { useSettingsStore } from '@/stores';
import { getByPath } from '@/stores/helpers';
import { COT_RULE_ID, IMAGE_RULE_ID, IMAGE_TRIGGER_ID } from '../regex-core';

const props = defineProps<{ ruleId?: string | undefined }>();
const settings = useSettingsStore();

const source = computed(() => {
  if (props.ruleId === COT_RULE_ID) {
    return {
      label: 'COT instruction',
      to: '/connections/defaults?field=prompting.scene.cot_instruction',
      state: 'It is sent while COT is on in the context split.',
    };
  }
  if (props.ruleId !== IMAGE_RULE_ID) return null;
  const attached = getByPath(settings.effectiveValues, 'prompting.promptbook');
  return {
    label: 'Image trigger',
    to: `/library/promptbook/${IMAGE_TRIGGER_ID}`,
    state:
      Array.isArray(attached) && attached.includes(IMAGE_TRIGGER_ID)
        ? 'This promptbook entry is attached to new chats.'
        : 'This promptbook entry is not attached to new chats, so the AI writes no image tag by itself.',
  };
});

onMounted(() => {
  if (props.ruleId === IMAGE_RULE_ID) void settings.ensureLoaded();
});
</script>

<template>
  <p v-if="source" data-regex-row-source class="m-0 text-xs text-muted">
    The instruction for this rule:
    <ULink :to="source.to" :active="true" class="underline">{{ source.label }}</ULink>.
    {{ source.state }}
  </p>
</template>
