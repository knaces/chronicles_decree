<script setup lang="ts">
// Who gets an instruction and in which style of chat: the same two fields for
// universe, character and promptbook instructions.
import { computed } from 'vue';
import USelect from '@nuxt/ui/components/Select.vue';
import FormField from '@/components/container/FormField.vue';
import { SCOPE_STYLE_ITEMS, audienceItems, scopeAudience, scopeOf, scopeStyle } from '@/shared/instruction-scope';

const props = defineProps<{ scope: readonly string[] | undefined; disabled?: boolean }>();
const emit = defineEmits<{ update: [scope: string[]] }>();

const audience = computed(() => scopeAudience(props.scope));
const style = computed(() => scopeStyle(props.scope));
</script>

<template>
  <div data-scope-field class="flex min-w-0 flex-wrap items-start gap-x-4 gap-y-3">
    <FormField
      label="Who gets it"
      help="The world, its rules and its tone suit everyone. &quot;Tell the story and play everyone&quot; is for the narrator, who also writes the turns of the world."
      name="scope_who"
      class="w-72 max-w-full"
    >
      <USelect
        data-scope-who
        :items="audienceItems(props.scope)"
        :model-value="audience"
        :disabled="props.disabled"
        class="w-full"
        @update:model-value="emit('update', scopeOf(String($event), style))"
      />
    </FormField>
    <FormField
      label="Chat style"
      help="Sent only in chats of this style. In a free-form party the members talk among themselves and nobody tells the story."
      name="scope_style"
      class="w-44 max-w-full"
    >
      <USelect
        data-scope-style
        :items="SCOPE_STYLE_ITEMS"
        :model-value="style"
        :disabled="props.disabled"
        class="w-full"
        @update:model-value="emit('update', scopeOf(audience, String($event)))"
      />
    </FormField>
  </div>
</template>
