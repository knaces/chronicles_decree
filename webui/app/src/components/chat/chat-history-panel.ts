import { css } from "lit";
import { sharedStyles } from "../ui/styles";
import { overrideStyles, renderOverrideGroups, renderOverridePanel } from "../settings/override-views";
import { HISTORY_GROUPS, HISTORY_KEYS } from "../settings/override-domains";
import type { HistoryKey } from "../settings/override-domains";
import { api } from "../../api/client";
import { store } from "../../state/store";
import { publishChange } from "../../state/changes";
import { toast } from "../../state/toast";
import { ChatScopeElement } from "./chat-scope-element";
import { defaultHistoryConfig, normalizeHistoryConfig } from "../../state/history";
import { SparseOverrides } from "../../state/overrides";
import type { FieldAccess } from "../../state/overrides";
import type { ChatInfo, HistoryConfig, HistorySettingsPatch } from "../../api/types";
import { errorMessage } from "../../api/errors";

// History config is flat; the set path clamps/normalizes before storing.
const historyAccess: FieldAccess<HistoryConfig, HistoryKey> = {
  get: (config, key) => config[key],
  set: (config, key, value) => normalizeHistoryConfig({ ...config, [key]: value }),
};

// Chat-level history pull overrides layered over profile defaults.
export class ChatHistoryPanel extends ChatScopeElement {
  static properties = {
    chatId: { type: Number },
    _o: { state: true },
    _error: { state: true },
    _busy: { state: true },
  };

  static styles = [
    sharedStyles,
    overrideStyles,
    css`
      :host {
        display: grid;
        gap: 10px;
      }
    `,
  ];

  declare chatId: number;
  declare _o: SparseOverrides<HistoryConfig, HistorySettingsPatch, HistoryKey>;
  declare _error: string;
  declare _busy: boolean;
  private unsubscribeStore?: () => void;
  private lastInfo: ChatInfo | null = null;

  constructor() {
    super();
    this.chatId = 0;
    this._o = SparseOverrides.from(
      historyAccess,
      HISTORY_KEYS,
      { ...defaultHistoryConfig },
      { ...defaultHistoryConfig },
      {},
    );
    this._error = "";
    this._busy = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribeStore = store.subscribe(() => this.syncFromStore());
    this.startChatScope("chat-settings");
  }

  disconnectedCallback(): void {
    this.unsubscribeStore?.();
    this.unsubscribeStore = undefined;
    super.disconnectedCallback();
  }

  protected canReload(): boolean {
    return !this._busy;
  }

  protected async loadChat(force = false): Promise<void> {
    if (!this.chatId) return;
    try {
      const info = await this.readInfo(force);
      if (!info || info.id !== this.chatId) return;
      this.applyInfo(info);
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  /** Store snapshot first; the store owns the chat-session read path. */
  private async readInfo(force: boolean): Promise<ChatInfo | null> {
    const cached = store.chatInfo;
    if (!force && cached?.id === this.chatId) return cached;
    return store.refreshChatSettings();
  }

  /** A same-window write updates the inherited layers without a request. */
  private syncFromStore(): void {
    const info = store.chatInfo;
    if (!info || info.id !== this.chatId || info === this.lastInfo || this._busy) return;
    this.applyInfo(info);
  }

  /**
   * Rebuilds the layers from the store snapshot. Pending edits are replayed on
   * top (unless a save just consumed them), so inherited values refresh while
   * a dirty draft survives.
   */
  private applyInfo(info: ChatInfo, keepDraft = true): void {
    const pending = this._o;
    let next = SparseOverrides.from(
      historyAccess,
      HISTORY_KEYS,
      info.history ?? { ...defaultHistoryConfig },
      info.history_inherited ?? info.history ?? { ...defaultHistoryConfig },
      info.history_overrides,
    );
    if (keepDraft && pending.dirty) {
      for (const [key, value] of Object.entries(pending.patch)) {
        next = next.withValue(key as HistoryKey, value);
      }
      for (const key of pending.clear) next = next.withReset(key);
    }
    this._o = next;
    this.lastInfo = info;
  }

  private setField(key: HistoryKey, value: unknown): void {
    this._o = this._o.withValue(key, value);
  }

  private reset(key: HistoryKey): void {
    this._o = this._o.withReset(key);
  }

  private async save(): Promise<void> {
    if (!this.chatId) return;
    this._busy = true;
    this._error = "";
    try {
      const history = this._o.payload();
      if (!history) return;
      const info = await api.chats.updateSettings(this.chatId, { history });
      store.setChatInfo(info);
      publishChange("chat-settings", { chatId: this.chatId });
      this.applyInfo(info, false);
      await Promise.all([store.refreshTurns(), store.refreshImages()]);
      toast("history settings saved", "success");
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    } finally {
      this._busy = false;
    }
  }

  private async resetAll(): Promise<void> {
    if (!this.chatId) return;
    this._busy = true;
    this._error = "";
    try {
      const info = await api.chats.updateSettings(this.chatId, {
        history: this._o.resetAllPayload(),
      });
      store.setChatInfo(info);
      publishChange("chat-settings", { chatId: this.chatId });
      this.applyInfo(info, false);
      await Promise.all([store.refreshTurns(), store.refreshImages()]);
      toast("history overrides cleared", "success");
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    } finally {
      this._busy = false;
    }
  }

  render() {
    return renderOverridePanel({
      title: "History",
      description: "Chat overrides are layered over the profile pull settings in Settings → History.",
      error: this._error,
      busy: this._busy,
      dirty: this._o.dirty,
      saveLabel: "save history overrides",
      resetLabel: "reset all to profile defaults",
      onSave: () => void this.save(),
      onResetAll: () => void this.resetAll(),
      content: renderOverrideGroups(
        HISTORY_GROUPS,
        this._o,
        (key, value) => this.setField(key, value),
        (key) => this.reset(key),
      ),
    });
  }
}

customElements.define("chat-history-panel", ChatHistoryPanel);
