<script setup lang="ts">
// Access of a ChatGPT plan API: which signed-in account pays, signing in and
// out. OpenAI's page sends the browser back to 127.0.0.1, so the sign-in ends by
// itself only on the server's own computer; elsewhere the user pastes that
// page's address. Wording follows OpenAI's guidelines (server/docs/chatgpt-plan.md).
import { computed, onBeforeUnmount, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import ULink from '@nuxt/ui/components/Link.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import { useToast } from '@nuxt/ui/composables/useToast';
import FormField from '@/components/container/FormField.vue';
import { useSettingsStore } from '@/stores';
import type { ChatGPTAttemptResponse } from '@/contracts/wire.generated';

const props = defineProps<{ modelValue: string; error?: string }>();
const emit = defineEmits<{ 'update:modelValue': [name: string] }>();

const USAGE_PAGE = 'https://chatgpt.com/settings/usage';
const LOOK_EVERY_MS = 1500;

const settings = useSettingsStore();
const toast = useToast();

const account = computed(() => settings.chatgptSignIns.find((each) => each.secret_name === props.modelValue));
const ready = computed(() => account.value?.signed_in === true && account.value.plan_allowed);
const accountItems = computed(() =>
  settings.chatgptSignIns.map((each) => ({
    label: `${each.email || 'ChatGPT account'}${each.signed_in ? '' : ' (signed out)'}`,
    value: each.secret_name,
  })),
);

const attempt = ref<ChatGPTAttemptResponse | null>(null);
const busy = ref(false);
const failure = ref('');
const address = ref('');
const pasting = ref(false);
const showPaste = computed(() => attempt.value !== null && (pasting.value || !attempt.value.same_computer));
let timer: ReturnType<typeof setTimeout> | undefined;

function stop(): void {
  clearTimeout(timer);
  attempt.value = null;
  address.value = '';
  pasting.value = false;
}
onBeforeUnmount(() => clearTimeout(timer));

/** name renews an earlier sign-in, '' is for another account. */
async function start(name: string): Promise<void> {
  // Opened with the click: a window opened after the answer would be blocked.
  const page = window.open('', '_blank');
  if (page) page.opener = null;
  stop();
  failure.value = '';
  busy.value = true;
  const result = await settings.startChatgptSignIn(name);
  busy.value = false;
  if (!result.ok) {
    page?.close();
    failure.value = result.error.message;
    return;
  }
  attempt.value = result.value;
  if (page) page.location.href = result.value.url;
  lookAgain();
}

function lookAgain(): void {
  clearTimeout(timer);
  timer = setTimeout(async () => {
    const id = attempt.value?.id;
    if (!id) return;
    const result = await settings.chatgptAttempt(id);
    if (attempt.value?.id !== id) return;
    if (result.ok) take(result.value);
    else if (result.error.code === 'not_found') fail(result.error.message);
    else lookAgain(); // the connection to the server may come back
  }, LOOK_EVERY_MS);
}

function fail(message: string): void {
  stop();
  failure.value = message;
}

function take(next: ChatGPTAttemptResponse): void {
  if (next.state === 'waiting') return lookAgain();
  if (next.state === 'failed') return fail(next.error);
  stop();
  failure.value = '';
  emit('update:modelValue', next.secret_name);
  if (settings.chatgptSignIns.some((each) => each.secret_name === next.secret_name && each.plan_allowed)) {
    toast.add({
      title: "You're using your ChatGPT plan",
      description: "Chats through this API count toward your plan's limits, together with ChatGPT itself.",
      duration: 0,
      actions: [{ label: 'Got it' }],
    });
  }
}

async function paste(): Promise<void> {
  const id = attempt.value?.id;
  if (!id || !address.value.trim()) return;
  busy.value = true;
  const result = await settings.finishChatgptSignIn(id, address.value);
  busy.value = false;
  if (attempt.value?.id !== id) return;
  failure.value = result.ok ? '' : result.error.message;
  if (result.ok) take(result.value);
}

function cancel(): void {
  if (attempt.value) void settings.cancelChatgptSignIn(attempt.value.id);
  stop();
  failure.value = '';
}

async function signOut(): Promise<void> {
  const name = props.modelValue;
  busy.value = true;
  const result = await settings.signOutChatgpt(name);
  busy.value = false;
  if (!result.ok) {
    failure.value = result.error.message;
    return;
  }
  // An account no saved API uses is forgotten.
  if (!settings.chatgptSignIns.some((each) => each.secret_name === name)) emit('update:modelValue', '');
  toast.add(
    result.value.confirmed
      ? { title: 'Signed out of ChatGPT' }
      : {
          title: 'Signed out here only',
          description: 'ChatGPT could not be told. Disconnect this app in the settings of ChatGPT.',
          color: 'warning',
        },
  );
}
</script>

<template>
  <FormField
    label="ChatGPT account"
    name="secret_name"
    help="Whose plan pays. You sign in on OpenAI's own page; this app never sees your password. A plan is for its owner only, and a sign-in not used for 30 days ends."
    :error="failure || props.error || undefined"
  >
    <div data-chatgpt-sign-in class="flex min-w-0 flex-col gap-2">
      <USelect
        v-if="accountItems.length"
        data-chatgpt-account
        :items="accountItems"
        :model-value="props.modelValue || undefined"
        placeholder="Choose an account"
        aria-label="ChatGPT account"
        class="w-full"
        @update:model-value="(next) => emit('update:modelValue', String(next))"
      />
      <template v-if="attempt">
        <p class="m-0 text-sm" role="status">
          Sign in on the page that opened.
          <ULink :to="attempt.url" target="_blank" external class="font-medium text-primary">Open it again</ULink>
        </p>
        <template v-if="showPaste">
          <p class="m-0 text-xs text-muted">
            After signing in, the browser shows a page that cannot be opened. Copy its whole address, which starts with
            http://127.0.0.1, and paste it here.
          </p>
          <div class="flex min-w-0 items-center gap-2">
            <UInput
              v-model="address"
              data-chatgpt-address
              placeholder="http://127.0.0.1..."
              aria-label="Address of the page after signing in"
              autocomplete="off"
              class="min-w-0 flex-1"
              @keydown.enter.prevent="paste"
            />
            <UButton
              data-chatgpt-finish
              label="Finish"
              color="neutral"
              variant="outline"
              class="touch-target shrink-0"
              :loading="busy"
              :disabled="!address.trim()"
              @click="paste"
            />
          </div>
        </template>
        <div class="flex flex-wrap items-center gap-x-3">
          <UButton
            v-if="!showPaste"
            data-chatgpt-paste
            label="The page could not be opened"
            size="xs"
            color="neutral"
            variant="link"
            class="touch-target px-0"
            @click="pasting = true"
          />
          <UButton
            data-chatgpt-cancel
            label="Cancel"
            size="xs"
            color="neutral"
            variant="link"
            class="touch-target px-0"
            @click="cancel"
          />
        </div>
      </template>
      <template v-else>
        <p v-if="ready" data-chatgpt-ready class="m-0 text-xs text-muted">
          Using ChatGPT plan.
          <ULink :to="USAGE_PAGE" target="_blank" external class="font-medium text-primary">Manage usage</ULink>
        </p>
        <p v-else-if="account?.signed_in" class="m-0 text-xs text-warning" role="status">
          ChatGPT was not allowed to use your plan here. Sign in again and allow it.
        </p>
        <div class="flex flex-wrap items-center gap-2">
          <UButton
            v-if="!ready"
            data-chatgpt-start
            label="Continue with ChatGPT"
            class="touch-target"
            :loading="busy"
            @click="start(props.modelValue)"
          />
          <UButton
            v-if="props.modelValue"
            data-chatgpt-add
            label="Add account"
            color="neutral"
            variant="outline"
            class="touch-target"
            :disabled="busy"
            @click="start('')"
          />
          <UButton
            v-if="account?.signed_in"
            data-chatgpt-sign-out
            label="Sign out"
            color="neutral"
            variant="outline"
            class="touch-target"
            :disabled="busy"
            @click="signOut"
          />
        </div>
      </template>
    </div>
  </FormField>
</template>
