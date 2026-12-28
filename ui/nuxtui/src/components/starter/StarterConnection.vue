<script setup lang="ts">
// Guided start: the first chat connection with only the basics. The parts and
// rules are those of the editors under Connections; this puts key, API and
// connection in one row of steps: say where the model runs, load its models,
// pick one, try it. Each is saved as soon as the next needs it, so what is
// left half done is found again here.
import { computed, onMounted, reactive, ref, shallowRef } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import FormField from '@/components/container/FormField.vue';
import ApiAddressFields from '@/components/connections/ApiAddressFields.vue';
import ChatGptSignIn from '@/components/connections/ChatGptSignIn.vue';
import ModelPicker from '@/components/connections/ModelPicker.vue';
import ProviderPicker from '@/components/connections/ProviderPicker.vue';
import { connectionForModel } from '@/components/connections/model-list-helpers';
import { useApiAddress } from '@/components/connections/use-api-address';
import { useModelList } from '@/components/connections/use-model-list';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import {
  apiDraftFromEntity,
  apiProvider,
  applyApiProvider,
  buildApiCreateBody,
  buildApiUpdateBody,
  buildConnectionCreateBody,
  buildConnectionUpdateBody,
  buildSecretPutBody,
  connectionDraftFromEntity,
  describeConnectionTest,
  emptyApiDraft,
  emptyConnectionDraft,
  onlyPictures,
  providerFor,
  useSettingsStore,
  validateApiDraft,
} from '@/stores';
import type { ApiDraftValue, ApiProvider } from '@/stores';
import type { APIDTO, ConnectionDTO } from '@/contracts/wire.generated';
import { freeName } from './step';
import type { StarterStep } from './step';

const settings = useSettingsStore();
const toasts = useOutcomeToasts();

const provider = shallowRef<ApiProvider | null>(null);
const access = ref<ApiDraftValue>(emptyApiDraft());
const key = ref('');
const model = ref('');
/** The records as saved here; an API left over from before is taken up. */
const api = shallowRef<APIDTO | null>(null);
const connection = shallowRef<ConnectionDTO | null>(null);
/** The API was made here, so another provider changes it instead of adding one. */
let ownApi = false;
/** The key saved here for the provider that is chosen. */
let ownKey = '';
/** What the last successful test was made with. */
const tested = ref('');
const saving = ref(false);
const failure = ref('');

const address = useApiAddress({
  value: () => access.value,
  update: (mutator) => (access.value = mutator(access.value)),
  usualPort: () => provider.value?.port,
});
const list = useModelList({ apiId: () => api.value?.id ?? '', type: () => 'chat' });

const existing = computed(() =>
  connection.value ? '' : settings.chatConnections.map(({ name }) => name).join(', '),
);
const accessChanged = computed(
  () =>
    provider.value !== null &&
    (key.value.trim() !== '' ||
      api.value === null ||
      JSON.stringify(apiDraftFromEntity(api.value)) !== JSON.stringify(access.value)),
);
const connected = computed(() => api.value !== null && !accessChanged.value);
const now = computed(() => `${api.value?.id} ${api.value?.revision} ${model.value.trim()}`);
const done = computed(() => connected.value && tested.value === now.value);
const busy = computed(() => saving.value || list.loading);

function setProvider(id: string): void {
  if (id === provider.value?.id) return;
  if (!ownApi) api.value = null;
  // A saved key belongs to the provider it was entered for.
  access.value = applyApiProvider({ ...access.value, secret_name: '' }, apiProvider(id));
  provider.value = apiProvider(id);
  model.value = '';
  failure.value = '';
  address.restart();
  if (provider.value.signIn) void settings.loadChatgptSignIns();
}

const issues = computed<Record<string, string>>(() => ({
  ...Object.fromEntries(validateApiDraft(access.value).map(({ path, message }) => [path, message])),
  ...address.errors,
}));
/** Address problems show once something was typed there; an empty field only holds the button. */
function fieldError(field: string): string {
  if (field === 'base_url' && address.type === 'url' && !address.baseUrl.trim()) return '';
  if (field === 'fixed_host' && !address.host.trim()) return '';
  return issues.value[field] ?? '';
}
const needsKey = computed(() => provider.value?.group === 'hosted' && !provider.value.signIn);
const blocked = computed(() => {
  if (existing.value && !provider.value) return '';
  if (!provider.value) return 'Choose a provider, or skip.';
  if (connected.value) return model.value.trim() ? '' : 'Choose a model.';
  if (provider.value.signIn && !access.value.secret_name) return 'Sign in first.';
  if (needsKey.value && !key.value.trim() && !access.value.secret_name) return 'Enter your key.';
  // The name is given when it is saved.
  return Object.entries(issues.value).find(([field]) => field !== 'name')?.[1] ?? '';
});

function serviceName(): string {
  if (provider.value?.group !== 'other') return provider.value?.label ?? '';
  return address.type === 'fixed' ? address.host.trim() : address.baseUrl.trim().replace(/^https?:\/\/|\/.*$/g, '');
}

/** Saves key and address; what fails stays in the form. */
async function saveAccess(): Promise<boolean> {
  const oldKey = ownKey;
  if (key.value.trim()) {
    const name =
      ownKey && ownKey === access.value.secret_name
        ? ownKey
        : freeName(`${serviceName()} key`, settings.secrets.map((secret) => secret.name));
    const put = await settings.putSecret(name, buildSecretPutBody({ name, account: '', value: key.value.trim() }));
    if (!put.ok) return fail(put.error.message);
    ownKey = name;
    key.value = '';
    access.value.secret_name = name;
  }
  const name = freeName(
    access.value.name.trim() || serviceName(),
    settings.apis.filter(({ id }) => id !== api.value?.id).map((each) => each.name),
  );
  const draft = { ...access.value, name };
  const saved = api.value
    ? await settings.updateApi(api.value.id, buildApiUpdateBody(draft, api.value.revision))
    : await settings.createApi(buildApiCreateBody(draft));
  if (!saved.ok) return fail(saved.error.message);
  ownApi ||= api.value === null;
  api.value = saved.value;
  access.value = apiDraftFromEntity(saved.value);
  // The key of a provider that was changed for another has no use left.
  if (oldKey && oldKey !== access.value.secret_name) {
    void settings.deleteSecret(oldKey);
    if (ownKey === oldKey) ownKey = '';
  }
  return true;
}

async function saveConnection(): Promise<boolean> {
  const id = model.value.trim();
  const listed = list.find(id);
  const window = listed ? (listed.context_window ?? 0) : await settings.catalogContextWindow(access.value.protocol, id);
  const before = connection.value;
  const name = freeName(
    id.split('/').pop() || id,
    settings.connections.filter((each) => each.id !== before?.id).map((each) => each.name),
  );
  const draft = {
    ...connectionForModel(before ? connectionDraftFromEntity(before) : emptyConnectionDraft(), id, {
      model: listed,
      window,
      planPays: list.planPays,
    }),
    name,
    api_id: api.value!.id,
  };
  const saved = before
    ? await settings.updateConnection(before.id, buildConnectionUpdateBody(draft, before.revision))
    : await settings.createConnection(buildConnectionCreateBody(draft));
  if (!saved.ok) return fail(saved.error.message);
  connection.value = saved.value;
  return true;
}

async function test(): Promise<boolean> {
  const result = await settings.testConnection(connection.value!.id);
  if (!result.ok) return fail(result.error.message);
  if (!result.value.ok) return fail(describeConnectionTest(result.value));
  toasts.done(describeConnectionTest(result.value));
  tested.value = now.value;
  return true;
}

function fail(message: string): false {
  failure.value = message;
  return false;
}

async function submit(): Promise<boolean> {
  if (done.value || (existing.value && !provider.value)) return true;
  failure.value = '';
  saving.value = true;
  try {
    if (connected.value) return (await saveConnection()) && (await test());
    if (!(await saveAccess())) return false;
  } finally {
    saving.value = false;
  }
  await list.fetch();
  return false;
}

onMounted(async () => {
  await settings.loadProviderLists();
  if (provider.value || existing.value) return;
  const left = settings.apis.filter((each) => !onlyPictures(each.protocol)).at(-1);
  if (!left) return;
  api.value = left;
  access.value = apiDraftFromEntity(left);
  provider.value = providerFor(access.value);
  if (provider.value.signIn) void settings.loadChatgptSignIns();
  await list.fetch();
});

defineExpose<StarterStep>(
  reactive({
    label: computed(() => {
      if (done.value || (existing.value && !provider.value)) return 'Next';
      return connected.value ? 'Save and test' : 'Load models';
    }),
    busy,
    blocked,
    // An API that is saved comes back by itself.
    typed: computed(() => !done.value && (accessChanged.value || model.value.trim() !== '')),
    skip: computed(() => {
      if (done.value || (existing.value && !provider.value)) return '';
      return connection.value ? 'Go on anyway' : 'Skip';
    }),
    submit,
  }),
);
</script>

<template>
  <div data-starter-connection class="flex min-w-0 flex-col gap-3">
    <p class="m-0 text-sm text-muted">
      Which AI writes the story? It runs at a service, which gives you a key, or as a program on your own computer.
    </p>
    <p v-if="existing" data-starter-connection-existing class="m-0 text-sm">
      You already have {{ existing }}. Go on, or add another one here.
    </p>
    <div class="grid min-w-0 gap-3 sm:grid-cols-2">
      <FormField label="Provider" help="Who runs the model." name="starter-provider" :required="!existing">
        <ProviderPicker :model-value="provider?.id" chats :disabled="busy" @update:model-value="setProvider" />
      </FormField>
      <ChatGptSignIn
        v-if="provider?.signIn"
        :model-value="access.secret_name"
        error=""
        @update:model-value="access.secret_name = $event"
      />
      <FormField
        v-else-if="provider && !provider.noKey"
        label="Key"
        help="From your account page at the service. It is stored on this server and never shown again."
        :note="needsKey ? undefined : 'Only if the program asks for one.'"
        name="starter-key"
        :required="needsKey"
      >
        <UInput
          v-model="key"
          data-starter-key
          type="password"
          autocomplete="new-password"
          :placeholder="access.secret_name ? 'Saved. Type to replace it.' : 'Paste your key'"
          class="w-full"
          :disabled="busy"
        />
      </FormField>
      <ApiAddressFields v-if="provider && provider.group !== 'hosted'" :address="address" :error="fieldError" />
      <p v-if="provider?.note" class="col-span-full m-0 text-xs text-muted">{{ provider.note }}</p>
      <FormField v-if="connected" label="Model" help="What writes the replies." name="starter-model" required class="col-span-full">
        <ModelPicker v-model="model" :list="list" can-fetch />
      </FormField>
    </div>
    <p class="m-0 text-xs text-muted">Everything else about it is under Connections, also later.</p>
    <UAlert
      v-if="failure"
      data-starter-error
      color="error"
      variant="subtle"
      :title="failure"
      :description="connection ? 'The connection is saved. Correct it here, or go on and look at it later under Connections.' : undefined"
      role="alert"
    />
  </div>
</template>
