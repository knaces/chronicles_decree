<script setup lang="ts">
// Settings > About: read-only application name, server build/API versions, links
// to the source code and license, and capability feature flags; capabilities may be absent
// during boot, which renders an explicit absent state instead of guesses.
import { computed } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import ULink from '@nuxt/ui/components/Link.vue';
import FormSection from '@/components/container/FormSection.vue';
import SettingsTabPanel from './SettingsTabPanel.vue';
import { APP_NAME, LICENSE_URL, SOURCE_URL } from '@/app/menus';
import { useSessionStore } from '@/stores';

const FEATURE_DEFS: ReadonlyArray<{ key: string; label: string }> = [
  { key: 'streaming', label: 'Streaming generation' },
  { key: 'ui_state', label: 'UI state sync' },
  { key: 'backups', label: 'Backups' },
  { key: 'companion', label: 'Compression companion' },
];

const session = useSessionStore();
const capabilities = computed(() => session.capabilities);
const featureRows = computed(() => {
  const features = capabilities.value?.features ?? {};
  return FEATURE_DEFS.map((def) => ({
    key: def.key,
    label: def.label,
    enabled: features[def.key] === true,
  }));
});
</script>

<template>
  <SettingsTabPanel sections="about" data-settings-about>
    <FormSection title="Application" data-about-application>
      <dl class="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        <dt class="text-muted">Application</dt>
        <dd data-about-app-name class="m-0 break-words text-default">{{ APP_NAME }}</dd>
        <dt class="text-muted">Build version</dt>
        <dd data-about-build-version class="m-0 break-words text-default">
          {{ capabilities?.build_version ?? 'n/a' }}
        </dd>
        <dt class="text-muted">API version</dt>
        <dd data-about-api-version class="m-0 break-words text-default">
          {{ capabilities?.api_version ?? 'n/a' }}
        </dd>
        <dt class="text-muted">Source code</dt>
        <dd class="m-0 min-w-0">
          <ULink
            data-about-source
            :href="SOURCE_URL"
            target="_blank"
            rel="noopener noreferrer"
            class="wrap-anywhere text-primary underline"
          >{{ SOURCE_URL }}</ULink>
        </dd>
        <dt class="text-muted">License</dt>
        <dd class="m-0 min-w-0">
          <ULink
            data-about-license
            :href="LICENSE_URL"
            target="_blank"
            rel="noopener noreferrer"
            class="text-primary underline"
          >AGPL-3.0</ULink>
        </dd>
      </dl>
    </FormSection>

    <FormSection title="Capabilities" data-about-capabilities>
      <div class="flex flex-col gap-2">
        <p v-if="!capabilities" data-about-unavailable class="m-0 text-sm text-muted">
          Waiting for the server.
        </p>
        <ul v-else data-about-features class="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-x-6 gap-y-2 p-0 text-sm">
          <li
            v-for="feature in featureRows"
            :key="feature.key"
            :data-about-feature="feature.key"
            class="flex items-center gap-2"
          >
            <UBadge
              :label="feature.enabled ? 'enabled' : 'disabled'"
              :color="feature.enabled ? 'success' : 'neutral'"
              variant="subtle"
              size="sm"
              class="shrink-0"
            />
            <span class="min-w-0 wrap-anywhere text-default">{{ feature.label }}</span>
          </li>
        </ul>
      </div>
    </FormSection>
  </SettingsTabPanel>
</template>
