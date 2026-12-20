<script setup lang="ts">
// Auth screens (login, first-account setup, invitation accept, session
// step-up) selected by route meta authMode. Validation is UX-only; the server
// is authoritative.
import { computed, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { Button, Card, InputText, Message, Password } from 'openvue';
import { useSessionStore } from '@/stores';
import type { UiError } from '@/stores';
import { safeRedirectTarget } from '@/app/guards';
import { PASSWORD_MIN_LENGTH, passwordLengthError } from '@/app/auth-modes';
import { useAppTheme } from '@/composables/useAppTheme';

type AuthMode = 'login' | 'setup' | 'invite' | 'step_up';

const route = useRoute();
const router = useRouter();
const session = useSessionStore();
const { mode: themeMode, toggle: toggleTheme } = useAppTheme();

const mode = computed<AuthMode>(() => {
  const meta = route.meta.authMode;
  if (meta === 'setup' || meta === 'invite' || meta === 'step_up') return meta;
  return 'login';
});

const username = ref('');
const password = ref('');
const confirmPassword = ref('');
const localError = ref<string | null>(null);
const submitting = ref(false);

const token = computed(() => {
  const raw = route.params.token;
  return typeof raw === 'string' ? raw : '';
});

const heading = computed(() => {
  if (mode.value === 'setup') return 'Set up Chronicles Decree';
  if (mode.value === 'invite') return 'Accept invitation';
  if (mode.value === 'step_up') return 'Verify your session';
  return 'Log in';
});

const description = computed(() => {
  if (mode.value === 'setup') {
    return 'Create the local administrator account. Leave the password blank to auto-login on this machine; set a password to require login and allow multi-user.';
  }
  if (mode.value === 'invite') {
    return 'Choose a password to activate your account.';
  }
  if (mode.value === 'step_up') {
    return 'Your browser or network details changed since you signed in. Enter your password to verify this device and continue.';
  }
  return 'Sign in to your local Chronicles Decree library.';
});

const submitLabel = computed(() => {
  if (mode.value === 'setup') return 'Create account';
  if (mode.value === 'invite') return 'Activate account';
  if (mode.value === 'step_up') return 'Verify session';
  return 'Log in';
});

const passwordLabel = computed(() => {
  if (mode.value === 'setup') return 'Password (optional)';
  if (mode.value === 'invite') return 'New password';
  return 'Password';
});

const themeLabel = computed(() =>
  themeMode.value === 'dark' ? 'Switch to light' : 'Switch to dark',
);

function retryAfterSeconds(error: UiError): number | null {
  const details = error.details;
  if (details && typeof details === 'object' && 'retry_after' in details) {
    const value = (details as { retry_after?: unknown }).retry_after;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return null;
}

function throttleMessage(error: UiError): string | null {
  if (error.code !== 'throttled' && error.status !== 429) return null;
  const wait = retryAfterSeconds(error);
  if (wait !== null) {
    return `Too many attempts. Try again in ${Math.max(1, Math.ceil(wait))} seconds.`;
  }
  return error.message || 'Too many attempts. Try again later.';
}

const displayError = computed<string | null>(() => {
  if (localError.value) return localError.value;
  if (mode.value === 'step_up') {
    const error = session.stepUpError;
    if (!error) return null;
    const throttled = throttleMessage(error);
    if (throttled) return throttled;
    if (error.status === 401 || error.code === 'unauthorized') {
      return 'Incorrect password. Try again.';
    }
    return error.message || 'Verification failed.';
  }
  const error = session.error;
  if (!error) return null;
  const throttled = throttleMessage(error);
  if (throttled) return throttled;
  if (mode.value === 'login' && (error.status === 401 || error.code === 'unauthorized')) {
    return 'Invalid username or password.';
  }
  return error.message || 'Request failed.';
});

const busy = computed(
  () => submitting.value || session.loading || session.stepUpBusy === true,
);

watch(
  () => route.fullPath,
  () => {
    localError.value = null;
    password.value = '';
    confirmPassword.value = '';
    session.clearError();
    session.clearStepUpError();
  },
);

watch([username, password, confirmPassword], () => {
  if (localError.value) localError.value = null;
  if (session.error) session.clearError();
  if (mode.value === 'step_up' && session.stepUpError) session.clearStepUpError();
});

function validate(): string | null {
  if (mode.value === 'step_up') {
    if (password.value.length === 0) return 'Enter a password.';
    return null;
  }
  if (mode.value !== 'invite' && username.value.trim().length === 0) {
    return 'Enter a username.';
  }
  if (mode.value === 'invite' && token.value.length === 0) {
    return 'This invitation link is missing its token.';
  }
  if (mode.value === 'login') {
    if (password.value.length === 0) return 'Enter a password.';
    return null;
  }
  if (mode.value === 'setup' && password.value.length === 0) {
    if (confirmPassword.value.length > 0) {
      return 'Enter a password or leave both password fields blank.';
    }
    return null;
  }
  if (password.value.length === 0) return 'Enter a password.';
  const lengthError = passwordLengthError(password.value);
  if (lengthError) return lengthError;
  if (password.value !== confirmPassword.value) return 'Passwords do not match.';
  return null;
}

function waitForAuthenticated(timeoutMs = 2000): Promise<boolean> {
  if (session.authenticated) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let stopWatch: (() => void) | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (value: boolean): void => {
      if (settled) return;
      settled = true;
      stopWatch?.();
      if (timer !== null) clearTimeout(timer);
      resolve(value);
    };
    stopWatch = watch(
      () => session.authenticated,
      (value) => {
        if (value) finish(true);
      },
    );
    timer = setTimeout(() => finish(session.authenticated), timeoutMs);
  });
}

async function navigateAfterAuth(): Promise<void> {
  const target = safeRedirectTarget(route.query.redirect);
  try {
    await router.replace(target);
  } catch (err) {
    localError.value = err instanceof Error ? err.message : 'Unable to open the app after sign-in.';
  }
}

async function submit(): Promise<void> {
  if (busy.value) return;
  localError.value = validate();
  if (localError.value) return;
  session.clearError();
  if (mode.value === 'step_up') session.clearStepUpError();
  submitting.value = true;
  if (mode.value === 'step_up') {
    const verified = await session.submitStepUp(password.value);
    if (!verified) {
      submitting.value = false;
      return;
    }
    const authed = await waitForAuthenticated();
    submitting.value = false;
    if (!authed) {
      localError.value =
        session.stepUpError?.message ?? 'Verified, but the session did not resume. Try again.';
      return;
    }
    await navigateAfterAuth();
    return;
  }
  let me = null;
  if (mode.value === 'login') {
    me = await session.login(username.value.trim(), password.value);
  } else if (mode.value === 'setup') {
    // Blank optional password is passed as ''; the store omits it from the body.
    me = await session.setup(username.value.trim(), password.value);
  } else {
    me = await session.inviteAccept(token.value, password.value);
  }
  if (!me) {
    submitting.value = false;
    return;
  }
  const authed = await waitForAuthenticated();
  submitting.value = false;
  if (!authed) {
    localError.value =
      session.error?.message ?? 'Signed in, but the session did not become ready. Try again.';
    return;
  }
  await navigateAfterAuth();
}

async function useDifferentAccount(): Promise<void> {
  if (busy.value) return;
  submitting.value = true;
  try {
    const ok = await session.logout();
    if (!ok) {
      localError.value = session.error?.message ?? 'Unable to sign out. Try again.';
      return;
    }
    localError.value = null;
    session.clearStepUpError();
    await router.replace('/login');
  } catch (err) {
    localError.value = err instanceof Error ? err.message : 'Unable to sign out.';
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="auth-page u-col">
    <div class="auth-inner u-col u-gap-3">
      <div class="u-flex" style="align-items: center; justify-content: space-between">
        <div class="u-col">
          <strong style="font-size: 1.125rem">Chronicles Decree</strong>
          <span class="u-muted" style="font-size: 0.875rem">Local-first long-form chat</span>
        </div>
        <Button
          text
          size="small"
          :label="themeLabel"
          aria-label="Toggle light or dark theme"
          @click="toggleTheme"
        />
      </div>

      <Card>
        <template #title>{{ heading }}</template>
        <template #content>
          <form class="u-col u-gap-3" novalidate @submit.prevent="submit">
            <p class="u-muted" style="margin: 0">{{ description }}</p>

            <Message
              v-if="mode === 'login' && session.needsSetup"
              severity="info"
              :closable="false"
            >
              First-time setup is required.
              <RouterLink to="/setup">Set up the first account</RouterLink>
            </Message>

            <div v-if="mode !== 'invite' && mode !== 'step_up'" class="u-col u-gap-1">
              <label for="auth-username">Username</label>
              <InputText
                id="auth-username"
                v-model="username"
                name="username"
                autocomplete="username"
                placeholder="admin"
                :disabled="busy"
                autofocus
                style="width: 100%"
              />
            </div>

            <div class="u-col u-gap-1">
              <label for="auth-password">{{ passwordLabel }}</label>
              <Password
                v-model="password"
                inputId="auth-password"
                name="password"
                :feedback="false"
                toggleMask
                :disabled="busy"
                :inputProps="{
                  autocomplete:
                    mode === 'login' || mode === 'step_up' ? 'current-password' : 'new-password',
                }"
                style="width: 100%"
              />
              <small v-if="mode === 'setup'" class="u-muted">
                Leave blank to auto-login on this machine; set a password to require login and
                allow multi-user. At least {{ PASSWORD_MIN_LENGTH }} characters when set.
              </small>
              <small v-else-if="mode === 'invite'" class="u-muted">
                At least {{ PASSWORD_MIN_LENGTH }} characters.
              </small>
            </div>

            <div v-if="mode === 'setup' || mode === 'invite'" class="u-col u-gap-1">
              <label for="auth-confirm-password">Confirm password</label>
              <Password
                v-model="confirmPassword"
                inputId="auth-confirm-password"
                name="confirm-password"
                :feedback="false"
                toggleMask
                :disabled="busy"
                :inputProps="{ autocomplete: 'new-password' }"
                style="width: 100%"
              />
            </div>

            <Message v-if="displayError" severity="error" :closable="false" role="alert">
              {{ displayError }}
            </Message>

            <Button
              type="submit"
              :label="submitLabel"
              :loading="submitting"
              :disabled="busy"
              fluid
            />

            <Button
              v-if="mode === 'step_up'"
              type="button"
              label="Use a different account"
              severity="secondary"
              text
              :disabled="busy"
              fluid
              @click="useDifferentAccount"
            />
          </form>
        </template>
      </Card>
    </div>
  </div>
</template>

<style scoped>
.auth-page {
  height: 100%;
  overflow-y: auto;
  align-items: center;
  padding: 1.5rem;
}
.auth-inner {
  width: min(26rem, 100%);
  margin-block: auto;
}
</style>
