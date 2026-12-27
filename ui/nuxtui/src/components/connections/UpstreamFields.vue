<script setup lang="ts">
// Which upstream provider a router (OpenRouter, NanoGPT) uses for this
// connection: chosen by the router, or one or more of those that serve the
// model in the order they are tried; held or not, and what happens when it is
// down. A name the list lacks can be typed.
import { computed, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import FormField from '@/components/container/FormField.vue';
import PickedList from '@/components/container/PickedList.vue';
import type { ProviderInfoDTO } from '@/contracts/wire.generated';
import { useSettingsStore } from '@/stores';
import { readUpstream, upstreamFacts, upstreamLabel, writeUpstream } from './upstream-helpers';
import type { RouterProtocol, UpstreamChoice, UpstreamFailure } from './upstream-helpers';

const props = defineProps<{
  router: RouterProtocol;
  apiId: string;
  model: string;
  /** The connection's `provider_config`. */
  modelValue: Record<string, unknown>;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: Record<string, unknown>] }>();

const AUTOMATIC = '__automatic__';
const CUSTOM = '__custom__';

const settings = useSettingsStore();
const routerName = computed(() => (props.router === 'openrouter' ? 'OpenRouter' : 'NanoGPT'));
const choice = computed(() => readUpstream(props.router, props.modelValue));

function choose(next: UpstreamChoice): void {
  emit('update:modelValue', writeUpstream(props.router, next));
}

// --- The providers that serve the model --------------------------------------

const upstreams = ref<ProviderInfoDTO[] | null>(null);
const loading = ref(false);
const listError = ref('');
let request = 0;

async function load(): Promise<void> {
  if (upstreams.value || loading.value || !props.apiId.trim() || !props.model.trim()) return;
  const mine = ++request;
  loading.value = true;
  listError.value = '';
  const result = await settings.listApiProviders(props.apiId.trim(), props.model.trim());
  if (mine !== request) return;
  loading.value = false;
  if (result.ok) upstreams.value = result.value.providers;
  else listError.value = `The list of providers could not be read: ${result.error.message}`;
}

// Picked providers are checked against each new model; else opening reads it.
watch(
  () => [props.apiId, props.model],
  (_next, _previous, onCleanup) => {
    request += 1;
    upstreams.value = null;
    loading.value = false;
    listError.value = '';
    if (choice.value.kind !== 'picked') return;
    // Typing changes the model with every key.
    const timer = setTimeout(() => void load(), 400);
    onCleanup(() => clearTimeout(timer));
  },
  { immediate: true },
);

const picked = computed(() => (choice.value.kind === 'picked' ? choice.value.ids : []));
const items = computed(() => {
  const rows = (upstreams.value ?? [])
    .map((info) => ({ label: upstreamLabel(info), value: info.id, description: upstreamFacts(info) || undefined }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const unlisted = picked.value.filter((id) => !rows.some(({ value }) => value === id));
  return [
    { label: 'Automatic', value: AUTOMATIC, description: `${routerName.value} chooses` },
    ...(choice.value.kind === 'custom'
      ? [{ label: 'As in Provider routing (JSON)', value: CUSTOM, description: undefined }]
      : []),
    ...unlisted.map((id) => ({ label: id, value: id, description: undefined })),
    ...rows,
  ];
});
const selected = computed(() => {
  if (choice.value.kind === 'picked') return choice.value.ids;
  return [choice.value.kind === 'auto' ? AUTOMATIC : CUSTOM];
});
const pickedItems = computed(() =>
  items.value.map(({ label, value, description }) => ({ label, value, text: description })),
);

function setPicked(ids: string[]): void {
  if (ids.length === 0) choose(readUpstream(props.router, {}));
  else choose({ kind: 'picked', ids, onFailure: choice.value.kind === 'picked' ? choice.value.onFailure : 'error' });
}
/** Automatic takes the place of every pick, and the first pick that of Automatic. */
function setSelected(values: unknown): void {
  if (!Array.isArray(values)) return;
  if (values.includes(AUTOMATIC) && !selected.value.includes(AUTOMATIC)) setPicked([]);
  else setPicked(values.map(String).filter((value) => value !== AUTOMATIC && value !== CUSTOM));
}
function addTyped(name: string): void {
  const id = name.trim();
  if (id && !picked.value.includes(id)) setPicked([...picked.value, id]);
}

const missing = computed(() => {
  const current = choice.value;
  const listed = upstreams.value;
  if (current.kind !== 'picked' || !listed) return '';
  // A name without its variant stands for every variant: deepinfra for deepinfra/fp4.
  const absent = current.ids.filter((id) => !listed.some((info) => info.id === id || info.id.startsWith(`${id}/`)));
  if (absent.length === 0) return '';
  const names = `${absent.join(', ')} ${absent.length === 1 ? 'is' : 'are'} not listed for this model`;
  if (absent.length < current.ids.length) return `${names}, so the others will answer.`;
  return `${names}: ${current.onFailure === 'error' ? 'replies will fail' : 'another one will answer'}.`;
});
const note = computed(() => {
  if (!props.model.trim()) return 'Choose a model to see who serves it.';
  if (loading.value) return 'Reading who serves this model...';
  if (upstreams.value?.length === 0) return `${routerName.value} offers no choice for this model.`;
  if (picked.value.length === 0) return '';
  return [
    picked.value.length > 1 ? 'Tried from the top. The next one answers when those above it are down.' : '',
    props.router === 'nanogpt' ? 'NanoGPT bills a provider you pick per token, not from the subscription.' : '',
  ]
    .filter(Boolean)
    .join(' ');
});

// --- Holding it, and when it is down ------------------------------------------

const stickyHelp = computed(() =>
  props.router === 'openrouter'
    ? 'Keeps a chat on the provider that answered it first, so its prompt cache stays useful. OpenRouter does this by itself, so it is on unless you turn it off. It holds until the chat rests for about an hour.'
    : 'Keeps a chat on the provider that answered it first, so its prompt cache stays useful. NanoGPT by itself only prefers that provider and may switch, so this is off unless you turn it on. It holds until the chat rests for about an hour.',
);
const stickyNote = computed(() => {
  const current = choice.value;
  if (current.kind !== 'auto') return '';
  if (props.router === 'openrouter') {
    return current.sticky
      ? 'If that provider is down, OpenRouter moves to another one by itself.'
      : 'OpenRouter may still stay with a provider once its cache is in use.';
  }
  return current.sticky
    ? 'Only providers with a prompt cache are used, and NanoGPT may bill this outside the subscription.'
    : '';
});
function setSticky(sticky: boolean): void {
  choose({ kind: 'auto', sticky, onFailure: 'error' });
}

const asksFailure = computed(
  () =>
    choice.value.kind === 'picked' ||
    (choice.value.kind === 'auto' && choice.value.sticky && props.router === 'nanogpt'),
);
const failureLabel = computed(() => (picked.value.length > 1 ? 'If all of them are down' : 'If the provider is down'));
const failure = computed(() => (choice.value.kind === 'custom' ? 'error' : choice.value.onFailure));
const failureItems = [
  { label: 'Show an error', value: 'error' },
  { label: 'Use another provider', value: 'other' },
];
const failureNote = computed(() =>
  failure.value === 'error'
    ? 'The reply fails, and you can try again or pick another provider.'
    : 'The reply still comes, from another provider without the prompt cache.',
);
function setFailure(value: unknown): void {
  if (choice.value.kind === 'custom') return;
  choose({ ...choice.value, onFailure: value as UpstreamFailure });
}
</script>

<template>
  <FormField
    label="Upstream provider"
    name="upstream_provider"
    :help="`${routerName} passes each request on to a company that runs the model. Prompt caches are kept by that company: a switch to another one makes the next reply read the whole prompt again at full price.`"
    :note="note"
  >
    <USelectMenu
      data-upstream-provider
      multiple
      create-item
      :items="items"
      :model-value="selected"
      value-key="value"
      :filter-fields="['label', 'value']"
      :loading="loading"
      aria-label="Upstream provider"
      class="w-full"
      @update:open="(open: boolean) => open && load()"
      @update:model-value="setSelected"
      @create="addTyped"
    >
      <template #create-item-label="{ item }">Use "{{ item }}"</template>
    </USelectMenu>
    <PickedList
      :model-value="picked"
      :items="pickedItems"
      label="Providers in the order they are tried"
      @update:model-value="setPicked"
    />
    <p v-if="missing" data-upstream-missing role="status" class="m-0 mt-1 text-xs text-warning">{{ missing }}</p>
    <p v-if="listError" data-upstream-error role="alert" class="m-0 mt-1 text-xs text-error">
      {{ listError }}
      <UButton type="button" label="Try again" size="xs" color="neutral" variant="link" class="p-0" @click="load" />
    </p>
  </FormField>
  <FormField v-if="choice.kind === 'auto'" label="Sticky" name="upstream_sticky" :help="stickyHelp" :note="stickyNote">
    <USwitch
      data-upstream-sticky
      :model-value="choice.sticky"
      label="Stay on the provider that answered first"
      @update:model-value="setSticky"
    />
  </FormField>
  <FormField v-if="asksFailure" :label="failureLabel" name="upstream_failure" :note="failureNote">
    <USelect
      data-upstream-failure
      :items="failureItems"
      :model-value="failure"
      :aria-label="failureLabel"
      class="w-full max-w-64"
      @update:model-value="setFailure"
    />
  </FormField>
</template>
