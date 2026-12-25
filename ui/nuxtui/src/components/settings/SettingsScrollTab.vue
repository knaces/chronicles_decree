<script setup lang="ts">
// Settings > Scroll: profile scroll defaults (turn grouping, lore budget,
// connection budget, budget shares, prompt cache) over the shared profile form
// controller: one scrollable body + sticky Save, stored/inherited badges,
// per-field reset, validation, and conflict Reload/Overwrite.
import { computed } from 'vue';
import ConfigField from '@/components/config-form/ConfigField.vue';
import ConfigFieldControl from '@/components/config-form/ConfigFieldControl.vue';
import ConfigFormShell from '@/components/config-form/ConfigFormShell.vue';
import { isSimpleConfigControl } from '@/components/config-form/config-form-helpers';
import FormFooter from '@/components/container/FormFooter.vue';
import SettingsSectionCard from './SettingsSectionCard.vue';
import SettingsTabPanel from './SettingsTabPanel.vue';
import { SCROLL_SETTING_SECTIONS, profileSectionGroups } from '@/composables/profile-form-helpers';
import { useProfileConfigForm } from '@/composables/use-profile-config-form';
import { BUDGET_SHARE_PATHS } from '@/stores';

const BUDGET_MODE_PATH = 'scroll.connection.budget.mode';

const form = useProfileConfigForm('scroll');
const groups = profileSectionGroups('scroll', SCROLL_SETTING_SECTIONS);

// Shares only apply in advanced budget mode; read the prospective mode so
// switching Budget mode to Advanced enables them in the same draft.
const budgetMode = computed(() => {
  const value = form.effectiveValue(BUDGET_MODE_PATH);
  return typeof value === 'string' && value.length > 0 ? value : 'simple';
});
const sharesDisabled = computed(() => budgetMode.value === 'simple');

function isSharePath(path: string): boolean {
  return (BUDGET_SHARE_PATHS as readonly string[]).includes(path);
}
</script>

<template>
  <ConfigFormShell
    tab="scroll"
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
        v-for="(group, index) in groups"
        :key="group.section"
        :title="group.section"
        :fields="group.defs.length"
        :heading-id="`scroll-section-${index}`"
        :aria-labelledby="`scroll-section-${index}`"
        form
      >
        <p
          v-if="group.section === 'Budget shares' && sharesDisabled"
          data-scroll-shares-hint
          class="m-0 text-xs text-muted"
        >
          Budget shares apply only in advanced budget mode. Set Budget mode to Advanced to edit
          them; totals must stay at or under 100.
        </p>
        <ConfigField
          v-for="def in group.defs"
          :key="def.path"
          :form="form"
          :path="def.path"
          :label="def.label"
          :help="def.help"
          :inline="isSimpleConfigControl(def.control)"
          :disabled="isSharePath(def.path) && sharesDisabled"
          @reset="form.resetField(def.path)"
        >
          <ConfigFieldControl
            :form="form"
            :def="def"
            :min="def.min"
            :max="def.max"
            :disabled="isSharePath(def.path) && sharesDisabled"
          />
        </ConfigField>
      </SettingsSectionCard>
    </SettingsTabPanel>

    <template #footer>
      <FormFooter
        :dirty="form.dirty"
        :saving="form.saving"
        :save-disabled="form.saveDisabled"
        save-label="Save scroll settings"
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
