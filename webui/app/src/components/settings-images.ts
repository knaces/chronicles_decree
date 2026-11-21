import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { overrideStyles, renderOverrideGroups, renderOverridePanel } from "./override-views";
import type { OverrideSource } from "./override-views";
import { defaultImageSettings, imageGroups } from "./override-domains";
import type { ImageKey } from "./override-domains";
import { configObject, loadProfile, saveUserConfig } from "../state/profile";
import { connections, connectionsFor } from "../state/connections";
import type { Connection } from "../api/types";
import { errorMessage } from "../api/errors";

// Images tab: application defaults for automatic and manual images.
export class SettingsImages extends LitElement {
  static properties = {
    _connections: { state: true },
    _f: { state: true },
    _status: { state: true },
    _defaults: { state: true },
  };

  static styles = [
    sharedStyles,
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
  declare _status: string;

  constructor() {
    super();
    this._connections = [];
    this._f = {};
    this._status = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const [profile, conns] = await Promise.all([loadProfile(), connections.load()]);
      this._connections = conns;
      const raw = configObject(profile, "image");
      const auto = (raw["auto"] ?? {}) as Record<string, unknown>;
      const fallback = defaultImageSettings();
      this._f = {
        enabled: auto["enabled"] === true,
        every_n: auto["every_n"] ?? fallback.auto.every_n,
        probability: auto["probability"] ?? fallback.auto.probability,
        source: auto["source"] ?? fallback.auto.source,
        regex: auto["regex"] ?? fallback.auto.regex,
        image_connection: raw["image_connection"] ?? fallback.image_connection,
        image_text_connection: raw["image_text_connection"] ?? fallback.image_text_connection,
        image_style: raw["image_style"] ?? fallback.image_style,
        focus: raw["focus"] ?? fallback.focus,
        focus_text: raw["focus_text"] ?? fallback.focus_text,
        max_tokens: raw["max_tokens"] ?? fallback.max_tokens,
        max_turns: raw["max_turns"] ?? fallback.max_turns,
        image_textgen_pre: raw["image_textgen_pre"] ?? fallback.image_textgen_pre,
        image_textgen_post: raw["image_textgen_post"] ?? fallback.image_textgen_post,
        image_width: raw["image_width"] ?? fallback.image_width,
        image_height: raw["image_height"] ?? fallback.image_height,
        image_steps: raw["image_steps"] ?? fallback.image_steps,
        image_cfg: raw["image_cfg"] ?? fallback.image_cfg,
        image_prompt: raw["image_prompt"] ?? fallback.image_prompt,
        image_negativeprompt: raw["image_negativeprompt"] ?? fallback.image_negativeprompt,
      };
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

  private async save(): Promise<void> {
    try {
      const existing = configObject(await loadProfile(), "image");
      await saveUserConfig({
        image: {
          ...existing,
          auto: {
            ...((existing["auto"] as Record<string, unknown> | undefined) ?? {}),
            enabled: this._f["enabled"] === true,
            every_n: Number(this._f["every_n"]) || 1,
            probability: Math.max(0, Math.min(1, Number(this._f["probability"]) || 0)),
            source: this._f["source"] || "universe",
            regex: this._f["regex"] || "",
          },
          image_connection: Number(this._f["image_connection"]) || 0,
          image_text_connection: Number(this._f["image_text_connection"]) || 0,
          image_style: this._f["image_style"] || "",
          focus: this._f["focus"] || "freefocus",
          max_tokens: Number(this._f["max_tokens"]) || 4000,
          max_turns: Number(this._f["max_turns"]) || 8,
          image_textgen_pre: this._f["image_textgen_pre"] || "",
          image_textgen_post: this._f["image_textgen_post"] || "",
          image_width: Number(this._f["image_width"]) || 0,
          image_height: Number(this._f["image_height"]) || 0,
          image_steps: Number(this._f["image_steps"]) || 0,
          image_cfg: Number(this._f["image_cfg"]) || 0,
          image_prompt: this._f["image_prompt"] || "",
          image_negativeprompt: this._f["image_negativeprompt"] || "",
        },
      });
      this._status = "saved";
    } catch (err) {
      this._status = errorMessage(err);
    }
  }

  render() {
    const groups = imageGroups(
      { image: this.imageConnections(), text: this.textConnections() },
      "profile",
    );
    const source: OverrideSource<ImageKey> = { get: (key) => this._f[key] };
    return renderOverridePanel({
      title: "Images",
      description:
        "Application defaults for automatic and manual images. Scenarios and chats can override these.",
      dirty: true,
      saveLabel: "save image defaults",
      onSave: () => void this.save(),
      content: html`
        ${renderOverrideGroups(
          groups,
          source,
          (key, value) => this.set(key, value),
          () => undefined,
          false,
        )}
        ${this._status ? html`<div class="hint">${this._status}</div>` : null}
      `,
    });
  }
}

customElements.define("settings-images", SettingsImages);
