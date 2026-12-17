<script setup lang="ts">
import { Button, Message } from 'openvue';

// Shared editor conflict banner: "Changed elsewhere" with Reload (take server
// version) and Overwrite (reapply local edits) actions.

withDefaults(
  defineProps<{
    visible: boolean;
    busy?: boolean;
    reloadLabel?: string;
    overwriteLabel?: string;
    detail?: string;
  }>(),
  {
    busy: false,
    reloadLabel: 'Reload',
    overwriteLabel: 'Overwrite',
    detail: '',
  },
);

const emit = defineEmits<{
  (event: 'reload'): void;
  (event: 'overwrite'): void;
}>();
</script>

<template>
  <Message v-if="visible" severity="warn" :closable="false" role="alert" aria-live="assertive">
    <div class="u-col u-gap-2">
      <strong>Changed elsewhere</strong>
      <span>
        {{ detail || 'This item was modified on the server while you were editing. Reload to take the server version, or overwrite it with your edits.' }}
      </span>
      <div class="u-flex u-gap-2" style="flex-wrap: wrap">
        <Button
          :label="reloadLabel"
          size="small"
          severity="secondary"
          outlined
          :disabled="busy"
          @click="emit('reload')"
        />
        <Button
          :label="overwriteLabel"
          size="small"
          severity="warn"
          :disabled="busy"
          @click="emit('overwrite')"
        />
      </div>
    </div>
  </Message>
</template>
