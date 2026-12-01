import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { api } from "../../api/client";
import { displayName } from "../../api/naming";
import { formList, formValue } from "../../state/forms";
import { characterImageURL } from "../../state/entity-images";
import { toast } from "../../state/toast";
import type { Character, CharacterEntry, ImageAsset, LorebookSpec } from "../../api/types";
import type { GalleryOps } from "../ui/ui-image-gallery";
import "../ui/ui-tabs";
import "./lorebook-entry-editor";
import "./universe-lorebook-tab";
import "../ui/ui-image-gallery";
import "../ui/ui-picker";
import "../ui/ui-help";
import "../ui/ui-token-count";
import { lorebookMatch, lorebookTriggerSummary } from "../../state/lorebook-summary";
import { errorMessage } from "../../api/errors";

type EditorTab = "content" | "general" | "entries" | "advanced";

function blankDescription(): LorebookSpec {
  return {
    enabled: true,
    description: "",
    on_turn_count: 1,
    match: { keyword: { list: [], fuzzy: false } },
    scope: { chat: true, active_party: true },
  };
}

function blankNotes(_name = ""): LorebookSpec {
  return {
    enabled: true,
    description: "",
    transient: true,
    match: { keyword: { list: ["{{self}}"], fuzzy: true } },
    scope: { chat: true, active_party: false },
  };
}

/** Editor shape (LorebookSpec) -> sheet entry (content + flat trigger fields). */
function specToEntry(spec: LorebookSpec): CharacterEntry {
  const { description, match, ...rest } = spec;
  const score = match?.score_match?.BM25;
  return {
    ...rest,
    content: description ?? "",
    match_turns: match?.match_turns,
    match_token_window: match?.match_token_window,
    keyword: match?.keyword,
    score_match:
      score && (score.k !== undefined || score.b !== undefined || score.tk !== undefined)
        ? { k: score.k, b: score.b, tk: score.tk }
        : undefined,
  };
}

/** Sheet entry -> editor shape; null when the entry is absent. */
function entryToSpec(entry: CharacterEntry | null | undefined): LorebookSpec | null {
  if (!entry) return null;
  const { content, match_turns, match_token_window, keyword, score_match, ...rest } = entry;
  return {
    ...rest,
    description: content ?? "",
    match: {
      match_turns,
      match_token_window,
      keyword: keyword ?? { list: [] },
      score_match: score_match
        ? { BM25: { k: score_match.k, b: score_match.b, tk: score_match.tk } }
        : undefined,
    },
  };
}

// Character sheet editor: owned draft state and submission live here; the
// library shell handles selection, list state, save/delete/export calls.
// Mirrors <universe-editor> so both library editors share one structure.
export class CharacterEditor extends LitElement {
  static properties = {
    character: { attribute: false },
    existing: { type: Boolean },
    imagesEditable: { type: Boolean },
    editorKey: { type: String },
    sourceLabel: { type: String },
    tagOptions: { attribute: false },
    /** Overrides the <h3> heading (universe cards have no database id). */
    title: { type: String },
    /** Hides the Images section: folder cards have no gallery. */
    hideImages: { type: Boolean },
    /** Overrides the footer hint below the submit button. */
    footerHint: { type: String },
    _tab: { state: true },
    _description: { state: true },
    _notes: { state: true },
    _entries: { state: true },
    _images: { state: true },
    _notesNameDefault: { state: true },
    _error: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        display: block;
      }
      .editor-form {
        display: grid;
        gap: 10px;
        max-width: 900px;
      }
      .tab-panel {
        display: grid;
        gap: var(--space-2);
        min-width: 0;
      }
      .tab-panel[hidden] {
        display: none;
      }
      .content-help {
        font-size: var(--font-hint);
        color: var(--muted);
        line-height: 1.35;
      }
      .editor-form .section {
        background: transparent;
      }
      .editor-form textarea {
        min-height: 3.4em;
      }
      .editor-form textarea.json {
        min-height: 6em;
        font-family: Consolas, "Cascadia Mono", monospace;
        font-size: var(--font-label);
      }
    `,
  ];

  declare character: Character | null;
  declare existing: boolean;
  declare imagesEditable: boolean;
  declare editorKey: string;
  declare sourceLabel: string;
  declare tagOptions: string[];
  declare title: string;
  declare hideImages: boolean;
  declare footerHint: string;
  declare _tab: EditorTab;
  declare _description: LorebookSpec;
  declare _notes: LorebookSpec;
  declare _entries: Record<string, LorebookSpec>;
  declare _images: ImageAsset[];
  declare _notesNameDefault: string;
  declare _error: string;

  constructor() {
    super();
    this.character = null;
    this.existing = false;
    this.imagesEditable = false;
    this.editorKey = "";
    this.sourceLabel = "";
    this.tagOptions = [];
    this.title = "";
    this.hideImages = false;
    this.footerHint = "";
    this._tab = "general";
    this._description = blankDescription();
    this._notes = blankNotes();
    this._entries = {};
    this._images = [];
    this._notesNameDefault = "";
    this._error = "";
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    if (!changed.has("editorKey")) return;
    const c = this.character;
    this._description = entryToSpec(c?.description) ?? blankDescription();
    this._notes = entryToSpec(c?.notes) ?? blankNotes(c?.name ?? "");
    this._entries = { ...(c?.entries ?? {}) };
    this._images = [...(c?.images ?? [])];
    this._notesNameDefault = displayName(c?.name ?? "");
    this._tab = this.existing ? "content" : "general";
    this._error = "";
  }

  /** Public entry point for the library "new character" action. */
  focusName(): void {
    const input = this.renderRoot.querySelector('input[name="name"]') as HTMLInputElement | null;
    input?.focus();
  }

  /** Current form values as a character payload. */
  private payload(form: HTMLFormElement): Partial<Character> & { name: string } {
    let config: Record<string, unknown> = {};
    const raw = formValue(form, "config");
    if (raw.trim()) config = JSON.parse(raw) as Record<string, unknown>;
    const name = formValue(form, "name").trim();
    const notes: LorebookSpec = { ...this._notes };
    const notesMatch = lorebookMatch(notes);
    const keywordList = notesMatch.keyword?.list ?? [];
    const currentDefault = this._notesNameDefault.toLowerCase();
    const usesDefaultKeyword =
      keywordList.length === 0 ||
      (keywordList.length === 1 &&
        (keywordList[0] === "{{self}}" ||
          keywordList[0].toLowerCase() === currentDefault));
    if (usesDefaultKeyword) {
      notes.match = {
        ...notesMatch,
        keyword: { ...notesMatch.keyword, list: ["{{self}}"], fuzzy: notesMatch.keyword?.fuzzy ?? true },
      };
    }
    return {
      name,
      note: formValue(form, "note"),
      created_by: formValue(form, "created_by").trim(),
      version: formValue(form, "version").trim(),
      persona: (form.elements.namedItem("persona") as HTMLInputElement | null)?.checked ?? false,
      personality: formValue(form, "personality").trim(),
      example: formValue(form, "example").trim(),
      description: specToEntry(this._description),
      notes: specToEntry(notes),
      entries: this._entries,
      images: this._images,
      tags: formList(form, "tags"),
      config,
    };
  }

  private submit(e: Event): void {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    try {
      const payload = this.payload(form);
      this.dispatchEvent(new CustomEvent("save", {
        detail: payload,
        bubbles: true,
        composed: true,
      }));
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    }
  }

  /** Per-sheet gallery writes; each call returns the updated images. */
  // Trigger badges live in the section head (right aligned) so the editor
  // body starts with the content instead of a metadata-only row.
  private promptEstimateTexts(): string[] {
    return [
      this._description.description ?? "",
      this._notes.description ?? "",
      ...Object.values(this._entries).map((entry) => entry.description ?? ""),
      this.character?.personality ?? "",
      this.character?.example ?? "",
    ];
  }

  private triggerBadges(spec: LorebookSpec) {
    const enabled = spec.enabled !== false;
    const summary = lorebookTriggerSummary(spec);
    return html`
      <span class="badge ${enabled ? "accent" : "danger"}" title="Configured trigger methods, in engine priority order">
        ${enabled ? summary.join(" · ") : "disabled"}
      </span>
      ${spec.transient ? html`<span class="badge">transient</span>` : null}
    `;
  }

  private galleryOps(c: Character): GalleryOps {
    return {
      upload: async (file, tags, note) =>
        (await api.characters.uploadImage(c.id, file, tags, note)).images ?? [],
      update: async (file, tags, note) =>
        (await api.characters.updateImage(c.id, file, tags, note)).images ?? [],
      remove: async (file) => (await api.characters.removeImage(c.id, file)).images ?? [],
      primary: async (file) => (await api.characters.primaryImage(c.id, file)).images ?? [],
      generate: {
        start: async (req) => (await api.characters.generateImage(c.id, req)).job,
        poll: async (jobId) => (await api.jobs.get(jobId)).job,
        refresh: async () => (await api.characters.get(c.id)).images ?? [],
      },
    };
  }

  private onGalleryChange(images: ImageAsset[]): void {
    this._images = images;
    this.dispatchEvent(new CustomEvent<ImageAsset[]>("images-change", {
      detail: images,
      bubbles: true,
      composed: true,
    }));
  }

  render() {
    const c = this.character;
    const key = c?.id ?? "new";
    const title = this.title || (c ? `${displayName(c.name)} #${c.id}` : "New character");
    const tabs = [
      { id: "general", label: "General" },
      { id: "content", label: "Content" },
      { id: "entries", label: "Extra Lore" },
      { id: "advanced", label: "Advanced" },
    ];
    return html`
      <h3>${title}${c?.persona ? html` <span class="badge">persona</span>` : null}${this.sourceLabel ? html` <span class="badge">${this.sourceLabel}</span>` : null}</h3>
      <ui-tabs
        .tabs=${tabs}
        .active=${this._tab}
        .panelPrefix=${"character-panel-"}
        @tab-change=${(e: CustomEvent<string>) => (this._tab = e.detail as EditorTab)}
      ></ui-tabs>
      <form class="editor-form" @submit=${this.submit}>
        <div class="tab-panel" role="tabpanel" id="character-panel-general" ?hidden=${this._tab !== "general"}>
          <div class="grid-2">
            <label class="field"><span>name <ui-help
              label="name"
              text="Display name used in the party, lore references, and prompts. The app's date-code prefix is hidden here."
            ></ui-help></span><input name="name" .value=${displayName(c?.name)} required /></label>
            <label class="field"><span>note <ui-help
              label="note"
              text="Library summary. Meta only: never sent to the model."
            ></ui-help></span><input name="note" .value=${c?.note ?? ""} /></label>
            <label class="field"><span>created_by <ui-help
              label="created_by"
              text="Creator label for sharing: a same-creator, higher-version import updates this sheet instead of duplicating it."
            ></ui-help></span><input name="created_by" .value=${c?.created_by ?? ""} placeholder="creator label" /></label>
            <label class="field"><span>version <ui-help
              label="version"
              text="Free-form version compared on import (dotted numbers work best)."
            ></ui-help></span><input name="version" .value=${c?.version ?? ""} placeholder="1.0" /></label>
            <label class="field full"><span>tags <ui-help
              label="tags"
              text="Library filter labels; they never reach the prompt."
            ></ui-help></span>
            <ui-picker
              multiple
              create
              name="tags"
              .values=${c?.tags ?? []}
              .items=${this.tagOptions}
              placeholder="add a tag…"
            ></ui-picker>
          </label>
          </div>
          ${this.existing && c?.created
            ? html`<div class="hint">created ${c.created}</div>`
            : null}
          <div class="grid-2">
            <label class="field full"><span>party personality <ui-help
              label="party personality"
              text="Party-generation text only. Description and notes stay in the lore pipeline (G5 references)."
            ></ui-help></span>
              <textarea name="personality" rows="3" .value=${c?.personality ?? ""}
                placeholder="Plain party-generation text; description/notes stay in the lore pipeline."></textarea>
            </label>
            <label class="field full"><span>party example <ui-help
              label="party example"
              text="Example lines for this character's party voice; used by reaction prompts only."
            ></ui-help></span>
              <textarea name="example" rows="3" .value=${c?.example ?? ""}
                placeholder="Example lines for this character's party voice."></textarea>
            </label>
          </div>
          <div class="check-grid">
            <label class="check-row">
              <input type="checkbox" name="persona" .checked=${c?.persona === true} />
              self persona (player character) <ui-help
                label="self persona"
                text="Marks this sheet as a playable player persona. It is hidden from the NPC party picker and offered in the user-persona selector."
              ></ui-help>
            </label>
          </div>
          <div class="hint">Personas are hidden from the party NPC picker and shown in the user-persona selector.</div>
          <div class="hint">created_by + version drive sharing: a same-creator higher version updates on import; identical content is a duplicate.</div>
          ${this.hideImages
            ? null
            : html`<section class="section">
            <div class="section-head">
              <h4 class="section-title">Images</h4>
              <span class="hint">first = default avatar</span>
            </div>
            <div class="section-body">
              <span class="hint">Tagged gallery for expressions/states later (for example <code>expression:happy</code>). Uploads are capped at 8 MiB; bundles carry the files.</span>
              <image-gallery
                .images=${this._images}
                .ops=${c && this.imagesEditable ? this.galleryOps(c) : null}
                .imageUrl=${(file: string) => (c ? characterImageURL(c.id, file) : "")}
                disabledHint="Save the character first to add images."
                @gallery-change=${(e: CustomEvent<ImageAsset[]>) => this.onGalleryChange(e.detail)}
              ></image-gallery>
            </div>
          </section>`}
        </div>

        <div class="tab-panel" role="tabpanel" id="character-panel-content" ?hidden=${this._tab !== "content"}>
          <div class="content-help">
            Prompt macros: <code>{{user}}</code>, <code>{{universe}}</code>, <code>{{self}}</code> (this character),
            <code>{{allparty}}</code>, <code>{{allnotuser}}</code>. <code>{{party}}</code> is party-prompt only.
          </div>
          <section class="section">
            <div class="section-head">
              <h4 class="section-title">Description</h4>
              <span class="hint">static · baked into the cached reference block</span>
              <span class="spacer"></span>
              ${this.triggerBadges(this._description)}
            </div>
            <div class="section-body">
              <lorebook-entry-editor
                .spec=${this._description}
                .name=${"description"}
                .entryKey=${`character:${key}:description`}
                .nameEditable=${false}
                .hideName=${true}
                .hideHead=${true}
                .textLabel=${""}
                .showActions=${false}
                .triggersCollapsed=${true}
                @spec-change=${(e: CustomEvent<LorebookSpec>) => (this._description = e.detail)}
              ></lorebook-entry-editor>
            </div>
          </section>
          <section class="section">
            <div class="section-head">
              <h4 class="section-title">Notes</h4>
              <span class="hint">transient · fuzzy name match</span>
              <span class="spacer"></span>
              ${this.triggerBadges(this._notes)}
            </div>
            <div class="section-body">
              <span class="hint">Inserted in the transient reference block when the character name appears in the scanned window. The default keyword <code>{{self}}</code> expands to the character name at match time; match_turns keeps it sticky.</span>
              <lorebook-entry-editor
                .spec=${this._notes}
                .name=${"notes"}
                .entryKey=${`character:${key}:notes`}
                .nameEditable=${false}
                .hideName=${true}
                .hideHead=${true}
                .textLabel=${""}
                .showActions=${false}
                .triggersCollapsed=${true}
                @spec-change=${(e: CustomEvent<LorebookSpec>) => (this._notes = e.detail)}
              ></lorebook-entry-editor>
            </div>
          </section>
          <div class="content-help estimate">
            Prompt estimate
            <token-count .texts=${this.promptEstimateTexts()} label="prompt estimate"></token-count>
            <span class="hint">description + notes + extra lore + party text</span>
          </div>
        </div>

        <div class="tab-panel" role="tabpanel" id="character-panel-entries" ?hidden=${this._tab !== "entries"}>
          <div class="hint">Optional extra lorebook entries for greater fidelity. These use the standard trigger fields.</div>
          <universe-lorebook-tab
            .entries=${this._entries}
            .universe=${`character:${key}`}
            @entries-change=${(e: CustomEvent<Record<string, LorebookSpec>>) => (this._entries = e.detail)}
          ></universe-lorebook-tab>
        </div>

        <div class="tab-panel" role="tabpanel" id="character-panel-advanced" ?hidden=${this._tab !== "advanced"}>
          <div class="content-help">
            <strong>config JSON</strong> is an escape hatch for future or custom sheet fields.
            It is stored verbatim, is not part of any prompt, and normal editing never needs it.
            Content, triggers, extra lore, metadata, and images are edited in the other tabs.
            Leave it as <code>{}</code> unless a field is explicitly documented elsewhere.
          </div>
          <label class="field"><span>config JSON <ui-help
          label="config JSON"
          text="Escape hatch: arbitrary JSON stored with the sheet. The app does not interpret it."
        ></ui-help></span><input name="config" .value=${JSON.stringify(c?.config ?? {})} /></label>
        </div>

        ${this._error ? html`<div class="status-error">${this._error}</div>` : null}
        <div class="actions-bar">
          <button type="submit" class="primary">${c ? "save" : "create character"}</button>
          <span class="spacer"></span>
          <span class="hint">${this.footerHint || "The library handles export, bundle, and delete for saved characters."}</span>
        </div>
      </form>
    `;
  }
}

customElements.define("character-editor", CharacterEditor);
