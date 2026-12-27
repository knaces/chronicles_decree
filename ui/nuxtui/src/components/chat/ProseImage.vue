<script setup lang="ts">
// A picture in message text. One from outside the app shows its address until
// it is allowed (`composables/view-internet-pictures.ts`).
import UButton from '@nuxt/ui/components/Button.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import { useInternetPicture } from '@/composables/view-internet-pictures';
import { icons } from '@/design/icons';

defineOptions({ inheritAttrs: false });
const props = withDefaults(defineProps<{ src?: string; alt?: string; title?: string }>(), {
  src: '',
  alt: '',
  title: undefined,
});

const { address, mode, blocked, allow, allowChat } = useInternetPicture(() => props.src);
</script>

<template>
  <!-- The picture can stand inside a link, which a click here must not follow. -->
  <span
    v-if="blocked"
    data-internet-picture
    class="my-1 inline-flex max-w-full flex-wrap items-center gap-2 rounded-md border border-default bg-muted px-3 py-2 align-middle text-sm"
    @click.stop.prevent
  >
    <UIcon :name="icons.image" class="size-4 shrink-0 text-muted" aria-hidden="true" />
    <span class="min-w-0">
      <span class="block text-default">{{ mode === 'never' ? 'Picture from the internet, not shown' : 'Picture from the internet' }}{{ props.alt ? `: ${props.alt}` : '' }}</span>
      <span data-internet-picture-address class="line-clamp-2 break-all text-xs text-muted" :title="address">{{ address }}</span>
    </span>
    <span v-if="mode === 'ask'" class="flex flex-wrap gap-2">
      <UButton data-internet-picture-show size="xs" color="neutral" variant="outline" class="touch-target" @click="allow">Show</UButton>
      <UButton
        v-if="allowChat"
        data-internet-picture-always
        size="xs"
        color="neutral"
        variant="ghost"
        class="touch-target"
        @click="allowChat"
      >Always in this chat</UButton>
    </span>
  </span>
  <!-- An outside address learns nothing about the page it is shown on. -->
  <img
    v-else-if="props.src"
    :src="props.src"
    :alt="props.alt"
    :title="props.title"
    :referrerpolicy="address ? 'no-referrer' : undefined"
  />
</template>
