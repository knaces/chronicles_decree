import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { moveComboboxActive } from "../ui/ui-combobox";
import { store } from "../../state/store";
import { api } from "../../api/client";
import { sync } from "../../state/sync";
import { toast } from "../../state/toast";
import {
  beginSelection,
  cancelSelection,
  selectedCount,
  selectionState,
  subscribeSelection,
} from "../../state/selection";
import { confirmAction } from "../overlays/prompt-dialog";
import { dispatchMenuCommand } from "../menu/commands";
import { commandSuggestions } from "../../state/commands";
import type { PromptCommand } from "../../state/commands";
import "../overlays/command-help";
import {
  findQuickReply,
  loadQuickReplies,
  quickRepliesSnapshot,
  quickReplySuggestions,
  subscribeQuickReplies,
} from "../../state/quick-replies";
import type { QuickReply } from "../../api/types";
import "../menu/app-menu";
import type { MenuItem } from "../menu/types";
import { enterSendsPrompt } from "../../state/viewport";
import { errorMessage } from "../../api/errors";
import { composerPrefs } from "../../state/composer";
import { cancelActiveGeneration } from "../../state/generation-control";

type Suggestion =
  | { kind: "command"; command: PromptCommand }
  | { kind: "quick"; reply: QuickReply };

// Prompt input: emits "send-prompt" (the shell owns the queue). The drop-up
// menu drives range selection/deletion and quick replies.
export class PromptBar extends LitElement {
  static properties = {
    _text: { state: true },
    _busy: { state: true },
    _selectionActive: { state: true },
    _selectedCount: { state: true },
    _quickReplies: { state: true },
    _suggestions: { state: true },
    _suggestIndex: { state: true },
    _helpOpen: { state: true },
    _confirmCancel: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        position: relative;
        display: flex;
        gap: var(--space-2);
        padding: 8px 0;
        align-items: stretch;
        height: 100%;
      }
      .suggest {
        position: absolute;
        left: 0;
        right: 0;
        bottom: calc(100% + 4px);
        z-index: 30;
        max-height: 260px;
        overflow: auto;
        display: flex;
        flex-direction: column;
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
        padding: var(--space-1);
      }
      .suggest-row {
        display: flex;
        gap: var(--space-2);
        align-items: baseline;
        text-align: left;
        border: 0;
        border-radius: 5px;
        background: transparent;
        padding: 4px 6px;
        font-size: var(--font-label);
        cursor: pointer;
      }
      .suggest-row.active {
        background: rgba(124, 156, 255, 0.16);
      }
      .suggest-shortcut {
        font-family: var(--mono, monospace);
        color: var(--accent);
        font-size: var(--font-hint);
        flex: 0 0 auto;
      }
      .suggest-name {
        font-weight: 600;
        flex: 0 0 auto;
      }
      .suggest-text {
        color: var(--muted);
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        flex: 1;
      }
      textarea {
        flex: 1;
        min-width: 0;
        min-height: 40px;
        max-height: none;
        resize: none;
        field-sizing: fixed;
      }
      button {
        align-self: stretch;
      }
      app-menu {
        align-self: stretch;
      }
      .tools {
        display: flex;
        flex-direction: column;
        justify-content: flex-end;
        align-items: stretch;
        gap: 2px;
        flex: 0 0 auto;
      }
      .tools .notes-button {
        padding: 1px 6px;
        font-size: var(--font-hint);
        line-height: 18px;
      }
      .send {
        align-self: stretch;
      }
      .send.stop {
        border-color: var(--danger);
        color: var(--danger);
      }
      /* Phone composer: tools on their own row, a full-width field, and the
         send button beside it. The workspace drives the desktop height. */
      @media (max-width: 560px) {
        :host {
          display: grid;
          grid-template-columns: minmax(0, 1fr) auto;
          grid-template-rows: auto auto;
          gap: 6px;
          height: auto;
          padding: 6px 0 calc(6px + env(safe-area-inset-bottom, 0px));
        }
        .tools {
          grid-column: 1 / -1;
          grid-row: 1;
          flex-direction: row;
          align-items: center;
          justify-content: space-between;
        }
        .tools app-menu {
          align-self: center;
        }
        textarea {
          grid-column: 1;
          grid-row: 2;
          min-height: 44px;
          font-size: calc(var(--font-title) + 1px);
        }
        .send {
          grid-column: 2;
          grid-row: 2;
          min-width: 72px;
          min-height: 44px;
        }
        .suggest {
          max-height: 44vh;
        }
        .suggest-row {
          padding: 8px 6px;
        }
      }
    `,
  ];

  declare _text: string;
  declare _busy: boolean;
  declare _selectionActive: boolean;
  declare _selectedCount: number;
  declare _quickReplies: QuickReply[];
  declare _suggestions: Suggestion[];
  declare _suggestIndex: number;
  declare _helpOpen: boolean;
  declare _confirmCancel: boolean;
  private unsubscribe?: () => void;
  private unsubscribeSelection?: () => void;
  private unsubscribeReplies?: () => void;
  private unsubscribeComposer?: () => void;

  connectedCallback(): void {
    super.connectedCallback();
    this._text = "";
    this._busy =
      store.generation.streaming ||
      store.queue.some((q) => q.state === "pending" || q.state === "running");
    this._selectionActive = false;
    this._selectedCount = 0;
    this._quickReplies = quickRepliesSnapshot();
    this._suggestions = [];
    this._suggestIndex = 0;
    this._helpOpen = false;
    this._confirmCancel = composerPrefs.get().confirm_cancel;
    this.unsubscribeComposer = composerPrefs.subscribe((prefs) => {
      this._confirmCancel = prefs.confirm_cancel;
    });
    void composerPrefs.load();
    this.unsubscribeReplies = subscribeQuickReplies((items) => {
      this._quickReplies = items;
      this.refreshSuggestions();
    });
    void loadQuickReplies();
    this.unsubscribe = store.subscribe(() => {
      this._busy = store.generation.streaming ||
        store.queue.some((q) => q.state === "pending" || q.state === "running");
      if (store.promptDraft !== null) {
        this._text = store.promptDraft;
        store.clearPromptDraft();
        this.refreshSuggestions();
      }
      this.syncSelection();
    });
    this.unsubscribeSelection = subscribeSelection(() => this.syncSelection());
    window.addEventListener("keydown", this.onEscape);
    this.syncSelection();
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    this.unsubscribeSelection?.();
    this.unsubscribeReplies?.();
    this.unsubscribeComposer?.();
    window.removeEventListener("keydown", this.onEscape);
    super.disconnectedCallback();
  }

  private syncSelection(): void {
    const state = selectionState();
    this._selectionActive = state.active;
    this._selectedCount = state.active && state.fromTurnId !== null
      ? selectedCount(store.turns)
      : 0;
  }

  private onEscape = (e: KeyboardEvent): void => {
    if (e.key === "Escape" && selectionState().active) {
      cancelSelection();
    }
  };

  private menuItems(): MenuItem[] {
    const active = this._selectionActive;
    const count = this._selectedCount;
    return [
      {
        id: "posts",
        label: "\u22ef",
        children: [
          {
            id: "select-posts",
            label: active ? "Restart selection" : "Select posts to delete",
          },
          {
            id: "delete-selected",
            label: count > 0 ? `Delete ${count} post${count === 1 ? "" : "s"}` : "Delete selected posts",
            danger: true,
            disabled: !active || count === 0,
          },
          {
            id: "cancel-selection",
            label: "Cancel selection",
            disabled: !active,
          },
          { kind: "separator", id: "stop-sep" },
          {
            id: "toggle-cancel-confirm",
            label: this._confirmCancel
              ? "✓ Confirm before stopping"
              : "Confirm before stopping",
          },
          { kind: "separator", id: "posts-sep" },
          {
            id: "commands-help",
            label: "Commands & macros…",
          },
          { kind: "separator", id: "cmd-sep" },
          {
            id: "quick-replies",
            label: "Quick replies",
            disabled: this._quickReplies.length === 0,
            children: [
              ...this.quickReplyItems("qr-insert:"),
              { kind: "separator", id: "qr-sep" },
              { id: "qr-manage", label: "Manage quick replies…" },
            ],
          },
          {
            id: "send-quick-reply",
            label: "Send quick reply",
            disabled: this._quickReplies.length === 0,
            children: this.quickReplyItems("qr-send:"),
          },
        ],
      },
    ];
  }

  private quickReplyItems(prefix: string): MenuItem[] {
    return this._quickReplies.map((reply) => ({
      id: `${prefix}${reply.name}`,
      label: reply.shortcut ? `${reply.name} (${reply.shortcut})` : reply.name,
    }));
  }

  private openStarred = (): void => {
    this.dispatchEvent(new CustomEvent("open-chat-starred", { bubbles: true, composed: true }));
  };

  private onMenuSelect = (event: CustomEvent<{ id?: string }>): void => {
    const id = event.detail?.id ?? "";
    if (id.startsWith("qr-insert:")) {
      this.insertQuickReply(id.slice("qr-insert:".length));
      return;
    }
    if (id.startsWith("qr-send:")) {
      this.sendQuickReply(id.slice("qr-send:".length));
      return;
    }
    switch (id) {
      case "commands-help":
        this._helpOpen = true;
        break;
      case "qr-manage":
        dispatchMenuCommand(this, { type: "open-settings", tab: "quickreplies" });
        break;
      case "select-posts":
        beginSelection(selectionState().fromTurnId);
        break;
      case "delete-selected":
        void this.deleteSelected();
        break;
      case "cancel-selection":
        cancelSelection();
        break;
      case "toggle-cancel-confirm":
        void composerPrefs.save({ confirm_cancel: !this._confirmCancel });
        break;
    }
  };

  /** Inserts a snippet into the composer without sending it. */
  private insertQuickReply(name: string): void {
    const reply = findQuickReply(name);
    if (!reply) return;
    const current = this._text.trimEnd();
    this._text = current ? `${current}\n${reply.text}` : reply.text;
    void this.updateComplete.then(() => {
      const area = this.renderRoot.querySelector<HTMLTextAreaElement>("textarea");
      if (!area) return;
      area.focus();
      area.setSelectionRange(this._text.length, this._text.length);
    });
  }

  /** Sends a snippet immediately (macros expand at send time). */
  private sendQuickReply(name: string): void {
    const reply = findQuickReply(name);
    if (reply) this.sendText(reply.text);
  }

  /** Deletes the selected post through the newest reply, images included. */
  private async deleteSelected(): Promise<void> {
    const chatId = store.activeChatId;
    const state = selectionState();
    if (!chatId || state.fromTurnId === null) return;
    const count = this._selectedCount;
    const anchor = state.fromTurnId === 0 ? "the newest group" : `#${state.fromTurnId}`;
    const ok = await confirmAction(
      "Delete posts",
      `Delete ${count} post${count === 1 ? "" : "s"} from ${anchor} through the last reply? The prompt left without a reply is removed too. Images anchored in that range are deleted too.`,
      true,
      "Delete",
    );
    if (!ok) return;
    try {
      const res = await api.chats.deleteTurnsFrom(chatId, state.fromTurnId, true);
      cancelSelection();
      // A bulk delete is a rewind: return to the newest window so the
      // surviving assistant reply is the tail (never keep a jump focus).
      store.focusedTurnId = null;
      await Promise.all([
        store.refreshTurns(),
        store.refreshImages(),
        store.refreshChatSettings(),
      ]);
      sync.post({ type: "TURN_UPDATE", chatId, payload: { deleted: res.deleted } });
      const images = res.images ? ` and ${res.images} image${res.images === 1 ? "" : "s"}` : "";
      toast(`deleted ${res.deleted} post${res.deleted === 1 ? "" : "s"}${images}`, "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  }

  private send(): void {
    this.closeSuggestions();
    if (this._busy && !this._text.trim()) {
      void this.stopGeneration(false);
      return;
    }
    this.sendText(this._text);
  }

  private sendText(raw: string): void {
    const text = raw.trim();
    if (!text || !store.activeChatId) return;
    if (this._busy) {
      void this.stopGeneration(true, text);
      return;
    }
    this.dispatchSend(text);
  }

  private dispatchSend(text: string): void {
    this._text = "";
    this.closeSuggestions();
    this.dispatchEvent(
      new CustomEvent("send-prompt", { detail: text, bubbles: true, composed: true }),
    );
  }

  /** Confirms (when preferred), cancels the active job, then may send. */
  private async stopGeneration(sendAfter: boolean, text = ""): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    if (this._confirmCancel) {
      const ok = await confirmAction(
        sendAfter ? "Stop & send" : "Stop generation",
        sendAfter
          ? "Stop the current generation and send this prompt?"
          : "Stop the current generation?",
        true,
        sendAfter ? "Stop & Send" : "Stop",
      );
      if (!ok) return;
    }
    try {
      await cancelActiveGeneration(chatId);
    } catch (err) {
      toast(errorMessage(err), "error");
      return;
    }
    if (sendAfter && text) this.dispatchSend(text);
  }

  /**
   * Recomputes the slash popup: prompt commands plus quick replies.
   *
   * This is a composer autocomplete, not a form picker: the textarea keeps
   * focus and the list is already filtered. It reuses the shared active-index
   * mechanics but keeps its full-width, no-input panel.
   */
  private refreshSuggestions(): void {
    if (this._selectionActive) {
      this.closeSuggestions();
      return;
    }
    const items: Suggestion[] = [
      ...commandSuggestions(this._text).map(
        (command): Suggestion => ({ kind: "command", command }),
      ),
      ...quickReplySuggestions(this._text).map(
        (reply): Suggestion => ({ kind: "quick", reply }),
      ),
    ];
    this._suggestions = items;
    if (this._suggestIndex >= items.length) this._suggestIndex = 0;
  }

  private closeSuggestions(): void {
    if (this._suggestions.length === 0) return;
    this._suggestions = [];
    this._suggestIndex = 0;
  }

  /** Inserts the command/snippet and puts the caret last. */
  private applySuggestion(suggestion: Suggestion): void {
    this._text =
      suggestion.kind === "command" ? suggestion.command.insert : suggestion.reply.text;
    this.closeSuggestions();
    void this.updateComplete.then(() => {
      const area = this.renderRoot.querySelector<HTMLTextAreaElement>("textarea");
      if (!area) return;
      area.focus();
      area.setSelectionRange(this._text.length, this._text.length);
    });
  }

  private onInput(event: Event): void {
    this._text = (event.target as HTMLTextAreaElement).value;
    this.refreshSuggestions();
  }

  private onBlur(): void {
    // mousedown on a suggestion prevents blur; a real focus loss closes.
    window.setTimeout(() => this.closeSuggestions(), 120);
  }

  private onKey(e: KeyboardEvent): void {
    if (this._suggestions.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        this._suggestIndex = moveComboboxActive(this._suggestions, this._suggestIndex, 1);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        this._suggestIndex = moveComboboxActive(this._suggestions, this._suggestIndex, -1);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        this.closeSuggestions();
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        const suggestion = this._suggestions[this._suggestIndex] ?? this._suggestions[0];
        if (suggestion) this.applySuggestion(suggestion);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey && enterSendsPrompt()) {
      e.preventDefault();
      this.send();
    }
  }

  render() {
    return html`
      ${this._helpOpen
        ? html`<command-help @close=${() => (this._helpOpen = false)}></command-help>`
        : null}
      ${this._suggestions.length
        ? html`
            <div class="suggest" role="listbox" aria-label="Prompt commands and quick replies">
              ${this._suggestions.map(
                (suggestion, index) => html`
                  <button
                    type="button"
                    role="option"
                    aria-selected=${index === this._suggestIndex}
                    class="suggest-row ${index === this._suggestIndex ? "active" : ""}"
                    @mousedown=${(e: Event) => e.preventDefault()}
                    @mouseenter=${() => (this._suggestIndex = index)}
                    @click=${() => this.applySuggestion(suggestion)}
                  >
                    ${suggestion.kind === "command"
                      ? html`
                          <span class="suggest-shortcut">${suggestion.command.usage}</span>
                          <span class="suggest-text">${suggestion.command.summary}</span>
                        `
                      : html`
                          <span class="suggest-shortcut">${suggestion.reply.shortcut}</span>
                          <span class="suggest-name">${suggestion.reply.name}</span>
                          <span class="suggest-text">${suggestion.reply.text}</span>
                        `}
                  </button>
                `,
              )}
            </div>
          `
        : null}
      <div class="tools">
        <app-menu
          .items=${this.menuItems()}
          placement="up"
          align="right"
          @menu-select=${this.onMenuSelect}
        ></app-menu>
        <button
          type="button"
          class="notes-button"
          title="Starred lore"
          aria-label="Starred lore"
          ?disabled=${!store.activeChatId}
          @click=${this.openStarred}
        >Starred</button>
      </div>
      <textarea
        placeholder=${this._selectionActive
          ? "Selection mode: click a post in history to delete through the last reply"
          : "Write a message... (/ for commands and quick replies)"}
        .value=${this._text}
        @input=${this.onInput}
        @keydown=${this.onKey}
        @blur=${this.onBlur}
        enterkeyhint="enter"
        autocomplete="off"
        ?disabled=${!store.activeChatId}
      ></textarea>
      <button
        class="send ${this._busy ? "stop" : ""}"
        ?disabled=${!store.activeChatId}
        @click=${this.send}
      >${this._busy ? (this._text.trim() ? "Stop & Send" : "Stop") : "Send"}</button>
    `;
  }
}

customElements.define("prompt-bar", PromptBar);
