<script setup lang="ts">
// Settings > Compression: profile compression opt-in and scan thresholds over
// the shared profile form controller. Server compression policy (endpoint,
// model, limits, scope) is owned by Admin > Compression server; this tab
// only edits profile leaves.
import { computed } from 'vue';
import ConfigField from '@/components/config-form/ConfigField.vue';
import ConfigFieldControl from '@/components/config-form/ConfigFieldControl.vue';
import ConfigFormShell from '@/components/config-form/ConfigFormShell.vue';
import { isSimpleConfigControl } from '@/components/config-form/config-form-helpers';
import FormFooter from '@/components/container/FormFooter.vue';
import SettingsSectionCard from './SettingsSectionCard.vue';
import SettingsTabPanel from './SettingsTabPanel.vue';
import { COMPRESSION_SETTING_SECTIONS, profileSectionGroups } from '@/composables/profile-form-helpers';
import { useProfileConfigForm } from '@/composables/use-profile-config-form';
import { useSettingsStore } from '@/stores';

const form = useProfileConfigForm('compression');
const settings = useSettingsStore();
const serverUnavailable = computed(() => settings.serverCompressionAvailable === false);
const serverNotReady = computed(
  () => !serverUnavailable.value && settings.serverCompressionReady === false,
);
const groups = profileSectionGroups('compression', COMPRESSION_SETTING_SECTIONS);
</script>

<template>
  <ConfigFormShell
    tab="compression"
    :loading="form.loading"
    :load-error="form.loadError"
    :refreshing="form.refreshing"
    :stale="form.stale"
    :refresh-error="form.refreshError"
    :saved-message="form.savedMessage"
    @refresh="form.refresh()"
    @retry="form.retryLoad()"
  >
    <SettingsTabPanel data-profile-body>
      <SettingsSectionCard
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
          The browser engine compresses in this tab and is off by default because it
          downloads a 179 to 561 MB model on first use. When it is on, the server engine is
          the fallback if the administrator offers it and you opt in below.
        </p>
        <p
          v-if="group.section === 'Server compression'"
          data-compression-admin-note
          class="m-0 text-xs text-muted"
        >
          Server compression is set up by administrators in Settings &gt; Admin &gt;
          Compression server. You choose whether this profile uses it.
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
          Not working right now. Older turns are sent uncompressed and are compressed once it
          works. Administrators can see why in Settings &gt; Admin &gt; Compression server.
        </p>
        <ConfigField
          v-for="def in group.defs"
          :key="def.path"
          :form="form"
          :path="def.path"
          :label="def.label"
          :help="def.help"
          :inline="isSimpleConfigControl(def.control)"
          @reset="form.resetField(def.path)"
        >
          <ConfigFieldControl
            :form="form"
            :def="def"
            :min="def.min"
            :max="def.max"
            :disabled="serverUnavailable && group.section === 'Server compression'"
            :unavailable-engines="serverUnavailable ? ['server'] : []"
          />
        </ConfigField>
      </SettingsSectionCard>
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
