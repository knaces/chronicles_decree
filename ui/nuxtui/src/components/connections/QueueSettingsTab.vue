<script setup lang="ts">
// Connections > Global Queue tab body: profile generation queue capacity and
// adaptive concurrency settings. One scrollable body + single footer Save;
// stored/effective/seed badges, per-field reset, focused validation, and
// conflict Reload/Overwrite via the shared profile form controller.
import ConfigField from '@/components/config-form/ConfigField.vue';
import ConfigFieldControl from '@/components/config-form/ConfigFieldControl.vue';
import ConfigFormShell from '@/components/config-form/ConfigFormShell.vue';
import FormFooter from '@/components/container/FormFooter.vue';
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
    :saved-message="form.savedMessage"
    @refresh="form.refresh()"
    @retry="form.retryLoad()"
  >
    <div
      data-profile-body
      class="flex min-h-0 min-w-0 flex-1 flex-col gap-6 overflow-y-auto p-3 sm:p-4"
    >
      <section
        v-for="group in groups"
        :key="group.section"
        :aria-labelledby="`queue-section-${group.section}`"
        class="flex min-w-0 flex-col gap-3"
      >
        <h2
          :id="`queue-section-${group.section}`"
          class="m-0 text-base font-semibold text-highlighted"
        >
          {{ group.section }}
        </h2>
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
      save-label="Save queue settings"
      :error="form.footerError"
      :conflict="form.conflict"
      @save="form.save()"
      @cancel="form.cancel()"
      @reload="form.reload()"
      @overwrite="form.overwrite()"
    />
  </ConfigFormShell>
</template>
