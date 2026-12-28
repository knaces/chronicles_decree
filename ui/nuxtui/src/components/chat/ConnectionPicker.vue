<script setup lang="ts">
// Chat connection quick switch for the composer: which connection writes in this
// chat. The compact one below the message box leaves out what the user took off
// that list; the others show every chat connection. Locks while a text generation is active, reports change failures
// inline, and renders missing/invalid guidance with a link to the right
// Connections destination. Never silent-substitutes a connection.
import { computed, onMounted, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import ULink from '@nuxt/ui/components/Link.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import { useConnectionList } from '@/composables/connection-list';
import { icons } from '@/design/icons';
import { errorMessage } from '@/shared/errors';
import { apiDisplayName, chatSettingValue, useChatStore, useSettingsStore } from '@/stores';
import {
  connectionGuide,
  connectionName,
  quickSwitchItems,
  resolveChatConnection,
  shortTemperature,
} from './connection-helpers';

const props = withDefaults(defineProps<{ compact?: boolean }>(), { compact: false });

const chat = useChatStore();
const settings = useSettingsStore();

const changeError = ref<string | null>(null);
const changing = ref(false);

const { ordered, cacheGroups, inQuickList } = useConnectionList();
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
const modelValue = computed(() => resolution.value.connection?.id);
const selectItems = computed(() => {
  const ownSize = chatSettingValue(chat.settings, 'context.settings.max_tokens');
  return quickSwitchItems({
    connections: ordered.value.filter(
      ({ id }) => !props.compact || id === modelValue.value || inQuickList(id),
    ),
    current: resolution.value.connection,
    cacheGroups: cacheGroups.value,
    chatContextSize: typeof ownSize === 'number' ? ownSize : null,
    apiName: (id) => {
      const api = settings.apis.find((row) => row.id === id);
      return api ? apiDisplayName(api) : '';
    },
  });
});
/** What the button says. */
const chosen = computed(() => {
  const connection = resolution.value.connection;
  if (!connection) return null;
  const name = connectionName(connection);
  return {
    name,
    model: connection.model.trim() === name ? '' : connection.model.trim(),
    temperature: shortTemperature(connection),
  };
});
const buttonTitle = computed(() => {
  const { name, model, temperature } = chosen.value ?? {};
  const about = [model, temperature && `${temperature} (T is the temperature)`].filter(Boolean).join(', ');
  return name
    ? `${name} writes in this chat${about ? `: ${about}` : ''}`
    : 'The connection that writes in this chat';
});
const guide = computed(() => connectionGuide(resolution.value.validity));
const selectDisabled = computed(() => resolution.value.locked || changing.value);
const placeholder = computed(() =>
  resolution.value.locked ? 'Connection locked' : 'Pick a connection',
);

watch(modelValue, () => {
  if (changeError.value) changeError.value = null;
});

async function onSelect(value: unknown): Promise<void> {
  if (resolution.value.locked || changing.value) return;
  const next = typeof value === 'string' ? value.trim() : '';
  if (!next || next === chat.connectionOverrideId) return;
  changing.value = true;
  changeError.value = null;
  let ok = false;
  try {
    ok = await chat.setConnection(next);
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
      :filter-fields="['label', 'temperature', 'description']"
      :disabled="selectDisabled"
      :loading="changing"
      :aria-label="props.compact ? 'Chat connection quick switch' : 'Chat connection'"
      :title="resolution.lockReason ?? buttonTitle"
      :size="props.compact ? 'sm' : 'md'"
      :variant="props.compact ? 'ghost' : 'outline'"
      :class="props.compact ? 'touch-target min-w-0 max-w-96 max-[400px]:shrink-0' : 'w-full'"
      :icon="props.compact ? icons.plug : undefined"
      :ui="props.compact ? { leading: 'min-[400px]:hidden', base: 'min-[400px]:ps-2.5' } : undefined"
      @update:model-value="onSelect"
    >
      <template #default>
        <!-- Short of room the model gives way, before the name and temperature. -->
        <span
          v-if="chosen"
          data-connection-chosen
          class="flex min-w-0 items-baseline gap-1.5"
          :class="props.compact ? 'max-[400px]:sr-only' : ''"
        >
          <span class="min-w-0 truncate">{{ chosen.name }}</span>
          <span v-if="chosen.temperature" class="shrink-0 font-medium">{{ chosen.temperature }}</span>
          <span v-if="chosen.model" class="min-w-0 shrink-[9999] truncate text-muted">{{ chosen.model }}</span>
        </span>
        <span v-else class="truncate text-dimmed" :class="props.compact ? 'max-[400px]:sr-only' : ''">
          {{ placeholder }}
        </span>
      </template>
      <template #item-label="{ item }">
        {{ item.label }}
        <span v-if="item.temperature" class="ms-1 font-medium" title="Temperature">{{ item.temperature }}</span>
      </template>
    </USelectMenu>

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
