<script setup lang="ts">
// Container body: the only allowed scroll region for a container in single
// mode (`data-container-body="single"`), or a non-scrolling split wrapper
// (`data-container-body="split"`) whose pane contents own their own internal
// scroll (ListPane / SplitPaneLayout panes). Never nest a scroll owner here.
withDefaults(defineProps<{ split?: boolean }>(), { split: false });
</script>

<template>
  <div
    v-if="split"
    data-container-body="split"
    class="flex min-h-0 min-w-0 flex-1 overflow-hidden"
  >
    <slot name="split"><slot /></slot>
  </div>
  <div v-else data-container-body="single" class="min-h-0 min-w-0 flex-1 overflow-y-auto">
    <slot />
  </div>
</template>
