import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { api } from "../api/client";
import { sync } from "../state/sync";
import { toast } from "../state/toast";
import { parseRoute } from "../router";
import {
  beginSelection,
  cancelSelection,
  selectedCount,
  selectionState,
  subscribeSelection,
} from "../state/selection";
import { confirmAction } from "./prompt-dialog";
import "./menu/app-menu";
import type { MenuItem } from "./menu/types";

// Prompt input: emits "send-prompt" (the shell owns the queue). The drop-up
// menu drives range selection/deletion through the newest reply.
export class PromptBar extends LitElement {
  static properties = {
    _text: { state: true },
    _busy: { state: true },
    _selectionActive: { state: true },
    _selectedCount: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        gap: 8px;
        padding: 8px 0;
        align-items: stretch;
        height: 100%;
      }
      textarea {
        flex: 1;
        min-width: 0;
        min-height: 40px;
        resize: none;
      }
      button {
        align-self: stretch;
      }
      app-menu {
        align-self: stretch;
      }
    `,
  ];

  declare _text: string;
  declare _busy: boolean;
  declare _selectionActive: boolean;
  declare _selectedCount: number;
  private unsubscribe?: () => void;
  private unsubscribeSelection?: () => void;

  connectedCallback(): void {
    super.connectedCallback();
    this._text = "";
    this._busy = false;
    this._selectionActive = false;
    this._selectedCount = 0;
    this.unsubscribe = store.subscribe(() => {
      this._busy = store.generation.streaming ||
        store.queue.some((q) => q.state === "pending" || q.state === "running");
      if (store.promptDraft !== null) {
        this._text = store.promptDraft;
        store.clearPromptDraft();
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
    window.removeEventListener("keydown", this.onEscape);
    super.disconnectedCallback();
  }

  private syncSelection(): void {
    const state = selectionState();
    this._selectionActive = state.active;
    this._selectedCount = state.active && state.fromTurnId !== null
      ? selectedCount(store.turns, this.draftGroupCount())
      : 0;
  }

  /** Open draft groups the delete removes along with the committed range. */
  private draftGroupCount(): number {
    const groups = new Set(
      Object.values(store.drafts)
        .filter((draft) => draft.total > 0)
        .map((draft) => draft.group_id),
    );
    return groups.size;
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
        ],
      },
    ];
  }

  private onMenuSelect = (event: CustomEvent<{ id?: string }>): void => {
    switch (event.detail?.id) {
      case "select-posts":
        beginSelection(selectionState().fromTurnId);
        break;
      case "delete-selected":
        void this.deleteSelected();
        break;
      case "cancel-selection":
        cancelSelection();
        break;
    }
  };

  /** Deletes the selected post through the newest reply, images included. */
  private async deleteSelected(): Promise<void> {
    const chatId = store.activeChatId;
    const state = selectionState();
    if (!chatId || state.fromTurnId === null) return;
    const count = this._selectedCount;
    const anchor = state.fromTurnId === 0 ? "the newest group" : `#${state.fromTurnId}`;
    const ok = await confirmAction(
      "Delete posts",
      `Delete ${count} post${count === 1 ? "" : "s"} from ${anchor} through the last reply? Images anchored in that range are deleted too.`,
      true,
      "Delete",
    );
    if (!ok) return;
    try {
      const res = await api.chats.deleteTurnsFrom(chatId, state.fromTurnId, true);
      cancelSelection();
      await Promise.all([
        store.refreshTurns(),
        store.refreshDrafts(),
        store.refreshImages(),
        store.refreshChatSettings(),
      ]);
      sync.post({ type: "TURN_UPDATE", chatId, payload: { deleted: res.deleted } });
      const images = res.images ? ` and ${res.images} image${res.images === 1 ? "" : "s"}` : "";
      toast(`deleted ${res.deleted} post${res.deleted === 1 ? "" : "s"}${images}`, "success");
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    }
  }

  private send(): void {
    const text = this._text.trim();
    const chatId = store.activeChatId;
    if (!text || this._busy || !chatId) return;
    this._text = "";
    if (parseRoute().windowKind !== null) {
      // Child windows have no queue: hand the prompt to the master shell.
      sync.post({ type: "SEND_PROMPT", chatId, payload: { text } });
      return;
    }
    this.dispatchEvent(
      new CustomEvent("send-prompt", { detail: text, bubbles: true, composed: true }),
    );
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      this.send();
    }
  }

  render() {
    return html`
      <textarea
        placeholder=${this._selectionActive
          ? "Selection mode: click a post in history to delete through the last reply"
          : "Write a message..."}
        .value=${this._text}
        @input=${(e: Event) => (this._text = (e.target as HTMLTextAreaElement).value)}
        @keydown=${this.onKey}
        ?disabled=${!store.activeChatId}
      ></textarea>
      <app-menu
        .items=${this.menuItems()}
        placement="up"
        align="right"
        @menu-select=${this.onMenuSelect}
      ></app-menu>
      <button ?disabled=${this._busy || !store.activeChatId} @click=${this.send}>Send</button>
    `;
  }
}

customElements.define("prompt-bar", PromptBar);
