<script setup lang="ts">
import DialogContainer from '@/components/container/DialogContainer.vue';
import WindowChromeFrame from '@/components/container/WindowChromeFrame.vue';

defineProps<{
  title: string;
  windowHost: boolean;
  open: boolean;
  fullscreen?: boolean;
  wide?: boolean;
  /** Something typed is not saved: closing asks first. */
  unsaved?: boolean;
}>();

const emit = defineEmits<{ 'update:open': [value: boolean] }>();
</script>

<template>
  <WindowChromeFrame v-if="windowHost" :title="title">
    <template #body><slot /></template>
  </WindowChromeFrame>
  <DialogContainer
    v-else
    mode="modal"
    informational
    :fullscreen="fullscreen"
    :wide="wide"
    :unsaved="unsaved"
    :open="open"
    :title="title"
    @update:open="emit('update:open', $event)"
  >
    <template #body><slot /></template>
  </DialogContainer>
</template>
