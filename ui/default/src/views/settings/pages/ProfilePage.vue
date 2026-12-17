<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import { RouterLink } from 'vue-router';
import {
  Button,
  Card,
  Checkbox,
  Fieldset,
  Message,
  MultiSelect,
  Select,
  Skeleton,
  Textarea,
} from 'openvue';
import { useCollectionsStore, useSessionStore, useSettingsStore, useUiStateStore } from '@/stores';
import type { JsonObject } from '@/contracts/common';
import type { UiError } from '@/stores';
import { useAppTheme } from '@/composables/useAppTheme';
import { useSettingsDraftGuard } from '@/composables/useSettingsDraftGuard';
import SeedBadge from '@/components/settings/SeedBadge.vue';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import ConflictBanner from '@/components/settings/ConflictBanner.vue';
import {
  deepEqual,
  formatJsonText,
  isConflictUiError,
  isPlainObject,
  parseJsonObjectText,
} from '@/components/settings/settings-helpers';

// Profile page: identity summary, default promptbook refs
// (`prompting.promptbook`) and default user lorebook attachments
// (`prompting.lorebook`), raw profile-config merge patch editor with CAS
// conflict handling, and UI-state preferences. Profile regex lives on the
// Regex page.

const settings = useSettingsStore();
const session = useSessionStore();
const uiState = useUiStateStore();
const collections = useCollectionsStore();
const theme = useAppTheme();

const saving = ref(false);
const conflict = ref(false);
const pendingPatch = ref<JsonObject | null>(null);
const localError = ref<UiError | null>(null);
const rawStatus = ref<string | null>(null);

const profileError = computed<UiError | null>(() => localError.value ?? settings.errorFor('profileConfig'));
const loading = computed(() => !settings.effective && settings.loading);

async function applyProfilePatch(
  patch: JsonObject,
  opts: { clear?: string[]; adopt?: boolean } = {},
): Promise<boolean> {
  localError.value = null;
  rawStatus.value = null;
  saving.value = true;
  conflict.value = false;
  pendingPatch.value = patch;
  try {
    const res = await settings.patchConfig(patch, { clear: opts.clear });
    if (!res) {
      const err = settings.errorFor('profileConfig');
      if (isConflictUiError(err)) conflict.value = true;
      else localError.value = err;
      return false;
    }
    await Promise.all([settings.refreshProfileConfig(), settings.refreshEffective()]);
    await nextTick();
    if (opts.adopt !== false) {
      adoptPromptbook();
      adoptLorebook();
    }
    pendingPatch.value = null;
    return true;
  } finally {
    saving.value = false;
  }
}

async function reloadProfile(): Promise<void> {
  conflict.value = false;
  localError.value = null;
  rawStatus.value = null;
  await Promise.all([settings.refreshProfileConfig(), settings.refreshEffective()]);
  await nextTick();
  adoptPromptbook();
  adoptLorebook();
}

async function overwriteProfile(): Promise<void> {
  const preferred = pendingPatch.value;
  if (!preferred || Object.keys(preferred).length === 0) return;
  conflict.value = false;
  await settings.refreshProfileConfig();
  await nextTick();
  await applyProfilePatch(preferred, { adopt: true });
}

// --- Promptbook/lorebook default refs ----------------------------------------

function promptingListFromValues(
  values: JsonObject | null | undefined,
  key: 'promptbook' | 'lorebook',
): string[] {
  const prompting = values?.prompting;
  if (!isPlainObject(prompting)) return [];
  const raw = prompting[key];
  if (!Array.isArray(raw)) return [];
  return raw.filter((entry): entry is string => typeof entry === 'string');
}

const promptbookBaseline = ref<string[]>(promptingListFromValues(settings.effective, 'promptbook'));
const promptbookDraft = ref<string[]>(promptingListFromValues(settings.effective, 'promptbook'));
const promptbookDirty = computed(() => !deepEqual(promptbookDraft.value, promptbookBaseline.value));
const promptbookBusy = ref(false);

function adoptPromptbook(): void {
  const next = promptingListFromValues(settings.effective, 'promptbook');
  promptbookBaseline.value = next;
  promptbookDraft.value = [...next];
}

const lorebookBaseline = ref<string[]>(promptingListFromValues(settings.effective, 'lorebook'));
const lorebookDraft = ref<string[]>(promptingListFromValues(settings.effective, 'lorebook'));
const lorebookDirty = computed(() => !deepEqual(lorebookDraft.value, lorebookBaseline.value));
const lorebookBusy = ref(false);

function adoptLorebook(): void {
  const next = promptingListFromValues(settings.effective, 'lorebook');
  lorebookBaseline.value = next;
  lorebookDraft.value = [...next];
}

watch(
  () => settings.effective,
  () => {
    if (!promptbookDirty.value && !promptbookBusy.value) adoptPromptbook();
    if (!lorebookDirty.value && !lorebookBusy.value) adoptLorebook();
  },
  { deep: true },
);

function refOptions(kind: 'promptbook' | 'lorebooks', draft: string[]) {
  const options = collections.listFor(kind).map((entity) => ({
    label: String(entity.title || entity.name || entity.id),
    value: entity.id,
  }));
  const seen = new Set(options.map((option) => option.value));
  for (const value of draft) {
    if (!seen.has(value)) {
      seen.add(value);
      options.push({ label: `${value} (not loaded)`, value });
    }
  }
  return options;
}

const promptbookOptions = computed(() => refOptions('promptbook', promptbookDraft.value));
const lorebookOptions = computed(() => refOptions('lorebooks', lorebookDraft.value));

function setPromptbookRefs(value: unknown): void {
  promptbookDraft.value = Array.isArray(value) ? value.map(String) : [];
}

function setLorebookRefs(value: unknown): void {
  lorebookDraft.value = Array.isArray(value) ? value.map(String) : [];
}

async function savePromptbook(): Promise<boolean> {
  if (!promptbookDirty.value || promptbookBusy.value) return false;
  promptbookBusy.value = true;
  try {
    const ok = await applyProfilePatch(
      { prompting: { promptbook: [...promptbookDraft.value] } },
      { adopt: true },
    );
    if (ok) rawStatus.value = 'Promptbook refs saved.';
    return ok;
  } finally {
    promptbookBusy.value = false;
  }
}

async function saveLorebook(): Promise<boolean> {
  if (!lorebookDirty.value || lorebookBusy.value) return false;
  lorebookBusy.value = true;
  try {
    const ok = await applyProfilePatch(
      { prompting: { lorebook: [...lorebookDraft.value] } },
      { adopt: true },
    );
    if (ok) rawStatus.value = 'Lorebook attachments saved.';
    return ok;
  } finally {
    lorebookBusy.value = false;
  }
}

async function resetPromptbook(): Promise<void> {
  if (saving.value) return;
  localError.value = null;
  rawStatus.value = null;
  const res = await settings.reapplyDefaults(undefined, ['prompting.promptbook']);
  if (res) {
    await Promise.all([settings.refreshProfileConfig(), settings.refreshEffective()]);
    await nextTick();
    adoptPromptbook();
    rawStatus.value = 'Promptbook refs reset to the shipped default.';
  } else {
    localError.value = settings.errorFor('defaults');
  }
}

async function resetLorebook(): Promise<void> {
  if (saving.value) return;
  localError.value = null;
  rawStatus.value = null;
  const res = await settings.reapplyDefaults(undefined, ['prompting.lorebook']);
  if (res) {
    await Promise.all([settings.refreshProfileConfig(), settings.refreshEffective()]);
    await nextTick();
    adoptLorebook();
    rawStatus.value = 'Lorebook attachments reset to the shipped default.';
  } else {
    localError.value = settings.errorFor('defaults');
  }
}

// --- Raw JSON patch editor ---------------------------------------------------

const patchText = ref('{}');
const patchAttempted = ref(false);
const patchParse = computed(() => parseJsonObjectText(patchText.value));
const patchError = computed(() => {
  if (!patchAttempted.value) return null;
  return patchParse.value.ok ? null : patchParse.value.error;
});
const currentConfigText = computed(() => formatJsonText(settings.profileConfig ?? {}));
const effectiveConfigText = computed(() => formatJsonText(settings.effective ?? {}));

function formatPatch(): void {
  if (patchParse.value.ok) patchText.value = formatJsonText(patchParse.value.value);
}

async function saveRawPatch(): Promise<boolean> {
  patchAttempted.value = true;
  if (!patchParse.value.ok || saving.value) return false;
  const patch = patchParse.value.value as JsonObject;
  const ok = await applyProfilePatch(patch, { adopt: true });
  if (ok) {
    patchText.value = '{}';
    patchAttempted.value = false;
    rawStatus.value = 'Profile config patch applied.';
  }
  return ok;
}

const patchDirty = computed(() => patchText.value.trim() !== '{}');

function discardRawPatch(): void {
  patchText.value = '{}';
  patchAttempted.value = false;
}

// --- UI preferences ----------------------------------------------------------

const uiMessage = ref<string | null>(null);
const historyDraft = reactive({ role: '', origin: '', sort: '' });

function syncHistoryDraft(): void {
  const filters = uiState.prefs.historyFilters;
  historyDraft.role = filters.role ?? '';
  historyDraft.origin = filters.origin ?? '';
  historyDraft.sort = filters.sort ?? '';
}
syncHistoryDraft();

const prefError = computed<UiError | null>(() => {
  for (const key of ['theme', 'confirmStop', 'quickReplySend', 'historyFilters']) {
    const err = uiState.errorFor('ui.prefs', key, 'ui');
    if (err) return err;
  }
  return null;
});

async function writePref(
  key: 'theme' | 'confirmStop' | 'quickReplySend' | 'historyFilters',
  value: unknown,
): Promise<boolean> {
  uiMessage.value = null;
  const ok = await uiState.setPref(key, value);
  if (!ok) {
    uiMessage.value = uiState.errorFor('ui.prefs', key, 'ui')?.message ?? 'Could not save preference';
  }
  return ok;
}

function setThemeMode(mode: string | null | undefined): void {
  const next = mode === 'dark' ? 'dark' : 'light';
  void writePref('theme', next);
  theme.setMode(next);
}

async function saveHistoryFilters(): Promise<boolean> {
  const filters: Record<string, string> = {};
  if (historyDraft.role) filters.role = historyDraft.role;
  if (historyDraft.origin) filters.origin = historyDraft.origin;
  if (historyDraft.sort) filters.sort = historyDraft.sort;
  return writePref('historyFilters', filters);
}

function clearHistoryFilters(): void {
  historyDraft.role = '';
  historyDraft.origin = '';
  historyDraft.sort = '';
  void writePref('historyFilters', {});
}

const historyDirty = computed(() => {
  const filters = uiState.prefs.historyFilters;
  return (
    (filters.role ?? '') !== historyDraft.role ||
    (filters.origin ?? '') !== historyDraft.origin ||
    (filters.sort ?? '') !== historyDraft.sort
  );
});

const ROLE_OPTIONS = [
  { label: 'Any role', value: '' },
  { label: 'User', value: 'user' },
  { label: 'Assistant', value: 'assistant' },
  { label: 'System', value: 'system' },
];
const ORIGIN_OPTIONS = [
  { label: 'Any origin', value: '' },
  { label: 'Greeting', value: 'greeting' },
  { label: 'Party', value: 'party' },
  { label: 'Universe', value: 'universe' },
];
const SORT_OPTIONS = [
  { label: 'Default', value: '' },
  { label: 'Newest first', value: 'desc' },
  { label: 'Oldest first', value: 'asc' },
];
const QUICK_REPLY_OPTIONS = [
  { label: 'Insert into composer', value: 'insert' },
  { label: 'Send immediately', value: 'send' },
];

useSettingsDraftGuard({
  id: 'profile',
  label: 'Profile settings',
  dirty: () =>
    promptbookDirty.value || lorebookDirty.value || patchDirty.value || historyDirty.value,
  save: async () => {
    let ok = true;
    if (promptbookDirty.value) ok = (await savePromptbook()) && ok;
    if (lorebookDirty.value) ok = (await saveLorebook()) && ok;
    if (patchDirty.value) ok = (await saveRawPatch()) && ok;
    if (historyDirty.value) ok = (await saveHistoryFilters()) && ok;
    return ok;
  },
  discard: () => {
    if (promptbookDirty.value) adoptPromptbook();
    if (lorebookDirty.value) adoptLorebook();
    if (patchDirty.value) discardRawPatch();
    if (historyDirty.value) syncHistoryDraft();
  },
});

onMounted(() => {
  void settings.ensureLoaded();
  void collections.ensureLoaded('promptbook');
  void collections.ensureLoaded('lorebooks');
});
</script>

<template>
  <div class="u-col u-gap-3">
    <Card>
      <template #title>Profile identity</template>
      <template #content>
        <div class="u-col u-gap-2">
          <dl class="profile-dl">
            <dt>Account</dt>
            <dd>{{ session.displayName || 'n/a' }} ({{ session.account?.username ?? 'n/a' }})</dd>
            <dt>Role</dt>
            <dd>{{ session.account ? (session.account.is_admin ? 'admin' : 'user') : 'none' }}</dd>
            <dt>Auth mode</dt>
            <dd>{{ session.authMode === 'multi' ? 'Multi-user mode' : 'Single-user mode' }}</dd>
          </dl>
          <span class="u-muted" style="font-size: 0.8rem">
            Password, sessions, and profile reset live on the
            <RouterLink to="/settings/account">Account page</RouterLink>. Profile regex rules live on
            the <RouterLink to="/settings/regex">Regex page</RouterLink>.
          </span>
        </div>
      </template>
    </Card>

    <div v-if="loading" class="u-col u-gap-2" aria-busy="true" aria-label="Loading profile settings">
      <Skeleton width="30%" height="1rem" />
      <Skeleton width="100%" height="10rem" border-radius="8px" />
    </div>
    <template v-else>
      <ConflictBanner :visible="conflict" :busy="saving" @reload="reloadProfile" @overwrite="overwriteProfile" />
      <ErrorAlert :error="profileError" title="Profile config error" :retry-label="'Retry'" @retry="reloadProfile" />
      <Message v-if="rawStatus" severity="success" :closable="false" role="status">
        {{ rawStatus }}
      </Message>

      <Card>
        <template #title>Promptbook extras (`prompting.promptbook`)</template>
        <template #content>
          <div class="u-col u-gap-3">
            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <label for="profile-promptbook">Default promptbook extras</label>
              <SeedBadge
                :entry="settings.provenanceFor('prompting.promptbook')"
                field-label="Promptbook extras"
                :busy="saving || promptbookBusy"
                @reset="resetPromptbook"
              />
            </div>
            <MultiSelect
              input-id="profile-promptbook"
              :model-value="promptbookDraft"
              :options="promptbookOptions"
              option-label="label"
              option-value="value"
              display="chip"
              placeholder="No promptbook extras"
              filter
              :show-toggle-all="false"
              style="width: 100%"
              @update:model-value="setPromptbookRefs"
            />
            <small class="u-muted">
              Promptbook entries attached to new chats by default; stored under profile
              <code>prompting.promptbook</code>.
            </small>
            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <Button
                label="Save promptbook refs"
                size="small"
                :loading="promptbookBusy"
                :disabled="!promptbookDirty || promptbookBusy || saving"
                @click="savePromptbook"
              />
              <Button
                label="Discard changes"
                size="small"
                severity="secondary"
                text
                :disabled="!promptbookDirty || promptbookBusy"
                @click="adoptPromptbook"
              />
              <span class="u-muted" style="font-size: 0.8rem">{{ promptbookDirty ? 'Unsaved changes' : 'Saved' }}</span>
            </div>
          </div>
        </template>
      </Card>

      <Card>
        <template #title>Default lorebook attachments (`prompting.lorebook`)</template>
        <template #content>
          <div class="u-col u-gap-3">
            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <label for="profile-lorebook">Default user lorebook attachments</label>
              <SeedBadge
                :entry="settings.provenanceFor('prompting.lorebook')"
                field-label="Lorebook attachments"
                :busy="saving || lorebookBusy"
                @reset="resetLorebook"
              />
            </div>
            <MultiSelect
              input-id="profile-lorebook"
              :model-value="lorebookDraft"
              :options="lorebookOptions"
              option-label="label"
              option-value="value"
              display="chip"
              placeholder="No lorebook attachments"
              filter
              :show-toggle-all="false"
              style="width: 100%"
              @update:model-value="setLorebookRefs"
            />
            <small class="u-muted">
              User lorebooks attached to new chats by default; stored under profile
              <code>prompting.lorebook</code>.
            </small>
            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <Button
                label="Save lorebook attachments"
                size="small"
                :loading="lorebookBusy"
                :disabled="!lorebookDirty || lorebookBusy || saving"
                @click="saveLorebook"
              />
              <Button
                label="Discard changes"
                size="small"
                severity="secondary"
                text
                :disabled="!lorebookDirty || lorebookBusy"
                @click="adoptLorebook"
              />
              <span class="u-muted" style="font-size: 0.8rem">{{ lorebookDirty ? 'Unsaved changes' : 'Saved' }}</span>
            </div>
          </div>
        </template>
      </Card>

      <Card>
        <template #title>Advanced: raw profile config</template>
        <template #content>
          <div class="u-col u-gap-3">
            <p class="u-muted" style="margin: 0; font-size: 0.82rem">
              Current profile config is a sparse override tree (seeded defaults are shown separately).
              Send a JSON merge patch: objects merge, arrays/scalars replace, and <code>null</code>
              deletes an override so the seeded default applies again. The server validates keys and
              remains authoritative.
            </p>
            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <Button
                label="Refresh"
                size="small"
                severity="secondary"
                outlined
                :loading="saving"
                @click="reloadProfile"
              />
              <Button
                v-if="patchParse.ok"
                label="Format patch"
                size="small"
                severity="secondary"
                text
                @click="formatPatch"
              />
            </div>
            <div class="u-col u-gap-1">
              <label for="profile-current-config">Current profile config overrides (read-only)</label>
              <Textarea
                id="profile-current-config"
                :model-value="currentConfigText"
                readonly
                :rows="8"
                spellcheck="false"
                style="width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
              />
            </div>
            <div class="u-col u-gap-1">
              <label for="profile-effective-config">Effective resolved profile config (read-only)</label>
              <Textarea
                id="profile-effective-config"
                :model-value="effectiveConfigText"
                readonly
                :rows="10"
                spellcheck="false"
                style="width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
              />
            </div>
            <div class="u-col u-gap-1">
              <label for="profile-patch-json">Profile config patch (JSON object)</label>
              <Textarea
                id="profile-patch-json"
                v-model="patchText"
                :rows="6"
                spellcheck="false"
                :invalid="Boolean(patchError)"
                placeholder='{"generation": {"api_slots": 3}}'
                style="width: 100%; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
              />
              <small v-if="patchError" class="field-error" role="alert">{{ patchError }}</small>
              <small v-else class="u-muted">
                Validated client-side as JSON; the server validates catalog keys and values.
              </small>
            </div>
            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <Button label="Apply patch" size="small" :loading="saving" :disabled="saving" @click="saveRawPatch" />
            </div>
          </div>
        </template>
      </Card>
    </template>

    <Card>
      <template #title>UI preferences</template>
      <template #content>
        <div class="u-col u-gap-3">
          <p class="u-muted" style="margin: 0; font-size: 0.82rem">
            Browser-profile preferences live in UI state (<code>ui.prefs</code>) and sync across
            windows. Debug toggles live on the <RouterLink to="/settings/debug">Debug page</RouterLink>.
          </p>
          <ErrorAlert :error="prefError" />
          <Message v-if="uiMessage" severity="error" :closable="false" role="alert">{{ uiMessage }}</Message>

          <div class="u-grid-fields">
            <div class="u-col u-gap-1">
              <label for="pref-theme">Theme</label>
              <Select
                input-id="pref-theme"
                :model-value="uiState.prefs.theme"
                :options="[
                  { label: 'Light', value: 'light' },
                  { label: 'Dark', value: 'dark' },
                ]"
                option-label="label"
                option-value="value"
                style="width: 100%"
                @update:model-value="setThemeMode"
              />
            </div>
            <div class="u-col u-gap-1">
              <label for="pref-quick-reply">Quick reply chip action</label>
              <Select
                input-id="pref-quick-reply"
                :model-value="uiState.prefs.quickReplySend"
                :options="QUICK_REPLY_OPTIONS"
                option-label="label"
                option-value="value"
                style="width: 100%"
                @update:model-value="(value: string | null | undefined) => void writePref('quickReplySend', value === 'insert' ? 'insert' : 'send')"
              />
            </div>
          </div>

          <label for="pref-confirm-stop" class="u-flex u-gap-2" style="align-items: center">
            <Checkbox
              input-id="pref-confirm-stop"
              :model-value="uiState.prefs.confirmStop"
              binary
              @update:model-value="(value: unknown) => void writePref('confirmStop', Boolean(value))"
            />
            Confirm Stop &amp; Send when a generation is running
          </label>

          <Fieldset legend="Default history filters">
            <div class="u-col u-gap-2">
              <div class="u-grid-fields">
                <div class="u-col u-gap-1">
                  <label for="pref-history-role">Role</label>
                  <Select
                    input-id="pref-history-role"
                    :model-value="historyDraft.role"
                    :options="ROLE_OPTIONS"
                    option-label="label"
                    option-value="value"
                    style="width: 100%"
                    @update:model-value="(value: string | null | undefined) => { historyDraft.role = value ?? ''; }"
                  />
                </div>
                <div class="u-col u-gap-1">
                  <label for="pref-history-origin">Origin</label>
                  <Select
                    input-id="pref-history-origin"
                    :model-value="historyDraft.origin"
                    :options="ORIGIN_OPTIONS"
                    option-label="label"
                    option-value="value"
                    style="width: 100%"
                    @update:model-value="(value: string | null | undefined) => { historyDraft.origin = value ?? ''; }"
                  />
                </div>
                <div class="u-col u-gap-1">
                  <label for="pref-history-sort">Sort</label>
                  <Select
                    input-id="pref-history-sort"
                    :model-value="historyDraft.sort"
                    :options="SORT_OPTIONS"
                    option-label="label"
                    option-value="value"
                    style="width: 100%"
                    @update:model-value="(value: string | null | undefined) => { historyDraft.sort = value ?? ''; }"
                  />
                </div>
              </div>
              <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                <Button
                  label="Save history filter defaults"
                  size="small"
                  :disabled="!historyDirty"
                  @click="saveHistoryFilters"
                />
                <Button label="Clear filters" size="small" severity="secondary" text @click="clearHistoryFilters" />
              </div>
            </div>
          </Fieldset>
        </div>
      </template>
    </Card>
  </div>
</template>

<style scoped>
.u-grid-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(11rem, 1fr));
  gap: 0.75rem;
}
.profile-dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.2rem 0.75rem;
  margin: 0;
  font-size: 0.86rem;
}
.profile-dl dt {
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.profile-dl dd {
  margin: 0;
}
.field-error {
  color: var(--p-message-error-color, #dc2626);
  font-size: 0.8rem;
}
</style>
