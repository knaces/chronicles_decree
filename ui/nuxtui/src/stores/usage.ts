import { defineStore } from 'pinia';
import { ref } from 'vue';
import { sync } from '@/sync';
import type {
  UsageDetail,
  UsageOverview,
  UsageSummaryResponse,
} from '../contracts/wire.generated';
import { toUiError } from './helpers';
import type { UiError } from './types';

// Model call usage, read on demand from the server ledger (not mirrored): one
// overview per chat shared by the context and turn panels, call details, and
// the cross-chat comparison.

export const useUsageStore = defineStore('usage', () => {
  const overviews = ref<Record<string, UsageOverview>>({});
  const details = ref<Record<string, UsageDetail>>({});
  const summary = ref<UsageSummaryResponse | null>(null);
  /** Calls that belong to no chat. */
  const other = ref<UsageOverview | null>(null);
  const loading = ref(false);
  const error = ref<UiError | null>(null);
  const latest: Record<string, number> = {};

  async function guarded<T>(key: string, read: () => Promise<T>, apply: (value: T) => void): Promise<void> {
    const seq = (latest[key] = (latest[key] ?? 0) + 1);
    loading.value = true;
    error.value = null;
    try {
      const value = await read();
      if (latest[key] === seq) apply(value);
    } catch (cause) {
      if (latest[key] === seq) error.value = toUiError(cause);
    } finally {
      if (latest[key] === seq) loading.value = false;
    }
  }

  const loadChat = (chatId: string): Promise<void> =>
    guarded(`chat:${chatId}`, () => sync.chats.usage(chatId), (value) => {
      overviews.value = { ...overviews.value, [chatId]: value };
    });

  /** Call detail; a null chat id reads a call that belongs to no chat. */
  const loadCall = (chatId: string | null, callId: string): Promise<void> =>
    guarded(`call:${callId}`, () => (chatId === null ? sync.chats.usageOtherCall(callId) : sync.chats.usageCall(chatId, callId)), (value) => {
      details.value = { ...details.value, [callId]: value };
    });

  const loadSummary = (): Promise<void> =>
    guarded('summary', () => sync.chats.usageSummary(), (value) => {
      summary.value = value;
    });

  const loadOther = (): Promise<void> =>
    guarded('other', () => sync.chats.usageOther(), (value) => {
      other.value = value;
    });

  return { overviews, details, summary, other, loading, error, loadChat, loadCall, loadSummary, loadOther };
});
