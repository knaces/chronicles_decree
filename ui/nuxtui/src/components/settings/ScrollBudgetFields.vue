<script setup lang="ts">
// The context split settings, used by Settings > Scroll and by a connection
// that sets its own split: one bordered block with a Simple and an Advanced
// tab. The tab is the mode, and only its fields show. Advanced fields show the
// value in force, worked out from the context size until somebody sets one.
import { computed } from 'vue';
import UProgressGroup from '@nuxt/ui/components/ProgressGroup.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTabs from '@nuxt/ui/components/Tabs.vue';
import ConfigField from '@/components/config-form/ConfigField.vue';
import ConfigFieldControl from '@/components/config-form/ConfigFieldControl.vue';
import ConfigNumberField from '@/components/config-form/ConfigNumberField.vue';
import FieldGroup from '@/components/container/FieldGroup.vue';
import { FREE_UI, PROMPT_PARTS } from '@/components/context/context-parts';
import type { PromptPart } from '@/components/context/context-parts';
import type { ProgressGroupItem } from '@nuxt/ui';
import type { ConfigControlController, ConfigFieldController } from '@/components/config-form/types';
import {
  BUDGET_SHARE_PATHS,
  DEFAULT_CONTEXT_SIZE,
  budgetSplit,
  calculatedBudgetValue,
  cotWanted,
} from '@/stores';
import type { ProfileFieldDef } from '@/stores';

const PREFIX = 'scroll.connection.budget.';
const MODE = `${PREFIX}mode`;
const PRESET = `${PREFIX}preset`;
const COT = `${PREFIX}cot`;
const COMPRESSION = `${PREFIX}compression`;
const ROUNDS = `${PREFIX}recent_rounds`;
const REBUILD = `${PREFIX}rebuild_turns`;
// 0 in these means "work it out".
const ZERO_IS_CALCULATED: readonly string[] = [REBUILD];
const TABS = [
  { label: 'Simple', value: 'simple' },
  { label: 'Advanced', value: 'advanced' },
];

const props = withDefaults(
  defineProps<{
    form: ConfigFieldController &
      ConfigControlController & { inheritedValue?: (path: string) => unknown };
    defs: readonly ProfileFieldDef[];
    /** The context size the values are worked out for; 0 when there is none. */
    windowTokens?: number;
    /** The section around it is titled Context split. */
    titled?: boolean;
  }>(),
  { windowTokens: 0, titled: false },
);
const emit = defineEmits<{ reset: [path: string] }>();

const contextSize = computed(() => props.windowTokens || DEFAULT_CONTEXT_SIZE);
const budget = (key: string): unknown => props.form.effectiveValue(PREFIX + key);
const mode = computed(() => (budget('mode') === 'advanced' ? 'advanced' : 'simple'));
const split = computed(() => budgetSplit(contextSize.value, budget));

const byPath = computed(() => new Map(props.defs.map((def) => [def.path, def])));
const def = (path: string): ProfileFieldDef => byPath.value.get(path)!;
const isShare = (path: string): boolean => (BUDGET_SHARE_PATHS as readonly string[]).includes(path);
const key = (path: string): string => path.slice(PREFIX.length);

function setMode(next: string | number): void {
  if (!props.form.saving) props.form.setField(MODE, String(next));
}

// Shares saved as fractions of 1 read as percent like all others.
const shareUnit = computed(() => {
  const shares = BUDGET_SHARE_PATHS.map((path) => props.form.effectiveValue(path));
  return shares.every((share) => typeof share === 'number' && share <= 1) ? 100 : 1;
});

/** The number in force: set here or inherited, else worked out. */
function shown(path: string): number | undefined {
  const value = props.form.effectiveValue(path);
  if (typeof value === 'number' && !(value === 0 && ZERO_IS_CALCULATED.includes(path))) {
    return isShare(path) ? Number((value * shareUnit.value).toFixed(4)) : value;
  }
  return calculatedBudgetValue(contextSize.value, key(path), budget);
}

/** What a field goes back to: the inherited value, else the calculated one. */
function base(path: string): unknown {
  const inherited = props.form.inheritedValue?.(path);
  return inherited || calculatedBudgetValue(contextSize.value, key(path), budget);
}

/** Setting one share fixes all three: the server takes them only together. */
function setNumber(path: string, value: number | null): void {
  if (value === null || props.form.saving) return;
  const next = (isShare(path) ? BUDGET_SHARE_PATHS : [path]).map(
    (each) => [each, each === path ? value : shown(each)] as const,
  );
  // Typed back to what it follows anyway: nothing of its own to keep.
  if (props.form.inheritedValue && next.every(([each, number]) => number === base(each))) {
    reset(path);
    return;
  }
  for (const [each, number] of next) props.form.setField(each, number);
}

function reset(path: string): void {
  for (const each of isShare(path) ? BUDGET_SHARE_PATHS : [path]) emit('reset', each);
}

const tokens = (share: number): string =>
  Math.round(share * contextSize.value).toLocaleString('en-US');

function shareNote(path: string): string {
  const share = split.value[key(path).slice('shares.'.length) as keyof typeof split.value];
  if (path === BUDGET_SHARE_PATHS[2] && budget('compression') === 'off') return 'Not used: shortening is off';
  return props.windowTokens ? `Up to ${tokens(share)} tokens` : '';
}

/** Until somebody switches it, COT follows the preset. */
const cotOn = computed(() => cotWanted(budget));
const cotNote = computed(() =>
  cotOn.value && !split.value.summary ? 'Not used: the shares leave no room for it' : '',
);

const summaryHint = computed(() => {
  if (!cotOn.value) return 'COT is off, so its room goes to the other two parts. Changing one sets all three.';
  const percent = Math.round(split.value.summary * 1000) / 10;
  return `The rest, ${percent}%, holds the COT of still older turns. Changing one sets all three.`;
});

/** The split as the same bar the chat shows, in its order and colors. */
const splitItems = computed<ProgressGroupItem[]>(() => {
  const { reserved, verbatim, compression, summary } = split.value;
  const parts: [PromptPart, number, string][] = [
    ['summary', summary, PROMPT_PARTS.summary.label],
    ['older', compression, PROMPT_PARTS.older.label],
    ['turns', verbatim, PROMPT_PARTS.turns.label],
    ['free', reserved, 'Free for new turns'],
  ];
  return parts
    .filter(([, share]) => share > 0.0005)
    .map(([part, share, label]) => ({
      ...PROMPT_PARTS[part],
      value: share * 100,
      label,
      tokens: tokens(share),
      ui: part === 'free' ? FREE_UI : undefined,
    }));
});
</script>

<template>
  <div
    data-budget-fields
    class="col-span-full ms-2 flex min-w-0 flex-col gap-3 rounded-lg border border-default p-3 sm:ms-4"
  >
    <ConfigField
      :form="props.form"
      :path="MODE"
      :label="def(MODE).label"
      :group-label="props.titled ? 'How to set it' : undefined"
      :help="def(MODE).help"
      @reset="emit('reset', MODE)"
    >
      <UTabs
        :items="TABS"
        :model-value="mode"
        activation-mode="manual"
        variant="link"
        color="primary"
        size="sm"
        class="min-w-0"
        :ui="{ root: 'items-stretch gap-3', trigger: 'touch-target', content: 'min-w-0' }"
        @update:model-value="setMode"
      >
        <template #default="{ item }">
          <span :data-budget-tab="item.value">{{ item.label }}</span>
        </template>
        <template #content="{ item }">
          <ConfigField
            v-if="item.value === 'simple'"
            :form="props.form"
            :path="PRESET"
            :label="def(PRESET).label"
            :help="def(PRESET).help"
            inline
            @reset="emit('reset', PRESET)"
          >
            <ConfigFieldControl :form="props.form" :def="def(PRESET)" />
          </ConfigField>
          <div v-else class="flex min-w-0 flex-wrap items-stretch gap-3">
            <FieldGroup title="Shares in percent" :fields="3" :hint="summaryHint">
              <ConfigField
                v-for="path in BUDGET_SHARE_PATHS"
                :key="path"
                :form="props.form"
                :path="path"
                :label="def(path).label"
                :group-label="def(path).groupLabel"
                :help="def(path).help"
                :note="shareNote(path)"
                inline
                @reset="reset(path)"
              >
                <ConfigNumberField
                  :data-profile-input="path"
                  :model-value="shown(path)"
                  :label="def(path).label"
                  :min="0"
                  :max="100"
                  prefilled
                  :disabled="props.form.saving"
                  :sync-token="props.form.syncToken"
                  @update:model-value="(value) => setNumber(path, value)"
                  @update:invalid="(message) => props.form.setLocalErrors(path, message ? [message] : [])"
                />
              </ConfigField>
            </FieldGroup>
            <FieldGroup title="Chat history" :fields="4">
              <ConfigField
                :form="props.form"
                :path="COT"
                :label="def(COT).label"
                :help="def(COT).help"
                :note="cotNote"
                :effective-summary="cotOn ? 'On' : 'Off'"
                inline
                @reset="emit('reset', COT)"
              >
                <USwitch
                  :data-profile-input="COT"
                  class="min-h-8 items-center"
                  :label="cotOn ? 'On' : 'Off'"
                  :aria-label="def(COT).label"
                  :model-value="cotOn"
                  :disabled="props.form.saving"
                  @update:model-value="(value) => props.form.setField(COT, value)"
                />
              </ConfigField>
              <ConfigField
                :form="props.form"
                :path="COMPRESSION"
                :label="def(COMPRESSION).label"
                :help="def(COMPRESSION).help"
                inline
                @reset="emit('reset', COMPRESSION)"
              >
                <ConfigFieldControl :form="props.form" :def="def(COMPRESSION)" />
              </ConfigField>
              <ConfigField
                v-for="path in [ROUNDS, REBUILD]"
                :key="path"
                :form="props.form"
                :path="path"
                :label="def(path).label"
                :group-label="def(path).groupLabel"
                :help="def(path).help"
                inline
                @reset="reset(path)"
              >
                <ConfigNumberField
                  :data-profile-input="path"
                  :model-value="shown(path)"
                  :label="def(path).label"
                  integer
                  :min="def(path).min"
                  prefilled
                  :disabled="props.form.saving"
                  :sync-token="props.form.syncToken"
                  @update:model-value="(value) => setNumber(path, value)"
                  @update:invalid="(message) => props.form.setLocalErrors(path, message ? [message] : [])"
                />
              </ConfigField>
            </FieldGroup>
          </div>
        </template>
      </UTabs>
    </ConfigField>
    <div v-if="props.windowTokens" data-budget-split class="flex min-w-0 max-w-md flex-col gap-2 text-sm">
      <UProgressGroup :items="splitItems">
        <template #item-trailing="{ item, percent }">
          <span class="tabular-nums">{{ item.tokens }}</span>
          <span class="inline-block w-10 text-end tabular-nums text-muted">{{ Math.round(percent) }}%</span>
        </template>
      </UProgressGroup>
      <p class="m-0 text-xs text-muted">
        Of {{ contextSize.toLocaleString('en-US') }} tokens. Instructions, lore and the newest turns come off
        first.
      </p>
    </div>
    <slot />
  </div>
</template>
