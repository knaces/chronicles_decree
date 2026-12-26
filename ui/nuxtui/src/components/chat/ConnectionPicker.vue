<script setup lang="ts">
// Chat connection quick switch for the composer. Shows the chat connection
// override select (inherit the profile Normal chat role default or pick a chat
// connection), locks while a text generation is active, reports change failures
// inline, and renders missing/invalid guidance with a link to the right
// Connections destination. Never silent-substitutes a connection.
import { computed, onMounted, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import ULink from '@nuxt/ui/components/Link.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import { icons } from '@/design/icons';
import { errorMessage } from '@/shared/errors';
import { useChatStore, useSettingsStore } from '@/stores';
import {
  connectionGuide,
  quickSwitchOptions,
  resolveChatConnection,
} from './connection-helpers';

const props = withDefaults(defineProps<{ compact?: boolean }>(), { compact: false });

const chat = useChatStore();
const settings = useSettingsStore();

// Reka Select forbids an empty-string item value; the inherit option uses a
// sentinel here and maps back to `null` (clear override) on change.
const INHERIT_VALUE = '__inherit_connection__';

const changeError = ref<string | null>(null);
const changing = ref(false);

const chatConnectionList = computed(() => settings.chatConnections);
const profileDefaultConnection = computed(() => {
  const id = chat.normalChatDefaultConnectionId;
  if (!id) return null;
  return settings.connections.find((connection) => connection.id === id) ?? null;
});
const textJobActive = computed(() =>
  (chat.textJobs ?? []).some((job) => job.state === 'queued' || job.state === 'running'),
);
const resolution = computed(() =>
  resolveChatConnection({
    overrideId: chat.connectionOverrideId,
    profileDefaultId: chat.normalChatDefaultConnectionId,
    connections: settings.connections,
    settingsLoaded: settings.loaded,
    textJobActive: textJobActive.value,
  }),
);
const options = computed(() =>
  quickSwitchOptions(chatConnectionList.value, profileDefaultConnection.value),
);
const selectItems = computed(() =>
  options.value.map((option) => ({
    label: option.label,
    value: option.value === '' ? INHERIT_VALUE : option.value,
  })),
);
const modelValue = computed(() => {
  const override = chat.connectionOverrideId ?? '';
  return override.length > 0 ? override : INHERIT_VALUE;
});
const guide = computed(() => connectionGuide(resolution.value.validity));
const selectDisabled = computed(() => resolution.value.locked || changing.value);
const placeholder = computed(() =>
  resolution.value.locked ? 'Connection locked' : 'Connection',
);

watch(modelValue, () => {
  if (changeError.value) changeError.value = null;
});

async function onSelect(value: unknown): Promise<void> {
  if (resolution.value.locked || changing.value) return;
  const raw = typeof value === 'string' ? value : '';
  const next = raw.length > 0 && raw !== INHERIT_VALUE ? raw.trim() : '';
  if (next === (chat.connectionOverrideId ?? '')) return;
  changing.value = true;
  changeError.value = null;
  let ok = false;
  try {
    ok = await chat.setConnection(next.length > 0 ? next : null);
  } catch (err) {
    changeError.value = errorMessage(err, 'Could not change connection.');
  } finally {
    changing.value = false;
  }
  if (!ok && !changeError.value) {
    changeError.value = chat.error?.message ?? 'Could not change connection.';
  }
}

onMounted(() => {
  void settings.ensureLoaded();
});
</script>

<template>
  <div
    class="flex min-w-0 flex-col gap-1"
    :class="props.compact ? 'min-w-0 max-w-96' : ''"
    data-connection-picker
    :data-compact="props.compact ? 'true' : 'false'"
  >
    <USelectMenu
      type="button"
      :model-value="modelValue"
      value-key="value"
      :items="selectItems"
      :disabled="selectDisabled"
      :loading="changing"
      :placeholder="placeholder"
      :aria-label="props.compact ? 'Chat connection quick switch' : 'Chat connection'"
      :title="resolution.lockReason ?? 'Chat connection override (saved for this chat)'"
      :size="props.compact ? 'sm' : 'md'"
      :variant="props.compact ? 'ghost' : 'outline'"
      :class="props.compact ? 'touch-target min-w-0 max-w-64' : 'w-full'"
      @update:model-value="onSelect"
    />

    <p
      v-if="resolution.locked"
      :class="props.compact ? 'sr-only' : 'text-meta text-muted'"
      role="status"
    >
      {{ resolution.lockReason }}
    </p>

    <div v-if="resolution.warning" class="min-w-0 text-meta text-muted">
      <template v-if="props.compact">
        <div class="flex min-w-0 flex-wrap items-center gap-1" role="alert">
          <UIcon :name="icons.warning" class="size-3.5 shrink-0 text-warning" aria-hidden="true" />
          <span>{{ resolution.warning }}</span>
          <ULink
            v-if="guide"
            :to="guide.to"
            :active="true"
            class="shrink-0 underline"
          >
            {{ guide.label }}
          </ULink>
        </div>
      </template>
      <UAlert
        v-else
        color="warning"
        variant="subtle"
        :icon="icons.warning"
        :title="resolution.warning"
        role="alert"
        data-connection-warning
      >
        <template v-if="guide" #description>
          <ULink :to="guide.to" :active="true" class="underline">{{ guide.label }}</ULink>
        </template>
      </UAlert>
    </div>

    <UAlert
      v-if="changeError"
      color="error"
      variant="subtle"
      :title="changeError"
      role="alert"
      data-connection-change-error
    />
  </div>
</template>
