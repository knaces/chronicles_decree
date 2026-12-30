<script setup lang="ts">
// Settings > Scroll: profile scroll defaults (turn grouping, lore budget,
// context split, prompt cache) over the shared profile form
// controller: one scrollable body + sticky Save, stored/inherited badges,
// per-field reset, validation, and conflict Reload/Overwrite.
import { computed } from 'vue';
import ConfigField from '@/components/config-form/ConfigField.vue';
import ConfigFieldControl from '@/components/config-form/ConfigFieldControl.vue';
import NewChatsNote from '@/components/config-form/NewChatsNote.vue';
import ConfigFormShell from '@/components/config-form/ConfigFormShell.vue';
import { isSimpleConfigControl } from '@/components/config-form/config-form-helpers';
import FormFooter from '@/components/container/FormFooter.vue';
import ScrollBudgetFields from './ScrollBudgetFields.vue';
import FormSection from '@/components/container/FormSection.vue';
import GroupedFields from '@/components/container/GroupedFields.vue';
import SettingsTabPanel from './SettingsTabPanel.vue';
import { SCROLL_SETTING_SECTIONS, profileSectionGroups } from '@/composables/profile-form-helpers';
import { useProfileConfigForm } from '@/composables/use-profile-config-form';
import { CHAT_CONNECTION_ROLE, DEFAULT_CONTEXT_SIZE, useSettingsStore } from '@/stores';

const form = useProfileConfigForm('scroll');
const groups = profileSectionGroups('scroll', SCROLL_SETTING_SECTIONS);

// The split depends on the context size, which each connection has its own of:
// show it for the one most chats use.
const settings = useSettingsStore();
const sample = computed(() =>
  settings.connectionById(settings.defaultConnectionForRole(CHAT_CONNECTION_ROLE) ?? ''),
);

// Only the fields of one tab show at a time, so the card asks for less room than
// it has fields for.
const WIDTH: Record<string, number> = { 'Context split': 2 };

// Set once, if ever.
const CLOSED = new Set(['Prompt cache']);
const SUMMARY: Record<string, string> = {
  'Turn grouping': 'What counts as one turn',
  'Prompt cache': 'How the provider cache is used and kept',
};
// A chat copies the values when it is made; one older than a setting has no copy.
const FOLLOWS =
  'New chats start with this and keep their own. A chat from before this setting follows what is set here.';
const CHAT_NOTES: Record<string, string | undefined> = {
  'Lore budget':
    'New chats start with the limits for all lore and keep their own. A chat from before that follows what is set here. The rest counts for every chat.',
  Recall: FOLLOWS,
  'Example messages': FOLLOWS,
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
        :fields="WIDTH[group.section] ?? group.defs.length"
        :closed="CLOSED.has(group.section)"
        :summary="SUMMARY[group.section]"
        :heading-id="`scroll-section-${index}`"
        :aria-labelledby="`scroll-section-${index}`"
        form
      >
        <ScrollBudgetFields
          v-if="group.section === 'Context split'"
          :form="form"
          :defs="group.defs"
          :window-tokens="sample?.context_size ?? 0"
          titled
          @reset="form.resetField"
        >
          <p data-budget-basis class="m-0 text-xs text-muted">
            <template v-if="sample">
              Shown for the context size of {{ sample.name }}, your default chat connection.
            </template>
            <template v-else>
              Shown for {{ DEFAULT_CONTEXT_SIZE.toLocaleString('en-US') }} tokens.
            </template>
            New connections start with this split and work the values out from their own context
            size. A connection you already have keeps its own.
          </p>
        </ScrollBudgetFields>
        <template v-else>
          <NewChatsNote v-if="CHAT_NOTES[group.section]" :text="CHAT_NOTES[group.section]" />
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
            </ConfigField>
          </GroupedFields>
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
