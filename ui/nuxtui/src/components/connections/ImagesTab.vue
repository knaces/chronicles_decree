<script setup lang="ts">
// Connections > Images tab body: profile image defaults (excluding role refs
// owned by Defaults) and image prompt keys (focus, focus instructions, style,
// textgen pre/post). One scrollable body + single footer Save; badges, reset,
// focused validation, and conflict Reload/Overwrite via the shared controller.
import { computed } from 'vue';
import ConfigField from '@/components/config-form/ConfigField.vue';
import ConfigFieldControl from '@/components/config-form/ConfigFieldControl.vue';
import NewChatsNote from '@/components/config-form/NewChatsNote.vue';
import ConfigFormShell from '@/components/config-form/ConfigFormShell.vue';
import { isSimpleConfigControl } from '@/components/config-form/config-form-helpers';
import FormFooter from '@/components/container/FormFooter.vue';
import FormSection from '@/components/container/FormSection.vue';
import GroupedFields from '@/components/container/GroupedFields.vue';
import SettingsTabPanel from '@/components/settings/SettingsTabPanel.vue';
import { IMAGE_SETTING_SECTIONS, profileSectionGroups } from '@/composables/profile-form-helpers';
import { useProfileConfigForm } from '@/composables/use-profile-config-form';
import { AUTO_PICTURE_GROUP, autoPictureSummary } from '@/stores/auto-pictures';
import { getByPath } from '@/stores/helpers';

const form = useProfileConfigForm('images');
const autoSummary = computed(() => {
  const values = form.prospectiveValues();
  return autoPictureSummary((key) => getByPath(values, key));
});
const groups = profileSectionGroups('images', IMAGE_SETTING_SECTIONS);
</script>

<template>
  <ConfigFormShell
    tab="images"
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
        :heading-id="`images-section-${group.section}`"
        :aria-labelledby="`images-section-${group.section}`"
      >
          <NewChatsNote
            v-if="group.section === 'Image defaults'"
            data-images-role-note
            text="New chats start with these. A chat you already have keeps its own. The connections for pictures are on the Defaults tab."
          />
          <GroupedFields
            v-slot="{ field: def }"
            :fields="group.defs"
            :wide="(def) => !isSimpleConfigControl(def.control)"
            :hint="(title) => (title === AUTO_PICTURE_GROUP ? autoSummary : '')"
          >
            <ConfigField
              :form="form"
              :path="def.path"
              :label="def.label"
              :group-label="def.groupLabel"
              :help="def.help"
              :inline="isSimpleConfigControl(def.control)"
              @reset="form.resetField(def.path)"
            >
              <ConfigFieldControl
                :form="form"
                :def="def"
                :min="def.path === 'image.cfg' ? undefined : def.min"
                :max="def.max"
              />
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
        save-label="Save image defaults"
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
