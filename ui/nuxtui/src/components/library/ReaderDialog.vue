<script setup lang="ts">
// A lorebook or a character of a universe to read on top of whatever is open,
// which stays as it is. It can move to a window of its own, which has the
// switches of an existing chat; those of a chat not created yet stay here.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { icons } from '@/design/icons';
import { usePopOut } from '@/surfaces/pop-out';
import type { SurfaceContext } from '@/surfaces/types';
import CharacterReader from './CharacterReader.vue';
import LorebookReader from './lorebook/LorebookReader.vue';

export type ToRead =
  | { kind: 'universe' | 'lorebook'; id: string }
  | { kind: 'character'; universeId: string; key: string };

const props = withDefaults(
  defineProps<{ chatId?: string; switches?: Record<string, boolean>; bookOff?: boolean; disabled?: boolean }>(),
  { chatId: '', switches: undefined, bookOff: false, disabled: false },
);
const emit = defineEmits<{ 'update:switches': [next: Record<string, boolean>] }>();
const item = defineModel<ToRead | null>({ required: true });
const ofLorebook = computed(() =>
  item.value && item.value.kind !== 'character'
    ? {
        switches: props.switches,
        bookOff: props.bookOff,
        disabled: props.disabled,
        'onUpdate:switches': (next: Record<string, boolean>) => emit('update:switches', next),
      }
    : {},
);

const context = computed<SurfaceContext | undefined>(() => {
  const read = item.value;
  if (!read) return undefined;
  if (read.kind !== 'character') {
    return {
      surfaceId: 'lorebook.view',
      entityKind: read.kind,
      entityId: read.id,
      ...(props.chatId ? { chatId: props.chatId } : {}),
    };
  }
  return {
    surfaceId: 'character.view',
    entityKind: 'universe',
    entityId: read.universeId,
    extra: { character: read.key },
  };
});

const popOut = usePopOut();
function toWindow(): void {
  if (context.value && popOut(context.value.surfaceId, context.value).ok) item.value = null;
}
</script>

<template>
  <DialogContainer
    :open="item !== null"
    :title="item?.kind === 'character' ? 'Character' : 'Lorebook'"
    informational
    wide
    @update:open="!$event && (item = null)"
  >
    <template #actions>
      <UButton
        data-reader-popout
        :icon="icons.popout"
        label="Own window"
        :title="props.switches && !props.chatId && item?.kind !== 'character' ? 'Read in its own window, without the switches' : 'Open in its own window'"
        color="neutral"
        variant="ghost"
        size="sm"
        class="touch-target ms-auto"
        @click="toWindow"
      />
    </template>
    <template #body>
      <component
        :is="context.surfaceId === 'character.view' ? CharacterReader : LorebookReader"
        v-if="context"
        :key="JSON.stringify(context)"
        class="h-[min(40rem,75dvh)]! max-md:h-full!"
        :context="context"
        v-bind="ofLorebook"
      />
    </template>
  </DialogContainer>
</template>
