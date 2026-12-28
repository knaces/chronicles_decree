<script setup lang="ts">
// What a universe brings into a new chat, for the user to take or leave: its
// lorebook, its characters all at once or one by one, and the instructions it
// leaves to the chat. Shows nothing for a universe without any of them.
import { computed, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import LorebookSize from '@/components/panels/LorebookSize.vue';
import WithHelp from '@/components/container/WithHelp.vue';
import { universeCharacterItems } from '@/components/library/universe-character-items';
import type { InstructionToggle } from '@/components/settings/chat-settings-helpers';
import type { Card } from '@/contracts/wire.generated';
import { icons } from '@/design/icons';
import { useSettingsStore } from '@/stores';
import InstructionSwitches from './InstructionSwitches.vue';

const emit = defineEmits<{ viewLorebook: []; viewCharacter: [key: string] }>();
const settings = useSettingsStore();
const props = withDefaults(defineProps<{
  universe: Card;
  connectionId?: string;
  disabled?: boolean;
  /** Optional instructions of the universe and of its picked characters. */
  instructionSets?: InstructionToggle[];
  /** How many entries of the lorebook are switched for this chat. */
  switchedEntries?: number;
}>(), {
  connectionId: '',
  instructionSets: () => [],
  switchedEntries: 0,
  disabled: false,
});
const lorebook = defineModel<boolean>('lorebook', { required: true });
const picked = defineModel<string[]>('characters', { required: true });
const instructions = defineModel<Record<string, boolean>>('instructions', { required: true });

const items = computed(() => universeCharacterItems(props.universe));
const contextSize = computed(
  () => settings.connectionById(props.connectionId)?.context_size,
);
const entryCount = computed(() => props.universe.data?.lorebook?.length ?? 0);
const open = ref(false);
const allPicked = computed(() => picked.value.length === items.value.length);

function pickAll(on: boolean): void {
  picked.value = on ? items.value.map((item) => item.key) : [];
}
function pick(key: string, on: boolean): void {
  picked.value = items.value
    .map((item) => item.key)
    .filter((other) => (other === key ? on : picked.value.includes(other)));
}
</script>

<template>
  <fieldset
    v-if="entryCount > 0 || items.length > 0 || props.instructionSets.length > 0"
    data-new-chat-universe-parts
    class="col-span-full m-0 flex min-w-0 flex-col gap-3 rounded-md border border-default px-3 pt-1 pb-3"
  >
    <legend class="px-1 text-sm font-semibold text-toned">From this universe</legend>
    <div v-if="entryCount > 0" class="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-1">
      <WithHelp
        label="Lorebook of the universe"
        text="Facts that join the prompt when they come up. You can change this later in the Lore panel of the chat. The description and instructions of the universe always apply."
      >
        <USwitch
          v-model="lorebook"
          data-new-chat-universe-lorebook
          label="Use its lorebook"
          :disabled="props.disabled"
        />
      </WithHelp>
      <LorebookSize
        v-if="props.universe.lorebook_size"
        :size="props.universe.lorebook_size"
        :context-size="contextSize"
      />
      <UButton
        data-new-chat-universe-lorebook-view
        label="View entries"
        title="Read its entries and switch them for this chat"
        aria-label="View entries of the lorebook of the universe"
        :icon="icons.eye"
        size="sm"
        color="neutral"
        variant="outline"
        class="touch-target"
        @click="emit('viewLorebook')"
      />
      <span v-if="props.switchedEntries > 0" data-new-chat-universe-lorebook-switched class="text-xs text-muted">
        {{ props.switchedEntries }} switched for this chat
      </span>
    </div>
    <template v-if="items.length > 0">
      <WithHelp
        label="Characters of the universe"
        text="Each one you pick is copied into your library and joins the party. You can add the others later in the party panel."
      >
        <USwitch
          data-new-chat-universe-characters-all
          label="Add all universe characters to the party"
          :model-value="allPicked"
          :disabled="props.disabled"
          @update:model-value="pickAll($event === true)"
        />
      </WithHelp>
      <UCollapsible v-model:open="open" :unmount-on-hide="false" class="flex min-w-0 flex-col gap-2">
        <UButton
          data-new-chat-universe-characters-toggle
          :icon="open ? icons.chevronDown : icons.chevronRight"
          :label="`Choose characters: ${picked.length} of ${items.length} picked`"
          size="sm"
          color="neutral"
          variant="ghost"
          class="touch-target self-start"
        />
        <template #content>
          <ul class="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))] gap-3 p-0">
            <li v-for="item in items" :key="item.key" class="flex min-w-0 items-start justify-between gap-2">
              <USwitch
                class="min-w-0"
                :data-new-chat-universe-character="item.key"
                :label="item.name"
                :description="item.summary"
                :model-value="picked.includes(item.key)"
                :disabled="props.disabled"
                @update:model-value="pick(item.key, $event === true)"
              />
              <UButton
                :data-new-chat-universe-character-view="item.key"
                label="View"
                title="Read what this character sends to the model"
                :aria-label="`View ${item.name}`"
                :icon="icons.eye"
                size="xs"
                color="neutral"
                variant="outline"
                class="touch-target shrink-0"
                @click="emit('viewCharacter', item.key)"
              />
            </li>
          </ul>
        </template>
      </UCollapsible>
    </template>
    <InstructionSwitches
      v-model="instructions"
      title="Optional instructions"
      :sets="props.instructionSets"
      :disabled="props.disabled"
    />
  </fieldset>
</template>
