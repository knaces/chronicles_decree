<script setup lang="ts">
// A lorebook to read on top of whatever is open, which stays as it is. It can
// move to a window of its own.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { icons } from '@/design/icons';
import { usePopOut } from '@/surfaces/pop-out';
import type { SurfaceContext } from '@/surfaces/types';
import LorebookReader from './LorebookReader.vue';

export interface LorebookToRead {
  kind: 'universe' | 'lorebook';
  id: string;
}

const book = defineModel<LorebookToRead | null>({ required: true });

const context = computed<SurfaceContext | undefined>(() =>
  book.value
    ? { surfaceId: 'lorebook.view', entityKind: book.value.kind, entityId: book.value.id }
    : undefined,
);

const popOut = usePopOut();
function toWindow(): void {
  if (context.value && popOut('lorebook.view', context.value).ok) book.value = null;
}
</script>

<template>
  <DialogContainer
    :open="book !== null"
    title="Lorebook"
    informational
    wide
    @update:open="!$event && (book = null)"
  >
    <template #actions>
      <UButton
        data-lorebook-reader-popout
        :icon="icons.popout"
        label="Own window"
        title="Open in its own window"
        color="neutral"
        variant="ghost"
        size="sm"
        class="touch-target ms-auto"
        @click="toWindow"
      />
    </template>
    <template #body>
      <LorebookReader
        v-if="context"
        :key="`${context.entityKind}:${context.entityId}`"
        class="h-[min(40rem,75dvh)]! max-md:h-full!"
        :context="context"
      />
    </template>
  </DialogContainer>
</template>
