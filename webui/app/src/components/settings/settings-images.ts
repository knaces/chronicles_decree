import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import { overrideStyles, renderOverrideGroups, renderOverridePanel } from "./override-views";
import type { OverrideSource } from "./override-views";
import { imageGroups } from "./override-domains";
import type { ImageKey } from "./override-domains";
import { configObject, loadProfile, saveUserConfig } from "../../state/profile";
import { loadEffectiveConfig } from "../../state/effective";
import { connections, connectionsFor } from "../../state/connections";
import type { Connection } from "../../api/types";
import { errorMessage } from "../../api/errors";

// Images tab: connection and prompt defaults for manual and regex images.
export class SettingsImages extends LitElement {
  static properties = {
    _connections: { state: true },
    _f: { state: true },
    _status: { state: true },
    _defaults: { state: true },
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
      const [profile, conns, effective] = await Promise.all([
        loadProfile(),
        connections.load(),
        loadEffectiveConfig(),
      ]);
      this._connections = conns;
      const raw = configObject(profile, "image");
      const fallback = effective.image;
      this._f = {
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
        trust_proxy: raw["trust_proxy"] ?? fallback.trust_proxy,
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
      // The old automatic-trigger block is superseded by regex commands.
      delete existing["auto"];
      await saveUserConfig({
        image: {
          ...existing,
          image_connection: Number(this._f["image_connection"]) || 0,
          image_text_connection: Number(this._f["image_text_connection"]) || 0,
          image_style: this._f["image_style"] || "",
          focus: this._f["focus"] || "",
          max_tokens: Number(this._f["max_tokens"]) || 0,
          max_turns: Number(this._f["max_turns"]) || 0,
          image_textgen_pre: this._f["image_textgen_pre"] || "",
          image_textgen_post: this._f["image_textgen_post"] || "",
          image_width: Number(this._f["image_width"]) || 0,
          image_height: Number(this._f["image_height"]) || 0,
          image_steps: Number(this._f["image_steps"]) || 0,
          image_cfg: Number(this._f["image_cfg"]) || 0,
          image_prompt: this._f["image_prompt"] || "",
          image_negativeprompt: this._f["image_negativeprompt"] || "",
          trust_proxy: Boolean(this._f["trust_proxy"]),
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
        "Application defaults for /image requests and regex image commands. Scenarios and chats can override these.",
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
