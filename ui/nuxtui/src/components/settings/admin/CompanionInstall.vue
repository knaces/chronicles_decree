<script setup lang="ts">
// How to install the companion while it is missing, else where it is and how to
// remove it. Shown wherever an administrator sees the companion.
import { computed } from 'vue';
import { useAdminStore } from '@/stores';

const admin = useAdminStore();
const status = computed(() => admin.status?.companion ?? null);
</script>

<template>
  <div v-if="status?.setup_command" data-companion-install class="flex min-w-0 flex-col gap-2 text-sm">
    <p class="m-0">
      The companion is an optional helper program. On the server computer, run install_companion in
      the app's folder, or this command:
    </p>
    <code data-companion-setup-command class="block select-all break-all">{{ status.setup_command }}</code>
    <p class="m-0">
      It needs Node.js 20 or newer and about 600 MB of disk space. The server notices it within a
      minute. Unless the command says -companion-in-app, it is installed for your user account, and a
      new app folder does not need it again.
    </p>
  </div>
  <div v-else-if="status?.packages_dir" data-companion-installed class="flex min-w-0 flex-col gap-2 text-xs text-muted">
    <p class="m-0 break-all" data-companion-place>
      Installed in {{ status.packages_dir }}, models in {{ status.models_dir }}.
      {{ status.shared ? 'Every copy of the app on this user account uses it.' : 'Only this app folder uses it.' }}
    </p>
    <p class="m-0">To remove it, close the app and run:</p>
    <code data-companion-remove-command class="block select-all break-all">{{ status.remove_command }}</code>
  </div>
</template>
