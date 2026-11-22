import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { overrideStyles, renderOverrideGroups, renderOverridePanel } from "./override-views";
import { HISTORY_GROUPS } from "./override-domains";
import type { HistoryKey } from "./override-domains";
import { store } from "../../state/store";
import "../ui/ui-help";
import { loadHistoryConfig, saveHistoryConfig, normalizeHistoryConfig } from "../../state/history";
import type { HistoryConfig } from "../../api/types";
import { errorMessage } from "../../api/errors";

// History tab: per-profile pull windows and the browser's default filter.
export class SettingsHistory extends LitElement {
  static properties = {
    _cfg: { state: true },
    _error: { state: true },
    _saved: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    overrideStyles,
    css`
      :host {
        display: grid;
        gap: 10px;
        max-width: 640px;
      }
    `,
  ];

  declare _cfg: HistoryConfig;
  declare _error: string;
  declare _saved: string;

  constructor() {
    super();
    this._cfg = { ...store.historyConfig };
    this._error = "";
    this._saved = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      this._cfg = await loadHistoryConfig();
      store.setHistoryConfig(this._cfg);
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private patch(patch: Partial<HistoryConfig>): void {
    this._cfg = normalizeHistoryConfig({ ...this._cfg, ...patch });
    this._saved = "";
  }

  private async save(): Promise<void> {
    this._error = "";
    this._saved = "";
    try {
      await saveHistoryConfig(this._cfg);
      store.setHistoryConfig(this._cfg);
      await store.refreshChatSettings();
      await Promise.all([store.refreshTurns(), store.refreshImages()]);
      this._saved = "saved";
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  render() {
    const source = { get: (key: HistoryKey) => this._cfg[key] };
    return renderOverridePanel({
      title: "History",
      description:
        "The main chat always pulls a fixed, unfiltered newest window. The history browser uses its own pull amount and filters; older history is never auto-loaded into the live conversation.",
      error: this._error,
      dirty: true,
      saveLabel: "save history settings",
      onSave: () => void this.save(),
      content: html`
        ${renderOverrideGroups(
          HISTORY_GROUPS,
          source,
          (key, value) => this.patch({ [key]: value } as Partial<HistoryConfig>),
          () => undefined,
          false,
        )}
        ${this._saved ? html`<div class="ok">${this._saved}</div>` : null}
      `,
    });
  }
}

customElements.define("settings-history", SettingsHistory);
