<script setup lang="ts">
// `chat.lore` Lorebooks: the books that belong to this chat, one line each. A
// book opens in place of the list (ChatLorebookView), so its length never
// stretches the panel.
import { computed, nextTick, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import FieldHelp from '@/components/container/FieldHelp.vue';
import { icons } from '@/design/icons';
import { useChatLoreStore } from '@/stores';
import type { ChatLorebook } from '@/contracts/wire.generated';
import { bookSizeText, browsableBooks } from './lore-helpers';
import LorebookSwitch from './LorebookSwitch.vue';
import SharedLorebookRows from './SharedLorebookRows.vue';

withDefaults(defineProps<{ locked?: boolean }>(), { locked: false });
const emit = defineEmits<{ open: [bookId: string] }>();

const lore = useChatLoreStore();
const books = computed(() => browsableBooks(lore.books, lore.entries, lore.starred));

function sizeText(book: ChatLorebook): string {
  return book.size ? bookSizeText(book.size.entries, book.size.tokens) : '';
}

const naming = ref(false);
const name = ref('');
const nameError = ref('');
const creating = ref(false);
const nameInput = ref<{ inputRef?: HTMLInputElement | null } | null>(null);

async function openCreate(): Promise<void> {
  naming.value = true;
  await nextTick();
  nameInput.value?.inputRef?.focus();
}
function cancelCreate(): void {
  naming.value = false;
  name.value = '';
  nameError.value = '';
}
async function createBook(): Promise<void> {
  if (creating.value) return;
  const wanted = name.value.trim();
  nameError.value = wanted ? '' : 'Give the lorebook a name';
  if (!wanted) return;
  creating.value = true;
  try {
    const created = await lore.createBook(wanted);
    if (created) {
      cancelCreate();
      emit('open', created.id);
    } else nameError.value = lore.error?.message ?? '';
  } finally {
    creating.value = false;
  }
}
</script>

<template>
  <section data-lorebooks-section class="flex min-w-0 flex-col gap-2" aria-labelledby="lore-books-heading">
    <div class="flex min-h-7 items-center gap-1.5">
      <h2 id="lore-books-heading" class="m-0 text-sm font-semibold text-highlighted">Lorebooks</h2>
      <FieldHelp
        label="Lorebooks"
        text="Facts that only matter in this story. The switch turns a lorebook and its starred notes off for this chat, from the next message on. Lorebooks of the universe and of your library come first: open one to switch single entries for this chat. They are edited in the library."
      />
      <UButton
        v-if="!naming"
        data-lorebooks-new
        :icon="icons.plus"
        label="New"
        size="xs"
        color="neutral"
        variant="outline"
        class="touch-target ms-auto"
        aria-label="New lorebook"
        @click="openCreate"
      />
    </div>
    <form
      v-if="naming"
      data-lorebooks-create-form
      class="flex min-w-0 flex-wrap items-center gap-2"
      novalidate
      @submit.prevent="createBook"
    >
      <UInput
        ref="nameInput"
        v-model="name"
        data-lorebooks-new-name
        placeholder="Name of the lorebook"
        aria-label="Name of the lorebook"
        class="min-w-0 flex-1 basis-40"
      />
      <UButton data-lorebooks-create type="submit" label="Create" size="sm" class="touch-target" :loading="creating" />
      <UButton label="Cancel" size="sm" color="neutral" variant="ghost" class="touch-target" @click="cancelCreate" />
      <p v-if="nameError" data-lorebooks-create-error class="m-0 basis-full text-xs text-error" role="alert">
        {{ nameError }}
      </p>
    </form>
    <SharedLorebookRows />
    <p v-if="books.length === 0 && !naming" data-lorebooks-empty class="m-0 text-sm text-muted">
      This chat has no lorebook of its own.
    </p>
    <ul
      v-if="books.length > 0"
      data-lorebooks-books
      class="m-0 list-none divide-y divide-default rounded-lg border border-default p-0"
    >
      <li v-for="book in books" :key="book.id" :data-lorebook-book="book.id" class="flex min-w-0 items-center pe-2">
        <button
          type="button"
          class="touch-target flex w-full min-w-0 cursor-pointer items-center gap-2 px-2 py-1.5 text-left first:rounded-t-lg hover:bg-accented/75 focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60"
          :disabled="locked"
          :title="locked ? 'Finish editing the note first' : book.name"
          :data-lorebooks-select="book.id"
          @click="emit('open', book.id)"
        >
          <UIcon :name="icons.book" class="size-4 shrink-0 text-muted" aria-hidden="true" />
          <span class="min-w-0 flex-1 line-clamp-2 wrap-anywhere text-sm text-highlighted">{{ book.name }}</span>
          <span class="shrink-0 text-xs text-muted">{{ sizeText(book) }}</span>
          <UIcon :name="icons.chevronRight" class="size-4 shrink-0 text-dimmed" aria-hidden="true" />
        </button>
        <LorebookSwitch :id="book.id" :name="book.name" />
      </li>
    </ul>
  </section>
</template>
