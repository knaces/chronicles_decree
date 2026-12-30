<script setup lang="ts">
// Reusable typed control for string/textarea/integer/number/boolean/select/
// keyword-list config leaves. Binds the current stored draft leaf (or inherited
// effective value) and writes leaf updates/removals through the form
// controller. Empty text/number and cleared lists remove the stored leaf so
// the field inherits; invalid numbers/keywords are reported as local errors that
// block Save until corrected.
import { computed, useId } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import UToggleGroup from '@nuxt/ui/components/ToggleGroup.vue';
import DragGrip from '@/components/container/DragGrip.vue';
import { placeBefore, useDragOrder } from '@/composables/use-drag-order';
import type { MoodSound } from '@/shared/music';
import type { ConfigControlController, ConfigControlDef } from './types';
import ConfigKeywordsTextarea from './ConfigKeywordsTextarea.vue';
import { formatKeywords, type ExpressionKeyword } from './config-form-helpers';
import ConfigNumberField from './ConfigNumberField.vue';
import ConfigUnitField from './ConfigUnitField.vue';
import NumberPicks from './NumberPicks.vue';

const props = defineProps<{
  form: ConfigControlController;
  def: ConfigControlDef;
  disabled?: boolean;
  placeholder?: string;
  min?: number;
  max?: number;
  /** Engine ids an administrator has turned off: shown, but not switchable. */
  unavailableEngines?: readonly string[];
}>();
const controlId = useId();

const controlDisabled = computed(
  () => props.disabled === true || props.form.saving,
);

const storedValue = computed(() => {
  const leaf = props.form.leafValue(props.def.path);
  return leaf === undefined || leaf === null ? undefined : leaf;
});

const effective = computed(() => props.form.effectiveValue(props.def.path));

const placeholder = computed(() => {
  if (typeof props.placeholder === 'string') return props.placeholder;
  const fallback = effective.value;
  if (typeof fallback === 'number' || (typeof fallback === 'string' && fallback.length > 0)) {
    return `Default: ${fallback}`;
  }
  return 'Not set';
});

const textValue = computed(() => {
  const value = storedValue.value ?? (props.def.prefill ? effective.value : undefined);
  return typeof value === 'string' ? value : '';
});

const numberValue = computed(() =>
  typeof storedValue.value === 'number' && Number.isFinite(storedValue.value)
    ? storedValue.value
    : undefined,
);

/** What is in force: a unit field shows it to be edited, not as a placeholder. */
const unitValue = computed(() =>
  numberValue.value ?? (typeof effective.value === 'number' ? effective.value : undefined),
);

const booleanValue = computed(() => {
  if (props.def.toggle) return quickValue.value === props.def.toggle.on;
  if (typeof storedValue.value === 'boolean') return storedValue.value;
  return typeof effective.value === 'boolean' ? effective.value : false;
});

const selectOptions = computed(() =>
  (props.def.options ?? []).map((option) => ({ label: option.label, value: option.value })),
);

/** The listed value a saved one stands for. */
function listed(value: unknown): unknown {
  const match = (props.def.options ?? []).find(
    (option) => typeof value === 'string' && option.also?.includes(value),
  );
  return match ? match.value : value;
}

const selectValue = computed(() => {
  if (typeof storedValue.value === 'string' && storedValue.value.length > 0) {
    return listed(storedValue.value) as string;
  }
  const inherited = listed(effective.value);
  if (
    typeof inherited === 'string' &&
    selectOptions.value.some((option) => option.value === inherited)
  ) {
    return inherited;
  }
  return '';
});

/** The option in force: set here, else the inherited one. */
const quickValue = computed(() => listed(storedValue.value ?? effective.value) as string | undefined);
const quickItems = computed(() =>
  selectOptions.value.map((option) => ({ ...option, 'data-profile-option': option.value })),
);

const keywordsValue = computed(() =>
  Array.isArray(storedValue.value) ? (storedValue.value as ExpressionKeyword[]) : undefined,
);
// The shipped keywords are long: show the first lines of what applies.
const keywordsPlaceholder = computed(() =>
  Array.isArray(effective.value)
    ? formatKeywords((effective.value as ExpressionKeyword[]).slice(0, 4))
    : 'name: word, word',
);

const ENGINE_NAMES: Record<string, string> = {
  server: 'Server',
  browser: 'Browser',
  llm: 'LLM (chat model)',
};

function engineUnavailable(id: string): boolean {
  return props.unavailableEngines?.includes(id) === true;
}

function engineStateLabel(row: EngineRow): string {
  if (engineUnavailable(row.id)) return 'Unavailable';
  return row.enabled ? 'Enabled' : 'Disabled';
}

interface EngineRow {
  id: string;
  enabled: boolean;
}

function parseEngineRows(value: unknown): EngineRow[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<string>();
  const rows: EngineRow[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const record = entry as Record<string, unknown>;
    if (Object.keys(record).some((key) => key !== 'id' && key !== 'enabled')) return null;
    if (record.id !== 'server' && record.id !== 'browser' && record.id !== 'llm') return null;
    if (typeof record.enabled !== 'boolean' || seen.has(record.id)) return null;
    seen.add(record.id);
    rows.push({ id: record.id, enabled: record.enabled });
  }
  return rows;
}

const engineRows = computed<EngineRow[]>(
  () => parseEngineRows(storedValue.value) ?? parseEngineRows(effective.value) ?? [],
);

function onEngineToggle(id: string, enabled: boolean): void {
  onEngines(engineRows.value.map((row) => (row.id === id ? { ...row, enabled } : { ...row })));
}

// The chat-model method is not in the shipped list: it joins behind the others.
const canAddLlm = computed(
  () => engineRows.value.length > 0 && !engineRows.value.some((row) => row.id === 'llm'),
);

function onAddLlm(): void {
  onEngines([...engineRows.value.map((row) => ({ ...row })), { id: 'llm', enabled: true }]);
}

const engineOrder = useDragOrder(
  () => engineRows.value.map((row) => row.id),
  (id, beforeId) =>
    onEngines(
      placeBefore(engineRows.value.map((row) => ({ ...row })), id, beforeId, (row) => row.id),
    ),
);

function onEngines(rows: EngineRow[]): void {
  if (controlDisabled.value) return;
  props.form.setField(props.def.path, rows);
}

function onText(value: unknown): void {
  if (controlDisabled.value) return;
  const next = value === null || value === undefined ? '' : String(value);
  // Emptying a prefilled text must not bring it back under the cursor.
  if (next.length === 0 && !props.def.prefill) {
    props.form.setField(props.def.path, undefined);
    return;
  }
  props.form.setField(props.def.path, next);
}

function onNumber(value: number | null): void {
  if (controlDisabled.value) return;
  if (value === null) {
    props.form.setField(props.def.path, undefined);
    return;
  }
  props.form.setField(props.def.path, value);
}

function onNumberInvalid(message: string | null): void {
  if (controlDisabled.value) return;
  props.form.setLocalErrors(props.def.path, message ? [message] : []);
}

function onKeywords(value: ExpressionKeyword[] | undefined): void {
  if (controlDisabled.value) return;
  props.form.setField(props.def.path, value);
}

/** A mood and its sound read like a keyword line: `calm: soft piano, slow`. */
const moodsValue = computed(() =>
  Array.isArray(storedValue.value ?? effective.value)
    ? ((storedValue.value ?? effective.value) as MoodSound[]).map(({ name, sound }) => ({
        name,
        words: sound.split(',').map((part) => part.trim()).filter(Boolean),
      }))
    : undefined,
);
function onMoods(value: ExpressionKeyword[] | undefined): void {
  if (controlDisabled.value) return;
  props.form.setField(props.def.path, value?.map(({ name, words }) => ({ name, sound: words.join(', ') })));
}

function onKeywordsInvalid(errors: string[]): void {
  if (controlDisabled.value) return;
  props.form.setLocalErrors(props.def.path, errors);
}

function onBoolean(value: unknown): void {
  if (controlDisabled.value) return;
  const { toggle } = props.def;
  props.form.setField(props.def.path, toggle ? (value ? toggle.on : toggle.off) : Boolean(value));
}

function onSelect(value: unknown): void {
  if (controlDisabled.value) return;
  if (typeof value === 'string' && value.length > 0) {
    props.form.setField(props.def.path, value);
    return;
  }
  props.form.setField(props.def.path, undefined);
}

/** Pressing the option in force reports nothing chosen; it is kept, now set here. */
function onQuick(value: unknown): void {
  onSelect(value ?? quickValue.value);
}
</script>

<template>
  <div
    :data-profile-control-disabled="controlDisabled ? 'true' : 'false'"
    :class="controlDisabled ? 'opacity-70' : undefined"
    class="min-w-0"
  >
    <UInput
      v-if="props.def.control === 'string'"
      :data-profile-input="props.def.path"
      :model-value="textValue"
      :placeholder="placeholder"
      :disabled="controlDisabled"
      class="touch-target w-full"
      @update:model-value="onText"
    />
    <UTextarea
      v-else-if="props.def.control === 'textarea'"
      :data-profile-input="props.def.path"
      :model-value="textValue"
      :rows="props.def.prefill ? 12 : 3"
      :placeholder="placeholder"
      :disabled="controlDisabled"
      class="w-full"
      :class="props.def.prefill ? 'font-mono text-meta' : undefined"
      @update:model-value="onText"
    />
    <ConfigUnitField
      v-else-if="props.def.unit"
      :data-profile-input="props.def.path"
      :model-value="unitValue"
      :kind="props.def.unit"
      :label="props.def.label"
      :min="props.min"
      :max="props.max"
      :disabled="controlDisabled"
      :sync-token="props.form.syncToken"
      @update:model-value="onNumber"
      @update:invalid="onNumberInvalid"
    />
    <ConfigNumberField
      v-else-if="props.def.control === 'integer' || props.def.control === 'number'"
      :data-profile-input="props.def.path"
      :model-value="numberValue"
      :label="props.def.label"
      :integer="props.def.control === 'integer'"
      :min="props.min"
      :max="props.max"
      :placeholder="placeholder"
      :disabled="controlDisabled"
      :sync-token="props.form.syncToken"
      @update:model-value="onNumber"
      @update:invalid="onNumberInvalid"
    />
    <NumberPicks
      v-if="props.def.picks"
      :label="props.def.label"
      :model-value="numberValue"
      :picks="props.def.picks"
      :disabled="controlDisabled"
      class="mt-1.5"
      @update:model-value="onNumber"
    />
    <div
      v-else-if="props.def.control === 'engines'"
      :data-profile-input="props.def.path"
      role="group"
      :aria-label="props.def.label"
      class="flex min-w-0 flex-col gap-2"
    >
      <div
        v-for="row in engineRows"
        :key="row.id"
        :data-compression-engine="row.id"
        v-bind="engineOrder.item(row.id)"
        class="flex touch-target min-w-0 flex-wrap items-center gap-2"
      >
        <DragGrip
          :order="engineOrder"
          :id="row.id"
          :label="ENGINE_NAMES[row.id] ?? row.id"
          :disabled="controlDisabled"
        />
        <USwitch
          :id="`${controlId}-${row.id}`"
          :model-value="row.enabled && !engineUnavailable(row.id)"
          :aria-label="`${row.id} engine`"
          :disabled="controlDisabled || engineUnavailable(row.id)"
          @update:model-value="(value) => onEngineToggle(row.id, Boolean(value))"
        />
        <span class="min-w-16 flex-1 text-sm font-medium text-highlighted">
          {{ ENGINE_NAMES[row.id] ?? row.id }}
        </span>
        <span class="text-xs text-muted">{{ engineStateLabel(row) }}</span>
      </div>
      <div v-if="canAddLlm" class="flex min-w-0 flex-wrap items-center gap-2">
        <UButton
          data-compression-add-llm
          type="button"
          size="sm"
          color="neutral"
          variant="outline"
          class="touch-target"
          label="Add LLM method"
          :disabled="controlDisabled"
          @click="onAddLlm"
        />
        <span class="min-w-40 flex-1 text-xs text-muted">
          Another way to compress, beside the ones above: a chat model shortens old turns. Each
          turn is a paid call, so a cheap model fits best.
        </span>
      </div>
      <p v-if="engineRows.length === 0" class="m-0 text-sm text-muted">
        No engines configured.
      </p>
    </div>
    <div
      v-else-if="props.def.control === 'boolean' || props.def.toggle"
      class="flex touch-target items-center gap-2"
    >
      <USwitch
        :data-profile-input="props.def.path"
        :model-value="booleanValue"
        :aria-label="props.def.label"
        :disabled="controlDisabled"
        @update:model-value="onBoolean"
      />
      <span class="text-xs text-muted">
        {{ booleanValue ? 'Enabled' : 'Disabled' }}
      </span>
    </div>
    <UToggleGroup
      v-else-if="props.def.control === 'select' && props.def.quick"
      :data-profile-input="props.def.path"
      :aria-label="props.def.label"
      :items="quickItems"
      :model-value="quickValue"
      :disabled="controlDisabled"
      variant="outline"
      class="flex-wrap"
      :ui="{ item: 'touch-target' }"
      @update:model-value="onQuick"
    />
    <USelect
      v-else-if="props.def.control === 'select'"
      :data-profile-input="props.def.path"
      :model-value="selectValue"
      :items="selectOptions"
      :placeholder="placeholder"
      :disabled="controlDisabled"
      class="touch-target w-full"
      @update:model-value="onSelect"
    />
    <ConfigKeywordsTextarea
      v-else-if="props.def.control === 'keyword-list'"
      :data-profile-input="props.def.path"
      :model-value="keywordsValue"
      :aria-label="props.def.label"
      :placeholder="keywordsPlaceholder"
      :disabled="controlDisabled"
      :sync-token="props.form.syncToken"
      @update:model-value="onKeywords"
      @update:invalid="onKeywordsInvalid"
    />
    <ConfigKeywordsTextarea
      v-else-if="props.def.control === 'mood-list'"
      :data-profile-input="props.def.path"
      :model-value="moodsValue"
      :aria-label="props.def.label"
      placeholder="calm: soft piano, slow, 70 bpm"
      :disabled="controlDisabled"
      :sync-token="props.form.syncToken"
      @update:model-value="onMoods"
      @update:invalid="onKeywordsInvalid"
    />
  </div>
</template>
