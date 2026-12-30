<script setup lang="ts">
// Minimal auth screens (login, first-account setup, invitation accept, session
// step-up) selected by route meta authMode; validation here is UX-only and the
// server remains authoritative. Session state changes drive post-auth
// navigation through the App shell watch.
import { computed, onScopeDispose, ref, watch } from 'vue';
import { useEventListener } from '@vueuse/core';
import { RouterLink, useRoute } from 'vue-router';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UForm from '@nuxt/ui/components/Form.vue';
import FormField from '@/components/container/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UProgress from '@nuxt/ui/components/Progress.vue';
import UMain from '@nuxt/ui/components/Main.vue';
import { useStepUpAccountSwitch } from '@/composables/use-step-up-account';
import { PASSWORD_MIN_LENGTH, passwordLengthError } from '@/stores/auth-modes';
import ServerChoices from '@/components/server-setup/ServerChoices.vue';
import { answersNow, settingsPatch, suggested } from '@/components/server-setup/server-setup';
import type { ServerAnswers, ServerUse } from '@/components/server-setup/server-setup';
import { plainConnectionError, throttleRetryMessage } from '@/stores/helpers';
import { useSessionStore } from '@/stores';

type AuthMode = 'login' | 'setup' | 'invite' | 'step_up';

const route = useRoute();
const session = useSessionStore();
const {
  submitting: accountSwitching,
  error: accountSwitchError,
  useDifferentAccount: switchAccount,
  clearError: clearAccountSwitchError,
} = useStepUpAccountSwitch();

const mode = computed<AuthMode>(() => {
  const meta = route.meta.authMode;
  if (meta === 'setup' || meta === 'invite' || meta === 'step_up') return meta;
  return 'login';
});

// The first account gets the usual name filled in; as a placeholder it only looked like it.
const username = ref(mode.value === 'setup' ? 'admin' : '');
const password = ref('');
const confirmPassword = ref('');
const setupCode = ref('');
// A client on another machine (or a container port) must prove it can read the
// server log.
const codeRequired = computed(() => mode.value === 'setup' && session.setupCodeRequired === true);
/** The server's part of the first setup; an old server answer without it asks nothing. */
const server = computed(() => (mode.value === 'setup' ? session.serverSetup : null));
const answers = ref<ServerAnswers | null>(null);
const serverUse = ref<ServerUse>('alone');
watch(
  server,
  (setup) => {
    if (setup && !answers.value) {
      const { reach } = answersNow(setup);
      answers.value = { ...suggested('alone', setup), reach };
    }
  },
  { immediate: true },
);
/** From outside the home network nobody gets in without one. */
const passwordRequired = computed(() => codeRequired.value && session.serverSetup?.password_needed !== false);
const localError = ref<string | null>(null);
const submitting = ref(false);

const token = computed(() => {
  const raw = route.params.token;
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' ? value : '';
});

/**
 * No password is set, and only the server computer and the home network get in
 * without one. Whoever still sees the login came from elsewhere, or through a
 * name the server cannot tell from a website's.
 */
const noPassword = computed(() => mode.value === 'login' && session.autoLogin === true);
/** What to open on the server computer; the plain port, when this page came over it. */
const localUrl = window.location.protocol === 'http:' && window.location.port ? `http://localhost:${window.location.port}` : '';

async function checkAgain(): Promise<void> {
  submitting.value = true;
  await session.refreshStatus();
  submitting.value = false;
}

/** Signed in, waiting for the profile: said only when it takes a moment. */
const openingShown = ref(false);
const openingSlow = ref(false);
/** Signed in, but the server says the account's data cannot be opened. */
const openFailure = ref<string | null>(null);
let openingTimers: ReturnType<typeof setTimeout>[] = [];
watch(
  () => session.opening,
  (opening, was) => {
    openingTimers.forEach(clearTimeout);
    openingTimers = [];
    openingShown.value = openingSlow.value = false;
    openFailure.value = null;
    if (!opening) {
      const failure = session.state === 'authenticated' ? null : session.statusError;
      if (was && failure) openFailure.value = plainConnectionError(failure);
      return;
    }
    openingTimers = [
      setTimeout(() => (openingShown.value = true), 500),
      setTimeout(() => (openingSlow.value = true), 3_000),
    ];
  },
  { immediate: true },
);
onScopeDispose(() => openingTimers.forEach(clearTimeout));

// Another browser may have finished the setup meanwhile.
useEventListener(window, 'focus', () => {
  if (mode.value === 'setup' && !busy.value) session.askAgain();
});

const heading = computed(() => {
  if (openingShown.value) return 'Opening the app';
  if (openFailure.value) return 'The app cannot be opened';
  if (noPassword.value) return 'A password is needed here';
  if (mode.value === 'setup') return 'Set up Chronicles Decree';
  if (mode.value === 'invite') return 'Accept invitation';
  if (mode.value === 'step_up') return 'Verify your session';
  return 'Log in';
});

const passwordlessStepUp = computed(
  () => mode.value === 'step_up' && session.stepUpPasswordRequired === false,
);

const description = computed(() => {
  if (codeRequired.value) {
    return passwordRequired.value
      ? 'Create the administrator account. You are not on the server machine, so enter the setup code and choose a password.'
      : 'Create the administrator account. You are not on the server machine, so enter the setup code.';
  }
  if (mode.value === 'setup') {
    return 'You are the administrator. Without a password, the app signs you in by itself.';
  }
  if (mode.value === 'invite') return 'Choose a password to activate your account.';
  if (mode.value === 'step_up') {
    return passwordlessStepUp.value
      ? 'Your browser or network details changed since you signed in. Verify this device to continue.'
      : 'Your browser or network details changed since you signed in. Enter your password to verify this device and continue.';
  }
  if (route.query.inactive) return 'You were logged out because nobody used the app for a while. Your data was removed from this browser.';
  return 'Log in to your local Chronicles Decree library.';
});

const submitLabel = computed(() => {
  if (mode.value === 'setup') return 'Create account';
  if (mode.value === 'invite') return 'Activate account';
  if (mode.value === 'step_up') return 'Verify session';
  return 'Log in';
});

const passwordLabel = computed(() => {
  if (passwordRequired.value) return 'Password';
  if (mode.value === 'setup') return 'Password (optional)';
  if (mode.value === 'invite') return 'New password';
  if (passwordlessStepUp.value) return 'Password (optional)';
  return 'Password';
});

const displayError = computed<string | null>(() => {
  if (localError.value) return localError.value;
  if (accountSwitchError.value) return accountSwitchError.value;
  const error = mode.value === 'step_up' ? session.stepUpError : session.error;
  if (!error) return null;
  return throttleRetryMessage(error) ?? plainConnectionError(error);
});

const busy = computed(
  () =>
    submitting.value ||
    session.opening ||
    accountSwitching.value ||
    session.loading ||
    session.stepUpBusy === true,
);

watch([username, password, confirmPassword, setupCode, answers], () => {
  if (localError.value) localError.value = null;
  if (accountSwitchError.value) clearAccountSwitchError();
  if (session.error) session.clearError();
  if (mode.value === 'step_up' && session.stepUpError) session.clearStepUpError();
});

function validate(): string | null {
  // Step-up validation is owned by the session store (submitStepUp).
  if (mode.value === 'step_up') return null;
  if (mode.value !== 'invite' && username.value.trim().length === 0) return 'Enter a username.';
  if (mode.value === 'invite' && token.value.length === 0) {
    return 'This invitation link is missing its token.';
  }
  if (mode.value === 'login') {
    return password.value.length === 0 ? 'Enter a password.' : null;
  }
  if (codeRequired.value && setupCode.value.trim().length === 0) {
    return "Enter the setup code from the server's log.";
  }
  if (mode.value === 'setup' && !passwordRequired.value && password.value.length === 0) {
    if (confirmPassword.value.length > 0) {
      return 'Enter a password or leave both password fields blank.';
    }
    return null;
  }
  if (password.value.length === 0) {
    return 'Enter a password.';
  }
  const lengthError = passwordLengthError(password.value);
  if (lengthError) return lengthError;
  if (password.value !== confirmPassword.value) return 'Passwords do not match.';
  return null;
}

async function useDifferentAccount(): Promise<void> {
  if (busy.value) return;
  await switchAccount();
}

async function submit(): Promise<void> {
  if (busy.value) return;
  localError.value = validate();
  if (localError.value) return;
  session.clearError();
  submitting.value = true;
  try {
    if (mode.value === 'step_up') {
      await session.submitStepUp(password.value);
    } else if (mode.value === 'login') {
      await session.login(username.value.trim(), password.value);
    } else if (mode.value === 'setup') {
      const settings = answers.value && server.value ? settingsPatch(answers.value, server.value) : {};
      await session.setup(
        username.value.trim(),
        password.value,
        codeRequired.value ? setupCode.value.trim() : '',
        settings,
      );
    } else {
      await session.inviteAccept(token.value, password.value);
    }
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <UMain data-view="auth" class="flex min-h-dvh items-center justify-center overflow-y-auto p-6">
    <div class="flex w-full flex-col gap-3" :class="answers ? 'max-w-4xl' : 'max-w-sm'">
      <div class="flex flex-col">
        <span class="text-heading-sm font-semibold text-highlighted">Chronicles Decree</span>
        <span class="text-sm text-muted">Local-first long-form chat</span>
      </div>

      <UCard :title="heading" :as="{ title: 'h1' }">
        <!-- AuthView owns mode validation and busy state; UForm owns presentation
             and the submit event, with no additional schema or state. -->
        <div v-if="openingShown" data-auth-opening class="flex flex-col gap-3 text-sm" aria-live="polite">
          <UProgress />
          <p class="m-0">
            {{ mode === 'setup' ? 'Your account is ready.' : 'You are logged in.' }} The app opens by itself in a moment.
          </p>
          <p v-if="openingSlow" data-auth-opening-slow class="m-0 text-muted">
            This takes longer than usual.
            <template v-if="answers?.reach === 'network'">
              If your computer asks whether the app may use your network, answer that first.
            </template>
          </p>
        </div>
        <div v-else-if="openFailure" data-auth-open-failure class="flex flex-col gap-3 text-sm">
          <UAlert color="error" variant="subtle" :description="openFailure" role="alert" />
          <UButton
            type="button"
            label="Try again"
            :loading="submitting"
            :disabled="busy"
            class="touch-target"
            block
            @click="checkAgain"
          />
        </div>
        <div v-else-if="noPassword" data-auth-no-password class="flex flex-col gap-3 text-sm">
          <p class="m-0">
            This app has no password, and without one it opens only on its own computer and in the home network. You came
            from somewhere else, or through an address the app does not know. To use it here:
          </p>
          <ol class="m-0 flex list-decimal flex-col gap-1 pl-5">
            <li>
              On the app's computer, open
              <strong v-if="localUrl" class="break-all">{{ localUrl }}</strong>
              <template v-else>the app with its localhost address</template>.
            </li>
            <li>Go to Settings, Account, and set a password. The username is there too.</li>
            <li>Come back here and log in with both.</li>
          </ol>
          <UAlert v-if="displayError" color="error" variant="subtle" :title="displayError" role="alert" />
          <UButton
            type="button"
            data-auth-check-again
            label="I have set a password"
            :loading="submitting"
            :disabled="busy"
            class="touch-target"
            block
            @click="checkAgain"
          />
        </div>
        <UForm v-else class="flex flex-col gap-3" novalidate :validate-on="[]" :loading-auto="false" :transform="false" @submit="submit">
          <div :class="answers ? 'grid min-w-0 gap-x-8 gap-y-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]' : 'contents'">
          <div class="flex min-w-0 flex-col gap-3">
          <h2 v-if="answers" class="m-0 text-base font-semibold text-highlighted">Your account</h2>
          <p class="text-sm text-muted">{{ description }}</p>

          <p
            v-if="passwordlessStepUp"
            data-auth-step-up-passwordless
            class="text-sm text-muted"
          >
            This account has no password set; leave the field empty and verify to continue.
          </p>

          <p v-if="mode === 'login' && session.needsSetup" class="text-sm text-muted">
            First-time setup is required.
            <RouterLink to="/setup" class="underline">Set up the first account</RouterLink>
          </p>

          <FormField v-if="mode !== 'invite' && mode !== 'step_up'" label="Username">
            <UInput
              v-model="username"
              name="username"
              autocomplete="username"
              :disabled="busy"
              autofocus
              class="w-full"
            />
          </FormField>

          <FormField
            v-if="codeRequired"
            label="Setup code"
            description="Printed in the server's log while no account exists. It changes at each start."
          >
            <UInput
              v-model="setupCode"
              data-auth-setup-code
              name="setup-code"
              autocomplete="one-time-code"
              spellcheck="false"
              :disabled="busy"
              class="touch-target w-full"
            />
          </FormField>

          <FormField
            :label="passwordLabel"
            :description="
              passwordRequired
                ? `At least ${PASSWORD_MIN_LENGTH} characters.`
                : mode === 'setup'
                ? `At least ${PASSWORD_MIN_LENGTH} characters when set.`
                : mode === 'invite'
                  ? `At least ${PASSWORD_MIN_LENGTH} characters.`
                  : undefined
            "
          >
            <UInput
              v-model="password"
              type="password"
              name="password"
              :placeholder="mode === 'step_up' ? 'Password' : undefined"
              :autocomplete="mode === 'login' || mode === 'step_up' ? 'current-password' : 'new-password'"
              :disabled="busy"
              class="touch-target w-full"
            />
          </FormField>

          <FormField v-if="mode === 'setup' || mode === 'invite'" label="Confirm password">
            <UInput
              v-model="confirmPassword"
              type="password"
              name="confirm-password"
              autocomplete="new-password"
              :disabled="busy"
              class="w-full"
            />
          </FormField>

          </div>
          <section v-if="server && answers" aria-labelledby="auth-server-heading" class="flex min-w-0 flex-col gap-3">
            <h2 id="auth-server-heading" class="m-0 text-base font-semibold text-highlighted">This server</h2>
            <p class="m-0 text-sm text-muted">These fit most people. All of it can be changed later under Server.</p>
            <ServerChoices
              v-model="answers"
              v-model:use="serverUse"
              :setup="server"
              :has-password="password.length > 0"
              :disabled="busy"
            />
          </section>
          </div>

          <UAlert v-if="displayError" color="error" variant="subtle" :title="displayError" role="alert" />

          <UButton
            type="submit"
            :label="submitLabel"
            :loading="submitting"
            :disabled="busy"
            class="touch-target"
            block
          />

          <UButton
            v-if="mode === 'step_up'"
            type="button"
            data-auth-different-account
            label="Use a different account"
            color="neutral"
            variant="ghost"
            :loading="accountSwitching"
            :disabled="busy"
            class="touch-target"
            block
            @click="useDifferentAccount"
          />
        </UForm>
      </UCard>
    </div>
  </UMain>
</template>
