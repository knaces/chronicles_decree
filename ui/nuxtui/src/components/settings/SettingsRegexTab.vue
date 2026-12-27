<script setup lang="ts">
// Settings > Regex: whole-set editor over `{request, response}` rules.
// One shared draft (`profile_regex:profile`) with baseline/echo/conflict CAS
// semantics mirrors the profile config form controller: save sends strict
// payload + expected_revision, echo/reload adopt normalized rules, and external
// store updates mirror while clean. RegexRuleList shows and changes the rules;
// validation errors block Save.
import { computed, onBeforeUnmount, onMounted, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import FormFooter from '@/components/container/FormFooter.vue';
import { draftKey, useDraftsStore, useSettingsStore } from '@/stores';
import type { DraftEcho, DraftState, UiError } from '@/stores';
import type { FooterConflict } from '@/components/container/types';
import type { Rule } from '@/contracts/wire.generated';
import { errorWithReasons } from '@/shared/errors';
import RegexRuleList from './regex/RegexRuleList.vue';
import {
  PROFILE_REGEX_DRAFT_ID,
  PROFILE_REGEX_DRAFT_KIND,
  emptyRuleSet,
  normalizeRuleSet,
  rulesFromConflictCurrent,
  toRuleSetPayload,
  validateRegexDraft,
} from './regex-core';
import type { RegexRuleSet, RegexSection, RegexValidationIssue } from './regex-core';

const props = defineProps<{ /** Id of a rule a link leads to. */ rule?: string | undefined }>();
const settings = useSettingsStore();
const drafts = useDraftsStore();
const key = draftKey(PROFILE_REGEX_DRAFT_KIND, PROFILE_REGEX_DRAFT_ID);

const EMPTY_SET: RegexRuleSet = emptyRuleSet();
const state = computed<DraftState<RegexRuleSet> | undefined>(
  () => drafts.drafts[key] as DraftState<RegexRuleSet> | undefined,
);
const regexResponse = computed(() => settings.profileRegex);
const regexLoaded = computed(
  () => settings.regexLoaded && regexResponse.value !== null,
);
const ready = computed(() => regexLoaded.value);
const loadErrorObject = computed<UiError | null>(() => settings.regexError ?? null);
const loadError = computed(() => {
  const error = loadErrorObject.value;
  if (!error) return '';
  const message = error.message.trim();
  return message.length > 0 ? message : 'Unable to load regex rules';
});
const loading = computed(() => !ready.value && loadError.value.length === 0);

const value = computed<RegexRuleSet>(() => state.value?.value ?? EMPTY_SET);
const dirty = computed(() => Boolean(drafts.drafts[key]) && drafts.isDirty(key));
const saving = computed(() => state.value?.saving ?? false);
const error = computed<UiError | null>(() => state.value?.error ?? null);
const conflict = computed<FooterConflict | null>(() => {
  const current = state.value?.conflict;
  if (!current) return null;
  return { message: current.message, current: current.current };
});

const snapshot = computed<{ value: RegexRuleSet; revision: number } | null>(() => {
  const response = regexResponse.value;
  if (!response) return null;
  return { value: normalizeRuleSet(response.rules), revision: response.revision };
});

async function saveValue(
  nextValue: RegexRuleSet,
  expectedRevision: number,
): Promise<DraftEcho<RegexRuleSet>> {
  const result = await settings.putProfileRegex({
    expected_revision: expectedRevision,
    rules: toRuleSetPayload(nextValue),
  });
  if (!result.ok) throw result.error;
  return {
    value: normalizeRuleSet(result.value.rules),
    revision: result.value.revision,
  };
}

function adoptValue(current: unknown): DraftEcho<RegexRuleSet> | null {
  const adopted = rulesFromConflictCurrent(current);
  if (!adopted) return null;
  return { value: normalizeRuleSet(adopted.rules), revision: adopted.revision };
}

async function loadValue(): Promise<DraftEcho<RegexRuleSet>> {
  await settings.loadProfileRegex(true);
  const response = settings.profileRegex;
  if (!response) {
    const reason: UiError = settings.regexError ?? {
      message: 'Unable to reload regex rules.',
      code: 'internal',
    };
    throw reason;
  }
  return { value: normalizeRuleSet(response.rules), revision: response.revision };
}

function openDraft(initial: { value: RegexRuleSet; revision: number }): void {
  drafts.open<RegexRuleSet>({
    kind: PROFILE_REGEX_DRAFT_KIND,
    id: PROFILE_REGEX_DRAFT_ID,
    value: initial.value,
    revision: initial.revision,
    save: (next, expectedRevision) => saveValue(next, expectedRevision),
    load: () => loadValue(),
    adopt: (current) => adoptValue(current),
  });
}

watch(
  () => (regexLoaded.value ? snapshot.value : null),
  (current) => {
    if (!current) return;
    const existing = drafts.drafts[key];
    if (!existing) {
      openDraft(current);
      return;
    }
    // Skip external adopt during an in-flight save so the server echo wins.
    if (existing.saving) return;
    drafts.external<RegexRuleSet>(key, current.value, current.revision);
  },
  { immediate: true },
);

const validationIssues = computed<RegexValidationIssue[]>(() =>
  validateRegexDraft(value.value),
);
const errorCount = computed(
  () => validationIssues.value.filter((issue) => issue.severity === 'error').length,
);
const footerError = computed(() => {
  const parts: string[] = [];
  const serverMessage = error.value ? errorWithReasons(error.value).trim() : '';
  if (serverMessage.length > 0) parts.push(serverMessage);
  if (errorCount.value > 0) {
    parts.push(
      `Fix ${errorCount.value} validation issue${errorCount.value === 1 ? '' : 's'} before saving`,
    );
  }
  return parts.join(' ');
});

const saveDisabled = computed(
  () => !dirty.value || saving.value || errorCount.value > 0,
);

function retryLoad(): Promise<void> {
  return settings.loadProfileRegex(true);
}

function onChange(section: RegexSection, rules: Rule[]): void {
  if (!drafts.drafts[key]) return;
  drafts.setValue<RegexRuleSet>(key, (prev) => ({ ...(prev ?? emptyRuleSet()), [section]: rules }));
}

function onReplace(rules: RegexRuleSet): void {
  if (drafts.drafts[key]) drafts.setValue<RegexRuleSet>(key, () => rules);
}

async function onSave(): Promise<void> {
  if (saveDisabled.value) return;
  await drafts.save(key);
}

function onCancel(): void {
  if (saving.value) return;
  drafts.discard(key);
}

async function onReload(): Promise<void> {
  await drafts.reload(key);
}

async function onOverwrite(): Promise<void> {
  await drafts.overwrite(key);
}

onMounted(() => {
  void settings.ensureRegexLoaded();
});

onBeforeUnmount(() => {
  if (drafts.drafts[key] && !drafts.isDirty(key)) {
    drafts.close(key);
  }
});
</script>

<template>
  <div
    data-settings-regex
    data-regex-editor
    class="flex h-full min-h-0 min-w-0 flex-col"
  >
    <div
      v-if="loading"
      data-regex-loading
      aria-busy="true"
      aria-live="polite"
      class="flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-3 sm:p-4"
    >
      <USkeleton class="h-4 w-1/3" />
      <USkeleton class="h-8 w-full" />
      <USkeleton class="h-10 w-full" />
    </div>
    <div
      v-else-if="loadError"
      class="flex min-h-0 min-w-0 flex-1 flex-col p-3 sm:p-4"
    >
      <UAlert
        data-regex-load-error
        color="error"
        variant="subtle"
        title="Unable to load regex rules"
        :description="loadError"
        role="alert"
      >
        <template #actions>
          <UButton
            class="touch-target touch-square"
            data-regex-retry
            type="button"
            label="Retry"
            size="xs"
            color="neutral"
            variant="outline"
            :loading="settings.regexLoading"
            @click="retryLoad"
          />
        </template>
      </UAlert>
    </div>
    <template v-else>
      <RegexRuleList
        :rules="value"
        :issues="validationIssues"
        :saving="saving"
        :show="props.rule"
        fill
        @change="onChange"
        @replace="onReplace"
      />
    </template>

    <FormFooter
      :dirty="dirty"
      :saving="saving"
      :save-disabled="saveDisabled"
      save-label="Save regex rules"
      :error="footerError"
      :conflict="conflict"
      @save="onSave"
      @cancel="onCancel"
      @reload="onReload"
      @overwrite="onOverwrite"
    />
  </div>
</template>
