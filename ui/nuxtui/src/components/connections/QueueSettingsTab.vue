<script setup lang="ts">
// Connections > Global Queue tab body: profile generation queue capacity and
// adaptive concurrency settings. One scrollable body + single footer Save;
// stored/effective/seed badges, per-field reset, focused validation, and
// conflict Reload/Overwrite via the shared profile form controller.
import ConfigField from '@/components/config-form/ConfigField.vue';
import ConfigFieldControl from '@/components/config-form/ConfigFieldControl.vue';
import ConfigFormShell from '@/components/config-form/ConfigFormShell.vue';
import { isSimpleConfigControl } from '@/components/config-form/config-form-helpers';
import FormFooter from '@/components/container/FormFooter.vue';
import FormSection from '@/components/container/FormSection.vue';
import GroupedFields from '@/components/container/GroupedFields.vue';
import SettingsTabPanel from '@/components/settings/SettingsTabPanel.vue';
import { QUEUE_SETTING_SECTIONS, profileSectionGroups } from '@/composables/profile-form-helpers';
import { useProfileConfigForm } from '@/composables/use-profile-config-form';

const form = useProfileConfigForm('global-queue');
const groups = profileSectionGroups('global-queue', QUEUE_SETTING_SECTIONS);
</script>

<template>
  <ConfigFormShell
    tab="global-queue"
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
        v-for="group in groups"
        :key="group.section"
        form
        :title="group.section"
        :fields="group.defs.length"
        :heading-id="`queue-section-${group.section}`"
        :aria-labelledby="`queue-section-${group.section}`"
      >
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
              <ConfigFieldControl :form="form" :def="def" :min="def.min" :max="def.max" />
            </ConfigField>
          </GroupedFields>
      </FormSection>
    </SettingsTabPanel>

    <template #footer>
      <FormFooter
        class="shrink-0"
        :dirty="form.dirty"
        :saving="form.saving"
        :save-disabled="form.saveDisabled"
        save-label="Save queue settings"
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
