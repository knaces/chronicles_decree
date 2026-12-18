<script setup lang="ts">
import { computed } from 'vue';
import { Button, Checkbox, Tag } from 'openvue';
import type { Rule } from '@/contracts/wire.generated';
import { regexRulePreview } from './settings-helpers';

// One collapsed-by-default regex rule row: enabled checkbox/state, rule name,
// target chips, hover/focus Tooltip preview (find pattern/note), click to
// select in the editor, and an optional inline expand/collapse affordance.

const props = withDefaults(
  defineProps<{
    rule: Rule;
    selected: boolean;
    expanded?: boolean;
    showExpandToggle?: boolean;
  }>(),
  {
    expanded: false,
    showExpandToggle: true,
  },
);

const emit = defineEmits<{
  (event: 'select', rule: Rule): void;
  (event: 'toggle-enabled', rule: Rule, enabled: boolean): void;
  (event: 'toggle-expand', rule: Rule): void;
}>();

const name = computed(() => props.rule.name || props.rule.id || 'Untitled rule');
const targets = computed<string[]>(() =>
  Array.isArray(props.rule.targets)
    ? props.rule.targets.filter((target): target is string => typeof target === 'string')
    : [],
);
const preview = computed(() => regexRulePreview(props.rule));

function onToggleEnabled(next: unknown): void {
  emit('toggle-enabled', props.rule, Boolean(next));
}
</script>

<template>
  <div class="regex-row u-flex u-gap-2" :class="{ 'regex-row--active': selected }">
    <span @click.stop>
      <Checkbox
        :input-id="`regex-enabled-${rule.id}`"
        :model-value="rule.enabled !== false"
        binary
        :aria-label="`Enable ${name}`"
        @update:model-value="onToggleEnabled"
      />
    </span>
    <div class="regex-row-main u-col u-gap-1 u-grow">
      <button
        type="button"
        class="regex-row-select u-col u-gap-1 u-grow"
        :aria-label="`Select rule ${name}`"
        :aria-current="selected ? 'true' : undefined"
        v-tooltip="preview"
        @click="emit('select', rule)"
      >
        <span class="u-flex u-gap-1" style="align-items: center; flex-wrap: wrap; min-width: 0">
          <span class="u-truncate" style="font-weight: 600; font-size: 0.88rem">{{ name }}</span>
          <Tag
            :value="rule.enabled === false ? 'Off' : 'On'"
            :severity="rule.enabled === false ? 'secondary' : 'success'"
          />
        </span>
        <span class="u-flex u-gap-1" style="align-items: center; flex-wrap: wrap">
          <Tag v-for="target in targets" :key="target" :value="target" severity="info" />
          <span v-if="targets.length === 0" class="u-muted" style="font-size: 0.76rem">no targets</span>
        </span>
      </button>
      <div v-if="expanded" class="regex-detail">
        <span class="u-muted regex-preview">{{ preview }}</span>
      </div>
    </div>
    <Button
      v-if="showExpandToggle"
      size="small"
      severity="secondary"
      text
      :aria-label="expanded ? `Collapse details for ${name}` : `Expand details for ${name}`"
      :aria-expanded="expanded"
      @click.stop="emit('toggle-expand', rule)"
    >
      {{ expanded ? 'Hide' : 'Details' }}
    </Button>
  </div>
</template>

<style scoped>
.regex-row {
  align-items: flex-start;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  border-radius: 6px;
  padding: 0.3rem 0.4rem;
  box-sizing: border-box;
}
.regex-row--active {
  background: var(--p-highlight-background, rgba(127, 127, 127, 0.14));
  border-color: var(--p-primary-color, currentColor);
}
.regex-row-main {
  min-width: 0;
  background: transparent;
  border: none;
  padding: 0;
  text-align: left;
  color: inherit;
  font: inherit;
}
.regex-row-select {
  background: transparent;
  border: none;
  padding: 0.15rem;
  text-align: left;
  color: inherit;
  cursor: pointer;
  font: inherit;
  min-width: 0;
}
.regex-row-select:hover {
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.08));
  border-radius: 6px;
}
.regex-detail {
  padding: 0.15rem;
  border-top: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.16));
}
.regex-preview {
  font-size: 0.76rem;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  overflow-wrap: anywhere;
}
</style>
