<script setup lang="ts">
import { computed } from 'vue';
import { Listbox } from 'openvue';
import type { SlashMenuItem } from './commands';

const props = defineProps<{
  items: SlashMenuItem[];
  activeIndex: number;
  listId: string;
}>();

const emit = defineEmits<{
  (e: 'select', item: SlashMenuItem): void;
  (e: 'hover', index: number): void;
}>();

const activeId = computed(() => props.items[props.activeIndex]?.id ?? null);

function select(item: SlashMenuItem): void {
  emit('select', item);
}

function hover(index: number): void {
  emit('hover', index);
}

function onValueChange(value: unknown): void {
  if (typeof value !== 'string') return;
  const item = props.items.find((candidate) => candidate.id === value);
  if (item) select(item);
}
</script>

<template>
  <div
    v-if="props.items.length > 0"
    :id="props.listId"
    class="slash-menu"
    role="presentation"
    @mousedown.prevent
  >
    <Listbox
      :model-value="activeId"
      :options="props.items"
      option-label="label"
      option-value="id"
      data-key="id"
      :meta-key-selection="true"
      aria-label="Commands and quick replies"
      scroll-height="16rem"
      @update:model-value="onValueChange"
    >
      <template #option="{ option, index }">
        <span
          class="slash-menu__item"
          :class="{ 'slash-menu__item--active': index === props.activeIndex }"
          style="width: 100%"
          @mouseenter="hover(index)"
          @click.stop="select(option)"
        >
          <span class="slash-menu__label">{{ option.label }}</span>
          <span class="slash-menu__kind u-muted">{{ option.kind === 'command' ? 'command' : 'quick reply' }}</span>
          <span class="slash-menu__detail u-muted u-truncate">{{ option.detail }}</span>
        </span>
      </template>
    </Listbox>
  </div>
</template>

<style scoped>
.slash-menu {
  position: absolute;
  bottom: 100%;
  left: 0;
  right: 0;
  margin-bottom: 0.25rem;
  z-index: 1200;
  border-radius: 6px;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.18);
  overflow: hidden;
}
.slash-menu__item {
  display: grid;
  grid-template-columns: auto auto 1fr;
  align-items: baseline;
  gap: 0.5rem;
  padding: 0.35rem 0.5rem;
  border-radius: 4px;
  cursor: pointer;
  font-size: 0.875rem;
}
.slash-menu__item--active {
  background: var(--p-highlight-background, rgba(59, 130, 246, 0.16));
}
.slash-menu__label {
  font-weight: 600;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.slash-menu__kind {
  font-size: 0.7rem;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.slash-menu__detail {
  font-size: 0.8rem;
}
</style>
