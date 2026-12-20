<script setup lang="ts">
// `app.restore-windows` surface body (OverlaySurfaceDialog owns the dialog
// chrome and title): lists restorable persisted window records from ui.windows
// (shared predicate: open, window host, valid context, expected instanceKey)
// with human titles; each row reopens explicitly via openSurfaceWindow with the
// persisted instanceKey (user gesture for popup rules) and Restore all calls
// the shared restoreWindows() opener. Popup-blocked attempts surface a toast and
// leave the record listed for retry.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { useToast } from '@nuxt/ui/composables/useToast';
import { closeOverlay } from '@/surfaces/overlay';
import { getSurface } from '@/surfaces/registry';
import { surfaceContextFromJson } from '@/surfaces/context-json';
import {
  isRestorableWindowRecord,
  openSurfaceWindow,
  restoreBlockedNotice,
  restoreWindows,
  windowOpenFailureNotice,
} from '@/surfaces/windows';
import type { SurfaceContext } from '@/surfaces/types';
import { useUiStateStore } from '@/stores';
import type { WindowRecord } from '@/stores';

defineProps<{ context?: SurfaceContext }>();

const ui = useUiStateStore();
const toast = useToast();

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
    toast.add(windowOpenFailureNotice(outcome, recordTitle(record)));
  }
}

function restoreAll(): void {
  if (empty.value) return;
  const result = restoreWindows();
  if (result.blocked > 0) toast.add(restoreBlockedNotice(result.blocked));
}

function close(): void {
  closeOverlay();
}
</script>

<template>
  <div data-restore-windows class="flex min-w-0 flex-col gap-3 text-sm">
    <template v-if="empty">
      <p data-restore-empty class="m-0 text-muted">No open windows to restore.</p>
    </template>
    <template v-else>
      <p class="m-0 text-meta text-muted">
        {{ records.length }} open {{ records.length === 1 ? 'window' : 'windows' }}
      </p>
      <ul class="m-0 flex list-none flex-col gap-2 p-0" role="list">
        <li
          v-for="(record, index) in records"
          :key="`${record.surface}:${record.instanceKey}:${index}`"
          data-restore-window-row
          :data-restore-surface="record.surface"
          class="flex flex-wrap items-center justify-between gap-2 rounded border border-default p-2"
        >
          <div class="flex min-w-0 flex-col gap-0.5">
            <span class="min-w-0 truncate font-medium text-highlighted" data-restore-window-title>
              {{ recordTitle(record) }}
            </span>
            <span class="min-w-0 truncate text-meta text-muted">{{ record.instanceKey }}</span>
          </div>
          <UButton
            type="button"
            data-restore-window-open
            label="Open"
            size="sm"
            class="min-h-11 min-w-11"
            color="neutral"
            variant="outline"
            :aria-label="`Open ${recordTitle(record)} in a new window`"
            @click="openRecord(record)"
          />
        </li>
      </ul>
    </template>

    <div class="flex flex-wrap justify-end gap-2 border-t border-default pt-3">
      <UButton
        type="button"
        data-restore-close
        label="Close"
        class="min-h-11"
        color="neutral"
        variant="ghost"
        @click="close"
      />
      <UButton
        type="button"
        data-restore-all
        label="Restore all"
        class="min-h-11"
        :disabled="empty"
        @click="restoreAll"
      />
    </div>
  </div>
</template>
