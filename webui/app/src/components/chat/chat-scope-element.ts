// Shared lifecycle for chat-scoped panels: load by `chatId`, a remote-only
// change subscription filtered to this chat, and a debounced reload. Panels
// keep their own editors/save shapes; only the boilerplate lives here.
import { LitElement } from "lit";
import { subscribeChange } from "../../state/changes";
import type { DataDomain } from "../../state/changes";

export abstract class ChatScopeElement extends LitElement {
  static properties = {
    chatId: { type: Number },
  };

  declare chatId: number;

  private scopeDetach?: () => void;
  private scopeTimer?: ReturnType<typeof setTimeout>;
  private scopeForce = false;

  constructor() {
    super();
    this.chatId = 0;
  }

  /**
   * Loads this panel for the current chat. `force` asks for a fresh chat
   * snapshot (remote change) instead of reusing the cached one.
   */
  protected abstract loadChat(force?: boolean): Promise<void>;

  /** Whether a remote change may reload (for example, no unsaved draft). */
  protected canReload(): boolean {
    return true;
  }

  /** Subscribes to remote changes and loads once. */
  protected startChatScope(domains: DataDomain | DataDomain[], delay = 0): void {
    this.scopeDetach?.();
    this.scopeDetach = subscribeChange(
      domains,
      (change) => {
        const chatId = Number(change.detail?.chatId ?? 0);
        if (chatId && chatId !== this.chatId) return;
        if (!this.canReload()) return;
        this.scheduleScopeReload(delay, true);
      },
      { remoteOnly: true },
    );
    void this.loadChat();
  }

  /** Debounces a reload; a panel whose `canReload` is false ignores it at fire time too. */
  protected scheduleScopeReload(delay = 0, force = false): void {
    this.scopeForce = this.scopeForce || force;
    if (this.scopeTimer) clearTimeout(this.scopeTimer);
    this.scopeTimer = setTimeout(() => {
      this.scopeTimer = undefined;
      const forced = this.scopeForce;
      this.scopeForce = false;
      if (!this.canReload()) return;
      void this.loadChat(forced);
    }, delay);
  }

  protected stopChatScope(): void {
    this.scopeDetach?.();
    this.scopeDetach = undefined;
    this.scopeForce = false;
    if (this.scopeTimer) clearTimeout(this.scopeTimer);
    this.scopeTimer = undefined;
  }

  disconnectedCallback(): void {
    this.stopChatScope();
    super.disconnectedCallback();
  }
}
