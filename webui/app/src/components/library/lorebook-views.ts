// Presentational panes for the lorebook screen: books, entries, the entry
// editor, and the chat attachment strip. The element owns state and actions.
import { html } from "lit";
import { displayName } from "../../api/naming";
import { store } from "../../state/store";
import { entryMeta, entryTags } from "../../state/lorebook-filter";
import type { LorebookBook, LorebookBookDetail, LorebookSpec, LorebookType } from "../../api/types";
import type { PickerOption } from "../ui/ui-picker";
import { PICK_PRIORITY_SORTS, PICK_SORTS, type PickFilterOption, type PickItem, type PickSortOption } from "../ui/ui-pick-panel";
import "../ui/ui-help";
import "../ui/ui-token-count";

export const TYPE_LABEL: Record<LorebookType, string> = {
  user: "user",
  universe: "universe",
  chat: "chat",
};

export function bookKey(book: LorebookBook): string {
  return `${book.type}:${book.id}`;
}

/** User-facing label: user books show the display part of the canonical name. */
export function bookLabel(book: { type: LorebookType; name: string }): string {
  return book.type === "user" ? displayName(book.name) : book.name;
}

export const BOOK_SORTS: PickSortOption[] = [
  ...PICK_SORTS,
  {
    key: "count",
    label: "Most entries",
    compare: (a, b) =>
      (b.values?.count ?? 0) - (a.values?.count ?? 0) ||
      a.label.localeCompare(b.label),
  },
];

/** State and actions the panes read from `chat-lorebook`. */
export interface LorebookHost {
  global: boolean;
  standalone: boolean;
  _books: LorebookBook[];
  _details: Record<string, LorebookBookDetail>;
  _attachOptions: LorebookBook[];
  _attachName: string;
  _book: LorebookBookDetail | null;
  _selectedBook: string | null;
  _selectedEntry: string | null;
  _entryBusy: boolean;
  createUserBook(): Promise<void>;
  selectBookKey(key: string): void;
  selectEntry(name: string | null): void;
  deleteEntry(name: string): Promise<void>;
  toggleEntry(name: string): Promise<void>;
  saveEntry(e: CustomEvent<{ name: string; spec: LorebookSpec }>): Promise<void>;
  /** Optional star action for the selected entry (chat lorebook only). */
  favoriteAction?: (name: string) => unknown;
  clearBook(): Promise<void>;
  exportBook(): Promise<void>;
  attachSelected(): Promise<void>;
  detach(name: string): Promise<void>;
  setAttachName(name: string): void;
}

export function bookItems(books: LorebookBook[]): PickItem[] {
  return books.map((book) => ({
    key: bookKey(book),
    label: bookLabel(book),
    meta: book.type === "user"
      ? `${TYPE_LABEL[book.type]} · ${book.created_by || "local"}`
      : `${TYPE_LABEL[book.type]} · ${book.id}`,
    tags: [`type:${book.type}`],
    keywords: [book.name],
    badges: [String(book.count)],
    values: { count: book.count ?? 0 },
  }));
}

export function bookFilters(books: LorebookBook[]): PickFilterOption[] {
  const items = bookItems(books);
  const types: LorebookType[] = ["chat", "universe", "user"];
  return types
    .map((type) => ({
      key: `type:${type}`,
      label: TYPE_LABEL[type],
      count: items.filter((item) => item.tags?.includes(`type:${type}`)).length,
      group: "type",
    }))
    .filter((filter) => (filter.count ?? 0) > 0);
}

export function entryItems(book: LorebookBookDetail | null): PickItem[] {
  if (!book) return [];
  return Object.entries(book.entries).map(([name, spec]) => ({
    key: name,
    label: name,
    meta: entryMeta(spec),
    note: spec.description,
    tags: entryTags(spec),
    priority: spec.priority ?? 0,
    // The leading switch is the on/off gate; only flags that are not a switch
    // stay as right-side badges.
    toggle: { checked: spec.enabled !== false, title: "Enable or disable this entry" },
    badges: spec.transient ? ["transient"] : [],
  }));
}

/** Only offer trigger-type filters that at least one entry uses. */
export function entryFilters(book: LorebookBookDetail | null): PickFilterOption[] {
  const items = entryItems(book);
  const count = (tag: string) => items.filter((item) => item.tags?.includes(tag)).length;
  return [
    { key: "turn", label: "turn", count: count("turn") },
    { key: "keyword", label: "keyword/BM25", count: count("keyword") },
    { key: "probability", label: "probability", count: count("probability") },
  ].filter((filter) => (filter.count ?? 0) > 0);
}

export function attachOptions(options: LorebookBook[]): PickerOption[] {
  return options.map((book) => ({
    key: book.name,
    label: bookLabel(book),
    meta: `${book.count} ${book.count === 1 ? "entry" : "entries"}`,
  }));
}

/** Remount key for the entry editor (book + selected entry). */
export function entryEditorKey(book: LorebookBookDetail | null, selected: string | null): string {
  if (!book) return "none";
  return `${book.type}:${book.id}:${selected ?? "__new__"}`;
}

export function renderAttachments(host: LorebookHost) {
  if (host.global || !store.activeChatId) return null;
  const attached = new Set(store.chatInfo?.lorebook_refs ?? []);
  const options = host._attachOptions.filter((b) => !attached.has(b.name));
  return html`
    <div class="filters">
      <div class="row">
        <ui-picker
          .items=${attachOptions(options)}
          .value=${host._attachName}
          placeholder="attach user book…"
          searchable
          virtual
          row-height="30"
          menu-height="260"
          empty-text=${attached.size ? "All user books are attached" : "No user books yet"}
          action-label="attach"
          action-title="Attach the selected user book to this chat"
          @change=${(e: CustomEvent<{ key: string }>) => host.setAttachName(String(e.detail.key))}
          @select-action=${() => void host.attachSelected()}
        ></ui-picker>
      </div>
      ${attached.size
        ? html`<div class="row">
            ${[...attached].map(
              (name) => html`<span class="badge">${name} <a title="detach" @click=${() => void host.detach(name)}>×</a></span>`,
            )}
          </div>`
        : html`<span class="hint">No user books attached.</span>`}
    </div>
  `;
}

export function renderBooksPane(host: LorebookHost) {
  return html`
    <div class="pane">
      <div class="pane-head">
        <h4>Books</h4>
        <span class="muted">${host._books.length}</span>
        ${host.global || !store.activeChatId
          ? html`<button title="new user lorebook" @click=${host.createUserBook}>+ book</button>`
          : null}
      </div>
      ${renderAttachments(host)}
      <div class="list">
        <pick-panel
          .items=${bookItems(host._books)}
          .selectedKey=${host._selectedBook}
          .sorts=${BOOK_SORTS}
          .filters=${bookFilters(host._books)}
          .resetKey=${host.global ? "global" : `chat:${store.activeChatId ?? 0}`}
          row-height="46"
          search-placeholder="search books…"
          empty-text="No books."
          no-results-text="No books match."
          @select=${(e: CustomEvent<string>) => host.selectBookKey(e.detail)}
        ></pick-panel>
      </div>
    </div>
  `;
}

export function renderEntriesPane(host: LorebookHost) {
  if (!host._book) {
    return html`<div class="pane"><div class="muted" style="padding:10px">Select a book.</div></div>`;
  }
  return html`
    <div class="pane">
      <div class="pane-head">
        <h4>${bookLabel(host._book)} <ui-help label="entry switches" text="The switch on each entry row is the enable gate: a disabled entry never triggers, whatever its turn, keyword or probability methods say."></ui-help></h4>
        <token-count
          .texts=${Object.values(host._book.entries ?? {}).map((entry) => entry.description ?? "")}
          label="book total"
        ></token-count>
        <span class="spacer"></span>
        <button title="new entry" @click=${() => host.selectEntry(null)}>+</button>
        <details class="pane-menu">
          <summary title="book actions" aria-label="book actions">⋯</summary>
          <div class="menu">
            ${host._book.type === "user"
              ? html`<button
                  type="button"
                  @click=${(e: Event) => {
                    (e.currentTarget as HTMLElement).closest("details")?.removeAttribute("open");
                    void host.exportBook();
                  }}
                >
                  export book
                </button>`
              : null}
            <button
              type="button"
              class="danger"
              @click=${(e: Event) => {
                (e.currentTarget as HTMLElement).closest("details")?.removeAttribute("open");
                void host.clearBook();
              }}
            >
              ${host._book.type === "user" ? "delete book" : "clear book"}
            </button>
          </div>
        </details>
      </div>
      <div class="list">
        <pick-panel
          .items=${entryItems(host._book)}
          .selectedKey=${host._selectedEntry}
          .sorts=${PICK_PRIORITY_SORTS}
          .filters=${entryFilters(host._book)}
          .resetKey=${host._selectedBook ?? ""}
          row-height="58"
          search-placeholder="search entries…"
          empty-text="No entries."
          no-results-text="No entries match."
          @select=${(e: CustomEvent<string>) => host.selectEntry(e.detail)}
          @toggle=${(e: CustomEvent<string>) => void host.toggleEntry(e.detail)}
        ></pick-panel>
      </div>
    </div>
  `;
}

export function renderEntryEditor(host: LorebookHost) {
  const book = host._book;
  if (!book) {
    return html`<main><div class="muted">Select a book to manage its entries.</div></main>`;
  }
  const selected = host._selectedEntry;
  const entry: LorebookSpec | undefined = selected ? book.entries[selected] : undefined;
  return html`
    <main>
      <h4>
        ${entry ? `Edit: ${selected}` : `New entry in ${bookLabel(book)}`}
        <span class="badge">${TYPE_LABEL[book.type]}</span>
        ${entry && host.favoriteAction ? host.favoriteAction(selected ?? "") : null}
      </h4>
      <lorebook-entry-editor
        .spec=${entry ?? null}
        .name=${selected ?? ""}
        .entryKey=${entryEditorKey(book, selected)}
        .nameEditable=${!entry}
        .showActions=${true}
        .busy=${host._entryBusy}
        @save=${host.saveEntry}
        @remove=${() => {
          if (selected) void host.deleteEntry(selected);
        }}
      ></lorebook-entry-editor>
      <span class="hint">Transient/probability entries land in the late transient block. <ui-help label="baked and transient references" text="Baked references resolve once into the cached prefix; transient and probability references re-roll every pull and render in the late transient block."></ui-help></span>
    </main>
  `;
}
