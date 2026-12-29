<script setup lang="ts">
// How to install the companion on the server computer.
const props = defineProps<{ command: string }>();
</script>

<template>
  <div data-companion-install class="flex min-w-0 flex-col gap-2 text-sm">
    <p class="m-0">
      It is not installed yet. On the server computer, run install_companion in the app's folder, or
      this command:
    </p>
    <code data-companion-setup-command class="block select-all break-all">{{ props.command }}</code>
    <p class="m-0">
      It needs Node.js 20 or newer and about 600 MB of disk space. The server notices it within a
      minute. Unless the command says -companion-in-app, it is installed for your user account, and a
      new app folder does not need it again.
    </p>
  </div>
</template>
