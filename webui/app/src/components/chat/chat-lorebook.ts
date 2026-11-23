import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { api } from "../../api/client";
import { displayName } from "../../api/naming";
import { store } from "../../state/store";
import { publishChange, subscribeChange } from "../../state/changes";
import { toast } from "../../state/toast";
import { downloadJson } from "../../state/download";
import { confirmAction, infoDialog, promptText } from "../overlays/prompt-dialog";
import "../library/lorebook-entry-editor";
import "../ui/pick-panel";
import "../ui/ui-splitter";
import "../ui/ui-select";
import {
  bookKey,
  renderBooksPane,
  renderEntriesPane,
  renderEntryEditor,
  TYPE_LABEL,
} from "../library/lorebook-views";
import type { FavoriteView, LorebookBook, LorebookBookDetail, LorebookSpec, LorebookType } from "../../api/types";
import { errorMessage } from "../../api/errors";

// Unified lorebook manager: books on the left, entries in the middle,
// one entry editor on the right. State and mutations live here; the panes
// are rendered by `lorebook-views.ts`.
export class ChatLorebookScreen extends LitElement {
  static properties = {
    global: { type: Boolean },
    standalone: { type: Boolean, reflect: true },
    _books: { state: true },
    _details: { state: true },
    _attachOptions: { state: true },
    _attachName: { state: true },
    _selectedBook: { state: true },
    _book: { state: true },
    _selectedEntry: { state: true },
    _booksWidth: { state: true },
    _entriesWidth: { state: true },
    _error: { state: true },
    _loadingBook: { state: true },
    _entryBusy: { state: true },
    _favorites: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: 60;
        display: grid;
        place-items: center;
        background: rgba(0, 0, 0, 0.5);
      }
      :host([standalone]) {
        position: static;
        display: block;
        height: 100%;
        background: var(--bg);
      }
      :host([standalone]) .box {
        width: 100%;
        height: 100%;
        border: 0;
        border-radius: 0;
      }
      .box {
        width: min(1180px, 97vw);
        height: min(780px, 94vh);
        display: flex;
        flex-direction: column;
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        overflow: hidden;
      }
      header {
        display: flex;
        gap: var(--space-2);
        align-items: center;
        padding: 8px 10px;
        border-bottom: 1px solid var(--border);
      }
      header h3 {
        margin: 0;
        font-size: var(--font-title);
      }
      header .spacer {
        flex: 1;
      }
      .body {
        flex: 1;
        min-height: 0;
        display: grid;
        grid-template-columns: var(--books-w, 250px) 6px var(--entries-w, 260px) 6px 1fr;
      }
      .pane {
        min-height: 0;
        display: flex;
        flex-direction: column;
        border-right: 1px solid var(--border);
      }
      .pane:last-child {
        border-right: 0;
      }
      .pane-head {
        display: flex;
        gap: var(--space-1);
        align-items: center;
        padding: 6px;
        border-bottom: 1px solid var(--border);
      }
      .pane-head h4 {
        margin: 0;
        font-size: var(--font-label);
        flex: 1;
      }
      .pane-head .spacer {
        flex: 0 0 auto;
      }
      .pane-menu {
        position: relative;
      }
      .pane-menu > summary {
        list-style: none;
        cursor: pointer;
        padding: 0 6px;
        line-height: 18px;
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        color: var(--muted);
      }
      .pane-menu > summary::-webkit-details-marker {
        display: none;
      }
      .pane-menu[open] > summary {
        border-color: var(--accent);
        color: var(--accent);
      }
      .pane-menu .menu {
        position: absolute;
        right: 0;
        top: calc(100% + 4px);
        z-index: 40;
        display: grid;
        min-width: 140px;
        padding: 3px;
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: var(--radius);
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45);
      }
      .pane-menu .menu button {
        text-align: left;
        border: 0;
        background: transparent;
        padding: 4px 8px;
        border-radius: var(--radius-sm);
      }
      .pane-menu .menu button:hover {
        background: rgba(124, 156, 255, 0.12);
      }
      .pane-menu .menu button.danger {
        color: var(--danger);
      }
      .filters {
        display: flex;
        flex-direction: column;
        gap: var(--space-1);
        padding: 6px;
        border-bottom: 1px solid var(--border);
      }
      .filters .row {
        display: flex;
        gap: var(--space-1);
      }
      .filters input,
      .filters select,
      .filters ui-select {
        flex: 1;
        min-width: 0;
      }
      .list {
        flex: 1;
        min-height: 0;
        display: flex;
      }

      main {
        min-height: 0;
        overflow: auto;
        padding: 10px;
      }
      h4 {
        margin: 0 0 8px;
        font-size: calc(var(--font-label) + 1px);
      }
      input,
      select {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        padding: 3px 5px;
      }

      .error {
        color: var(--danger);
        font-size: var(--font-label);
        padding: 4px 8px;
      }
      .muted {
        color: var(--muted);
        font-size: var(--font-label);
      }

      @media (max-width: 900px) {
        .body {
          grid-template-columns: 1fr;
          grid-template-rows: 180px 180px 1fr;
        }
        .pane {
          border-right: 0;
          border-bottom: 1px solid var(--border);
        }
      }
    `,
  ];

  declare global: boolean;
  declare standalone: boolean;
  declare _books: LorebookBook[];
  declare _details: Record<string, LorebookBookDetail>;
  declare _attachOptions: LorebookBook[];
  declare _attachName: string;
  declare _selectedBook: string | null;
  declare _book: LorebookBookDetail | null;
  declare _selectedEntry: string | null;
  declare _booksWidth: number;
  declare _entriesWidth: number;
  declare _error: string;
  declare _loadingBook: boolean;
  declare _entryBusy: boolean;
  declare _favorites: FavoriteView[];
  private unsubscribeStore?: () => void;
  private detachChanges?: () => void;
  private lastChatId: number | null = null;

  constructor() {
    super();
    this.global = false;
    this.standalone = false;
    this._books = [];
    this._details = {};
    this._attachOptions = [];
    this._attachName = "";
    this._selectedBook = null;
    this._book = null;
    this._selectedEntry = null;
    this._booksWidth = 250;
    this._entriesWidth = 260;
    this._error = "";
    this._loadingBook = false;
    this._entryBusy = false;
    this._favorites = [];
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.lastChatId = store.activeChatId;
    this.unsubscribeStore = store.subscribe(() => {
      if (this.global || store.activeChatId === this.lastChatId) return;
      this.lastChatId = store.activeChatId;
      void this.loadBooks(true);
    });
    void this.loadBooks(true);
    this.detachChanges = subscribeChange(
      "lorebook",
      () => {
        void this.loadBooks(true).then(() => {
          if (this._selectedBook) void this.reloadBook();
        });
      },
      { remoteOnly: true },
    );
  }

  disconnectedCallback(): void {
    this.unsubscribeStore?.();
    this.detachChanges?.();
    this.detachChanges = undefined;
    super.disconnectedCallback();
  }

  /** Star/unstar the selected entry in this chat. */
  favoriteAction = (name: string) => {
    const book = this._book;
    if (!book || !name) return null;
    const existing = this._favorites.find(
      (fav) => fav.scope === book.type && fav.book === book.id && fav.name === name,
    );
    return html`<button
      type="button"
      class="favorite"
      title=${existing ? "unstar this entry" : "star this entry"}
      @click=${() => void this.toggleFavorite(name)}
    >${existing ? "★ starred" : "☆ star"}</button>`;
  };

  private async toggleFavorite(name: string): Promise<void> {
    const book = this._book;
    const chat = store.activeChatId;
    if (!book || !name || !chat) return;
    const existing = this._favorites.find(
      (fav) => fav.scope === book.type && fav.book === book.id && fav.name === name,
    );
    try {
      if (existing) {
        await api.chats.removeFavorite(chat, existing.id);
      } else {
        const spec = book.entries[name];
        if (spec && spec.transient !== true) {
          await infoDialog(
            "Static entry",
            "This entry is static: editing it appends an update every turn. Transient entries reinsert the current text each turn. Star it anyway?",
          );
        }
        await api.chats.addFavorite(chat, {
          scope: book.type,
          book: book.id,
          entry: name,
        });
      }
      const res = await api.chats.favorites(chat);
      this._favorites = res.favorites;
      this.notifyLorebook(book, name);
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  /** Publishes a lorebook write so other windows refresh the same book. */
  private notifyLorebook(book: Pick<LorebookBook, "type" | "id">, entry?: string): void {
    publishChange("lorebook", {
      scope: book.type,
      target: book.id,
      ...(entry ? { entry } : {}),
      chatId: book.type === "chat" ? Number(book.id) : undefined,
    });
  }

  private async loadBooks(initial = false): Promise<void> {
    try {
      const chat = this.global ? undefined : (store.activeChatId ?? undefined);
      const [result, userBooks, favorites] = await Promise.all([
        api.lorebooks.list({
          return: "complete",
          chat,
        }),
        chat
          ? api.lorebooks.list({ scope: "user", return: "books" })
          : Promise.resolve({ books: [] as LorebookBook[] }),
        chat
          ? api.chats.favorites(chat)
          : Promise.resolve({ favorites: [] as FavoriteView[] }),
      ]);
      this._favorites = favorites.favorites;
      const books = result.books;
      this._attachOptions = userBooks.books;
      this._books = books;
      const details: Record<string, LorebookBookDetail> = {};
      for (const book of books) {
        if (book.entries && !Array.isArray(book.entries)) {
          details[bookKey(book)] = {
            type: book.type,
            id: book.id,
            name: book.name,
            created_by: book.created_by,
            version: book.version,
            entries: book.entries,
          };
        }
      }
      this._details = details;
      if (this._selectedBook && !books.some((b) => bookKey(b) === this._selectedBook)) {
        this._selectedBook = null;
        this._book = null;
        this._selectedEntry = null;
      }
      if (this._selectedBook && details[this._selectedBook]) {
        this._book = details[this._selectedBook];
      }
      if (initial && !this._selectedBook && books.length) {
        const chatBook = this.global
          ? undefined
          : books.find((b) => b.type === "chat" && b.id === String(store.activeChatId));
        const preferred =
          chatBook ?? books.find((b) => b.type === "user") ?? books[0];
        await this.selectBook(preferred);
      }
    } catch (err) {
      this._error = errorMessage(err);
      toast(this._error, "error");
    }
  }

  private async selectBook(book: LorebookBook): Promise<void> {
    this._selectedBook = bookKey(book);
    this._selectedEntry = null;
    const detail = this._details[this._selectedBook];
    if (detail) {
      this._book = detail;
      return;
    }
    await this.reloadBook();
  }

  /** Selects an entry, or clears the selection for a new entry. */
  selectEntry(name: string | null): void {
    this._selectedEntry = name;
  }

  setAttachName(name: string): void {
    this._attachName = name;
  }

  private async reloadBook(): Promise<void> {
    if (!this._selectedBook) return;
    const [type, ...rest] = this._selectedBook.split(":");
    this._loadingBook = true;
    try {
      const book = await api.lorebooks.book(type as LorebookType, rest.join(":"));
      this._book = book;
      this._details = { ...this._details, [this._selectedBook]: book };
      this._books = this._books.map((b) =>
        bookKey(b) === this._selectedBook ? { ...b, count: Object.keys(book.entries).length } : b,
      );
      if (this._selectedEntry && !book.entries[this._selectedEntry]) {
        this._selectedEntry = null;
      }
    } catch (err) {
      this._error = errorMessage(err);
      toast(this._error, "error");
    } finally {
      this._loadingBook = false;
    }
  }

  async saveEntry(e: CustomEvent<{ name: string; spec: LorebookSpec }>): Promise<void> {
    const book = this._book;
    if (!book) return;
    const name = e.detail.name.trim();
    const spec = { ...e.detail.spec, description: e.detail.spec.description.trim() };
    if (!this._selectedEntry && !name) {
      toast("entry name is required", "error");
      return;
    }
    if (!spec.description) {
      toast("lorebook description is required", "error");
      return;
    }
    if (spec.probability !== undefined && (spec.probability < 0 || spec.probability > 100)) {
      toast("probability must be between 0 and 100", "error");
      return;
    }
    this._entryBusy = true;
    try {
      if (this._selectedEntry) {
        await api.lorebooks.updateEntry(book.type, book.id, this._selectedEntry, spec);
        toast(`saved ${this._selectedEntry}`, "success");
      } else {
        await api.lorebooks.createEntry(book.type, book.id, name, spec);
        toast(`added ${name}`, "success");
        this._selectedEntry = name;
      }
      await this.reloadBook();
      this.notifyLorebook(book, this._selectedEntry ?? name);
    } catch (err) {
      this._error = errorMessage(err);
      toast(this._error, "error");
    } finally {
      this._entryBusy = false;
    }
  }

  /** Quick on/off from the entry list: flips the enabled gate and reloads. */
  async toggleEntry(name: string): Promise<void> {
    const book = this._book;
    const spec = book?.entries[name];
    if (!book || !spec) return;
    try {
      await api.lorebooks.updateEntry(book.type, book.id, name, {
        ...spec,
        enabled: spec.enabled === false,
      });
      await this.reloadBook();
      this.notifyLorebook(book, name);
    } catch (err) {
      this._error = errorMessage(err);
      toast(this._error, "error");
    }
  }

  async deleteEntry(name: string): Promise<void> {
    const book = this._book;
    if (!book || !(await confirmAction(
      "Delete entry",
      `Delete entry "${name}" from ${TYPE_LABEL[book.type]} ${book.id}?`,
      true,
      "Delete",
    ))) return;
    try {
      await api.lorebooks.removeEntry(book.type, book.id, name);
      toast(`deleted ${name}`, "success");
      if (this._selectedEntry === name) this._selectedEntry = null;
      await this.reloadBook();
      this.notifyLorebook(book, name);
    } catch (err) {
      this._error = errorMessage(err);
      toast(this._error, "error");
    }
  }

  async exportBook(): Promise<void> {
    const book = this._book;
    if (!book || book.type !== "user") return;
    try {
      const bundle = await api.exportBundle("lorebook", book.name);
      downloadJson(`chronicles-lorebook-${displayName(book.name)}.json`, bundle);
      toast(`exported ${displayName(book.name)}`, "success");
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    }
  }

  async clearBook(): Promise<void> {
    const book = this._book;
    if (!book) return;
    const verb = book.type === "user" ? "Delete the user lorebook" : "Clear every entry in";
    if (!(await confirmAction(book.type === "user" ? "Delete lorebook" : "Clear lorebook",
      `${verb} "${displayName(book.name)}"?`, true, book.type === "user" ? "Delete" : "Clear"))) return;
    try {
      await api.lorebooks.deleteBook(book.type, book.id);
      toast(book.type === "user" ? `deleted ${displayName(book.name)}` : `cleared ${book.name}`, "success");
      this._selectedEntry = null;
      await this.loadBooks();
      if (book.type === "user") {
        this._selectedBook = null;
        this._book = null;
      } else {
        await this.reloadBook();
      }
      this.notifyLorebook(book);
    } catch (err) {
      this._error = errorMessage(err);
      toast(this._error, "error");
    }
  }

  private popOut(): void {
    this.dispatchEvent(new CustomEvent("open-lorebook-window", {
      detail: { global: this.global },
      bubbles: true,
      composed: true,
    }));
  }

  private attachedRefs(): string[] {
    return [...(store.chatInfo?.lorebook_refs ?? [])];
  }

  private async setAttachments(names: string[]): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) return;
    try {
      const info = await api.chats.updateSettings(chatId, { lorebook_refs: names });
      store.setChatInfo(info);
      publishChange("chat-settings", { chatId });
      publishChange("lorebook", { chatId, action: "attachments" });
      await this.loadBooks();
    } catch (err) {
      this._error = errorMessage(err);
      toast(this._error, "error");
    }
  }

  async attachSelected(): Promise<void> {
    const name = this._attachName.trim();
    if (!name) return;
    this._attachName = "";
    await this.setAttachments([...this.attachedRefs(), name]);
  }

  async detach(name: string): Promise<void> {
    await this.setAttachments(this.attachedRefs().filter((ref) => ref !== name));
  }

  async createUserBook(): Promise<void> {
    const name = await promptText("New user lorebook", "Give the lorebook a name.", "", "Lorebook name");
    const bookName = name?.trim();
    if (!bookName) return;
    try {
      const created = await api.lorebooks.createBook("user", bookName, {});
      toast(`created ${displayName(created.name)}`, "success");
      await this.loadBooks();
      const book = this._books.find((b) => b.type === "user" && b.id === created.id);
      if (book) {
        await this.selectBook(book);
        this.notifyLorebook(book);
      }
    } catch (err) {
      this._error = errorMessage(err);
      toast(this._error, "error");
    }
  }

  selectBookKey(key: string): void {
    const book = this._books.find((candidate) => bookKey(candidate) === key);
    if (book) {
      void this.selectBook(book);
      return;
    }
    this._selectedBook = key;
    this._selectedEntry = null;
    void this.reloadBook();
  }

  render() {
    return html`
      <div class="box">
        <header>
          <h3>Lorebooks</h3>
          <span class="muted">
            ${this.global
              ? "global"
              : store.activeChatId
                ? `chat #${store.activeChatId}${store.chatInfo ? ` · ${store.chatInfo.universe}` : ""}`
                : "all books"}
          </span>
          <span class="spacer"></span>
          ${this._loadingBook ? html`<span class="muted">loading…</span>` : null}
          ${this.standalone
            ? null
            : html`<button title="open in a child window" @click=${this.popOut}>pop out</button>`}
          <button @click=${() => this.dispatchEvent(new CustomEvent("close"))}>close</button>
        </header>
        ${this._error ? html`<div class="error">${this._error}</div>` : null}
        <div
          class="body"
          style=${`--books-w:${this._booksWidth}px;--entries-w:${this._entriesWidth}px`}
        >
          ${renderBooksPane(this)}
          <ui-splitter
            axis="x"
            .value=${this._booksWidth}
            min="180"
            max="420"
            default-value="250"
            storage-key="chronicles.lorebookBooksWidth"
            label="Resize the books list"
            @resize=${(e: CustomEvent<number>) => (this._booksWidth = e.detail)}
          ></ui-splitter>
          ${renderEntriesPane(this)}
          <ui-splitter
            axis="x"
            .value=${this._entriesWidth}
            min="200"
            max="460"
            default-value="260"
            storage-key="chronicles.lorebookEntriesWidth"
            label="Resize the entries list"
            @resize=${(e: CustomEvent<number>) => (this._entriesWidth = e.detail)}
          ></ui-splitter>
          ${renderEntryEditor(this)}
        </div>
      </div>
    `;
  }
}

customElements.define("chat-lorebook", ChatLorebookScreen);
