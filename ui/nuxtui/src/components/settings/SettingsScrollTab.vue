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
import ScrollBudgetFields from './ScrollBudgetFields.vue';
import FormSection from '@/components/container/FormSection.vue';
import SettingsTabPanel from './SettingsTabPanel.vue';
import { SCROLL_SETTING_SECTIONS, profileSectionGroups } from '@/composables/profile-form-helpers';
import { useProfileConfigForm } from '@/composables/use-profile-config-form';

const BUDGET_MODE_PATH = 'scroll.connection.budget.mode';

const form = useProfileConfigForm('scroll');
const groups = profileSectionGroups('scroll', SCROLL_SETTING_SECTIONS);

// Shares only apply in the advanced split; read the prospective mode so
// switching to Advanced enables them in the same draft.
const budgetMode = computed(() => {
  const value = form.effectiveValue(BUDGET_MODE_PATH);
  return typeof value === 'string' && value.length > 0 ? value : 'simple';
});
const sharesDisabled = computed(() => budgetMode.value === 'simple');

// Set once, if ever; the lore budget and the context split are what people change.
const CLOSED = new Set(['Turn grouping', 'Budget shares', 'Prompt cache']);
const SUMMARY: Record<string, string> = {
  'Turn grouping': 'What counts as one turn',
  'Budget shares': 'For the Advanced context split',
  'Prompt cache': 'How the provider cache is used and kept',
};
</script>

<template>
  <ConfigFormShell
    tab="scroll"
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
        v-for="(group, index) in groups"
        :key="group.section"
        :title="group.section"
        :fields="group.defs.length"
        :closed="CLOSED.has(group.section)"
        :summary="SUMMARY[group.section]"
        :heading-id="`scroll-section-${index}`"
        :aria-labelledby="`scroll-section-${index}`"
        form
      >
        <p
          v-if="group.section === 'Budget shares' && sharesDisabled"
          data-scroll-shares-hint
          class="m-0 text-xs text-muted"
        >
          Shares apply only when Context split is Advanced. Their total stays at or under 100.
        </p>
        <ScrollBudgetFields
          v-if="group.section === 'Connection budget' || group.section === 'Budget shares'"
          :form="form"
          :defs="group.defs"
          @reset="form.resetField"
        />
        <template v-else>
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
            />
          </ConfigField>
        </template>
      </FormSection>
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
