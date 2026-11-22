import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import type { LorebookSpec } from "../../api/types";
import { toast } from "../../state/toast";
import { entryMeta, entryTags } from "../../state/lorebook-filter";
import "./lorebook-entry-editor";
import "../ui/pick-panel";
import "../ui/ui-splitter";
import { PICK_PRIORITY_SORTS, type PickFilterOption, type PickItem } from "../ui/pick-panel";

function blankEntry(): LorebookSpec {
  return {
    description: "",
    enabled: true,
    keyword: { list: [], fuzzy: true },
    scope: { chat: true, active_party: true },
  };
}

// Card-embedded universe lorebook editor: entry list + shared entry form.
export class UniverseLorebookTab extends LitElement {
  static properties = {
    entries: { attribute: false },
    universe: { type: String },
    _selected: { state: true },
    _listWidth: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      .lorebook-layout {
        display: grid;
        grid-template-columns: var(--list-w, 300px) 6px 1fr;
        gap: var(--space-2);
        min-height: 460px;
      }
      .lorebook-list {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        overflow: hidden;
        max-height: 560px;
        min-height: 240px;
        display: flex;
        flex-direction: column;
      }
      .lorebook-row {
        width: 100%;
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 5px 8px;
        border: 0;
        border-bottom: 1px solid var(--border);
        border-radius: 0;
        background: transparent;
        text-align: left;
        cursor: pointer;
      }
      .lorebook-row.selected {
        background: rgba(124, 156, 255, 0.12);
        box-shadow: inset 2px 0 0 var(--accent);
      }
      .lorebook-row span {
        flex: 1;
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-size: var(--font-label);
      }
      .lorebook-editor {
        border: 1px solid var(--border);
        border-radius: var(--radius);
        padding: var(--space-2);
        display: grid;
        gap: var(--space-2);
        align-content: start;
      }
      .block-head {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .block-head h4 {
        margin: 0;
        font-size: calc(var(--font-label) + 1px);
      }
      .block-head .spacer {
        flex: 1;
      }
      .muted {
        color: var(--muted);
      }
      .row {
        display: flex;
        gap: 6px;
        align-items: center;
      }
    `,
  ];

  declare entries: Record<string, LorebookSpec>;
  declare universe: string;
  declare _selected: string | null;
  declare _listWidth: number;

  constructor() {
    super();
    this.entries = {};
    this.universe = "";
    this._selected = null;
    this._listWidth = 300;
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    if (changed.has("entries") && this._selected && !this.entries[this._selected]) {
      this._selected = null;
    }
  }

  private emit(map: Record<string, LorebookSpec>): void {
    this.dispatchEvent(new CustomEvent<Record<string, LorebookSpec>>("entries-change", {
      detail: map,
      bubbles: true,
      composed: true,
    }));
  }

  private add(): void {
    const map = { ...this.entries };
    let index = 1;
    let name = "entry";
    while (map[name]) name = `entry_${index++}`;
    map[name] = blankEntry();
    this._selected = name;
    this.emit(map);
  }

  private removeEntry(name: string): void {
    const map = { ...this.entries };
    delete map[name];
    if (this._selected === name) this._selected = null;
    this.emit(map);
  }

  private rename(oldName: string, newName: string): void {
    const next = newName.trim();
    if (!next || next === oldName) return;
    const map = { ...this.entries };
    if (map[next]) {
      toast(`entry ${next} already exists`, "error");
      return;
    }
    const spec = map[oldName] ?? blankEntry();
    delete map[oldName];
    map[next] = spec;
    this._selected = next;
    this.emit(map);
  }

  private setSpec(name: string, spec: LorebookSpec): void {
    this.emit({ ...this.entries, [name]: spec });
  }

  private items(): PickItem[] {
    return Object.entries(this.entries).map(([name, spec]) => ({
      key: name,
      label: name,
      meta: entryMeta(spec),
      note: spec.description,
      tags: entryTags(spec),
      priority: spec.priority ?? 0,
      badges: [spec.enabled !== false ? "on" : "off"],
    }));
  }

  /** Only offer trigger-type filters that at least one entry uses. */
  private filters(): PickFilterOption[] {
    const items = this.items();
    const count = (tag: string) =>
      items.filter((item) => item.tags?.includes(tag)).length;
    return [
      { key: "turn", label: "turn", count: count("turn"), group: "trigger" },
      {
        key: "keyword",
        label: "keyword/BM25",
        count: count("keyword"),
        group: "trigger",
      },
      {
        key: "probability",
        label: "probability",
        count: count("probability"),
        group: "trigger",
      },
    ].filter((filter) => (filter.count ?? 0) > 0);
  }

  render() {
    const selected = this._selected && this.entries[this._selected] ? this._selected : null;
    const spec = selected ? this.entries[selected] : null;
    return html`
      <div class="lorebook-layout" style=${`--list-w:${this._listWidth}px`}>
        <div class="lorebook-list">
          <div class="block-head" style="padding:6px">
            <h4>Entries</h4>
            <span class="spacer"></span>
            <button type="button" title="new entry" @click=${this.add}>+</button>
          </div>
          <pick-panel
            .items=${this.items()}
            .selectedKey=${selected}
            .sorts=${PICK_PRIORITY_SORTS}
            .filters=${this.filters()}
            .resetKey=${this.universe || "universe"}
            row-height="58"
            search-placeholder="search entries…"
            empty-text="No entries."
            no-results-text="No entries match."
            @select=${(e: CustomEvent<string>) => (this._selected = e.detail)}
          ></pick-panel>
        </div>
        <ui-splitter
          axis="x"
          .value=${this._listWidth}
          min="200"
          max="520"
          default-value="300"
          storage-key="chronicles.universeLorebookWidth"
          label="Resize the entry list"
          @resize=${(e: CustomEvent<number>) => (this._listWidth = e.detail)}
        ></ui-splitter>
        <div class="lorebook-editor">
          ${spec && selected
            ? html`
                <lorebook-entry-editor
                  .spec=${spec}
                  .name=${selected}
                  .entryKey=${`lorebook:${this.universe}:${selected}`}
                  .nameEditable=${true}
                  .showActions=${false}
                  @spec-change=${(e: CustomEvent<LorebookSpec>) => this.setSpec(selected, e.detail)}
                  @name-change=${(e: CustomEvent<string>) => this.rename(selected, e.detail)}
                ></lorebook-entry-editor>
                <div class="row">
                  <button type="button" @click=${() => this.removeEntry(selected)}>delete entry</button>
                </div>
              `
            : html`<div class="muted">Select an entry or add one.</div>`}
        </div>
      </div>
    `;
  }
}

customElements.define("universe-lorebook-tab", UniverseLorebookTab);
