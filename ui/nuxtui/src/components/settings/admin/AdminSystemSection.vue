<script setup lang="ts">
// Admin System section (root data-admin-section="system"): system config form
// over the owned System leaves (server.listen, http.*, auth.* policy limits)
// with groups Authentication and Server and limits, CAS save through the Admin
// + shared drafts stores, conflict Reload/Overwrite, restart-required banner,
// admin status snapshot, and server controls (kick-all, re-listen, restart,
// rotate signing key) with controlled confirmations. Auth mode is derived from
// account rows and never configured here. The field-grid markup stays inline
// (explicit per-type bindings shared with AdminCompressionServerSection via
// useSystemFieldBindings) instead of a shared wrapper component.
import { computed, onMounted, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import { formatTimestamp } from '@/components/chat/helpers';
import ConfigJsonTextarea from '@/components/config-form/ConfigJsonTextarea.vue';
import ConfigNumberField from '@/components/config-form/ConfigNumberField.vue';
import FormFooter from '@/components/container/FormFooter.vue';
import SettingsTabPanel from '../SettingsTabPanel.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { formatUiErrorText } from '@/shared/errors';
import { useAdminStore } from '@/stores';
import type { UiError } from '@/stores';
import { SYSTEM_RESTART_NOTE, systemSectionGroups } from './admin-system-catalog';
import {
  kickAllFeedback,
  relistenFeedback,
  restartFeedback,
  restartReasonLabels,
  rotateKeyFeedback,
} from './admin-feedback';
import { SYSTEM_CONTROL_DEFS, adminControlDef } from './admin-controls';
import type { AdminControlDef, AdminControlKey } from './admin-controls';
import { useSystemConfigForm, useSystemFieldBindings } from './use-system-config-form';

type ControlOutcome =
  | { ok: true; feedback: string; refreshStatus: boolean }
  | { ok: false; error: UiError };

const admin = useAdminStore();
const form = useSystemConfigForm('system');
const bindings = useSystemFieldBindings(form);
const groups = systemSectionGroups('system');

const controlBusy = ref<AdminControlKey | null>(null);
const controlFeedback = ref('');
const controlError = ref('');
const confirm = ref<AdminControlDef | null>(null);
const confirmError = ref('');

const statusReasons = computed(() => restartReasonLabels(admin.status?.restart_reasons ?? []));

function refreshStatus(): Promise<void> {
  return admin.loadStatus(true);
}

async function retryAll(): Promise<void> {
  await Promise.all([form.retryLoad(), admin.loadStatus(true)]);
}

function openControl(key: AdminControlKey): void {
  if (controlBusy.value !== null) return;
  confirm.value = adminControlDef(key) ?? null;
  confirmError.value = '';
}

function closeConfirm(): void {
  if (controlBusy.value !== null) return;
  confirm.value = null;
  confirmError.value = '';
}

async function runControlAction(key: AdminControlKey): Promise<ControlOutcome> {
  if (key === 'kick-all') {
    const result = await admin.kickAllSessions();
    if (!result.ok) return { ok: false, error: result.error };
    return { ok: true, feedback: kickAllFeedback(result.value.revoked), refreshStatus: false };
  }
  if (key === 'relisten') {
    const result = await admin.relisten();
    if (!result.ok) return { ok: false, error: result.error };
    return { ok: true, feedback: relistenFeedback(result.value.accepted), refreshStatus: true };
  }
  if (key === 'restart') {
    const result = await admin.restart();
    if (!result.ok) return { ok: false, error: result.error };
    return { ok: true, feedback: restartFeedback(result.value.accepted), refreshStatus: true };
  }
  const result = await admin.rotateSigningKey();
  if (!result.ok) return { ok: false, error: result.error };
  return { ok: true, feedback: rotateKeyFeedback(result.value.key.id), refreshStatus: false };
}

async function runConfirmedControl(): Promise<void> {
  const def = confirm.value;
  if (!def || controlBusy.value !== null) return;
  controlBusy.value = def.key;
  confirmError.value = '';
  controlError.value = '';
  controlFeedback.value = '';
  try {
    const outcome = await runControlAction(def.key);
    if (!outcome.ok) {
      confirmError.value = formatUiErrorText(outcome.error);
      return;
    }
    controlFeedback.value = outcome.feedback;
    confirm.value = null;
    if (outcome.refreshStatus) await admin.loadStatus(true);
  } finally {
    controlBusy.value = null;
  }
}

onMounted(() => {
  void admin.loadSystemConfig();
  void admin.loadStatus();
});
</script>

<template>
  <div data-admin-section="system" class="flex h-full min-h-0 min-w-0 flex-col">
    <SettingsTabPanel>
      <UAlert
        v-if="form.restartBanner.visible"
        data-admin-restart-banner
        color="warning"
        variant="subtle"
        role="status"
        aria-live="polite"
        :title="form.restartBanner.text"
      >
        <template v-if="form.restartBanner.reasons.length > 0" #description>
          <span data-admin-restart-reasons>{{ form.restartBanner.reasons.join(', ') }}</span>
        </template>
      </UAlert>

      <UAlert
        v-if="form.savedFeedback"
        data-admin-feedback
        color="success"
        variant="subtle"
        role="status"
        :title="form.savedFeedback"
      />

      <UCard
        :ui="{ header: 'px-3 py-2 sm:px-4', body: 'min-w-0 p-3 sm:p-4' }"
        data-admin-status
      >
        <template #header>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="admin-system-status-heading"
            class="m-0 text-base font-semibold text-highlighted"
          >
            Admin status
          </h2>
          <UButton
            class="min-h-11 min-w-11"
            data-admin-status-refresh
            type="button"
            label="Refresh status"
            size="xs"
            color="neutral"
            variant="outline"
            :loading="admin.statusLoading"
            @click="refreshStatus()"
          />
        </div>
        </template>
        <div class="flex min-w-0 flex-col gap-3">
        <UAlert
          v-if="admin.statusError"
          data-admin-status-error
          color="error"
          variant="subtle"
          title="Admin status error"
          :description="formatUiErrorText(admin.statusError)"
          role="alert"
        >
          <template #actions>
            <UButton
              class="min-h-11 min-w-11"
              data-admin-status-retry
              type="button"
              label="Retry"
              size="xs"
              color="neutral"
              variant="outline"
              :loading="admin.statusLoading"
              @click="refreshStatus()"
            />
          </template>
        </UAlert>
        <div
          v-if="!admin.status && admin.statusLoading"
          data-admin-status-loading
          aria-busy="true"
          class="flex flex-col gap-2"
        >
          <USkeleton class="h-4 w-1/3" />
          <USkeleton class="h-4 w-1/2" />
        </div>
        <dl
          v-else-if="admin.status"
          class="m-0 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm [&>dd]:mr-6"
        >
          <dt class="text-muted">Version</dt>
          <dd data-admin-status-field="version" class="m-0 break-words">
            {{ admin.status.version || 'n/a' }}
          </dd>
          <dt class="text-muted">Started</dt>
          <dd data-admin-status-field="started-at" class="m-0 break-words">
            {{ formatTimestamp(admin.status.started_at) || 'n/a' }}
          </dd>
          <dt class="text-muted">Listening on</dt>
          <dd data-admin-status-field="listen" class="m-0 break-words">
            {{ admin.status.listen || 'n/a' }}
          </dd>
          <dt class="text-muted">Restart required</dt>
          <dd data-admin-status-field="restart-required" class="m-0 break-words">
            {{ admin.status.restart_required ? 'yes' : 'no' }}
            <template v-if="statusReasons.length > 0">
              (<span data-admin-status-restart-reasons>{{ statusReasons.join(', ') }}</span>)
            </template>
          </dd>
        </dl>
        <p v-else-if="!admin.statusError" class="m-0 text-sm text-muted">
          Admin status has not loaded yet.
        </p>
        </div>
      </UCard>

      <section
        data-system-config-form
        aria-labelledby="admin-system-config-heading"
        class="flex min-w-0 flex-col gap-4"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="admin-system-config-heading"
            class="m-0 text-base font-semibold text-highlighted"
          >
            System configuration
          </h2>
          <span
            v-if="admin.systemConfig"
            data-system-config-revision
            class="text-xs text-muted"
          >
            Revision {{ admin.systemConfig.revision }}
          </span>
        </div>

        <div
          v-if="form.loading"
          data-admin-loading
          aria-busy="true"
          aria-live="polite"
          class="flex flex-col gap-2"
        >
          <USkeleton class="h-4 w-1/3" />
          <USkeleton class="h-10 w-full" />
          <USkeleton class="h-4 w-1/2" />
        </div>
        <UAlert
          v-else-if="form.loadError"
          data-admin-load-error
          color="error"
          variant="subtle"
          title="Unable to load system configuration"
          :description="form.loadError"
          role="alert"
        >
          <template #actions>
            <UButton
              class="min-h-11 min-w-11"
              data-admin-retry
              type="button"
              label="Retry"
              size="xs"
              color="neutral"
              variant="outline"
              :loading="admin.systemConfigLoading"
              @click="retryAll"
            />
          </template>
        </UAlert>

        <template v-else-if="form.ready">
          <UAlert
            v-if="form.validationIssues.length > 0"
            data-system-validation-summary
            color="error"
            variant="subtle"
            role="alert"
            :title="form.validationSummary"
          />

          <UCard
            :ui="{ header: 'px-3 py-2 sm:px-4', body: 'min-w-0 p-3 sm:p-4' }"
            v-for="group in groups"
            :key="group.id"
            :data-system-group="group.id"
            :aria-labelledby="`admin-system-group-${group.id}`"
          >
            <template #header><h3
              :id="`admin-system-group-${group.id}`"
              class="m-0 text-sm font-semibold text-highlighted"
            >
              {{ group.label }}
            </h3></template>
            <div class="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] items-start gap-x-6 gap-y-3">
              <div
                v-for="def in group.leaves"
                :key="def.path"
                :data-system-field="def.path"
                class="min-w-0"
              >
                <UFormField
                  :label="def.label"
                  :name="def.path"
                  :help="def.help"
                  :error="form.fieldError(def.path) || undefined"
                  class="min-w-0"
                >
                  <USelect
                    v-if="def.options"
                    :data-system-input="def.path"
                    :model-value="bindings.selectValue(def)"
                    :items="bindings.optionItems(def)"
                    :disabled="form.saving"
                    class="w-full"
                    @update:model-value="(value) => bindings.onSelect(def, value)"
                  />
                  <div
                    v-else-if="def.type === 'boolean'"
                    class="flex min-h-9 items-center gap-2"
                  >
                    <USwitch
                      :data-system-input="def.path"
                      :model-value="bindings.booleanValue(def)"
                      :aria-label="def.label"
                      :disabled="form.saving"
                      @update:model-value="(value) => bindings.onBoolean(def, value)"
                    />
                    <span class="text-xs text-muted">
                      {{ bindings.booleanValue(def) ? 'Enabled' : 'Disabled' }}
                    </span>
                  </div>
                  <ConfigNumberField
                    v-else-if="def.type === 'integer' || def.type === 'number'"
                    :data-system-input="def.path"
                    :model-value="bindings.numberValue(def)"
                    :label="def.label"
                    :integer="def.type === 'integer'"
                    :min="def.min"
                    :max="def.max"
                    :disabled="form.saving"
                    :sync-token="form.syncToken"
                    @update:model-value="(value) => bindings.onNumber(def, value)"
                    @update:invalid="(message) => bindings.onNumberInvalid(def, message)"
                  />
                  <USelectMenu
                    v-else-if="def.itemOptions"
                    :data-system-input="def.path"
                    :model-value="bindings.stringListValue(def)"
                    :items="bindings.optionItems(def)"
                    multiple
                    value-key="value"
                    label-key="label"
                    clear
                    placeholder="No allowed profiles"
                    :disabled="form.saving"
                    class="w-full"
                    @update:model-value="(value) => bindings.onStringList(def, value)"
                  />
                  <ConfigJsonTextarea
                    v-else-if="def.type === 'string-array'"
                    :data-system-input="def.path"
                    :model-value="bindings.stringListValue(def)"
                    :label="def.label"
                    :rows="3"
                    placeholder="JSON array of strings"
                    :disabled="form.saving"
                    :sync-token="form.syncToken"
                    @update:model-value="(value) => bindings.onStringList(def, value ?? [])"
                    @update:invalid="(errors) => bindings.onListInvalid(def, errors)"
                  />
                  <UInput
                    v-else
                    :data-system-input="def.path"
                    :model-value="bindings.textValue(def)"
                    :disabled="form.saving"
                    class="w-full"
                    @update:model-value="(value) => bindings.onText(def, value)"
                  />
                  <template v-if="form.fieldError(def.path)" #error>
                    <span :data-system-field-error="def.path" role="alert">
                      {{ form.fieldError(def.path) }}
                    </span>
                  </template>
                </UFormField>
              </div>
            </div>
          </UCard>

          <p data-system-restart-note class="m-0 text-xs text-muted">
            {{ SYSTEM_RESTART_NOTE }}
          </p>
        </template>
      </section>

      <UCard
        :ui="{ header: 'px-3 py-2 sm:px-4', body: 'min-w-0 p-3 sm:p-4' }"
        data-admin-controls
      >
        <template #header><h2
          id="admin-system-controls-heading"
          class="m-0 text-base font-semibold text-highlighted"
        >
          Admin controls
        </h2></template>
        <div class="flex min-w-0 flex-col gap-3">
        <div class="flex flex-wrap gap-2">
          <UButton
            class="min-h-11 min-w-11"
            v-for="control in SYSTEM_CONTROL_DEFS"
            :key="control.key"
            :data-admin-control="control.key"
            type="button"
            :label="control.label"
            size="sm"
            :color="control.color"
            variant="outline"
            :loading="controlBusy === control.key"
            :disabled="controlBusy !== null"
            @click="openControl(control.key)"
          />
        </div>
        <UAlert
          v-if="controlError"
          data-admin-control-error
          color="error"
          variant="subtle"
          title="Admin control error"
          :description="controlError"
          role="alert"
        />
        <UAlert
          v-if="controlFeedback"
          data-admin-control-feedback
          color="success"
          variant="subtle"
          role="status"
          :title="controlFeedback"
        />
        <p class="m-0 text-xs text-muted">
          Control results come from the server; restart and re-listen may mark the configuration
          restart-required.
        </p>
        </div>
      </UCard>
    </SettingsTabPanel>

    <FormFooter
      v-if="form.ready"
      :dirty="form.dirty"
      :saving="form.saving"
      :save-disabled="form.saveDisabled"
      save-label="Save system settings"
      :error="form.footerError"
      :conflict="form.conflict"
      @save="form.save()"
      @cancel="form.cancel()"
      @reload="form.reload()"
      @overwrite="form.overwrite()"
    />

    <ConfirmDialog
      :open="confirm !== null"
      :title="confirm?.title ?? ''"
      :message="confirm?.message ?? ''"
      :confirm-label="confirm?.confirmLabel ?? ''"
      :destructive="confirm?.destructive ?? false"
      :busy="controlBusy !== null"
      :error="confirmError || null"
      @confirm="runConfirmedControl()"
      @cancel="closeConfirm()"
    />
  </div>
</template>
