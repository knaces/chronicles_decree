<script setup lang="ts">
// Settings > Compression: has the turns that are compressed already written
// again, since a changed setting is only used for what is compressed after it.
import { ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { compressAgain } from '@/stores/compressPreview';
import { toUiError } from '@/stores/helpers';

defineProps<{ disabled?: boolean }>();

const busy = ref(false);
const toasts = useOutcomeToasts();

async function run(): Promise<void> {
  busy.value = true;
  try {
    const turns = await compressAgain();
    toasts.done(
      turns === 0
        ? 'No compressed turn that the next messages could use'
        : `${turns} ${turns === 1 ? 'turn is' : 'turns are'} compressed again in the background`,
    );
  } catch (cause) {
    toasts.failed('Could not compress again', toUiError(cause).message);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
    <UButton
      data-compress-again
      label="Compress again"
      size="sm"
      color="neutral"
      variant="outline"
      class="touch-target"
      :loading="busy"
      :disabled="disabled || busy"
      :title="disabled ? 'Save or cancel your changes first' : undefined"
      @click="run"
    />
    <p class="m-0 min-w-0 flex-1 basis-60 text-xs text-muted">
      Changed settings are used from the next turn on. This also redoes older turns of the chats
      you wrote in since the app started, as far as they still fit. They are used the next time
      the prompt is built anew.
    </p>
  </div>
</template>
