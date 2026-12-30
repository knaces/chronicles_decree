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
import FieldHelp from '@/components/container/FieldHelp.vue';
import WithHelp from '@/components/container/WithHelp.vue';
import FormField from '@/components/container/FormField.vue';
import TagAskers from './TagAskers.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import type { Rule } from '@/contracts/wire.generated';
import { readTags } from '@/shared/reply-tags';
import {
  OWN_TARGETS,
  REQUEST_BLOCK_GROUPS,
  TARGET_OPTIONS,
  hasOwnRuleId,
  newRuleId,
  regexRulePreview,
  ruleScopePatch,
  ruleTargets,
  targetLabel,
} from '../regex-core';
import type { RegexSection, RegexValidationIssue } from '../regex-core';

const props = withDefaults(
  defineProps<{
    rule: Rule;
    section: RegexSection;
    expanded?: boolean;
    issues?: RegexValidationIssue[];
    saving?: boolean;
    character?: boolean;
  }>(),
  {
    expanded: false,
    issues: () => [],
    saving: false,
  },
);

/** `leading` holds the grip where the rules can be put in another order. */
defineSlots<{ leading?: () => unknown }>();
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
const targets = computed<string[]>(() => ruleTargets(props.rule));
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
const tags = computed(() => readTags(props.rule));
const general = computed(() => props.rule.scope === 'general');
const SCOPE_CHOICES = [
  { value: 'own', label: 'Its own' },
  { value: 'general', label: "Everyone's" },
];
const targetChoices = computed(() =>
  (props.character && !general.value ? OWN_TARGETS : TARGET_OPTIONS)[props.section].map((target) => ({ label: targetLabel(target), description: target, value: target })),
);
const olderThanText = computed(() => {
  const value = props.rule.older_than;
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
});

// Horizontal fields stay as wide as their content and give way on narrow screens.
const FIELD_UI = { root: 'max-w-full justify-start', container: 'min-w-0' };
const TEXT_GRID = 'grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,24rem),1fr))] items-start gap-3';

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
      <slot name="leading" />
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <div class="flex min-w-0 flex-wrap items-center gap-1.5">
          <span
            data-regex-row-name
            class="min-w-0 line-clamp-2 wrap-anywhere text-sm font-semibold text-highlighted"
          >
            {{ name }}
          </span>
          <UBadge
            v-for="target in targets"
            :key="target"
            data-regex-target-chip
            :label="targetLabel(target)"
            :title="target"
            color="info"
            variant="subtle"
            size="sm"
          />
          <UBadge v-if="props.character && general" data-regex-scope-chip label="Everyone's messages" color="warning" variant="subtle" size="sm" />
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
      <USwitch
        data-regex-row-enabled-switch
        :label="enabled ? 'On' : 'Off'"
        :aria-label="`Run ${name}`"
        title="Off keeps the rule here but never runs it."
        :model-value="enabled"
        :disabled="props.saving"
        class="min-h-8 shrink-0 items-center"
        @update:model-value="onEnabled"
      />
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
        class="shrink-0 touch-target touch-square"
        @click="emit('toggle-expand')"
      />
    </div>

    <div
      v-if="props.expanded"
      data-regex-row-editor
      class="flex min-w-0 flex-col gap-3 border-t border-default pt-2"
    >
      <!-- Short settings share lines, each label beside its control. -->
      <div class="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-3">
        <FormField label="Name" help="Shown in the list of rules." name="name" orientation="horizontal" :ui="FIELD_UI">
          <UInput
            data-regex-row-name-input
            :model-value="props.rule.name"
            :disabled="props.saving"
            class="w-64 max-w-full"
            @update:model-value="onNameInput"
          />
        </FormField>
        <FormField label="Creator's notes" help="What it is for, so you know without reading it. Never sent to the AI." name="note" orientation="horizontal" :ui="FIELD_UI">
          <UInput
            data-regex-row-note-input
            :model-value="props.rule.note ?? ''"
            :disabled="props.saving"
            class="w-64 max-w-full"
            @update:model-value="onNoteInput"
          />
        </FormField>
        <FormField
          v-if="props.character"
          label="Whose messages"
          help="Its own: what this character says, and the universe's direct answer to it. Everyone's: every message chosen beside this, after all other rules."
          name="scope"
          orientation="horizontal"
          :ui="FIELD_UI"
        >
          <USelect
            data-regex-row-scope
            :model-value="general ? 'general' : 'own'"
            :items="SCOPE_CHOICES"
            :disabled="props.saving"
            class="w-36"
            @update:model-value="emitPatch(ruleScopePatch(props.section, targets, $event === 'general'))"
          />
        </FormField>
        <FormField label="Applies to" help="Which texts the rule changes. The small name under each choice is the one card files use." name="targets" required orientation="horizontal" :ui="FIELD_UI">
          <USelectMenu
            data-regex-row-targets
            :model-value="targets"
            :items="targetChoices"
            multiple
            value-key="value"
            label-key="label"
            :filter-fields="['label', 'description']"
            :placeholder="`Choose ${props.section} targets`"
            :disabled="props.saving"
            class="w-96 max-w-full"
            @update:model-value="onTargets"
          />
        </FormField>
        <FormField label="Flags" help="i ignores capitals, m lets ^ and $ match each line, s lets . match a line break, U matches as little as possible." name="flags" orientation="horizontal" :ui="FIELD_UI">
          <UInput
            data-regex-row-flags
            :model-value="props.rule.flags ?? ''"
            placeholder="i, m, s, U"
            title="Go/RE2 inline flags: i, m, s, U."
            spellcheck="false"
            :disabled="props.saving"
            class="w-28"
            @update:model-value="onFlagsInput"
          />
        </FormField>
      </div>

      <div :class="TEXT_GRID">
        <FormField label="Find (regular expression)" help="The text to look for, as a Go regular expression. Lookahead and lookbehind are not supported." name="find" required>
          <UTextarea
            data-regex-row-find
            :model-value="props.rule.find"
            :rows="3"
            spellcheck="false"
            :disabled="props.saving"
            class="w-full font-mono"
            @update:model-value="onFindInput"
          />
        </FormField>
        <FormField
          label="Replace"
          name="replace"
          help="Empty removes the match. $0 (or $&amp; or {{match}}) puts the whole match back, $1, $2, ... a capture group."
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
        </FormField>
      </div>

      <div
        v-if="props.section === 'request'"
        data-regex-row-request-fields
        class="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-3"
      >
        <div
          role="group"
          aria-label="Parts of the prompt"
          class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2"
        >
          <span class="text-sm font-medium text-highlighted">Parts of the prompt</span>
          <FieldHelp label="Parts of the prompt" text="Where the rule changes text: the instructions, the lore, the scenario, or the messages. At least one is needed." />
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
        <FormField
          label="Only turns older than" help="Leaves this many newest turns alone. Empty covers every turn."
          name="older_than"
          orientation="horizontal"
          :ui="FIELD_UI"
        >
          <UInput
            data-regex-row-older-than
            type="number"
            step="1"
            min="-1"
            :model-value="olderThanText"
            placeholder="-1 = every turn"
            title="Only applies with the history block group; blank uses the server default (-1)."
            :disabled="props.saving"
            class="w-36"
            @update:model-value="onOlderThan"
          />
        </FormField>
      </div>

      <div
        v-else-if="props.section === 'response'"
        data-regex-row-response-fields
        class="flex min-w-0 flex-col gap-3"
      >
        <TagAskers v-if="tags.length > 0" :tags="tags" />
        <div class="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-3">
          <FormField
            label="Starts at" help="Only marks where a streaming reply is held back; Find does the exact matching in the held part. Keep it loose, like <plan. Flag i counts here too. Set both or neither."
            name="boundary_begin"
            orientation="horizontal"
            :ui="FIELD_UI"
          >
            <UInput
              data-regex-row-boundary-begin
              :model-value="props.rule.boundary_begin ?? ''"
              placeholder="optional regex"
              spellcheck="false"
              :disabled="props.saving"
              class="w-48 max-w-full"
              @update:model-value="onBoundaryBegin"
            />
          </FormField>
          <FormField
            label="Ends at" help="Only marks where the held part ends, like /plan>. If it never comes, the whole reply is shown once it is finished."
            name="boundary_end"
            orientation="horizontal"
            :ui="FIELD_UI"
          >
            <UInput
              data-regex-row-boundary-end
              :model-value="props.rule.boundary_end ?? ''"
              placeholder="optional regex"
              spellcheck="false"
              :disabled="props.saving"
              class="w-48 max-w-full"
              @update:model-value="onBoundaryEnd"
            />
          </FormField>
          <WithHelp label="Capture once" text="Applies the rule to the first match only. With boundaries, to the first match in each part between them.">
            <UCheckbox
              data-regex-row-capture-once
              label="Capture once"
              :model-value="props.rule.capture_once === true"
              :disabled="props.saving"
              @update:model-value="onCaptureOnce"
            />
          </WithHelp>
        </div>
        <FormField
          label="Optional command"
          guide="ai-and-app"
          name="command"
          help="$0 is the whole match, $1 or $name a capture. {{= expression }} is computed, /if <condition> :: /<command> runs one only when the condition holds, and ;; between commands runs several in order."
        >
          <UInput
            data-regex-row-command
            :model-value="props.rule.command ?? ''"
            placeholder="/image $1 or /lastreply self $1"
            :disabled="props.saving"
            class="w-full"
            @update:model-value="onCommand"
          />
        </FormField>
      </div>


      <div v-if="!hasOwnRuleId(props.rule.id)" data-regex-row-no-id class="flex flex-wrap items-center gap-2 text-xs text-muted">
        This rule has no id, so a single chat cannot switch it off.
        <UButton
          class="touch-target touch-square"
          data-regex-row-add-id
          type="button"
          label="Add an id"
          color="neutral"
          variant="outline"
          size="xs"
          :disabled="props.saving"
          @click="emitPatch({ id: newRuleId() })"
        />
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <UButton
          class="touch-target touch-square"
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
          class="touch-target touch-square"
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
