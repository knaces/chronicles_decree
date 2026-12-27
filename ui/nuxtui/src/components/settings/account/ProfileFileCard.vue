<script setup lang="ts">
// Export and import of the own profile as one file, part by part.
import { ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import FormSection from '@/components/container/FormSection.vue';
import ProfileExportDialog from './ProfileExportDialog.vue';
import ProfileImportDialog from './ProfileImportDialog.vue';

const exporting = ref(false);
const importing = ref(false);
</script>

<template>
  <FormSection title="Export and import" data-account-profile-file data-account-tab>
    <div class="flex min-w-0 flex-col gap-3">
      <p class="m-0 text-sm text-muted">
        Save your profile as one file, or bring one in. You choose the parts each time: settings,
        connections, library, chats and pictures.
      </p>
      <div class="flex flex-wrap items-center gap-2">
        <UButton class="touch-target" data-profile-export-open type="button" size="sm" label="Export..." @click="exporting = true" />
        <UButton
          class="touch-target"
          data-profile-import-open
          type="button"
          size="sm"
          color="neutral"
          variant="outline"
          label="Import..."
          @click="importing = true"
        />
      </div>
    </div>
    <ProfileExportDialog v-model:open="exporting" />
    <ProfileImportDialog v-model:open="importing" />
  </FormSection>
</template>
