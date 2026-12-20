<script setup lang="ts">
// Shared Library create dialog (one small modal for every kind): asks only the
// minimal required fields, validates inline, submits the strict create body via
// the library store, and emits the created record for selection. Busy disables
// actions; server errors/conflicts stay inline in the dialog.
import { computed, reactive, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { useLibraryStore } from '@/stores';
import {
  buildLibraryCreateBody,
  defaultLibraryCreateDraft,
  libraryCreateTitle,
  validateLibraryCreate,
} from './library-helpers';
import type {
  LibraryCreateDraft,
  LibraryCreateField,
  LibraryEntity,
  LibraryRouteKind,
} from './library-helpers';

const props = withDefaults(
  defineProps<{
    kind: LibraryRouteKind;
    open?: boolean;
  }>(),
  { open: false },
);

const emit = defineEmits<{
  'update:open': [open: boolean];
  created: [entity: LibraryEntity];
}>();

const library = useLibraryStore();

const draft = reactive<LibraryCreateDraft>(defaultLibraryCreateDraft());
const fieldErrors = ref<Partial<Record<LibraryCreateField, string>>>({});
const formError = ref<string | null>(null);
const busy = ref(false);

const title = computed(() => libraryCreateTitle(props.kind));
const needsText = computed(
  () => props.kind === 'promptbook' || props.kind === 'quick-replies',
);
const needsPlacement = computed(() => props.kind === 'promptbook');
const placementItems = [
  { label: 'Instruction', value: 'instruction' },
  { label: 'Post', value: 'post' },
];

function resetForm(): void {
  const fresh = defaultLibraryCreateDraft();
  draft.name = fresh.name;
  draft.placement = fresh.placement;
  draft.text = fresh.text;
  fieldErrors.value = {};
  formError.value = null;
  busy.value = false;
}

watch(
  () => [props.open, props.kind] as const,
  ([open]) => {
    if (open) {
      resetForm();
      library.clearError();
    }
  },
  { immediate: true },
);

function setField(field: LibraryCreateField, value: unknown): void {
  if (busy.value) return;
  if (field === 'name') draft.name = value === null || value === undefined ? '' : String(value);
  if (field === 'text') draft.text = value === null || value === undefined ? '' : String(value);
  if (
    field === 'placement' &&
    (value === 'instruction' || value === 'post')
  ) {
    draft.placement = value;
  }
  if (fieldErrors.value[field]) {
    fieldErrors.value = { ...fieldErrors.value, [field]: undefined };
  }
  if (formError.value) formError.value = null;
}

function onOpen(next: boolean): void {
  if (busy.value) return;
  if (!next) {
    formError.value = null;
    fieldErrors.value = {};
  }
  emit('update:open', next);
}

function cancel(): void {
  if (busy.value) return;
  formError.value = null;
  emit('update:open', false);
}

async function createEntity(): Promise<LibraryEntity | null> {
  const draftValue = { ...draft };
  switch (props.kind) {
    case 'universes':
      return library.createUniverse(buildLibraryCreateBody('universes', draftValue));
    case 'characters':
      return library.createCharacter(buildLibraryCreateBody('characters', draftValue));
    case 'lorebooks':
      return library.createLorebook(buildLibraryCreateBody('lorebooks', draftValue));
    case 'promptbook':
      return library.createPromptbookEntry(buildLibraryCreateBody('promptbook', draftValue));
    case 'quick-replies':
      return library.createQuickReply(buildLibraryCreateBody('quick-replies', draftValue));
  }
}

async function submit(): Promise<void> {
  if (busy.value) return;
  const errors = validateLibraryCreate(props.kind, draft);
  fieldErrors.value = errors;
  if (Object.keys(errors).length > 0) return;
  formError.value = null;
  library.clearError();
  busy.value = true;
  try {
    const created = await createEntity();
    if (!created) {
      formError.value =
        library.conflict?.message ??
        library.error?.message ??
        `Failed to create ${props.kind === 'quick-replies' ? 'quick reply' : 'record'}`;
      return;
    }
    busy.value = false;
    resetForm();
    emit('update:open', false);
    emit('created', created);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <DialogContainer
    mode="modal"
    :open="open"
    :title="title"
    :closable="!busy"
    :dismissible="!busy"
    @update:open="onOpen"
  >
    <template #body>
      <form
        data-library-create-dialog
        :data-library-create-kind="kind"
        class="flex min-w-0 flex-col gap-3 p-3"
        novalidate
        @submit.prevent="submit"
      >
        <UAlert
          v-if="formError"
          data-library-create-form-error
          color="error"
          variant="subtle"
          :title="formError"
          role="alert"
        />
        <UFormField
          label="Name"
          name="name"
          required
          data-library-create-field="name"
        >
          <UInput
            data-library-create-name
            :model-value="draft.name"
            :disabled="busy"
            placeholder="Name"
            class="w-full"
            @update:model-value="setField('name', $event)"
          />
        </UFormField>
        <p
          v-if="fieldErrors.name"
          data-library-create-field-error="name"
          class="text-xs text-error"
          role="alert"
        >
          {{ fieldErrors.name }}
        </p>

        <UFormField
          v-if="needsPlacement"
          label="Placement"
          name="placement"
          required
          data-library-create-field="placement"
        >
          <USelect
            data-library-create-placement
            :items="placementItems"
            :model-value="draft.placement"
            :disabled="busy"
            class="w-full"
            @update:model-value="setField('placement', $event)"
          />
        </UFormField>
        <p
          v-if="fieldErrors.placement"
          data-library-create-field-error="placement"
          class="text-xs text-error"
          role="alert"
        >
          {{ fieldErrors.placement }}
        </p>

        <UFormField
          v-if="needsText"
          label="Text"
          name="text"
          required
          data-library-create-field="text"
        >
          <UTextarea
            data-library-create-text
            :model-value="draft.text"
            :rows="4"
            :disabled="busy"
            placeholder="Text"
            class="w-full"
            @update:model-value="setField('text', $event)"
          />
        </UFormField>
        <p
          v-if="fieldErrors.text"
          data-library-create-field-error="text"
          class="text-xs text-error"
          role="alert"
        >
          {{ fieldErrors.text }}
        </p>
      </form>
    </template>
    <template #footer>
      <div class="flex flex-wrap justify-end gap-2 border-t border-default p-2">
        <UButton
          data-library-create-cancel
          label="Cancel"
          color="neutral"
          variant="ghost"
          :disabled="busy"
          class="min-h-11"
          @click="cancel"
        />
        <UButton
          data-library-create-submit
          label="Create"
          color="primary"
          :loading="busy"
          :disabled="busy"
          :aria-busy="busy ? 'true' : undefined"
          class="min-h-11"
          @click="submit"
        />
      </div>
    </template>
  </DialogContainer>
</template>
