<script setup lang="ts">
// Settings > Compression: profile compression opt-in and scan thresholds over
// the shared profile form controller. Server compression policy (endpoint,
// provider, limits, scope) is owned by Admin > Compression server; this tab
// only edits profile leaves.
import ConfigField from '@/components/config-form/ConfigField.vue';
import ConfigFieldControl from '@/components/config-form/ConfigFieldControl.vue';
import ConfigFormShell from '@/components/config-form/ConfigFormShell.vue';
import { isSimpleConfigControl } from '@/components/config-form/config-form-helpers';
import FormFooter from '@/components/container/FormFooter.vue';
import SettingsSectionCard from './SettingsSectionCard.vue';
import SettingsTabPanel from './SettingsTabPanel.vue';
import { COMPRESSION_SETTING_SECTIONS, profileSectionGroups } from '@/composables/profile-form-helpers';
import { useProfileConfigForm } from '@/composables/use-profile-config-form';

const form = useProfileConfigForm('compression');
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
        :heading-id="`compression-section-${index}`"
        :aria-labelledby="`compression-section-${index}`"
      >
        <p
          v-if="group.section === 'Engines'"
          data-compression-engines-note
          class="m-0 text-xs text-muted"
        >
          Engine priority order: earlier engines claim eligible turns first. The browser
          engine runs in this tab when its session is active; the server engine is the
          fallback.
        </p>
        <p
          v-if="group.section === 'Server compression'"
          data-compression-admin-note
          class="m-0 text-xs text-muted"
        >
          Server compression policy (endpoint, provider, limits, and scope) is managed by
          administrators in Settings &gt; Admin &gt; Compression server.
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
          <ConfigFieldControl :form="form" :def="def" :min="def.min" :max="def.max" />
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
