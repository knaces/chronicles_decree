import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { overrideStyles, renderOverrideGroups, renderOverridePanel } from "./override-views";
import type { OverrideSource } from "./override-views";
import { IMAGE_KEYS, imageGroups } from "./override-domains";
import type { ImageKey } from "./override-domains";
import { configObject, loadProfile, saveUserConfig } from "../../state/profile";
import { connections, connectionsFor } from "../../state/connections";
import { loadSeeds, resetSeedFields, seedFieldStatus } from "../../state/seeds";
import type { Connection, SeedStatus } from "../../api/types";
import { errorMessage } from "../../api/errors";

// Profile image leaves owned by the seed units. Connection pickers, style,
// focus_text, and trust_proxy are ordinary profile values with no shipped
// baseline; focus comes from the numeric image unit, not image_text.
const IMAGE_SEED_FIELDS: Partial<Record<ImageKey, { unit: string; field: string }>> = {
  focus: { unit: "image", field: "focus" },
  max_tokens: { unit: "image", field: "max_tokens" },
  max_turns: { unit: "image", field: "max_turns" },
  image_width: { unit: "image", field: "image_width" },
  image_height: { unit: "image", field: "image_height" },
  image_steps: { unit: "image", field: "image_steps" },
  image_cfg: { unit: "image", field: "image_cfg" },
  image_textgen_pre: { unit: "image_text", field: "image_textgen_pre" },
  image_textgen_post: { unit: "image_text", field: "image_textgen_post" },
  image_prompt: { unit: "image_text", field: "image_prompt" },
  image_negativeprompt: { unit: "image_text", field: "image_negativeprompt" },
};

const NUMERIC_KEYS: readonly ImageKey[] = [
  "image_connection",
  "image_text_connection",
  "max_tokens",
  "max_turns",
  "image_width",
  "image_height",
  "image_steps",
  "image_cfg",
];

// Images tab: connection and prompt defaults for manual and regex images.
export class SettingsImages extends LitElement {
  static properties = {
    _connections: { state: true },
    _f: { state: true },
    _seeds: { state: true },
    _status: { state: true },
    _busy: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    overrideStyles,
    css`
      :host {
        display: grid;
        gap: 10px;
        max-width: 820px;
      }
    `,
  ];

  declare _connections: Connection[];
  declare _f: Record<string, unknown>;
  declare _seeds: SeedStatus[];
  declare _status: string;
  declare _busy: boolean;

  constructor() {
    super();
    this._connections = [];
    this._f = {};
    this._seeds = [];
    this._status = "";
    this._busy = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const [profile, conns, seeds] = await Promise.all([
        loadProfile(),
        connections.load(),
        loadSeeds(),
      ]);
      this._connections = conns;
      // The profile image domain is materialized; unresolved keys stay absent
      // so the editor never invents a stored value from an effective layer.
      this._f = { ...configObject(profile, "image") };
      this._seeds = seeds;
    } catch (err) {
      this._status = errorMessage(err);
    }
  }

  private set(key: ImageKey, value: unknown): void {
    this._f = { ...this._f, [key]: value };
  }

  private imageConnections(): Connection[] {
    return connectionsFor(this._connections, "image");
  }

  private textConnections(): Connection[] {
    return connectionsFor(this._connections, "image_text");
  }

  private normalized(key: ImageKey): unknown {
    const value = this._f[key];
    if (value === undefined || value === null) return undefined;
    if (key === "trust_proxy") return Boolean(value);
    if (NUMERIC_KEYS.includes(key)) return Number(value) || 0;
    return String(value);
  }

  private async save(): Promise<void> {
    this._busy = true;
    this._status = "";
    try {
      const existing = configObject(await loadProfile(), "image");
      // The old automatic-trigger block is superseded by regex commands.
      delete existing["auto"];
      const next: Record<string, unknown> = { ...existing };
      // Write only resolved fields. A missing stored leaf stays absent; the
      // old dense write could copy an effective value into the profile.
      for (const key of IMAGE_KEYS) {
        const value = this.normalized(key);
        if (value !== undefined) next[key] = value;
      }
      const saved = await saveUserConfig({ image: next });
      const image = saved["image"];
      if (image && typeof image === "object") {
        this._f = { ...(image as Record<string, unknown>) };
      }
      this._seeds = await loadSeeds();
      this._status = "saved";
    } catch (err) {
      this._status = errorMessage(err);
    } finally {
      this._busy = false;
    }
  }

  private isOverridden(key: ImageKey): boolean {
    const seed = IMAGE_SEED_FIELDS[key];
    return seed ? seedFieldStatus(this._seeds, seed.unit, seed.field).edited : false;
  }

  private inheritedValue(key: ImageKey): unknown {
    const seed = IMAGE_SEED_FIELDS[key];
    if (!seed) return undefined;
    const status = seedFieldStatus(this._seeds, seed.unit, seed.field);
    return status.edited ? status.shipped : undefined;
  }

  private async resetField(key: ImageKey): Promise<void> {
    const seed = IMAGE_SEED_FIELDS[key];
    if (!seed || this._busy) return;
    const before = seedFieldStatus(this._seeds, seed.unit, seed.field);
    if (!before.edited || before.shipped === undefined) return;
    this._busy = true;
    this._status = "";
    try {
      const { seeds } = await resetSeedFields(seed.unit, [seed.field]);
      this._seeds = seeds;
      this._f = { ...this._f, [key]: before.shipped };
      await loadProfile(true);
      this._status = "reset to shipped default";
    } catch (err) {
      this._status = errorMessage(err);
    } finally {
      this._busy = false;
    }
  }

  render() {
    const groups = imageGroups(
      { image: this.imageConnections(), text: this.textConnections() },
      "profile",
    );
    const source: OverrideSource<ImageKey> = {
      get: (key) => this._f[key],
      inheritedValue: (key) => this.inheritedValue(key),
      isOverridden: (key) => this.isOverridden(key),
    };
    return renderOverridePanel({
      title: "Images",
      description:
        "Application defaults for /image requests and regex image commands. Scenarios and chats can override these.",
      busy: this._busy,
      dirty: true,
      saveLabel: "save image defaults",
      onSave: () => void this.save(),
      content: html`
        ${renderOverrideGroups(
          groups,
          source,
          (key, value) => this.set(key, value),
          (key) => void this.resetField(key),
          true,
        )}
        ${this._status ? html`<div class="hint">${this._status}</div>` : null}
      `,
    });
  }
}

customElements.define("settings-images", SettingsImages);
