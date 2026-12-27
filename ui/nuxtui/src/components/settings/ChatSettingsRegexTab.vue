<script setup lang="ts">
// Chat settings Regex tab: read-only list of active universe, character and profile
// regex rules with per-chat enable/disable toggles (regex.disabled). Rule
// authoring stays in Settings > Regex or in the universe card.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import ULink from '@nuxt/ui/components/Link.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import {
  hasOverride,
  regexDisabledIds,
  toggleRegexRuleDisabled,
} from './chat-settings-helpers';
import type { ChatRegexRule, ChatSettingsValues } from './chat-settings-helpers';

const props = defineProps<{
  rules: ChatRegexRule[];
  loading: boolean;
  error?: string | null;
  draft: ChatSettingsValues;
  baseline: ChatSettingsValues;
  errors: Record<string, string>;
}>();

const emit = defineEmits<{
  'set-value': [key: string, value: unknown];
  'clear-value': [key: string];
  retry: [];
}>();

const regexKey = 'regex.disabled';

const disabledIds = computed(() => regexDisabledIds(props.draft));
const regexOverride = computed(() => hasOverride(regexKey, props.draft));

function toggleRule(ruleId: string, enabled: unknown): void {
  const nextEnabled = Boolean(enabled);
  const nextDisabled = toggleRegexRuleDisabled(disabledIds.value, ruleId, !nextEnabled);
  // Returning to no disabled ids on an inherited chat removes the override
  // instead of persisting an empty override array.
  if (nextDisabled.length === 0 && !hasOverride(regexKey, props.baseline)) {
    emit('clear-value', regexKey);
    return;
  }
  emit('set-value', regexKey, nextDisabled);
}
</script>

<template>
  <section aria-label="Chat regex rules" class="flex flex-col gap-3">
    <p class="text-xs text-muted">
      Switch rules on or off for this chat only. Write and change them in
      <ULink to="/settings/regex" :active="true" class="underline">Settings &gt; Regex</ULink>
      or in the card of the universe or character.
    </p>
    <div
      data-setting="regex.disabled"
      :data-setting-override="regexOverride ? 'true' : 'false'"
      :data-regex-inherit="regexOverride ? 'false' : 'true'"
      class="flex flex-col gap-3"
    >
      <div v-if="regexOverride" class="flex flex-wrap items-center gap-2">
        <UBadge
          label="Set for this chat"
          color="primary"
          variant="subtle"
          size="sm"
        />
        <UButton
          data-setting-clear="regex.disabled"
          type="button"
          label="Clear override"
          size="xs"
          color="neutral"
          variant="outline"
          @click="emit('clear-value', regexKey)"
         class="touch-target touch-square"/>
      </div>

      <div v-if="props.loading" data-regex-loading class="flex flex-col gap-2" aria-busy="true">
        <USkeleton class="h-4 w-1/3" />
        <USkeleton class="h-8 w-full" />
        <USkeleton class="h-8 w-full" />
      </div>
      <UAlert
        v-else-if="props.error"
        data-regex-error
        color="error"
        variant="subtle"
        title="Regex rules unavailable"
        :description="props.error"
        role="alert"
      >
        <template #actions>
          <UButton
            type="button"
            label="Retry"
            size="xs"
            color="neutral"
            variant="outline"
            @click="emit('retry')"
           class="touch-target touch-square"/>
        </template>
      </UAlert>
      <p v-else-if="props.rules.length === 0" data-regex-empty class="text-sm text-muted">
        No regex rules are active.
      </p>
      <ul v-else class="grid grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-2">
        <li
          v-for="rule in props.rules"
          :key="rule.id"
          :data-regex-rule="rule.id"
          class="flex flex-col gap-1 rounded border border-default p-2"
        >
          <div class="flex flex-wrap items-center gap-2">
            <UCheckbox
              :data-regex-toggle="rule.id"
              :model-value="!rule.off && !disabledIds.includes(rule.id)"
              :disabled="rule.off"
              :label="rule.name"
              @update:model-value="(checked) => toggleRule(rule.id, checked)"
            />
            <UBadge
              :label="{ request: 'Request', response: 'Response', display: 'Display' }[rule.set]"
              color="neutral"
              variant="subtle"
              size="sm"
            />
            <UBadge v-if="rule.owner" :label="rule.owner" data-regex-rule-owner color="info" variant="subtle" size="sm" />
            <span v-else class="font-mono text-xs text-muted">{{ rule.id }}</span>
            <span v-if="rule.off" class="text-xs text-muted" data-regex-rule-off>Off where it is written</span>
          </div>
          <p v-if="rule.summary" class="text-xs text-muted">{{ rule.summary }}</p>
        </li>
      </ul>
      <p v-if="props.errors['regex.disabled']" class="text-xs text-error" role="alert">
        {{ props.errors['regex.disabled'] }}
      </p>
    </div>
  </section>
</template>
