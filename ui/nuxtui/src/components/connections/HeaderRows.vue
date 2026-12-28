<script setup lang="ts">
// HTTP headers sent along with every request, one name and value per row. A row
// without a name is not part of the value yet; one that cannot be saved is
// reported as invalid.
import { computed, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import { useUnfinishedText } from '@/composables/use-unfinished-text';
import { icons } from '@/design/icons';
import { jsonEqual } from '@/stores/helpers';

interface Row {
  id: number;
  name: string;
  value: string;
}

const props = defineProps<{ modelValue: Record<string, string>; label: string }>();
const emit = defineEmits<{
  'update:modelValue': [value: Record<string, string>];
  'update:invalid': [errors: string[]];
}>();

// The characters HTTP allows in a header name.
const NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

let nextId = 0;
const row = (name = '', value = ''): Row => ({ id: (nextId += 1), name, value });
const fromRecord = (record: Record<string, string>): Row[] =>
  Object.entries(record).map(([name, value]) => row(name, String(value)));
const toRecord = (rows: readonly Row[]): Record<string, string> =>
  Object.fromEntries(rows.filter(({ name }) => name.trim()).map(({ name, value }) => [name.trim(), value]));

const rows = ref<Row[]>(fromRecord(props.modelValue));

const errors = computed(() => {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const { name, value } of rows.value) {
    const key = name.trim().toLowerCase();
    if (!key) {
      if (value) out.push('A header needs a name.');
    } else if (!NAME.test(key)) {
      out.push(`"${name.trim()}" cannot be a header name: no spaces or colons.`);
    } else if (seen.has(key)) {
      out.push(`"${name.trim()}" is there twice.`);
    }
    seen.add(key);
  }
  return [...new Set(out)];
});
watch(errors, (now, before) => {
  if (!jsonEqual(now, before)) emit('update:invalid', now);
});
useUnfinishedText(() =>
  errors.value.length > 0 ? `${props.label} are not valid yet. Stay to fix them, or discard them.` : '',
);

watch(
  () => props.modelValue,
  (next) => {
    if (!jsonEqual(toRecord(rows.value), next)) rows.value = fromRecord(next);
  },
);

function change(next: Row[]): void {
  rows.value = next;
  const record = toRecord(next);
  if (!jsonEqual(record, props.modelValue)) emit('update:modelValue', record);
}
function edit(id: number, patch: Partial<Row>): void {
  change(rows.value.map((each) => (each.id === id ? { ...each, ...patch } : each)));
}
</script>

<template>
  <div role="group" :aria-label="label" data-header-rows class="flex min-w-0 flex-col gap-2">
    <div v-for="(each, index) in rows" :key="each.id" data-header-row class="flex min-w-0 items-center gap-2">
      <UInput
        data-header-name
        :model-value="each.name"
        placeholder="Name"
        :aria-label="`Header ${index + 1} name`"
        spellcheck="false"
        class="min-w-0 flex-2"
        @update:model-value="(next) => edit(each.id, { name: String(next ?? '') })"
      />
      <UInput
        data-header-value
        :model-value="each.value"
        placeholder="Value"
        :aria-label="`Header ${index + 1} value`"
        spellcheck="false"
        class="min-w-0 flex-3"
        @update:model-value="(next) => edit(each.id, { value: String(next ?? '') })"
      />
      <UButton
        data-header-remove
        type="button"
        :icon="icons.close"
        :aria-label="`Remove header ${each.name || index + 1}`"
        size="sm"
        color="neutral"
        variant="ghost"
        square
        class="hit-target shrink-0"
        @click="change(rows.filter(({ id }) => id !== each.id))"
      />
    </div>
    <UButton
      data-header-add
      type="button"
      label="Add header"
      :icon="icons.plus"
      size="xs"
      color="neutral"
      variant="outline"
      class="touch-target self-start"
      @click="rows = [...rows, row()]"
    />
    <p v-if="errors.length > 0" data-header-errors class="m-0 text-xs text-error" role="alert">
      {{ errors.join(' ') }}
    </p>
  </div>
</template>
