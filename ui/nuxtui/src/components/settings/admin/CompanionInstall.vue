<script setup lang="ts">
// How to install the companion while it is missing, else where it is and how to
// remove it. Shown wherever an administrator sees the companion.
import { computed } from 'vue';
import CompanionCommand from '@/components/server-setup/CompanionCommand.vue';
import { useAdminStore } from '@/stores';

const admin = useAdminStore();
const status = computed(() => admin.status?.companion ?? null);
</script>

<template>
  <CompanionCommand v-if="status?.setup_command" :command="status.setup_command" />
  <div v-else-if="status?.packages_dir" data-companion-installed class="flex min-w-0 flex-col gap-2 text-xs text-muted">
    <p class="m-0 break-all" data-companion-place>
      Installed in {{ status.packages_dir }}, models in {{ status.models_dir }}.
      {{ status.shared ? 'Every copy of the app on this user account uses it.' : 'Only this app folder uses it.' }}
    </p>
    <p class="m-0">To remove it, close the app and run:</p>
    <code data-companion-remove-command class="block select-all break-all">{{ status.remove_command }}</code>
  </div>
</template>
