<script setup lang="ts">
// Chat settings Prompts tab, in depth: every instruction and promptbook entry of
// this chat with its text, where it comes from and where it goes, and the choice
// of promptbook entries. The Prompts panel switches the same things.
import { computed, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import CreatorsNotes from '@/components/container/CreatorsNotes.vue';
import DragGrip from '@/components/container/DragGrip.vue';
import FormSection from '@/components/container/FormSection.vue';
import ReadingRow from '@/components/library/ReadingRow.vue';
import AskedTwice from '@/components/panels/AskedTwice.vue';
import TagReaders from '@/components/panels/TagReaders.vue';
import { useChatPrompts } from '@/composables/chat-prompts';
import type { PromptRow } from '@/composables/chat-prompts';
import { useDragOrder } from '@/composables/use-drag-order';
import { icons } from '@/design/icons';
import { PICKER_FIELDS } from '@/shared/entities';
import { useCollectionsStore } from '@/stores';

const props = defineProps<{ chatId: string }>();

const collections = useCollectionsStore();
const prompts = useChatPrompts(() => props.chatId);
const { instructions, entries, unused, canChange, instructionsDiffer, entriesDiffer } = prompts;
const order = useDragOrder(() => entries.value.map(({ key }) => key), prompts.place);
const loadFailure = computed(() => collections.errors.promptbook);

const open = ref<Record<string, boolean>>({});
const id = (row: PromptRow): string => `${row.setting}:${row.key}`;
const labels = (row: PromptRow): string[] => [
  ...(row.required ? ['Always on'] : []),
  ...(prompts.isChanged(row) ? ['Changed'] : []),
];
const facts = (row: PromptRow): { label: string; value: string }[] => [
  ...(row.note ? [{ label: "Creator's notes", value: row.note }] : []),
  { label: 'From', value: row.source },
  { label: 'Place', value: row.place },
  { label: 'For', value: row.audience || 'Everyone' },
];
</script>

<template>
  <div class="flex min-w-0 flex-col gap-3">
    <p class="m-0 text-sm text-muted">
      Changes here apply at once, from the next message on. The Prompts panel beside the chat has the same switches.
    </p>
    <AskedTwice :chat-id="props.chatId" />
    <div class="flex min-w-0 flex-wrap items-start gap-4">
      <FormSection title="Promptbook entries" name="chat-settings-promptbook" :fields="2" data-chat-promptbook>
        <template #actions>
          <UButton
            v-if="entriesDiffer"
            type="button"
            label="Reset"
            title="Back to the entries a new chat starts with"
            size="xs"
            color="neutral"
            variant="outline"
            class="touch-target"
            data-prompts-reset-entries
            :disabled="!canChange"
            @click="prompts.resetEntries"
          />
        </template>
        <UAlert
          v-if="loadFailure"
          data-prompts-error
          color="error"
          variant="subtle"
          title="Promptbook unavailable"
          :description="loadFailure.requestId ? `${loadFailure.message} (Request ID: ${loadFailure.requestId})` : loadFailure.message"
          role="alert"
          :actions="[{ label: 'Retry', color: 'neutral', variant: 'outline', loading: collections.loading.promptbook, onClick: () => void collections.refresh('promptbook') }]"
        />
        <template v-else>
          <p v-if="entries.length === 0" class="m-0 text-sm text-muted">None in this chat.</p>
          <div
            v-for="row in entries"
            :key="row.key"
            v-bind="order.item(row.key)"
            class="flex min-w-0 items-start gap-1"
          >
            <DragGrip :id="row.key" class="mt-2" :order="order" :label="row.name" :disabled="!canChange" />
            <ReadingRow
              class="min-w-0 flex-1"
              :data-prompt-row="row.key"
              :name="row.name"
              :text="row.text"
              :labels="labels(row)"
              :facts="row.gone ? [] : facts(row)"
              :off="!prompts.isOn(row)"
              :switchable="!row.gone"
              :saving="prompts.isSaving(row)"
              :disabled="!canChange"
              :open="open[id(row)] === true"
              @update:open="open[id(row)] = $event"
              @switch="prompts.set(row, $event)"
            >
              <template #more><TagReaders :text="row.text" :chat-id="props.chatId" /></template>
            </ReadingRow>
            <UButton
              type="button"
              :icon="icons.close"
              :aria-label="`Remove ${row.name} from this chat`"
              title="Remove from this chat; it stays in the promptbook"
              size="xs"
              color="neutral"
              variant="ghost"
              square
              class="hit-target mt-2 shrink-0"
              data-prompt-remove
              :disabled="!canChange"
              @click="prompts.takeOut(row)"
            />
          </div>
          <USelectMenu
            :filter-fields="PICKER_FIELDS"
            data-prompts-add
            multiple
            :model-value="[]"
            :items="unused"
            value-key="value"
            label-key="label"
            search-input
            :icon="icons.plus"
            :placeholder="unused.length > 0 ? 'Add an entry' : 'No other entries in the promptbook'"
            :loading="collections.loading.promptbook"
            :disabled="unused.length === 0"
            aria-label="Add a promptbook entry to this chat"
            class="mt-3 w-full max-w-80"
            @update:model-value="prompts.add(($event as string[])[0])"
          >
            <template #item-description="{ item }"><CreatorsNotes :text="item.description" /></template>
          </USelectMenu>
        </template>
        <p class="m-0 mt-3 text-meta text-muted">
          Switched off, an entry stays in this list. A new chat starts with the entries chosen in Settings &gt; New chats.
        </p>
      </FormSection>
      <FormSection title="Instructions of the cards" name="chat-settings-instructions" :fields="2" data-chat-instructions>
        <template #actions>
          <UButton
            v-if="instructionsDiffer"
            type="button"
            label="Reset"
            title="Back to what the cards say"
            size="xs"
            color="neutral"
            variant="outline"
            class="touch-target"
            data-prompts-reset-instructions
            :disabled="!canChange"
            @click="prompts.resetInstructions"
          />
        </template>
        <p v-if="instructions.length === 0" class="m-0 text-sm text-muted">The universe and the characters have none.</p>
        <ReadingRow
          v-for="row in instructions"
          :key="row.key"
          :data-prompt-row="row.key"
          :name="row.name"
          :text="row.text"
          :labels="labels(row)"
          :facts="facts(row)"
          :off="!prompts.isOn(row)"
          :switchable="!row.required"
          :saving="prompts.isSaving(row)"
          :disabled="!canChange"
          :open="open[id(row)] === true"
          @update:open="open[id(row)] = $event"
          @switch="prompts.set(row, $event)"
        >
          <template #more><TagReaders :text="row.text" :chat-id="props.chatId" /></template>
        </ReadingRow>
      </FormSection>
    </div>
  </div>
</template>
