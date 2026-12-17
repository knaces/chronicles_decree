<script setup lang="ts">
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

function select(item: SlashMenuItem): void {
  emit('select', item);
}

function hover(index: number): void {
  emit('hover', index);
}
</script>

<template>
  <div v-if="props.items.length > 0" class="slash-menu" role="presentation">
    <ul
      :id="props.listId"
      class="slash-menu__list"
      role="listbox"
      aria-label="Commands and quick replies"
    >
      <li
        v-for="(item, index) in props.items"
        :id="`${props.listId}-${index}`"
        :key="item.id"
        class="slash-menu__item"
        :class="{ 'slash-menu__item--active': index === props.activeIndex }"
        role="option"
        :aria-selected="index === props.activeIndex"
        @mousedown.prevent="select(item)"
        @mouseenter="hover(index)"
      >
        <span class="slash-menu__label">{{ item.label }}</span>
        <span class="slash-menu__kind u-muted">{{ item.kind === 'command' ? 'command' : 'quick reply' }}</span>
        <span class="slash-menu__detail u-muted u-truncate">{{ item.detail }}</span>
      </li>
    </ul>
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
  background: var(--p-content-background, #fff);
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.3));
  border-radius: 6px;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.18);
  overflow: hidden;
}
.slash-menu__list {
  list-style: none;
  margin: 0;
  padding: 0.25rem;
  max-height: 16rem;
  overflow-y: auto;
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
