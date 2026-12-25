<script setup lang="ts">
// One regex rule row: collapsed header shows enabled state, target chips,
// inline/tooltip pattern preview, and inline errors/warnings. Expanding reveals
// the side-specific editor (request block groups/history age or response
// boundaries/command/capture_once). All edits emit typed Partial<Rule> patches
// to the parent draft controller; optional fields clear to `undefined`.
import { computed } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import type { Rule } from '@/contracts/wire.generated';
import {
  REQUEST_BLOCK_GROUPS,
  REQUEST_TARGET_OPTIONS,
  RESPONSE_TARGET_OPTIONS,
  regexRulePreview,
} from '../regex-core';
import type { RegexSection, RegexValidationIssue } from '../regex-core';

const props = withDefaults(
  defineProps<{
    rule: Rule;
    section: RegexSection;
    expanded?: boolean;
    issues?: RegexValidationIssue[];
    saving?: boolean;
  }>(),
  {
    expanded: false,
    issues: () => [],
    saving: false,
  },
);

const emit = defineEmits<{
  'toggle-expand': [];
  update: [patch: Partial<Rule>];
  duplicate: [];
  delete: [];
}>();

const name = computed(() => {
  const raw = typeof props.rule.name === 'string' ? props.rule.name.trim() : '';
  return raw.length > 0 ? raw : props.rule.id || 'Untitled rule';
});
const enabled = computed(() => props.rule.enabled !== false);
const targets = computed<string[]>(() =>
  Array.isArray(props.rule.targets)
    ? props.rule.targets.filter((target): target is string => typeof target === 'string')
    : [],
);
const preview = computed(() => regexRulePreview(props.rule));
const errors = computed(() =>
  props.issues.filter((issue) => issue.severity === 'error'),
);
const warnings = computed(() =>
  props.issues.filter((issue) => issue.severity === 'warning'),
);
const errorText = computed(() => errors.value.map((issue) => issue.message).join('; '));
const warningText = computed(() =>
  warnings.value.map((issue) => issue.message).join('; '),
);
const targetChoices = computed(() =>
  (props.section === 'request' ? REQUEST_TARGET_OPTIONS : RESPONSE_TARGET_OPTIONS).map(
    (target) => ({ label: target, value: target }),
  ),
);
const olderThanText = computed(() => {
  const value = props.rule.older_than;
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
});

function textOf(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

function emitPatch(patch: Record<string, unknown>): void {
  emit('update', patch as Partial<Rule>);
}

function onNameInput(value: unknown): void {
  emitPatch({ name: textOf(value) });
}

function onNoteInput(value: unknown): void {
  const text = textOf(value);
  emitPatch({ note: text.length > 0 ? text : undefined });
}

function onFindInput(value: unknown): void {
  emitPatch({ find: textOf(value) });
}

function onReplaceInput(value: unknown): void {
  emitPatch({ replace: textOf(value) });
}

function onFlagsInput(value: unknown): void {
  const text = textOf(value);
  emitPatch({ flags: text.length > 0 ? text : undefined });
}

function onBoundaryBegin(value: unknown): void {
  const text = textOf(value);
  emitPatch({ boundary_begin: text.length > 0 ? text : undefined });
}

function onBoundaryEnd(value: unknown): void {
  const text = textOf(value);
  emitPatch({ boundary_end: text.length > 0 ? text : undefined });
}

function onCommand(value: unknown): void {
  const text = textOf(value);
  emitPatch({ command: text.length > 0 ? text : undefined });
}

function onEnabled(value: unknown): void {
  emitPatch({ enabled: Boolean(value) });
}

function onTargets(value: unknown): void {
  const next = Array.isArray(value)
    ? value.filter((target): target is string => typeof target === 'string')
    : [];
  emitPatch({ targets: next });
}

function blockGroupChecked(group: string): boolean {
  return Boolean((props.rule as Record<string, unknown>)[group] === true);
}

function toggleBlockGroup(group: string, checked: unknown): void {
  emitPatch({ [group]: Boolean(checked) ? true : undefined });
}

function onCaptureOnce(checked: unknown): void {
  emitPatch({ capture_once: Boolean(checked) ? true : undefined });
}

function onOlderThan(value: unknown): void {
  const text = textOf(value).trim();
  if (text.length === 0) {
    emitPatch({ older_than: undefined });
    return;
  }
  const parsed = Number(text);
  if (!Number.isNaN(parsed)) emitPatch({ older_than: parsed });
}
</script>

<template>
  <div
    data-regex-row
    :data-regex-row-id="props.rule.id ?? ''"
    :data-regex-section="props.section"
    :data-regex-expanded="props.expanded ? 'true' : 'false'"
    class="flex min-h-16 min-w-0 flex-col gap-2 rounded-md border border-default bg-default p-2"
  >
    <div class="flex min-w-0 items-start gap-2">
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <div class="flex min-w-0 flex-wrap items-center gap-1.5">
          <span
            data-regex-row-name
            class="min-w-0 truncate text-sm font-semibold text-highlighted"
          >
            {{ name }}
          </span>
          <UBadge
            data-regex-row-enabled
            :label="enabled ? 'On' : 'Off'"
            :color="enabled ? 'success' : 'neutral'"
            variant="subtle"
            size="sm"
          />
          <UBadge
            v-for="target in targets"
            :key="target"
            data-regex-target-chip
            :label="target"
            color="info"
            variant="subtle"
            size="sm"
          />
          <span v-if="targets.length === 0" class="text-xs text-muted">No targets</span>
        </div>
        <UTooltip :text="preview">
          <span
            data-regex-preview
            class="block min-w-0 truncate font-mono text-xs text-muted"
          >
            {{ preview }}
          </span>
        </UTooltip>
        <p v-if="errorText" data-regex-row-error role="alert" class="m-0 text-xs text-error">
          {{ errorText }}
        </p>
        <p
          v-if="warningText"
          data-regex-row-warning
          role="status"
          class="m-0 text-xs text-warning"
        >
          {{ warningText }}
        </p>
      </div>
      <UButton
        data-regex-row-toggle
        type="button"
        :label="props.expanded ? 'Hide' : 'Edit'"
        color="neutral"
        variant="ghost"
        size="xs"
        :aria-expanded="props.expanded ? 'true' : 'false'"
        :aria-label="
          props.expanded ? `Collapse details for ${name}` : `Expand details for ${name}`
        "
        :disabled="props.saving"
        class="shrink-0 min-h-11 min-w-11"
        @click="emit('toggle-expand')"
      />
    </div>

    <div
      v-if="props.expanded"
      data-regex-row-editor
      class="flex min-w-0 flex-col gap-3 border-t border-default pt-2"
    >
      <div class="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
        <UFormField label="Name" name="name" required>
          <UInput
            data-regex-row-name-input
            :model-value="props.rule.name"
            :disabled="props.saving"
            class="w-full"
            @update:model-value="onNameInput"
          />
        </UFormField>
        <UFormField label="Note" name="note">
          <UInput
            data-regex-row-note-input
            :model-value="props.rule.note ?? ''"
            :disabled="props.saving"
            class="w-full"
            @update:model-value="onNoteInput"
          />
        </UFormField>
      </div>

      <USwitch
        data-regex-row-enabled-switch
        :label="enabled ? 'Enabled' : 'Disabled'"
        :model-value="enabled"
        :disabled="props.saving"
        @update:model-value="onEnabled"
      />

      <UFormField :label="`Targets (${props.section} side only)`" name="targets" required>
        <USelectMenu
          data-regex-row-targets
          :model-value="targets"
          :items="targetChoices"
          multiple
          value-key="value"
          label-key="label"
          placeholder="Choose targets from this side"
          :disabled="props.saving"
          class="w-full"
          @update:model-value="onTargets"
        />
      </UFormField>

      <UFormField label="Find (regular expression)" name="find" required>
        <UTextarea
          data-regex-row-find
          :model-value="props.rule.find"
          :rows="2"
          spellcheck="false"
          :disabled="props.saving"
          class="w-full font-mono"
          @update:model-value="onFindInput"
        />
      </UFormField>

      <UFormField
        label="Replace"
        name="replace"
        help="Capture groups use $1, $2, ... in the replacement text."
      >
        <UTextarea
          data-regex-row-replace
          :model-value="props.rule.replace"
          :rows="3"
          spellcheck="false"
          :disabled="props.saving"
          class="w-full font-mono"
          @update:model-value="onReplaceInput"
        />
      </UFormField>

      <UFormField label="Flags" name="flags" help="Go/RE2 inline flags: i, m, s, U.">
        <UInput
          data-regex-row-flags
          :model-value="props.rule.flags ?? ''"
          placeholder="i, m, s, U"
          spellcheck="false"
          :disabled="props.saving"
          class="w-full sm:max-w-40"
          @update:model-value="onFlagsInput"
        />
      </UFormField>

      <div
        v-if="props.section === 'request'"
        data-regex-row-request-fields
        class="flex min-w-0 flex-col gap-2"
      >
        <span class="text-sm font-medium text-highlighted">
          Block groups and history age
        </span>
        <div class="flex flex-wrap items-center gap-3">
          <UCheckbox
            v-for="group in REQUEST_BLOCK_GROUPS"
            :key="group"
            :data-regex-row-group="group"
            :label="group"
            :model-value="blockGroupChecked(group)"
            :disabled="props.saving"
            @update:model-value="(checked) => toggleBlockGroup(group, checked)"
          />
        </div>
        <UFormField
          label="Older than (history cutoff, turns)"
          name="older_than"
          help="Only applies with the history block group; blank uses the server default (-1)."
        >
          <UInput
            data-regex-row-older-than
            type="number"
            step="1"
            min="-1"
            :model-value="olderThanText"
            placeholder="-1 = every turn"
            :disabled="props.saving"
            class="w-full sm:max-w-48"
            @update:model-value="onOlderThan"
          />
        </UFormField>
      </div>

      <div
        v-else
        data-regex-row-response-fields
        class="flex min-w-0 flex-col gap-3"
      >
        <span class="text-sm font-medium text-highlighted">
          Response capture and command
        </span>
        <div class="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
          <UFormField label="Boundary begin (optional regex)" name="boundary_begin">
            <UInput
              data-regex-row-boundary-begin
              :model-value="props.rule.boundary_begin ?? ''"
              spellcheck="false"
              :disabled="props.saving"
              class="w-full"
              @update:model-value="onBoundaryBegin"
            />
          </UFormField>
          <UFormField label="Boundary end (optional regex)" name="boundary_end">
            <UInput
              data-regex-row-boundary-end
              :model-value="props.rule.boundary_end ?? ''"
              spellcheck="false"
              :disabled="props.saving"
              class="w-full"
              @update:model-value="onBoundaryEnd"
            />
          </UFormField>
        </div>
        <UFormField
          label="Optional command"
          name="command"
          help="$1 or $name is a capture. {{= expression }} is computed, and /if <condition> :: /<command> runs one only when the condition holds."
        >
          <UInput
            data-regex-row-command
            :model-value="props.rule.command ?? ''"
            placeholder="/image $1 or /lastreply self $1"
            :disabled="props.saving"
            class="w-full"
            @update:model-value="onCommand"
          />
        </UFormField>
        <UCheckbox
          data-regex-row-capture-once
          label="Capture once"
          :model-value="props.rule.capture_once === true"
          :disabled="props.saving"
          @update:model-value="onCaptureOnce"
        />
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <UButton
          class="min-h-11 min-w-11"
          data-regex-row-duplicate
          type="button"
          label="Duplicate"
          color="neutral"
          variant="outline"
          size="xs"
          :disabled="props.saving"
          @click="emit('duplicate')"
        />
        <UButton
          class="min-h-11 min-w-11"
          data-regex-row-delete
          type="button"
          label="Delete"
          color="error"
          variant="ghost"
          size="xs"
          :disabled="props.saving"
          @click="emit('delete')"
        />
      </div>
    </div>
  </div>
</template>
