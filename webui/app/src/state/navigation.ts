// Chat open/close navigation on top of the store and URL history.
import { store } from "./store";
import { commitIfDirty } from "./drafts";
import { logLine } from "./log";
import { routeForChat, routeForLanding } from "../router";
import { errorMessage } from "../api/errors";

export interface NavigationHooks {
  /** Only the master window writes URL history. */
  isMaster: () => boolean;
  /** Called after a chat finishes loading. */
  onLoaded: (chatId: number) => void;
  /** Called after the active chat is cleared (error/close). */
  onCleared: () => void;
  /** Reattach to an in-flight job for the loaded chat. */
  attach: (chatId: number) => void;
}

export class ChatNavigator {
  constructor(private readonly hooks: NavigationHooks) {}

  /** Restores the remembered chat for a child window / bare bootstrap. */
  async bootstrap(): Promise<number | null> {
    try {
      const last = Number(localStorage.getItem("chronicles.lastChat") || 0);
      if (last > 0) {
        logLine("info", "chat", `resuming chat ${last}`, last);
        const loaded = await store.load(last);
        if (!loaded) return null;
        localStorage.setItem("chronicles.lastChat", String(last));
        return last;
      }
    } catch (err) {
      logLine("error", "chat", `resume failed: ${errorMessage(err)}`);
      localStorage.removeItem("chronicles.lastChat");
      store.clearChat();
    }
    return null;
  }

  async open(id: number, navigate: boolean): Promise<void> {
    const previous = store.activeChatId;
    if (previous && previous !== id) {
      try {
        await commitIfDirty(previous);
      } catch {
        // Switching is still allowed; the server autosave timer is the fallback.
      }
    }
    try {
      const started = Date.now();
      const loaded = await store.load(id);
      // A newer navigation owns the view now; do not write lastChat, attach a
      // foreign job, or call onLoaded for the superseded chat.
      if (!loaded) return;
      logLine("info", "chat", `opened chat ${id} in ${Date.now() - started}ms`, id);
      localStorage.setItem("chronicles.lastChat", String(id));
      if (navigate && this.hooks.isMaster()) {
        history.pushState({ chat: id }, "", routeForChat(id));
      }
      this.hooks.onLoaded(id);
      this.hooks.attach(id);
    } catch (err) {
      // Keep the explorer visible; the card stays selectable.
      console.error("open chat failed", err);
      logLine("error", "chat", `open chat ${id} failed: ${errorMessage(err)}`, id);
      store.clearChat();
      this.hooks.onCleared();
      if (this.hooks.isMaster()) history.replaceState({}, "", routeForLanding());
    }
  }
}
