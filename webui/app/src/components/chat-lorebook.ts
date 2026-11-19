import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { api } from "../api/client";
import { store } from "../state/store";
import { sync } from "../state/sync";
import { toast } from "../state/toast";
import { matchesSearch } from "../state/search";
import { confirmAction, promptText } from "./prompt-dialog";
import "./lorebook-entry-editor";
import "./virtual-list";
import "./ui-select";
import type { SelectChangeDetail, SelectOption } from "./ui-select";
import type {
  LorebookBook,
  LorebookBookDetail,
  LorebookSpec,
  LorebookType,
} from "../api/types";

const TYPE_LABEL: Record<LorebookType, string> = {
  user: "user",
  universe: "universe",
  chat: "chat",
};

function bookKey(book: LorebookBook): string {
  return `${book.type}:${book.id}`;
}

// Unified lorebook manager: books on the left, entries in the middle,
// one entry editor on the right.
export class ChatLorebookScreen extends LitElement {
  static properties = {
    global: { type: Boolean },
    standalone: { type: Boolean },
    _books: { state: true },
    _details: { state: true },
    _attachOptions: { state: true },
    _attachName: { state: true },
    _selectedBook: { state: true },
    _book: { state: true },
    _selectedEntry: { state: true },
    _bookQuery: { state: true },
    _typeFilter: { state: true },
    _entryQuery: { state: true },
    _error: { state: true },
    _loadingBook: { state: true },
    _entryBusy: { state: true },
  };

  static styles = [
    sharedStyles,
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
        border-radius: 8px;
        overflow: hidden;
      }
      header {
        display: flex;
        gap: 8px;
        align-items: center;
        padding: 8px 10px;
        border-bottom: 1px solid var(--border);
      }
      header h3 {
        margin: 0;
        font-size: 15px;
      }
      header .spacer {
        flex: 1;
      }
      .body {
        flex: 1;
        min-height: 0;
        display: grid;
        grid-template-columns: 250px 260px 1fr;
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
        gap: 4px;
        align-items: center;
        padding: 6px;
        border-bottom: 1px solid var(--border);
      }
      .pane-head h4 {
        margin: 0;
        font-size: 12px;
        flex: 1;
      }
      .filters {
        display: flex;
        flex-direction: column;
        gap: 4px;
        padding: 6px;
        border-bottom: 1px solid var(--border);
      }
      .filters .row {
        display: flex;
        gap: 4px;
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
      .badge {
        font-size: 10px;
        color: var(--muted);
        border: 1px solid var(--border);
        border-radius: 999px;
        padding: 0 5px;
      }
      main {
        min-height: 0;
        overflow: auto;
        padding: 10px;
      }
      h4 {
        margin: 0 0 8px;
        font-size: 13px;
      }
      input,
      select {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: 4px;
        padding: 3px 5px;
      }
      .row {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      .error {
        color: var(--danger);
        font-size: 12px;
        padding: 4px 8px;
      }
      .muted {
        color: var(--muted);
        font-size: 12px;
      }
      .hint {
        font-size: 11px;
        color: var(--muted);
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
  declare _bookQuery: string;
  declare _typeFilter: "all" | LorebookType;
  declare _entryQuery: string;
  declare _error: string;
  declare _loadingBook: boolean;
  declare _entryBusy: boolean;
  private unsubscribeStore?: () => void;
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
    this._bookQuery = "";
    this._typeFilter = "all";
    this._entryQuery = "";
    this._error = "";
    this._loadingBook = false;
    this._entryBusy = false;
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
  }

  disconnectedCallback(): void {
    this.unsubscribeStore?.();
    super.disconnectedCallback();
  }

  private async loadBooks(initial = false): Promise<void> {
    try {
      const chat = this.global ? undefined : (store.activeChatId ?? undefined);
      const [result, userBooks] = await Promise.all([
        api.lorebooks.list({
          return: "complete",
          scope: this._typeFilter === "all" ? undefined : this._typeFilter,
          q: this._bookQuery.trim() || undefined,
          chat,
        }),
        chat
          ? api.lorebooks.list({ scope: "user", return: "books" })
          : Promise.resolve({ books: [] as LorebookBook[] }),
      ]);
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
      this._error = err instanceof Error ? err.message : String(err);
      toast(this._error, "error");
    }
  }

  private async selectBook(book: LorebookBook): Promise<void> {
    this._selectedBook = bookKey(book);
    this._selectedEntry = null;
    this._entryQuery = "";
    const detail = this._details[this._selectedBook];
    if (detail) {
      this._book = detail;
      return;
    }
    await this.reloadBook();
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
      this._error = err instanceof Error ? err.message : String(err);
      toast(this._error, "error");
    } finally {
      this._loadingBook = false;
    }
  }

  private entries(): { name: string; spec: LorebookSpec }[] {
    if (!this._book) return [];
    return Object.entries(this._book.entries)
      .filter(([name, spec]) =>
        matchesSearch([name, spec.description, ...(spec.match?.keyword?.list ?? spec.keyword?.list ?? [])], this._entryQuery),
      )
      .map(([name, spec]) => ({ name, spec }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  private editorKey(): string {
    const book = this._book;
    if (!book) return "none";
    return `${book.type}:${book.id}:${this._selectedEntry ?? "__new__"}`;
  }

  private async saveEntry(e: CustomEvent<{ name: string; spec: LorebookSpec }>): Promise<void> {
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
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
      toast(this._error, "error");
    } finally {
      this._entryBusy = false;
    }
  }

  private async deleteEntry(name: string): Promise<void> {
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
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
      toast(this._error, "error");
    }
  }

  private async clearBook(): Promise<void> {
    const book = this._book;
    if (!book) return;
    const verb = book.type === "user" ? "Delete the user lorebook" : "Clear every entry in";
    if (!(await confirmAction(book.type === "user" ? "Delete lorebook" : "Clear lorebook",
      `${verb} "${book.name}"?`, true, book.type === "user" ? "Delete" : "Clear"))) return;
    try {
      await api.lorebooks.deleteBook(book.type, book.id);
      toast(book.type === "user" ? `deleted ${book.name}` : `cleared ${book.name}`, "success");
      this._selectedEntry = null;
      await this.loadBooks();
      if (book.type === "user") {
        this._selectedBook = null;
        this._book = null;
      } else {
        await this.reloadBook();
      }
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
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
      sync.post({ type: "CHAT_SETTINGS_CHANGED", chatId });
      await this.loadBooks();
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
      toast(this._error, "error");
    }
  }

  private async attachSelected(): Promise<void> {
    const name = this._attachName.trim();
    if (!name) return;
    this._attachName = "";
    await this.setAttachments([...this.attachedRefs(), name]);
  }

  private attachSelectOptions(options: LorebookBook[]): SelectOption[] {
    return options.map((book) => ({
      key: book.name,
      label: book.name,
      meta: `${book.count} ${book.count === 1 ? "entry" : "entries"}`,
    }));
  }

  private async detach(name: string): Promise<void> {
    await this.setAttachments(this.attachedRefs().filter((ref) => ref !== name));
  }

  private async createUserBook(): Promise<void> {
    const name = await promptText("New user lorebook", "Give the lorebook a name.", "", "Lorebook name");
    const bookName = name?.trim();
    if (!bookName) return;
    try {
      await api.lorebooks.createBook("user", bookName, {});
      toast(`created ${bookName}`, "success");
      await this.loadBooks();
      const book = this._books.find((b) => b.type === "user" && b.id === bookName);
      if (book) await this.selectBook(book);
    } catch (err) {
      this._error = err instanceof Error ? err.message : String(err);
      toast(this._error, "error");
    }
  }

  private renderAttachments() {
    if (this.global || !store.activeChatId) return null;
    const attached = new Set(this.attachedRefs());
    const options = this._attachOptions.filter((b) => !attached.has(b.name));
    return html`
      <div class="filters">
        <div class="row">
          <ui-select
            .items=${this.attachSelectOptions(options)}
            .value=${this._attachName}
            placeholder="attach user book…"
            searchable
            virtual
            row-height="30"
            menu-height="260"
            empty-text=${attached.size ? "All user books are attached" : "No user books yet"}
            action-label="attach"
            action-title="Attach the selected user book to this chat"
            @change=${(e: CustomEvent<SelectChangeDetail>) => (this._attachName = String(e.detail.key))}
            @select-action=${() => void this.attachSelected()}
          ></ui-select>
        </div>
        ${attached.size
          ? html`<div class="row">
              ${[...attached].map(
                (name) => html`<span class="badge">${name} <a title="detach" @click=${() => this.detach(name)}>×</a></span>`,
              )}
            </div>`
          : html`<span class="hint">No user books attached.</span>`}
      </div>
    `;
  }

  private renderBookRow = (book: LorebookBook, selectedKey: string | number | null) => html`
    <div
      class="row ${selectedKey === bookKey(book) ? "selected" : ""}"
      @click=${() => this.selectBook(book)}
    >
      <div class="row-main">
        <span class="row-name">${book.name}</span>
        <span class="row-meta">${TYPE_LABEL[book.type]} · ${book.id}</span>
      </div>
      <span class="badge">${book.count}</span>
    </div>
  `;

  private renderEntryRow = (
    entry: { name: string; spec: LorebookSpec },
    selectedKey: string | number | null,
  ) => html`
    <div
      class="row ${selectedKey === entry.name ? "selected" : ""}"
      @click=${() => (this._selectedEntry = entry.name)}
    >
      <div class="row-main">
        <span class="row-name">${entry.name}</span>
        <span class="row-meta">${entry.spec.turn_type ?? "user"}${entry.spec.transient ? " · transient" : ""}</span>
      </div>
      <span
        class="badge"
        style=${entry.spec.enabled !== false ? "color:#6fbf73" : ""}
      >${entry.spec.enabled !== false ? "on" : "off"}</span>
    </div>
  `;

  private renderBooks() {
    return html`
      <div class="pane">
        <div class="pane-head">
          <h4>Books</h4>
          <span class="muted">${this._books.length}</span>
          ${this.global || !store.activeChatId
            ? html`<button title="new user lorebook" @click=${this.createUserBook}>+ book</button>`
            : null}
        </div>
        ${this.renderAttachments()}
        <div class="filters">
          <div class="row">
            <input
              placeholder="search books…"
              .value=${this._bookQuery}
              @input=${(e: Event) => (this._bookQuery = (e.target as HTMLInputElement).value)}
              @change=${() => this.loadBooks()}
            />
          </div>
          <div class="row">
            <select
              .value=${this._typeFilter}
              @change=${(e: Event) => {
                this._typeFilter = (e.target as HTMLSelectElement).value as typeof this._typeFilter;
                void this.loadBooks();
              }}
            >
              <option value="all">all types</option>
              <option value="user">user</option>
              <option value="universe">universe</option>
              <option value="chat">chat</option>
            </select>
          </div>
        </div>
        <div class="list">
          ${this._books.length
            ? html`<virtual-list
                .items=${this._books}
                .rowHeight=${46}
                .selectedKey=${this._selectedBook}
                .resetKey=${`${this._bookQuery}|${this._typeFilter}`}
                .renderItem=${this.renderBookRow}
              ></virtual-list>`
            : html`<div class="muted" style="padding:10px">No books.</div>`}
        </div>
      </div>
    `;
  }

  private renderEntries() {
    if (!this._book) {
      return html`<div class="pane"><div class="muted" style="padding:10px">Select a book.</div></div>`;
    }
    const entries = this.entries();
    return html`
      <div class="pane">
        <div class="pane-head">
          <h4>${this._book.name}</h4>
          <button title="new entry" @click=${() => (this._selectedEntry = null)}>+</button>
        </div>
        <div class="filters">
          <div class="row">
            <input
              placeholder="search entries…"
              .value=${this._entryQuery}
              @input=${(e: Event) => (this._entryQuery = (e.target as HTMLInputElement).value)}
            />
          </div>
        </div>
        <div class="list">
          ${entries.length
            ? html`<virtual-list
                .items=${entries}
                .rowHeight=${46}
                .selectedKey=${this._selectedEntry}
                .resetKey=${`${this._selectedBook}|${this._entryQuery}`}
                .renderItem=${this.renderEntryRow}
              ></virtual-list>`
            : html`<div class="muted" style="padding:10px">No entries.</div>`}
        </div>
      </div>
    `;
  }

  private renderEditor() {
    if (!this._book) {
      return html`<main><div class="muted">Select a book to manage its entries.</div></main>`;
    }
    const entry = this._selectedEntry ? this._book.entries[this._selectedEntry] : undefined;
    return html`
      <main>
        <h4>
          ${entry ? `Edit: ${this._selectedEntry}` : `New entry in ${this._book.name}`}
          <span class="badge">${TYPE_LABEL[this._book.type]}</span>
        </h4>
        <lorebook-entry-editor
          .spec=${entry ?? null}
          .name=${this._selectedEntry ?? ""}
          .entryKey=${this.editorKey()}
          .nameEditable=${!entry}
          .showActions=${true}
          .busy=${this._entryBusy}
          @save=${this.saveEntry}
          @remove=${() => this._selectedEntry && this.deleteEntry(this._selectedEntry)}
        ></lorebook-entry-editor>
        <div class="row" style="margin-top:10px">
          <button type="button" @click=${this.clearBook}>${this._book.type === "user" ? "delete book" : "clear book"}</button>
        </div>
        <span class="hint">Transient/probability entries land in the late transient block.</span>
      </main>
    `;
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
        <div class="body">
          ${this.renderBooks()}
          ${this.renderEntries()}
          ${this.renderEditor()}
        </div>
      </div>
    `;
  }
}

customElements.define("chat-lorebook", ChatLorebookScreen);
