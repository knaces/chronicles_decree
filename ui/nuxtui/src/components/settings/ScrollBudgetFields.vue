<script setup lang="ts">
// The context split settings, used by Settings > Scroll and by a connection
// that sets its own split: one block (bordered where no section is around it) with a Simple and an Advanced
// tab. The tab is the mode, and only its fields show. Advanced fields show the
// value in force, worked out from the context size until somebody sets one.
import { computed } from 'vue';
import UProgressGroup from '@nuxt/ui/components/ProgressGroup.vue';
import UInput from '@nuxt/ui/components/Input.vue';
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
  compressedWanted,
  cotWanted,
  percentShares,
  sharesWith,
} from '@/stores';
import type { ProfileFieldDef, SavedShare } from '@/stores';

const PREFIX = 'scroll.connection.budget.';
const MODE = `${PREFIX}mode`;
const PRESET = `${PREFIX}preset`;
const COT = `${PREFIX}cot`;
const COMPRESSION = `${PREFIX}compression`;
const COMPRESSED = `${PREFIX}shares.compression`;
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
const key = (path: string): string => path.slice(PREFIX.length);

function setMode(next: string | number): void {
  if (!props.form.saving) props.form.setField(MODE, String(next));
}

const shares = computed(() => percentShares(contextSize.value, budget));
const cotOn = computed(() => cotWanted(budget));
const compressedOn = computed(() => compressedWanted(budget));

const tokens = (share: number): string =>
  Math.round(share * contextSize.value).toLocaleString('en-US');

/**
 * The parts of the prompt in its order. COT is what the others leave of 100, so
 * it is shown and not typed; while it is off, that holds for Verbatim.
 */
const shareFields = computed(() => {
  const { used } = shares.value;
  const rest = cotOn.value ? 'summary' : 'verbatim';
  const field = (
    path: string,
    part: SavedShare | 'summary',
    toggle?: { path: string; on: boolean },
  ) => {
    const off = toggle?.on === false;
    const limit = Number((used[part] + used[rest]).toFixed(4));
    let note = props.windowTokens ? `Up to ${tokens(split.value[part])} tokens` : '';
    if (off) note = 'Its room goes to Verbatim';
    else if (part === 'summary' && !used.summary) note = 'No COT is used: the others add up to 100';
    return {
      path,
      part,
      toggle,
      note,
      limit,
      /** Shown in place of a number to type. */
      fixed: off ? 'Off' : part === rest ? `${used[part]}, auto` : '',
      limitMessage: `At most ${limit}%, or all parts are more than 100% together.`,
      resets: [
        ...(part === 'summary' ? [] : BUDGET_SHARE_PATHS),
        ...(toggle ? [toggle.path] : []),
      ],
    };
  };
  return [
    field(COT, 'summary', { path: COT, on: cotOn.value }),
    field(COMPRESSED, 'compression', { path: COMPRESSION, on: compressedOn.value }),
    field(`${PREFIX}shares.verbatim`, 'verbatim'),
    field(`${PREFIX}shares.reserved`, 'reserved'),
  ];
});

/** The server takes the three saved shares only together. */
function saveShares(next: Record<string, number>): void {
  for (const path of BUDGET_SHARE_PATHS) props.form.setField(path, next[key(path).slice('shares.'.length)]);
}

/** What the shares are without any set here. */
function baseShares(): Record<string, number> {
  return { ...percentShares(contextSize.value, (name) =>
    name.startsWith('shares.') ? props.form.inheritedValue?.(PREFIX + name) : budget(name),
  ).set };
}

function setShare(part: SavedShare | 'summary', value: number | null): void {
  if (value === null || part === 'summary' || props.form.saving) return;
  const next = sharesWith(shares.value.set, budget, part, value);
  // Typed back to what they follow anyway: nothing of their own to keep.
  const base = baseShares();
  if (props.form.inheritedValue && Object.entries(next).every(([name, share]) => share === base[name])) {
    for (const path of BUDGET_SHARE_PATHS) emit('reset', path);
    return;
  }
  // Shares set by hand no longer follow the preset: what it left out stays out.
  if (!compressedOn.value && budget('compression') !== 'off') props.form.setField(COMPRESSION, 'off');
  saveShares(next);
}

function setPart(path: string, on: boolean): void {
  if (props.form.saving) return;
  const { set } = shares.value;
  const next = path === COT ? on : on ? 'balanced' : 'off';
  // Switched back to what it follows anyway: nothing of its own to keep.
  if (props.form.inheritedValue?.(path) === next) emit('reset', path);
  else props.form.setField(path, next);
  // The Traditional preset leaves compressed turns out until shares are set by hand.
  if (path === COMPRESSION && on && !compressedOn.value) saveShares({ ...set });
}

/** The number in force: set here or inherited, else worked out. */
function shown(path: string): number | undefined {
  const value = props.form.effectiveValue(path);
  if (typeof value === 'number' && !(value === 0 && ZERO_IS_CALCULATED.includes(path))) return value;
  return calculatedBudgetValue(contextSize.value, key(path));
}

function setNumber(path: string, value: number | null): void {
  if (value === null || props.form.saving) return;
  // Typed back to what it follows anyway: nothing of its own to keep.
  const base = props.form.inheritedValue?.(path) || calculatedBudgetValue(contextSize.value, key(path));
  if (props.form.inheritedValue && value === base) emit('reset', path);
  else props.form.setField(path, value);
}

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
    class="col-span-full flex min-w-0 flex-col gap-3"
    :class="props.titled ? '' : 'ms-2 rounded-lg border border-default p-3 sm:ms-4'"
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
            <FieldGroup
              title="Shares in percent"
              :fields="4"
              hint="In the order of the prompt, oldest turns first. The one marked auto is what the others leave of 100."
            >
              <ConfigField
                v-for="field in shareFields"
                :key="field.path"
                :form="props.form"
                :path="field.path"
                :label="def(field.path).label"
                :group-label="def(field.path).groupLabel"
                :help="def(field.path).help"
                :note="field.note"
                :effective-summary="field.toggle && !field.toggle.on ? 'Off' : `${shares.used[field.part]}%`"
                :resettable="field.resets.some((path) => props.form.canResetField(path))"
                inline
                @reset="field.resets.forEach((path) => emit('reset', path))"
              >
                <div class="flex min-w-0 items-center gap-2">
                  <USwitch
                    v-if="field.toggle"
                    :data-profile-input="field.toggle.path"
                    :aria-label="`Use ${def(field.path).groupLabel ?? def(field.path).label}`"
                    :model-value="field.toggle.on"
                    :disabled="props.form.saving"
                    @update:model-value="(on) => setPart(field.toggle!.path, on)"
                  />
                  <UInput
                    v-if="field.fixed"
                    :data-budget-share="field.part"
                    :model-value="field.fixed"
                    :aria-label="def(field.path).label"
                    disabled
                    class="w-full"
                  />
                  <ConfigNumberField
                    v-else
                    :data-budget-share="field.part"
                    :model-value="shares.used[field.part]"
                    :label="def(field.path).label"
                    :aria-label="def(field.path).label"
                    :min="0"
                    :max="field.limit"
                    :max-message="field.limitMessage"
                    prefilled
                    :disabled="props.form.saving"
                    :sync-token="props.form.syncToken"
                    @update:model-value="(value) => setShare(field.part, value)"
                    @update:invalid="(message) => props.form.setLocalErrors(field.path, message ? [message] : [])"
                  />
                </div>
              </ConfigField>
            </FieldGroup>
            <FieldGroup title="Chat history" :fields="2">
              <ConfigField
                v-for="path in [ROUNDS, REBUILD]"
                :key="path"
                :form="props.form"
                :path="path"
                :label="def(path).label"
                :group-label="def(path).groupLabel"
                :help="def(path).help"
                inline
                @reset="emit('reset', path)"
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
