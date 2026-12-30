import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { IDLE_WARNING_MS, idleLimitMs } from '@/shared/idle';
import { sync } from '@/sync';
import type { LogoutLeftovers, LogoutReason } from '@/sync';
import { useDraftsStore } from './drafts';
import { useSessionStore } from './session';

// Logging out, by hand or after inactivity. One owner for the profile menu, the
// command palette and the account settings: nothing typed is lost unasked, and
// `question` is what the dialog asks (LogoutHost.vue).

/** Windows ask each other for unsaved changes here; no worker can see them. */
const PEERS_CHANNEL = 'chronicles-unsaved';
const PEERS_WAIT_MS = 300;

function counted(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function lostLines({ unsent, drafts, documents }: LogoutLeftovers): string[] {
  return [
    ...(unsent ? [`${counted(unsent, 'message or change', 'messages or changes')} not sent yet`] : []),
    ...(drafts ? [`text typed in ${counted(drafts, 'chat')}`] : []),
    ...(documents ? [`${counted(documents, 'document')} being read into a lorebook`] : []),
  ];
}

export const useLogoutStore = defineStore('logout', () => {
  const session = useSessionStore();
  const drafts = useDraftsStore();

  const busy = ref(false);
  /** What would be lost, while the person decides. */
  const question = ref<string[] | null>(null);
  let decide: ((goOn: boolean) => void) | null = null;

  function ask(lines: string[]): Promise<boolean> {
    question.value = lines;
    return new Promise((resolve) => {
      decide = resolve;
    });
  }

  function answer(goOn: boolean): void {
    question.value = null;
    decide?.(goOn);
    decide = null;
  }

  // --- Unsaved changes of the other windows -------------------------------------

  let channel: BroadcastChannel | null = null;
  const answers = new Map<string, number>();

  /** Answer the other windows; called once per page. */
  function listenToPeers(): void {
    if (channel || typeof BroadcastChannel === 'undefined') return;
    channel = new BroadcastChannel(PEERS_CHANNEL);
    channel.onmessage = ({ data }: MessageEvent<{ ask?: string; answer?: string; dirty?: number }>) => {
      if (data.ask && drafts.dirtyKeys.length > 0) {
        channel?.postMessage({ answer: data.ask, dirty: drafts.dirtyKeys.length });
      }
      if (data.answer && answers.has(data.answer)) {
        answers.set(data.answer, answers.get(data.answer)! + (data.dirty ?? 0));
      }
    };
  }

  async function unsavedElsewhere(): Promise<number> {
    if (!channel) return 0;
    const id = `${Date.now()}:${Math.random()}`;
    answers.set(id, 0);
    channel.postMessage({ ask: id });
    await new Promise((resolve) => setTimeout(resolve, PEERS_WAIT_MS));
    const found = answers.get(id) ?? 0;
    answers.delete(id);
    return found;
  }

  /**
   * End the session and empty this browser; every window then loads anew.
   * False when the person stays or it failed (`session.error`).
   */
  async function logOut(): Promise<boolean> {
    if (busy.value) return false;
    busy.value = true;
    session.clearError();
    try {
      if (!(await drafts.requestLeave())) return false;
      const elsewhere = await unsavedElsewhere();
      if (elsewhere && !(await ask([`${counted(elsewhere, 'unsaved change')} in another window`]))) return false;
      const result = await session.logout();
      if (!result) return false;
      if (!result.left) return true;
      return (await ask(lostLines(result.left))) && (await session.logout({ force: true })) !== null;
    } finally {
      busy.value = false;
    }
  }

  function emptyStorage(): void {
    try {
      window.localStorage.clear();
      window.sessionStorage.clear();
    } catch {
      // Storage is off: nothing was kept there.
    }
  }

  /**
   * After a log out this window leaves nothing of the profile behind and loads
   * anew. The sync worker has emptied the database by then; models the browser
   * engine downloaded stay, since they belong to nobody.
   */
  function forget(reason: LogoutReason): void {
    drafts.letGo();
    sync.closeDatabases();
    emptyStorage();
    // The router notes scroll positions, with their addresses, on the way out.
    window.addEventListener('pagehide', emptyStorage);
    if (!session.loginRequired) {
      // Without a password the profile signs in again and reads its data anew.
      window.location.reload();
      return;
    }
    // The browser closes only windows the app opened itself.
    if (window.opener) window.close();
    // The bare address: whoever logs in next may have another interface.
    const login = '/login';
    window.location.replace(reason === 'inactive' ? `${login}?inactive=1` : login);
  }

  // --- After inactivity ---------------------------------------------------------

  const limit = computed(() => (session.authenticated ? idleLimitMs(session.account) : 0));
  const lastActive = useObservable(sync.account.observeLastActive(), { initialValue: undefined });
  const now = ref(Date.now());

  /** Time left before the log out; null without a limit. */
  const timeLeft = computed(() =>
    limit.value > 0 && lastActive.value !== undefined ? limit.value - (now.value - lastActive.value) : null,
  );
  const warning = computed(() => timeLeft.value !== null && timeLeft.value <= IDLE_WARNING_MS);
  /** The time is up: nothing of the profile is shown while the worker logs out. */
  const over = computed(() => timeLeft.value !== null && timeLeft.value <= 0);

  function tick(): void {
    now.value = Date.now();
  }

  /** Someone uses this window. During the warning only `stay` counts. */
  function noteActivity(): void {
    tick();
    if (limit.value === 0 || warning.value) return;
    if (lastActive.value !== undefined && now.value - lastActive.value < 5_000) return;
    void sync.account.noteActivity().catch(() => undefined);
  }

  function stay(): void {
    tick();
    if (!over.value) void sync.account.noteActivity().catch(() => undefined);
  }

  return {
    busy,
    question,
    answer,
    logOut,
    forget,
    listenToPeers,
    limit,
    timeLeft,
    warning,
    over,
    tick,
    noteActivity,
    stay,
  };
});
