<script setup lang="ts">
// `app.restore-windows` surface body (OverlaySurfaceDialog owns the dialog
// chrome and title): lists restorable persisted window records from ui.windows
// (shared predicate: open, window host, valid context, expected instanceKey)
// with human titles; each row reopens explicitly via openSurfaceWindow with the
// persisted instanceKey (user gesture for popup rules) and Restore all calls
// the shared restoreWindows() opener. Popup-blocked attempts surface a toast and
// leave the record listed for retry.
import { computed, Teleport } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import UCard from '@nuxt/ui/components/Card.vue';
import UEmpty from '@nuxt/ui/components/Empty.vue';
import UPageList from '@nuxt/ui/components/PageList.vue';
import ContainerFooter from '@/components/container/ContainerFooter.vue';
import { getSurface } from '@/surfaces/registry';
import { surfaceContextFromJson } from '@/surfaces/context-json';
import {
  isRestorableWindowRecord,
  openSurfaceWindow,
  restoreBlockedNotice,
  restoreWindows,
  windowOpenFailureNotice,
} from '@/surfaces/windows';
import { useOtherScreensOffer } from '@/surfaces/pop-out';
import type { SurfaceContext } from '@/surfaces/types';
import { useUiStateStore } from '@/stores';
import type { WindowRecord } from '@/stores';
import { useOverlayDialogFooter } from '@/composables/overlay-dialog-footer';

defineProps<{ context?: SurfaceContext }>();

const ui = useUiStateStore();
const toasts = useOutcomeToasts();
const offerOtherScreens = useOtherScreensOffer();
const { target: footerTarget } = useOverlayDialogFooter();

const records = computed<WindowRecord[]>(() =>
  ui.openWindows.filter(isRestorableWindowRecord),
);

const empty = computed(() => records.value.length === 0);

function recordTitle(record: WindowRecord): string {
  const def = getSurface(record.surface);
  if (!def) return record.surface;
  const parsed = surfaceContextFromJson(record.context);
  return def.title({ ...(parsed ?? {}), surfaceId: record.surface });
}

function openRecord(record: WindowRecord): void {
  const parsed = surfaceContextFromJson(record.context);
  const outcome = openSurfaceWindow(
    record.surface,
    { ...(parsed ?? {}), surfaceId: record.surface },
    record.instanceKey,
  );
  if (!outcome.ok) {
    toasts.notice(windowOpenFailureNotice(outcome, recordTitle(record)));
    return;
  }
  void offerOtherScreens();
}

function restoreAll(): void {
  if (empty.value) return;
  const result = restoreWindows();
  if (result.blocked > 0) toasts.notice(restoreBlockedNotice(result.blocked));
  void offerOtherScreens();
}
</script>

<template>
  <div data-restore-windows class="flex min-w-0 flex-col gap-3 text-sm">
    <template v-if="empty">
      <UEmpty data-restore-empty size="sm" title="No open windows to restore." variant="naked" />
    </template>
    <template v-else>
      <p class="m-0 text-meta text-muted">
        {{ records.length }} open {{ records.length === 1 ? 'window' : 'windows' }}
      </p>
      <UPageList as="ul" class="m-0 list-none gap-2 p-0">
        <UCard
          as="li"
          v-for="(record, index) in records"
          :key="`${record.surface}:${record.instanceKey}:${index}`"
          data-restore-window-row
          :data-restore-surface="record.surface"
          class="min-w-0"
          :ui="{ body: 'flex min-w-0 flex-wrap items-center justify-between gap-2 p-2 sm:p-2' }"
        >
          <div class="flex min-w-0 flex-col gap-0.5">
            <span class="min-w-0 line-clamp-2 wrap-anywhere font-medium text-highlighted" data-restore-window-title>
              {{ recordTitle(record) }}
            </span>
            <span class="min-w-0 line-clamp-2 wrap-anywhere text-meta text-muted">{{ record.instanceKey }}</span>
          </div>
          <UButton
            type="button"
            data-restore-window-open
            label="Open"
            size="sm"
            class="touch-target touch-square"
            color="neutral"
            variant="outline"
            :aria-label="`Open ${recordTitle(record)} in a new window`"
            @click="openRecord(record)"
          />
        </UCard>
      </UPageList>
    </template>

    <Teleport :to="footerTarget" :disabled="!footerTarget">
      <ContainerFooter>
        <UButton
          type="button"
          data-restore-all
          label="Restore all"
          class="touch-target"
          :disabled="empty"
          @click="restoreAll"
        />
      </ContainerFooter>
    </Teleport>
  </div>
</template>
