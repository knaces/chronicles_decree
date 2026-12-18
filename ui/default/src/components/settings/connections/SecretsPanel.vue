<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { Button, InlineMessage, InputText, Listbox, Password, Skeleton } from 'openvue';
import { useSettingsStore } from '@/stores';
import type { SecretDTO } from '@/contracts/wire.generated';
import type { UiError } from '@/stores';
import { formatDateTime } from '@/composables/format';
import { useConfirmAction } from '@/composables/useConfirmAction';
import {
  buildSecretPut,
  createSecretDraft,
  validateSecretDraft,
} from '@/components/settings/connection-helpers';
import type { SecretDraft } from '@/components/settings/connection-helpers';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';

// Secrets section of the Connections navigator: metadata-only list, create or
// replace a secret by name with write-only value, delete confirm with inline
// referenced-error feedback.

const props = withDefaults(defineProps<{ compact?: boolean }>(), { compact: false });
const settings = useSettingsStore();
const confirmAction = useConfirmAction();

const selectedName = ref<string | null>(null);
const creating = ref(false);
const draft = reactive<SecretDraft>(createSecretDraft());
const attempted = ref(false);
const saving = ref(false);
const deleting = ref(false);
const localError = ref<UiError | null>(null);

const isCreate = computed(() => creating.value || selectedName.value === null);
const issues = computed(() => validateSecretDraft(draft as SecretDraft, isCreate.value));
const issueMap = computed(() => {
  const map: Record<string, string> = {};
  for (const issue of issues.value) map[issue.path] = issue.message;
  return map;
});
const loadError = computed(() => settings.errorFor('secrets'));
const actionError = computed<UiError | null>(() => {
  if (localError.value) return localError.value;
  if (selectedName.value) return settings.errorFor(`secret:${selectedName.value}`);
  return null;
});
const loading = computed(() => !settings.loaded && settings.loading);

function show(secret: SecretDTO): void {
  selectedName.value = secret.name;
  creating.value = false;
  attempted.value = false;
  localError.value = null;
  Object.assign(draft, createSecretDraft(secret));
}

function onSecretSelect(value: unknown): void {
  if (typeof value !== 'string') return;
  const secret = settings.secrets.find((entry) => entry.name === value);
  if (secret) show(secret);
}

function startCreate(): void {
  selectedName.value = null;
  creating.value = true;
  attempted.value = false;
  localError.value = null;
  Object.assign(draft, createSecretDraft());
}

async function save(): Promise<void> {
  attempted.value = true;
  if (issues.value.length > 0 || saving.value) return;
  saving.value = true;
  localError.value = null;
  try {
    // The server keys secrets by name; name is immutable while editing.
    const name = isCreate.value ? draft.name.trim() : (selectedName.value as string);
    const saved = await settings.putSecret(name, buildSecretPut(draft as SecretDraft));
    if (saved) show(saved);
    else localError.value = settings.errorFor(`secret:${name}`) ?? settings.errorFor('secrets');
  } finally {
    saving.value = false;
  }
}

function confirmDelete(secret: SecretDTO): void {
  confirmAction({
    header: 'Delete secret',
    message: `Delete secret "${secret.name}"? APIs that reference it lose their stored credential reference; the secret value cannot be recovered.`,
    acceptLabel: 'Delete secret',
    destructive: true,
    accept: async () => {
      if (deleting.value) return;
      deleting.value = true;
      localError.value = null;
      try {
        const ok = await settings.deleteSecret(secret.name);
        if (ok) {
          if (selectedName.value === secret.name) {
            selectedName.value = null;
            creating.value = false;
            Object.assign(draft, createSecretDraft());
          }
        } else {
          localError.value =
            settings.errorFor(`secret:${secret.name}`) ?? {
              message: 'Secret is referenced by one or more APIs; remove the reference first.',
              code: 'conflict',
            };
        }
      } finally {
        deleting.value = false;
      }
    },
  });
}

watch(
  () => settings.secrets,
  (list) => {
    if (list.length > 0 && selectedName.value === null && !creating.value) show(list[0] as SecretDTO);
  },
  { immediate: true },
);

onMounted(() => {
  void settings.ensureLoaded();
});
</script>

<template>
  <div class="conn-panel" :class="{ 'conn-panel--compact': props.compact }">
    <section class="conn-list u-col u-gap-2" aria-label="Secrets list">
      <div class="u-flex u-gap-2" style="align-items: center; justify-content: space-between; flex-wrap: wrap">
        <h2 style="margin: 0; font-size: 1rem">Secrets</h2>
        <div class="u-flex u-gap-1">
          <Button label="New secret" size="small" @click="startCreate" />
          <Button
            label="Refresh"
            size="small"
            severity="secondary"
            text
            :loading="settings.loading"
            @click="settings.refreshSecrets()"
          />
        </div>
      </div>
      <InlineMessage severity="info">
        Secret values are write-only and never shown after saving. Only metadata is listed here.
      </InlineMessage>
      <div v-if="loading" class="u-col u-gap-2" aria-busy="true" aria-label="Loading secrets">
        <Skeleton width="100%" height="3rem" border-radius="6px" />
        <Skeleton width="100%" height="3rem" border-radius="6px" />
      </div>
      <ErrorAlert :error="loadError" retry-label="Retry" @retry="settings.refreshSecrets()" />
      <div v-if="!loading && settings.secrets.length === 0" class="u-muted">
        No secrets yet. Create one to reference from an API endpoint.
      </div>
      <Listbox
        v-if="settings.secrets.length > 0"
        class="conn-items"
        :model-value="selectedName"
        :options="settings.secrets"
        option-label="name"
        option-value="name"
        data-key="name"
        :meta-key-selection="true"
        aria-label="Secrets"
        scroll-height="26rem"
        @update:model-value="onSecretSelect"
      >
        <template #option="{ option: secret }">
          <div
            class="conn-item u-flex u-gap-2"
            style="align-items: center; width: 100%"
            @click.stop="show(secret)"
          >
            <div class="conn-item-main u-col u-gap-1 u-grow">
              <span style="font-weight: 600">{{ secret.name }}</span>
              <span class="u-muted conn-meta">
                {{ secret.account || 'no account' }}
                <template v-if="secret.updated_at"> - updated {{ formatDateTime(secret.updated_at) }}</template>
              </span>
            </div>
            <Button
              label="Delete"
              size="small"
              severity="danger"
              text
              :aria-label="`Delete secret ${secret.name}`"
              :disabled="deleting"
              @click.stop="confirmDelete(secret)"
            />
          </div>
        </template>
      </Listbox>
    </section>

    <section class="conn-editor u-col u-gap-2" aria-label="Secret editor">
      <h3 style="margin: 0; font-size: 0.95rem">{{ isCreate ? 'New secret' : `Edit secret: ${draft.name || 'Untitled'}` }}</h3>
      <ErrorAlert :error="actionError" />
      <div class="u-col u-gap-1">
        <label for="secret-name">Name <span aria-hidden="true">*</span></label>
        <InputText
          id="secret-name"
          v-model="draft.name"
          :readonly="!isCreate"
          :disabled="!isCreate"
          :invalid="attempted && Boolean(issueMap.name)"
          :aria-invalid="attempted && Boolean(issueMap.name)"
          style="width: 100%"
        />
        <small v-if="!isCreate" class="u-muted">Secret names are immutable; create a new secret to rename.</small>
        <small v-if="attempted && issueMap.name" class="field-error" role="alert">{{ issueMap.name }}</small>
      </div>
      <div class="u-col u-gap-1">
        <label for="secret-account">Account</label>
        <InputText id="secret-account" v-model="draft.account" style="width: 100%" />
      </div>
      <div class="u-col u-gap-1">
        <label for="secret-value">Secret value <span aria-hidden="true">*</span></label>
        <Password
          input-id="secret-value"
          :model-value="draft.value"
          :feedback="false"
          toggle-mask
          :placeholder="isCreate ? 'Paste the secret value' : 'Enter the secret value to save'"
          :invalid="attempted && Boolean(issueMap.value)"
          style="width: 100%"
          @update:model-value="(value: string | null | undefined) => { draft.value = value ?? ''; }"
        />
        <small class="u-muted">
          Write-only. The current value is never displayed; saving replaces the stored value.
        </small>
        <small v-if="attempted && issueMap.value" class="field-error" role="alert">{{ issueMap.value }}</small>
      </div>
      <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
        <Button
          :label="isCreate ? 'Create secret' : 'Save secret'"
          size="small"
          :loading="saving"
          :disabled="saving"
          @click="save"
        />
        <Button
          v-if="!isCreate"
          label="New"
          size="small"
          severity="secondary"
          text
          :disabled="saving"
          @click="startCreate"
        />
      </div>
    </section>
  </div>
</template>

<style scoped>
.conn-panel {
  display: grid;
  grid-template-columns: minmax(13rem, 19rem) minmax(0, 1fr);
  gap: 0.75rem;
  min-height: 0;
}
@media (max-width: 760px) {
  .conn-panel {
    grid-template-columns: minmax(0, 1fr);
  }
}
.conn-panel--compact {
  grid-template-columns: minmax(0, 1fr);
}
.conn-panel--compact .conn-list {
  border-right: none;
  padding-right: 0;
  border-bottom: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  padding-bottom: 0.75rem;
}
.conn-list {
  min-width: 0;
  border-right: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  padding-right: 0.75rem;
}
.conn-items {
  min-width: 0;
}
.conn-item {
  align-items: center;
  width: 100%;
}
.conn-item-main {
  background: transparent;
  border: none;
  padding: 0.25rem;
  text-align: left;
  color: inherit;
  font: inherit;
  cursor: pointer;
  min-width: 0;
}
.conn-meta {
  font-size: 0.76rem;
}
.conn-editor {
  min-width: 0;
}
.field-error {
  color: var(--p-message-error-color, #dc2626);
  font-size: 0.8rem;
}
</style>
