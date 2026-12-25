<script setup lang="ts">
// The account's own display name and note (descriptive only). Saved with the
// account revision, so a change made elsewhere is refused and reloaded.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import FormField from '@/components/container/FormField.vue';
import { useAccountStore } from '@/stores';
import type { Account } from '@/contracts/wire.generated';

const props = defineProps<{ account: Account }>();

const store = useAccountStore();
const name = ref(props.account.display_name ?? '');
const note = ref(props.account.note ?? '');
const saving = ref(false);
const error = ref('');

const dirty = computed(
  () =>
    name.value !== (props.account.display_name ?? '') || note.value !== (props.account.note ?? ''),
);

function adopt(account: Account): void {
  name.value = account.display_name ?? '';
  note.value = account.note ?? '';
}

// A newer account record replaces the fields unless the user is editing them.
watch(
  () => props.account,
  (next, previous) => {
    const edited =
      name.value !== (previous.display_name ?? '') || note.value !== (previous.note ?? '');
    if (!edited || next.id !== previous.id) adopt(next);
  },
);

async function save(): Promise<void> {
  if (saving.value || !dirty.value) return;
  saving.value = true;
  error.value = '';
  try {
    const result = await store.updateProfile({
      expected_revision: props.account.revision,
      display_name: name.value.trim(),
      note: note.value.trim(),
    });
    if (result.ok) adopt(result.value);
    else error.value = result.error.message;
  } finally {
    saving.value = false;
  }
}

function reset(): void {
  error.value = '';
  adopt(props.account);
}
</script>

<template>
  <form data-account-profile class="flex min-w-0 flex-col gap-2" novalidate @submit.prevent="save">
    <div class="flex min-w-0 flex-wrap items-start gap-x-6 gap-y-2">
      <FormField
        label="Display name"
        help="Shown next to your user name in the list of accounts. Never sent to the AI."
        orientation="horizontal"
      >
        <UInput v-model="name" data-account-display-name :maxlength="64" class="w-56" />
      </FormField>
      <FormField
        label="Note"
        help="For yourself and the administrators. Never sent to the AI."
        orientation="horizontal"
        class="min-w-0 flex-1 basis-80 justify-start"
        :ui="{ container: 'min-w-0 flex-1' }"
      >
        <UTextarea
          v-model="note"
          data-account-note
          :maxlength="2000"
          :rows="1"
          autoresize
          class="w-full max-w-xl"
        />
      </FormField>
    </div>
    <UAlert v-if="error" color="error" variant="subtle" :title="error" role="alert" />
    <div v-if="dirty" class="flex flex-wrap items-center gap-2">
      <UButton
        data-account-profile-save
        type="submit"
        label="Save"
        size="sm"
        :loading="saving"
        class="touch-target"
      />
      <UButton
        data-account-profile-reset
        type="button"
        label="Reset"
        size="sm"
        color="neutral"
        variant="ghost"
        :disabled="saving"
        class="touch-target"
        @click="reset"
      />
    </div>
  </form>
</template>
