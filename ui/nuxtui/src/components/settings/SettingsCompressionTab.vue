<script setup lang="ts">
// Settings > Compression: profile compression opt-in and scan thresholds over
// the shared profile form controller. Server compression policy (endpoint,
// provider, limits, scope) is owned by Admin > Compression server; this tab
// only edits profile leaves.
import ConfigField from '@/components/config-form/ConfigField.vue';
import ConfigFieldControl from '@/components/config-form/ConfigFieldControl.vue';
import ConfigFormShell from '@/components/config-form/ConfigFormShell.vue';
import FormFooter from '@/components/container/FormFooter.vue';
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
    <div
      data-profile-body
      class="flex min-h-0 min-w-0 flex-1 flex-col gap-6 overflow-y-auto p-3 sm:p-4"
    >
      <section
        v-for="(group, index) in groups"
        :key="group.section"
        :aria-labelledby="`compression-section-${index}`"
        class="flex min-w-0 flex-col gap-3"
      >
        <h2
          :id="`compression-section-${index}`"
          class="m-0 text-base font-semibold text-highlighted"
        >
          {{ group.section }}
        </h2>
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
          @reset="form.resetField(def.path)"
        >
          <ConfigFieldControl :form="form" :def="def" :min="def.min" :max="def.max" />
        </ConfigField>
      </section>
    </div>

    <FormFooter
      class="sticky bottom-0 z-10 shrink-0"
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
  </ConfigFormShell>
</template>
