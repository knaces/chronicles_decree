<script setup lang="ts">
// Settings > Compression: profile compression opt-in and scan thresholds over
// the shared profile form controller. Server compression policy (endpoint,
// model, limits, scope) is owned by Admin > Compression server; this tab
// only edits profile leaves.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import ULink from '@nuxt/ui/components/Link.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import ConfigField from '@/components/config-form/ConfigField.vue';
import ConfigFieldControl from '@/components/config-form/ConfigFieldControl.vue';
import ConfigFormShell from '@/components/config-form/ConfigFormShell.vue';
import { isSimpleConfigControl } from '@/components/config-form/config-form-helpers';
import FormFooter from '@/components/container/FormFooter.vue';
import FormSection from '@/components/container/FormSection.vue';
import GroupedFields from '@/components/container/GroupedFields.vue';
import CompressAgain from './CompressAgain.vue';
import TriedModels from './TriedModels.vue';
import SettingsTabPanel from './SettingsTabPanel.vue';
import {
  COMPRESSION_SETTING_SECTIONS,
  ROLE_INHERIT_VALUE,
  profileSectionGroups,
} from '@/composables/profile-form-helpers';
import { useProfileConfigForm } from '@/composables/use-profile-config-form';
import {
  COMPRESSION_LLM_CONNECTION_PATH,
  parseCompressionEngines,
  useSessionStore,
  useSettingsStore,
} from '@/stores';

const form = useProfileConfigForm('compression');
const settings = useSettingsStore();
const session = useSessionStore();
const serverUnavailable = computed(() => settings.serverCompressionAvailable === false);
const serverNotReady = computed(
  () => !serverUnavailable.value && settings.serverCompressionReady === false,
);
const allGroups = profileSectionGroups('compression', COMPRESSION_SETTING_SECTIONS);

// The LLM method card appears once that method is in the engine list.
const llmEntry = computed(() =>
  parseCompressionEngines(form.effectiveValue('compression.engines'))?.find(
    (entry) => entry.id === 'llm',
  ),
);
const groups = computed(() =>
  allGroups.filter((group) => group.section !== 'LLM method' || llmEntry.value !== undefined),
);

const llmConnectionId = computed(() => {
  const value = form.effectiveValue(COMPRESSION_LLM_CONNECTION_PATH);
  return typeof value === 'string' ? value.trim() : '';
});
const llmConnectionOptions = computed(() => {
  const items = [{ label: 'None', value: ROLE_INHERIT_VALUE }];
  for (const option of form.roleOptions('chat', llmConnectionId.value)) {
    items.push({ label: option.label, value: option.value });
  }
  if (llmConnectionId.value && !items.some((item) => item.value === llmConnectionId.value)) {
    items.push({
      label: `Unavailable connection "${llmConnectionId.value}"`,
      value: llmConnectionId.value,
    });
  }
  return items;
});

function onLlmConnection(value: unknown): void {
  if (typeof value !== 'string') return;
  if (value === ROLE_INHERIT_VALUE) form.resetField(COMPRESSION_LLM_CONNECTION_PATH);
  else form.setField(COMPRESSION_LLM_CONNECTION_PATH, value);
}
</script>

<template>
  <ConfigFormShell
    tab="compression"
    :loading="form.loading"
    :load-error="form.loadError"
    :refreshing="form.refreshing"
    :stale="form.stale"
    :refresh-error="form.refreshError"
    @refresh="form.refresh()"
    @retry="form.retryLoad()"
  >
    <SettingsTabPanel data-profile-body>
      <FormSection
        form
        v-for="(group, index) in groups"
        :key="group.section"
        :title="group.section"
        :fields="group.defs.length"
        :heading-id="`compression-section-${index}`"
        :aria-labelledby="`compression-section-${index}`"
      >
        <p
          v-if="group.section === 'Engines'"
          data-compression-engines-note
          class="m-0 text-xs text-muted"
        >
          Automatic compression shortens older chat turns only; lore and instructions are left
          as written.
          The browser engine compresses in this tab and is off by default because it
          downloads a 179 to 561 MB model on first use. When it is on, the server engine is
          the fallback if the administrator offers it and you opt in below.
        </p>
        <p
          v-if="group.section === 'LLM method'"
          data-compression-llm-note
          class="m-0 text-xs text-muted"
        >
          An alternative compression method that uses a chat model. It takes older turns in the
          order set under Engines; what it does not take goes to the next method. Every turn it
          handles is a paid call, so a cheap or local model fits best.
        </p>
        <CompressAgain v-if="group.section === 'Engines'" :disabled="form.dirty || form.saving" />
        <UAlert
          v-if="group.section === 'LLM method' && llmEntry?.enabled && !llmConnectionId"
          data-compression-llm-no-connection
          color="warning"
          variant="subtle"
          title="Pick a connection. Until then this method does nothing."
          role="status"
        />
        <p
          v-if="group.section === 'Server compression'"
          data-compression-admin-note
          class="m-0 text-xs text-muted"
        >
          Server compression is set up by administrators in Server &gt; Compression
          server. You choose whether this profile uses it.
        </p>
        <p
          v-if="group.section === 'Server compression' && serverUnavailable"
          data-compression-server-unavailable
          class="m-0 text-xs text-warning"
          role="status"
        >
          Unavailable: an administrator has turned server compression off. Your choices below
          are kept and apply again when it is turned on.
        </p>
        <p
          v-if="group.section === 'Server compression' && serverNotReady"
          data-compression-server-not-ready
          class="m-0 text-xs text-warning"
          role="status"
        >
          <template v-if="settings.serverCompressionBlock === 'not_installed'">
            The companion, an optional program that compresses on the server, is not installed.
            Older turns are sent word for word, so fewer of them fit.
            <ULink v-if="session.isAdmin" to="/server/companion" class="underline">Install it</ULink>
            <template v-else>Ask an administrator to install it</template>,
            or turn another method on above.
          </template>
          <template v-else-if="settings.serverCompressionBlock === 'off'">
            The companion, an optional program that compresses on the server, is switched off.
            Older turns are sent word for word, so fewer of them fit.
            <ULink v-if="session.isAdmin" to="/server/companion" class="underline">Switch it on</ULink>
            <template v-else>Ask an administrator to switch it on</template>,
            or turn another method on above.
          </template>
          <template v-else>
            Not working right now. Older turns are sent uncompressed and are compressed once it
            works. Administrators can see why in Server &gt; Compression server.
          </template>
        </p>
        <GroupedFields v-slot="{ field: def }" :fields="group.defs" :wide="(def) => !isSimpleConfigControl(def.control)">
          <ConfigField
            :form="form"
            :path="def.path"
            :label="def.label"
            :group-label="def.groupLabel"
            :help="def.help"
            :inline="isSimpleConfigControl(def.control)"
            @reset="form.resetField(def.path)"
          >
            <USelectMenu
              v-if="def.control === 'connection'"
              :data-profile-input="def.path"
              :model-value="llmConnectionId || ROLE_INHERIT_VALUE"
              value-key="value"
              :items="llmConnectionOptions"
              :aria-label="def.label"
              :disabled="form.saving"
              class="touch-target w-full"
              @update:model-value="onLlmConnection"
            />
            <TriedModels v-if="def.control === 'connection'" job="summary" class="mt-1.5" />
            <ConfigFieldControl
              v-else
              :form="form"
              :def="def"
              :min="def.min"
              :max="def.max"
              :disabled="serverUnavailable && group.section === 'Server compression'"
              :unavailable-engines="serverUnavailable ? ['server'] : []"
            />
          </ConfigField>
        </GroupedFields>
      </FormSection>
    </SettingsTabPanel>

    <template #footer>
      <FormFooter
        :dirty="form.dirty"
        :saving="form.saving"
        :save-disabled="form.saveDisabled"
        save-label="Save compression settings"
        :error="form.footerError"
        :conflict="form.conflict"
        @save="form.save()"
        @cancel="form.cancel()"
        @reload="form.reload()"
        @overwrite="form.overwrite()"
      />
    </template>
  </ConfigFormShell>
</template>
