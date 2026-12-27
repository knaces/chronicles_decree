<script setup lang="ts">
// The values a universe card or a character keeps in a chat (`data.extensions`): tables with
// their fields and starting entries, and what the State panel shows of them. A
// change replaces one definition of the card; schemas, short commands and the
// place in the prompt are edited on the Advanced tab and stay as they are.
import { computed, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import FormField from '@/components/container/FormField.vue';
import WithHelp from '@/components/container/WithHelp.vue';
import NestedList from './NestedList.vue';
import StorageDisplayForm from './storage/StorageDisplayForm.vue';
import StorageTableForm from './storage/StorageTableForm.vue';
import * as core from './storage/storage-core';
import { isPlainJsonObject } from '@/shared/json';
import type { JsonObject } from '@/contracts/common';
import type { StorageCard } from '@/composables/use-picture-galleries';

const props = defineProps<{ extensions: unknown; cardName: string; card: StorageCard; saving?: boolean }>();
const emit = defineEmits<{ update: [extensions: unknown] }>();

const storages = computed(() => core.cardStorages(props.extensions));
const picked = ref(0);
const at = computed(() => Math.min(picked.value, Math.max(0, (storages.value?.length ?? 0) - 1)));
const definition = computed(() => storages.value?.[at.value] ?? core.newStorage(props.cardName));
const choices = computed(() =>
  (storages.value ?? []).map((item, index) => ({ value: index, label: core.text(item.name) || core.text(item.ext_uid) })));
const tables = computed(() => core.tablesOf(definition.value));
const displays = computed(() => core.displaysIn(definition.value));

function change(next: JsonObject): void {
  const list = [...(storages.value ?? [])];
  if (core.isBareStorage(next)) list.splice(at.value, 1);
  else list[at.value] = next;
  emit('update', list.length > 0 ? list : undefined);
}

const prompt = computed(() => (isPlainJsonObject(definition.value.prompt) ? definition.value.prompt : {}));
function setInPrompt(on: boolean): void {
  const next = core.patched(prompt.value, { enabled: on ? undefined : false });
  change(core.patched(definition.value, { prompt: Object.keys(next).length > 0 ? next : undefined }));
}
</script>

<template>
  <section class="flex min-w-0 flex-col gap-3">
    <UAlert
      v-if="!storages"
      data-universe-storage-unreadable
      color="warning"
      variant="subtle"
      title="The stored data cannot be shown as a form"
      description="The extensions part of the card is not in the expected form. Correct it on the Advanced tab."
      role="alert"
    />
    <template v-else>
      <p class="m-0 text-xs text-muted">
        Values this card keeps in each chat, such as health, money or belongings. Replies change them
        through commands, usually picked out by a rule on the Regex tab, and the State panel shows them.
        <template v-if="card.character">Every chat keeps them for this character alone, also when another card has tables of the same name.</template>
        Schemas, short commands and the place in the prompt are on the Advanced tab.
      </p>
      <div class="flex min-w-0 flex-wrap items-end gap-x-6 gap-y-3">
        <FormField v-if="storages.length > 1" label="Storage" name="storage" help="This card brings several, each with its own tables.">
          <USelect
            data-storage-picker
            :model-value="at"
            :items="choices"
            class="w-64 max-w-full"
            @update:model-value="picked = Number($event)"
          />
        </FormField>
        <WithHelp
          v-if="tables.length > 0"
          label="The model sees all values"
          text="Every prompt then ends with the current values of all tables. Off, only what an instruction or lore entry names with {{= }} is sent, which takes fewer tokens."
        >
          <USwitch
            data-storage-prompt
            label="The model sees all values"
            :model-value="prompt.enabled !== false"
            @update:model-value="setInPrompt($event === true)"
          />
        </WithHelp>
      </div>

      <NestedList
        :key="`tables:${at}`"
        name="storage-table"
        title="Tables"
        noun="table"
        hint="A table holds entries of one kind, such as people, each with the same fields."
        empty="This card stores nothing yet."
        :items="tables"
        :title-of="core.titleOf"
        :summary-of="(table) => core.tableSummary(definition, table)"
        :disabled="saving"
        @add="change(core.addTable(definition))"
        @move="(from, to) => change(core.moveTable(definition, from, to))"
        @duplicate="(index) => change(core.duplicateTable(definition, index))"
        @remove="(index) => change(core.removeTable(definition, index))"
      >
        <template #default="{ index }">
          <StorageTableForm :card="card" :definition="definition" :index="index" :saving="saving" @change="change" />
        </template>
      </NestedList>

      <NestedList
        v-if="tables.length > 0"
        :key="`displays:${at}`"
        name="storage-display"
        title="Displays"
        noun="display"
        hint="What the State panel shows, from top to bottom."
        empty="None: the State panel shows every table in a plain way."
        :items="displays"
        :title-of="(display) => core.displayTitle(definition, display)"
        :summary-of="(display) => core.displaySummary(definition, display)"
        :disabled="saving"
        :full="displays.length >= core.MAX_DISPLAYS"
        @add="change(core.addDisplay(definition))"
        @move="(from, to) => change(core.moveDisplay(definition, from, to))"
        @duplicate="(index) => change(core.duplicateDisplay(definition, index))"
        @remove="(index) => change(core.removeDisplay(definition, index))"
      >
        <template #default="{ index }">
          <StorageDisplayForm :card="card" :definition="definition" :index="index" :saving="saving" @change="change" />
        </template>
      </NestedList>
    </template>
  </section>
</template>
