<script setup lang="ts">
// What still uses a connection that is about to be deleted, and the connection
// all of it moves to.
import { computed } from 'vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import FormField from '@/components/container/FormField.vue';
import { connectionDefaultLabels } from '@/stores';
import type { ConnectionUsesResponse } from '@/contracts/wire.generated';

const props = defineProps<{
  uses: ConnectionUsesResponse;
  items: Array<{ label: string; value: string }>;
  disabled?: boolean;
}>();
const model = defineModel<string>({ required: true });

const defaults = computed(() => connectionDefaultLabels(props.uses.defaults).join(', '));
// Enough names to recognize what it is about; the number says the rest.
const SHOWN = 6;
const chatCount = computed(() => {
  const count = props.uses.chats.length;
  return `${count} ${count === 1 ? 'chat' : 'chats'}`;
});
const chats = computed(() => props.uses.chats.slice(0, SHOWN));
const more = computed(() => props.uses.chats.length - chats.value.length);
</script>

<template>
  <div class="flex flex-col gap-3 text-sm" data-connection-uses>
    <p v-if="defaults" class="m-0" data-connection-uses-defaults>
      <span class="text-muted">Default for new chats: </span>{{ defaults }}
    </p>
    <div v-if="uses.chats.length > 0" data-connection-uses-chats>
      <p class="m-0 text-muted">Used by {{ chatCount }}:</p>
      <ul class="m-0 list-disc pl-5">
        <li v-for="chat in chats" :key="chat.id" class="wrap-anywhere">{{ chat.name || chat.id }}</li>
        <li v-if="more > 0" class="text-muted">and {{ more }} more</li>
      </ul>
    </div>
    <FormField label="Move them to" name="replacement">
      <USelectMenu
        v-model="model"
        :items="items"
        value-key="value"
        label-key="label"
        placeholder="Pick a connection"
        :disabled="disabled || items.length === 0"
        class="w-full"
        data-connection-uses-replacement
      />
    </FormField>
  </div>
</template>
