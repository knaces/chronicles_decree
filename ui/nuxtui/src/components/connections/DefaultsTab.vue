<script setup lang="ts">
// Connections > Defaults: which connection does what for new chats, guided add,
// rewording, reading aloud and lore by meaning, with the read-only one for world
// reactions. What else a new chat starts with is Settings > New chats.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import TriedModels from '@/components/settings/TriedModels.vue';
import AdvancedConfigJson from '@/components/settings/AdvancedConfigJson.vue';
import NewChatsNote from '@/components/config-form/NewChatsNote.vue';
import ConfigFormShell from '@/components/config-form/ConfigFormShell.vue';
import FormFooter from '@/components/container/FormFooter.vue';
import FormSection from '@/components/container/FormSection.vue';
import SettingsTabPanel from '@/components/settings/SettingsTabPanel.vue';
import { ROLE_DEFAULT_DEFS, UNIVERSE_REACTION_KIND, UNIVERSE_REACTION_ROLE } from '@/stores';
import { useProfileConfigForm } from '@/composables/use-profile-config-form';
import RoleDefaultRow from './RoleDefaultRow.vue';
import VectorStatusLine from './VectorStatusLine.vue';

const form = useProfileConfigForm('defaults');

const roleDefs = ROLE_DEFAULT_DEFS;
const reactionRole = UNIVERSE_REACTION_ROLE;
const reaction = computed(() => form.resolveRole(UNIVERSE_REACTION_KIND));

function defaultText(path: string): string {
  const value = form.effectiveValue(path);
  return typeof value === 'string' ? value : '';
}
</script>

<template>
  <ConfigFormShell
    tab="defaults"
    :loading="form.loading"
    :load-error="form.loadError"
    :refreshing="form.refreshing"
    :stale="form.stale"
    :refresh-error="form.refreshError"
    @refresh="form.refresh()"
    @retry="form.retryLoad()"
  >
    <SettingsTabPanel data-profile-body>
      <!-- Role defaults -->
      <FormSection
        title="Default connections"
        heading-id="defaults-roles-heading"
        aria-labelledby="defaults-roles-heading"
        form
      >
        <NewChatsNote
          text="New chats start with these. A chat you already have keeps its own. Guided add and Rewording are not part of a chat: a change there counts at once."
        />
        <RoleDefaultRow
          v-for="def in roleDefs"
          :key="def.kind"
          :form="form"
          :def="def"
        >
          <TriedModels v-if="def.kind === 'reword' || def.kind === 'music'" :job="def.kind" />
        </RoleDefaultRow>
        <VectorStatusLine :connection-id="defaultText('vectors.connection_id')" />
        <div
          data-role-universe-reaction
          :data-role-source="reaction.source"
          class="flex min-w-0 max-w-sm flex-col gap-1"
        >
          <span class="text-sm font-medium text-highlighted">{{ reactionRole.label }}</span>
          <span data-role-effective class="text-sm text-toned">{{ reaction.effectiveLabel }}</span>
          <p class="m-0 text-xs text-muted">Always the same connection as Party consolidated calls.</p>
          <UAlert
            v-if="reaction.warning"
            data-role-warning
            color="warning"
            variant="subtle"
            :title="reaction.warning"
            role="status"
          />
        </div>
      </FormSection>

      <!-- Advanced raw JSON -->
      <FormSection
        title="Advanced" closed
        heading-id="defaults-advanced-heading"
        aria-labelledby="defaults-advanced-heading"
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
        save-label="Save defaults"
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
