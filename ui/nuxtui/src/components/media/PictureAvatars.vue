<script setup lang="ts">
// Whose avatars go along with the picture that is about to be asked for. Each
// can be taken out for this one picture and put back. Shows nothing while the
// image connection sends none.
import { computed, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import FormField from '@/components/container/FormField.vue';
import EntityAvatar from '@/components/media/EntityAvatar.vue';
import type { AvatarReference } from '@/contracts/wire.generated';
import type { EntityImageKind } from '@/shared/entity-kinds';
import { useAvatarsStore, useLibraryStore } from '@/stores';

/** The chat or the card the picture is for. */
export type PictureOwner = { chat_id: string } | { entity_kind: EntityImageKind; entity_id: string };

const props = defineProps<{ owner: PictureOwner; prompt: string; disabled?: boolean }>();
/** The avatars taken out, as `kind:id`. */
const without = defineModel<string[]>('without', { required: true });

const library = useLibraryStore();
const avatars = useAvatarsStore();
const sent = ref<AvatarReference[]>([]);
const taken = ref<AvatarReference[]>([]);
const keyOf = (one: AvatarReference): string => `${one.entity_kind}:${one.entity_id}`;

let asked = 0;
async function ask(): Promise<void> {
  const mine = ++asked;
  const found = await library.pictureAvatars({
    ...props.owner,
    prompt: props.prompt,
    ...(without.value.length > 0 ? { without_avatars: without.value } : {}),
  });
  if (mine === asked) sent.value = found;
}
// Typing asks once it rests; closing the dialog takes the question back.
watch(
  () => props.prompt,
  (_prompt, _before, onCleanup) => {
    const rest = setTimeout(ask, 400);
    onCleanup(() => clearTimeout(rest));
  },
);
watch([() => props.owner, without], ask, { deep: true, immediate: true });

const left = computed(() => taken.value.filter((one) => without.value.includes(keyOf(one))));
const rows = computed(() => [
  ...sent.value.map((one) => ({ one, goes: true })),
  ...left.value.map((one) => ({ one, goes: false })),
]);

function toggle(one: AvatarReference, goes: boolean): void {
  const key = keyOf(one);
  if (goes) {
    taken.value = [...taken.value.filter((other) => keyOf(other) !== key), one];
    sent.value = sent.value.filter((other) => keyOf(other) !== key);
    without.value = [...without.value, key];
  } else {
    without.value = without.value.filter((other) => other !== key);
  }
}
</script>

<template>
  <FormField
    v-if="rows.length > 0"
    label="Avatars sent along"
    name="avatars"
    help="The provider gets these pictures with the prompt, so the characters look like themselves. Characters come and go as the prompt names them. Switched on in the image connection."
  >
    <ul class="m-0 flex list-none flex-wrap gap-2 p-0" data-picture-avatars>
      <li
        v-for="{ one, goes } in rows"
        :key="keyOf(one)"
        :data-picture-avatar="keyOf(one)"
        :data-sent="goes"
        class="flex min-w-0 items-center gap-1.5 rounded-full border border-default py-0.5 pl-0.5 pr-1 text-sm"
      >
        <EntityAvatar
          :src="avatars.urlFor(one.entity_kind as EntityImageKind, one.entity_id)"
          :name="one.name"
          class="size-8"
          :class="goes ? '' : 'opacity-50 grayscale'"
        />
        <span class="min-w-0 truncate" :class="goes ? '' : 'text-muted line-through'">{{ one.name }}</span>
        <UButton
          type="button"
          size="xs"
          color="neutral"
          variant="ghost"
          :icon="goes ? 'i-lucide-x' : 'i-lucide-undo-2'"
          :aria-label="goes ? `Leave out ${one.name}'s avatar` : `Send ${one.name}'s avatar after all`"
          :title="goes ? 'Leave out of this picture' : 'Send after all'"
          :disabled="props.disabled"
          class="touch-target"
          @click="toggle(one, goes)"
        />
      </li>
    </ul>
  </FormField>
</template>
