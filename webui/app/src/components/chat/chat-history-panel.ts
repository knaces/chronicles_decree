import { LitElement, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { overrideStyles, renderOverrideGroups, renderOverridePanel } from "../settings/override-views";
import { HISTORY_GROUPS, HISTORY_KEYS } from "../settings/override-domains";
import type { HistoryKey } from "../settings/override-domains";
import { api } from "../../api/client";
import { store } from "../../state/store";
import { publishChange, subscribeChange } from "../../state/changes";
import { toast } from "../../state/toast";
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
export class ChatHistoryPanel extends LitElement {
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
    void this.load();
    this._detachChanges = subscribeChange(
      "chat-settings",
      (change) => {
        const chatId = Number(change.detail?.chatId ?? 0);
        if (chatId && chatId !== this.chatId) return;
        if (this._o.dirty || this._busy) return;
        void this.load();
      },
      { remoteOnly: true },
    );
  }

  disconnectedCallback(): void {
    this._detachChanges?.();
    this._detachChanges = undefined;
    super.disconnectedCallback();
  }

  private _detachChanges?: () => void;

  private async load(): Promise<void> {
    if (!this.chatId) return;
    try {
      const info = await api.chats.get(this.chatId);
      this.applyInfo(info);
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private applyInfo(info: ChatInfo): void {
    this._o = SparseOverrides.from(
      historyAccess,
      HISTORY_KEYS,
      info.history ?? { ...defaultHistoryConfig },
      info.history_inherited ?? info.history ?? { ...defaultHistoryConfig },
      info.history_overrides,
    );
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
      this.applyInfo(info);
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
      this.applyInfo(info);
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
