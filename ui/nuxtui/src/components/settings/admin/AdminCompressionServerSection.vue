<script setup lang="ts">
// Admin Compression server section (root data-admin-section="compression-server"):
// server-owned compression policy over the `compression.server.*` leaves with
// groups Policy, Limits, Scope, plus the `compression.browser.*` Browser
// compression group for claiming browser sessions, CAS save through the
// Admin + shared drafts stores (disjoint system_config draft key), conflict
// Reload/Overwrite, live per-engine compression status from `/admin/status`
// (server-then-browser enabled/ready badges) plus this tab's browser worker
// state, and a restart banner driven by the save response/status.
// Profile-owned compression defaults stay on the Settings > Compression tab.
import { computed, onMounted } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import ConfigJsonTextarea from '@/components/config-form/ConfigJsonTextarea.vue';
import ConfigNumberField from '@/components/config-form/ConfigNumberField.vue';
import FormFooter from '@/components/container/FormFooter.vue';
import SettingsTabPanel from '../SettingsTabPanel.vue';
import { formatUiErrorText } from '@/shared/errors';
import { useAdminStore, useCompressionStore } from '@/stores';
import { COMPRESSION_SCOPE_NOTE, systemSectionGroups } from './admin-system-catalog';
import { useSystemConfigForm, useSystemFieldBindings } from './use-system-config-form';

const admin = useAdminStore();
const compression = useCompressionStore();
const form = useSystemConfigForm('compression-server');
const bindings = useSystemFieldBindings(form);
const groups = systemSectionGroups('compression-server');

const compressionStatus = computed(() => admin.status?.compression ?? null);
const compressionEngines = computed(() => compressionStatus.value?.engines ?? []);
const setupCommand = computed(() => admin.status?.companion.setup_command ?? '');
const browserWorker = computed(() => compression.workerState);

function refreshStatus(): Promise<void> {
  return admin.loadStatus(true);
}

async function loadFresh(): Promise<void> {
  await Promise.all([admin.loadSystemConfig(true), admin.loadStatus(true)]);
}

onMounted(() => {
  void loadFresh();
});
</script>

<template>
  <div data-admin-section="compression-server" class="flex h-full min-h-0 min-w-0 flex-col">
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
        data-compression-server-status
      >
        <template #header>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="admin-compression-status-heading"
            class="m-0 text-base font-semibold text-highlighted"
          >
            Compression status
          </h2>
          <UButton
            class="min-h-11 min-w-11"
            data-compression-status-refresh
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
          data-compression-status-error
          color="error"
          variant="subtle"
          title="Admin status error"
          :description="formatUiErrorText(admin.statusError)"
          role="alert"
        >
          <template #actions>
            <UButton
              class="min-h-11 min-w-11"
              data-compression-status-retry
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
          data-compression-status-loading
          aria-busy="true"
          class="flex flex-col gap-2"
        >
          <USkeleton class="h-4 w-1/3" />
          <USkeleton class="h-4 w-1/2" />
        </div>
        <div v-else-if="compressionStatus" class="flex flex-wrap items-center gap-2">
          <UBadge
            data-compression-status-enabled
            :label="compressionStatus.enabled ? 'enabled' : 'disabled'"
            :color="compressionStatus.enabled ? 'success' : 'neutral'"
            variant="subtle"
            size="sm"
          />
          <UBadge
            v-if="compressionStatus.enabled"
            data-compression-status-ready
            :label="compressionStatus.ready ? 'ready' : 'not ready'"
            :color="compressionStatus.ready ? 'success' : 'warning'"
            variant="subtle"
            size="sm"
          />
          <UBadge
            v-for="engine in compressionEngines"
            :key="engine.id"
            :data-compression-engine-status="engine.id"
            :label="`${engine.id}: ${engine.enabled ? 'enabled' : 'disabled'}${engine.enabled ? (engine.ready ? ', ready' : ', not ready') : ''}`"
            :color="engine.enabled && engine.ready ? 'success' : engine.enabled ? 'warning' : 'neutral'"
            variant="subtle"
            size="sm"
          />
          <UBadge
            data-compression-local-worker
            :label="`browser worker: ${browserWorker.phase}${browserWorker.model ? ` (${browserWorker.model})` : ''}`"
            :color="browserWorker.phase === 'ready' ? 'success' : browserWorker.phase === 'unavailable' ? 'error' : 'neutral'"
            variant="subtle"
            size="sm"
          />
        </div>
        <UAlert
          v-if="compressionStatus?.enabled && !compressionStatus.ready"
          data-compression-unavailable
          color="warning"
          variant="subtle"
          role="status"
          title="Server compression is unavailable"
        >
          <template #description>
            <p data-compression-unavailable-reason class="m-0 break-words">
              {{ compressionStatus.reason }}
            </p>
            <template v-if="setupCommand">
              <p class="m-0 mt-2">Set up the companion on the server computer with:</p>
              <code data-compression-setup-command class="mt-1 block select-all break-all">{{
                setupCommand
              }}</code>
              <p class="m-0 mt-1">
                It downloads Python packages (PyTorch). The server picks it up within a few minutes.
              </p>
            </template>
            <p class="m-0 mt-2">
              Older turns stay uncompressed in prompts and are compressed once this works.
            </p>
          </template>
        </UAlert>
        <p v-if="!compressionStatus && !admin.statusLoading && !admin.statusError" class="m-0 text-sm text-muted">
          Compression status has not loaded yet.
        </p>
        </div>
      </UCard>

      <UAlert
        data-compression-scope-note
        color="info"
        variant="subtle"
        title="Server compression policy"
        :description="COMPRESSION_SCOPE_NOTE"
      />

      <section
        data-compression-config-form
        aria-labelledby="admin-compression-config-heading"
        class="flex min-w-0 flex-col gap-4"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2
            id="admin-compression-config-heading"
            class="m-0 text-base font-semibold text-highlighted"
          >
            Server compression policy
          </h2>
          <span
            v-if="admin.systemConfig"
            data-compression-config-revision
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
              @click="loadFresh"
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
            :data-compression-group="group.id"
            :aria-labelledby="`admin-compression-group-${group.id}`"
          >
            <template #header><h3
              :id="`admin-compression-group-${group.id}`"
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
        </template>
      </section>
    </SettingsTabPanel>

    <FormFooter
      v-if="form.ready"
      :dirty="form.dirty"
      :saving="form.saving"
      :save-disabled="form.saveDisabled"
      save-label="Save server compression policy"
      :error="form.footerError"
      :conflict="form.conflict"
      @save="form.save()"
      @cancel="form.cancel()"
      @reload="form.reload()"
      @overwrite="form.overwrite()"
    />
  </div>
</template>
