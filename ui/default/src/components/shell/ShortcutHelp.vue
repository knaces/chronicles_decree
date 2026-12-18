<script setup lang="ts">
// Keyboard shortcuts help generated from the single shortcut registry.
import { computed } from 'vue';
import { Button, Dialog, Divider } from 'openvue';
import {
  SHORTCUT_SCOPES,
  SHORTCUT_SCOPE_LABELS,
  detectPlatform,
  formatKeyCombo,
  shortcutsForScope,
} from '@/composables/shortcuts';

const props = defineProps<{ visible: boolean }>();
const emit = defineEmits<{
  (e: 'update:visible', value: boolean): void;
  (e: 'replay-tour'): void;
}>();

const platform = detectPlatform();

const sections = computed(() =>
  SHORTCUT_SCOPES.map((scope) => ({
    scope,
    label: SHORTCUT_SCOPE_LABELS[scope],
    entries: shortcutsForScope(scope).map((entry) => ({
      id: entry.id,
      label: entry.label,
      keys: formatKeyCombo(entry.keys, platform),
    })),
  })).filter((section) => section.entries.length > 0),
);

function onVisible(value: boolean): void {
  emit('update:visible', value);
}
</script>

<template>
  <Dialog
    :visible="props.visible"
    modal
    header="Keyboard shortcuts"
    :style="{ width: 'min(42rem, 94vw)' }"
    :breakpoints="{ '960px': '94vw' }"
    @update:visible="onVisible"
  >
    <div class="u-col u-gap-3 shortcut-help">
      <template v-for="(section, index) in sections" :key="section.scope">
        <Divider v-if="index > 0" />
        <section class="u-col u-gap-2">
          <h3 style="margin: 0; font-size: 0.9375rem">{{ section.label }}</h3>
          <dl class="shortcut-grid">
            <template v-for="entry in section.entries" :key="entry.id">
              <dt>{{ entry.label }}</dt>
              <dd><kbd class="shortcut-key">{{ entry.keys }}</kbd></dd>
            </template>
          </dl>
        </section>
      </template>
      <Divider />
      <div class="u-flex u-gap-2 shortcut-help__actions">
        <span class="u-grow" />
        <Button
          severity="secondary"
          outlined
          size="small"
          label="Replay tour"
          @click="emit('replay-tour')"
        />
      </div>
    </div>
  </Dialog>
</template>

<style scoped>
.shortcut-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 0.375rem 1rem;
  margin: 0;
}
.shortcut-grid dt {
  min-width: 0;
}
.shortcut-grid dd {
  margin: 0;
  text-align: right;
}
.shortcut-key {
  display: inline-block;
  padding: 0.125rem 0.375rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.35));
  border-radius: 4px;
  font-family: inherit;
  font-size: 0.8125rem;
  white-space: nowrap;
}
.shortcut-help__actions {
  justify-content: flex-end;
}
</style>
