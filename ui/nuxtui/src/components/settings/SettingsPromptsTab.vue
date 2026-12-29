<script setup lang="ts">
// Settings > Prompts: the texts the app itself adds to prompts, by who gets them,
// and what guided add asks for. The texts for pictures are Connections > Images.
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import ULink from '@nuxt/ui/components/Link.vue';
import { formatUiErrorText } from '@/shared/errors';
import ConfigField from '@/components/config-form/ConfigField.vue';
import ConfigFieldControl from '@/components/config-form/ConfigFieldControl.vue';
import NewChatsNote from '@/components/config-form/NewChatsNote.vue';
import ConfigFormShell from '@/components/config-form/ConfigFormShell.vue';
import { isSimpleConfigControl } from '@/components/config-form/config-form-helpers';
import AdvancedConfigJson from './AdvancedConfigJson.vue';
import FormFooter from '@/components/container/FormFooter.vue';
import FormSection from '@/components/container/FormSection.vue';
import GroupedFields from '@/components/container/GroupedFields.vue';
import { PROMPTS_SECTIONS, profileSectionGroups } from '@/composables/profile-form-helpers';
import { useProfileConfigForm } from '@/composables/use-profile-config-form';
import { GUIDED_OVERRIDE_KINDS, GUIDED_OVERRIDE_LABELS, profileFieldDefs, useGuidedStore } from '@/stores';
import type { ProfileFieldDef } from '@/stores';
import { COT_RULE_ID } from './regex-core';
import SettingsTabPanel from './SettingsTabPanel.vue';

const form = useProfileConfigForm('prompts');
const guided = useGuidedStore();

const guidedDefs = GUIDED_OVERRIDE_KINDS.flatMap((kind) =>
  profileFieldDefs('prompts')
    .filter((def) => def.path.startsWith(`guided.${kind}.`))
    .map((def) => ({ ...def, subgroup: GUIDED_OVERRIDE_LABELS[kind] })),
);

/** The instructions whose answer the regex rule keeps. */
const COT_PATHS = ['prompting.scene.cot_instruction', 'prompting.universe.party_cot', 'prompting.party.cot'];
const groups = profileSectionGroups('prompts', PROMPTS_SECTIONS);

/** Every text by name would be a line nobody reads. */
function summaryOf(defs: readonly ProfileFieldDef[]): string {
  const changed = defs.filter((def) => form.canResetField(def.path)).length;
  return changed === 0 ? 'All original' : `${changed} of ${defs.length} changed`;
}
</script>

<template>
  <ConfigFormShell
    tab="prompts"
    :loading="form.loading"
    :load-error="form.loadError"
    :refreshing="form.refreshing"
    :stale="form.stale"
    :refresh-error="form.refreshError"
    @refresh="form.refresh()"
    @retry="form.retryLoad()"
  >
    <SettingsTabPanel data-profile-body>
      <NewChatsNote text="Text the app itself adds to prompts. A change counts for every chat at once." />
      <FormSection
        v-for="(group, at) in groups"
        :key="group.section"
        :title="group.section"
        :closed="at > 0"
        :summary="summaryOf(group.defs)"
        :heading-id="`prompts-section-${at}`"
        :aria-labelledby="`prompts-section-${at}`"
        form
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
            <ConfigFieldControl
              :form="form"
              :def="def"
              :min="def.min"
              :max="def.max"
            />
            <p v-if="COT_PATHS.includes(def.path)" class="m-0 mt-1 text-xs text-muted">
              Taken out of the reply by the rule
              <ULink
                data-cot-rule-link
                :to="`/settings/regex?rule=${COT_RULE_ID}`"
                :active="true"
                class="underline"
              >{{ COT_RULE_ID }}</ULink>.
            </p>
          </ConfigField>
        </GroupedFields>
      </FormSection>

      <!-- Guided overrides -->
      <FormSection
        title="Guided add" closed
        :summary="summaryOf(guidedDefs)"
        heading-id="prompts-guided-heading"
        aria-labelledby="prompts-guided-heading"
        form
      >
        <UAlert
          v-if="guided.catalogError && !guided.catalogLoaded"
          data-guided-shipped-error
          class="col-span-full"
          color="error"
          variant="subtle"
          title="The original texts could not be read"
          :description="formatUiErrorText(guided.catalogError)"
          role="alert"
        >
          <template #actions>
            <UButton
              type="button"
              label="Retry"
              size="xs"
              color="neutral"
              variant="outline"
              class="touch-target"
              :loading="guided.catalogLoading"
              @click="guided.retryCatalog()"
            />
          </template>
        </UAlert>
        <GroupedFields v-slot="{ field: def }" :fields="guidedDefs" :wide="() => true">
          <ConfigField
            :form="form"
            :path="def.path"
            :label="def.label"
            :group-label="def.groupLabel"
            :help="def.help"
            :effective-summary="form.canResetField(def.path) ? 'Changed' : 'Original'"
            @reset="form.resetField(def.path)"
          >
            <ConfigFieldControl
              :form="form"
              :def="def"
              :disabled="!guided.catalogLoaded"
              :placeholder="guided.catalogLoading ? 'Loading the text...' : 'Empty: the original text is used'"
            />
          </ConfigField>
        </GroupedFields>
      </FormSection>

      <!-- Advanced raw JSON -->
      <FormSection
        title="Advanced" closed
        heading-id="prompts-advanced-heading"
        aria-labelledby="prompts-advanced-heading"
        form
      >
        <AdvancedConfigJson :form="form" />
      </FormSection>
    </SettingsTabPanel>

    <template #footer>
      <FormFooter
        :dirty="form.dirty"
        :saving="form.saving"
        :save-disabled="form.saveDisabled"
        save-label="Save prompts"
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
