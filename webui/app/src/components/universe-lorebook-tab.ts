import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import type { LorebookSpec } from "../api/types";
import { toast } from "../state/toast";
import "./lorebook-entry-editor";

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
  };

  static styles = [
    sharedStyles,
    css`
      .lorebook-layout {
        display: grid;
        grid-template-columns: 230px 1fr;
        gap: 8px;
        min-height: 460px;
      }
      .lorebook-list {
        border: 1px solid var(--border);
        border-radius: 6px;
        overflow: auto;
        max-height: 560px;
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
        font-size: 12px;
      }
      .lorebook-editor {
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 8px;
        display: grid;
        gap: 8px;
        align-content: start;
      }
      .block-head {
        display: flex;
        align-items: center;
        gap: 6px;
      }
      .block-head h4 {
        margin: 0;
        font-size: 13px;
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

  constructor() {
    super();
    this.entries = {};
    this.universe = "";
    this._selected = null;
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

  render() {
    const names = Object.keys(this.entries).sort();
    const selected = this._selected && this.entries[this._selected] ? this._selected : null;
    const spec = selected ? this.entries[selected] : null;
    return html`
      <div class="lorebook-layout">
        <div class="lorebook-list">
          <div class="block-head" style="padding:6px">
            <h4>Entries</h4>
            <span class="spacer"></span>
            <button type="button" title="new entry" @click=${this.add}>+</button>
          </div>
          ${names.length
            ? names.map(
                (name) => html`
                  <button
                    type="button"
                    class="lorebook-row ${selected === name ? "selected" : ""}"
                    @click=${() => (this._selected = name)}
                  >
                    <span>${name}</span>
                    <small class="muted">${this.entries[name].turn_type ?? "user"}</small>
                  </button>
                `,
              )
            : html`<div class="muted" style="padding:8px">No entries.</div>`}
        </div>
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
