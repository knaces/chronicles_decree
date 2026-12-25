<script setup lang="ts">
// The context split settings (mode, preset, and what Advanced opens up), used
// by Settings > Scroll and by a connection that sets its own split. Fields go
// straight into the grid of the card around them.
import { computed } from 'vue';
import ConfigField from '@/components/config-form/ConfigField.vue';
import ConfigFieldControl from '@/components/config-form/ConfigFieldControl.vue';
import type { ConfigControlController, ConfigFieldController } from '@/components/config-form/types';
import { isSimpleConfigControl } from '@/components/config-form/config-form-helpers';
import { BUDGET_SHARE_PATHS, budgetSplit } from '@/stores';
import type { ProfileFieldDef } from '@/stores';

const PREFIX = 'scroll.connection.budget.';
const MODE_PATH = `${PREFIX}mode`;
const PRESET_PATH = `${PREFIX}preset`;

const props = withDefaults(
  defineProps<{
    form: ConfigFieldController & ConfigControlController;
    defs: readonly ProfileFieldDef[];
    /** Room for the prompt, to state shares in tokens; 0 when it is not one size. */
    windowTokens?: number;
    /** Show what only Advanced changes in that mode, or where it is set. */
    drilldown?: boolean;
    /** Name of where an empty field takes its value from. */
    inheritsFrom?: string;
  }>(),
  { windowTokens: 0, drilldown: false, inheritsFrom: '' },
);
const emit = defineEmits<{ reset: [path: string] }>();

const advanced = computed(() => props.form.effectiveValue(MODE_PATH) === 'advanced');
const split = computed(() =>
  budgetSplit(props.windowTokens, (key) => props.form.effectiveValue(PREFIX + key)),
);

const isShare = (path: string): boolean => (BUDGET_SHARE_PATHS as readonly string[]).includes(path);

const shown = computed(() =>
  props.defs.filter(
    ({ path }) =>
      !props.drilldown ||
      path === MODE_PATH ||
      (path === PRESET_PATH ? !advanced.value : advanced.value || props.form.hasStoredLeaf(path)),
  ),
);

const tokens = (share: number): string =>
  Math.round(share * props.windowTokens).toLocaleString('en-US');

function help(def: ProfileFieldDef): string | undefined {
  if (!props.windowTokens || !isShare(def.path)) return def.help;
  const share = split.value[def.path.split('.').pop() as keyof typeof split.value];
  return `Up to ${tokens(share)} tokens. ${def.help ?? ''}`;
}

const splitText = computed(() => {
  const { reserved, verbatim, compression, summary } = split.value;
  const parts = [
    [reserved, 'free for new turns'],
    [verbatim, 'recent turns word for word'],
    [compression, 'older turns shortened'],
    [summary, 'summary'],
  ] as const;
  return parts
    .filter(([share]) => share > 0.0005)
    .map(([share, label]) => `${tokens(share)} ${label}`)
    .join(', ');
});

function placeholder(path: string): string | undefined {
  if (!props.inheritsFrom) return undefined;
  const value = props.form.effectiveValue(path);
  return value === undefined || value === null || value === ''
    ? 'Not set'
    : `From ${props.inheritsFrom}: ${value}`;
}

// Advanced without its three shares is not a split: start from the one in force.
const control: ConfigControlController = {
  get saving() {
    return props.form.saving;
  },
  get syncToken() {
    return props.form.syncToken;
  },
  leafValue: (path) => props.form.leafValue(path),
  effectiveValue: (path) => props.form.effectiveValue(path),
  setLocalErrors: (key, errors) => props.form.setLocalErrors(key, errors),
  setField(path, value) {
    const before = { ...split.value };
    props.form.setField(path, value);
    if (path !== MODE_PATH || value !== 'advanced') return;
    if (BUDGET_SHARE_PATHS.every((share) => typeof props.form.effectiveValue(share) === 'number')) return;
    for (const share of BUDGET_SHARE_PATHS) {
      const key = share.split('.').pop() as keyof typeof before;
      props.form.setField(share, Math.floor(before[key] * 100));
    }
  },
};
</script>

<template>
  <ConfigField
    v-for="def in shown"
    :key="def.path"
    :form="props.form"
    :path="def.path"
    :label="def.label"
    :help="help(def)"
    :inline="isSimpleConfigControl(def.control)"
    :disabled="isShare(def.path) && !advanced"
    @reset="emit('reset', def.path)"
  >
    <ConfigFieldControl
      :form="control"
      :def="def"
      :min="def.min"
      :max="def.max"
      :placeholder="placeholder(def.path)"
      :disabled="isShare(def.path) && !advanced"
    />
  </ConfigField>
  <p v-if="props.windowTokens" data-budget-split class="col-span-full m-0 text-xs text-muted">
    Of {{ props.windowTokens.toLocaleString('en-US') }} prompt tokens: {{ splitText }}. Instructions,
    lore and the newest message come off first.
  </p>
</template>
