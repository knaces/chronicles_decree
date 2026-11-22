import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { api } from "../../api/client";
import { toast } from "../../state/toast";
import { confirmAction } from "../overlays/prompt-dialog";
import "../ui/ui-help";
import type { ImageView } from "../../api/types";
import { errorMessage } from "../../api/errors";

// Image metadata inspector + generator overrides. Regenerating creates a
// variant row (or retries a failed image); the source row is never mutated.
export class ImageInspector extends LitElement {
  static properties = {
    image: { attribute: false },
    chatId: { attribute: false },
    _prompt: { state: true },
    _negative: { state: true },
    _width: { state: true },
    _height: { state: true },
    _steps: { state: true },
    _cfg: { state: true },
    _seed: { state: true },
    _busy: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: contents;
      }
      .overlay {
        position: fixed;
        inset: 0;
        z-index: 80;
        display: grid;
        place-items: center;
        background: rgba(0, 0, 0, 0.55);
        padding: var(--space-3);
      }
      .box {
        width: min(680px, 96vw);
        max-height: 90vh;
        overflow: auto;
        background: var(--panel);
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        padding: var(--space-3);
        display: grid;
        gap: 10px;
      }
      header {
        display: flex;
        gap: var(--space-2);
        align-items: center;
      }
      header h3 {
        margin: 0;
        font-size: var(--font-body);
        flex: 1;
      }
      img {
        max-width: 100%;
        max-height: 260px;
        object-fit: contain;
        border: 1px solid var(--border);
        border-radius: var(--radius);
        background: #111;
      }
      .meta {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
        gap: 4px 10px;
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .meta b {
        color: var(--fg);
        font-weight: 500;
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
        gap: 6px;
      }
      label {
        display: grid;
        gap: 2px;
        font-size: var(--font-label);
      }
      label.wide {
        grid-column: 1 / -1;
      }
      .hint {
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .actions {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      .spacer {
        flex: 1;
      }
    `,
  ];

  declare image: ImageView | null;
  declare chatId: number | null;
  declare _prompt: string;
  declare _negative: string;
  declare _width: string;
  declare _height: string;
  declare _steps: string;
  declare _cfg: string;
  declare _seed: string;
  declare _busy: boolean;

  constructor() {
    super();
    this.image = null;
    this.chatId = null;
    this._prompt = "";
    this._negative = "";
    this._width = "";
    this._height = "";
    this._steps = "";
    this._cfg = "";
    this._seed = "";
    this._busy = false;
  }

  private close = (): void => {
    this.dispatchEvent(new CustomEvent("close", { bubbles: true, composed: true }));
  };

  private onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") this.close();
  };

  connectedCallback(): void {
    super.connectedCallback();
    window.addEventListener("keydown", this.onKey);
  }

  disconnectedCallback(): void {
    window.removeEventListener("keydown", this.onKey);
    super.disconnectedCallback();
  }

  private number(value: string): number | undefined {
    const trimmed = value.trim();
    if (trimmed === "") return undefined;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : undefined;
  }

  private async regenerate(): Promise<void> {
    const chatId = this.chatId;
    const image = this.image;
    if (!chatId || !image || this._busy) return;
    this._busy = true;
    try {
      const res = await api.chats.regenerateImage(chatId, image.id, {
        prompt: this._prompt.trim() || undefined,
        negative: this._negative.trim() || undefined,
        width: this.number(this._width),
        height: this.number(this._height),
        steps: this.number(this._steps),
        cfg: this.number(this._cfg),
        seed: this.number(this._seed),
      });
      toast("image queued", "success");
      this.dispatchEvent(new CustomEvent("image-queued", { detail: res, bubbles: true, composed: true }));
      this.close();
    } catch (err) {
      toast(errorMessage(err), "error");
    } finally {
      this._busy = false;
    }
  }

  private async removeImage(): Promise<void> {
    const chatId = this.chatId;
    const image = this.image;
    if (!chatId || !image) return;
    if (!(await confirmAction("Delete image", `Delete image #${image.id}?`, true, "Delete"))) return;
    try {
      await api.chats.deleteImage(chatId, image.id);
      toast("image deleted", "success");
      this.dispatchEvent(new CustomEvent("image-deleted", { detail: image, bubbles: true, composed: true }));
      this.close();
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  }

  private fmtTime(ts?: number): string {
    return ts ? new Date(ts * 1000).toLocaleString() : "—";
  }

  render() {
    const image = this.image;
    if (!image) return null;
    return html`
      <div class="overlay" @click=${(e: Event) => (e.target === e.currentTarget ? this.close() : null)}>
        <div class="box" role="dialog" aria-modal="true" aria-label="Image details">
          <header>
            <h3>Image #${image.id}${image.variant_of ? ` · variant of #${image.variant_of}` : ""}</h3>
            <button @click=${this.close}>close</button>
          </header>
          ${image.status === "ready"
            ? html`<img src=${image.url} alt=${image.prompt || "generated image"} />`
            : html`<div class="hint">Status: ${image.status}${image.error ? ` · ${image.error}` : ""}</div>`}
          <div class="meta">
            <span>origin <b>${image.origin || "manual"}</b></span>
            <span>status <b>${image.status}</b></span>
            <span>size <b>${image.width && image.height ? `${image.width}×${image.height}` : "—"}</b></span>
            <span>seed <b>${image.seed ?? "—"}</b></span>
            <span>steps <b>${image.steps ?? "—"}</b> · cfg <b>${image.cfg ?? "—"}</b></span>
            <span>model <b>${image.model || "—"}</b></span>
            <span>provider <b>${image.provider || "—"}</b></span>
            <span>anchor turn <b>${image.anchor_turn_id ?? "—"}</b></span>
            <span>created <b>${this.fmtTime(image.created_at)}</b></span>
            <span>updated <b>${this.fmtTime(image.updated_at)}</b></span>
          </div>
          <label class="wide">Prompt <ui-help label="prompt" text="The image prompt actually sent to the provider. Editing it here affects regenerate/retry only."></ui-help>
            <textarea
              rows="3"
              placeholder=${image.prompt || "describe the image"}
              .value=${this._prompt}
              @input=${(e: Event) => (this._prompt = (e.target as HTMLTextAreaElement).value)}
            ></textarea>
          </label>
          <label class="wide">Negative <ui-help label="negative prompt" text="Exclusions sent to the image provider."></ui-help>
            <input
              placeholder=${image.negative || "none"}
              .value=${this._negative}
              @input=${(e: Event) => (this._negative = (e.target as HTMLInputElement).value)}
            />
          </label>
          <div class="grid">
            <label>width <ui-help label="width" text="Override the generated width in pixels."></ui-help>
              <input type="number" min="64" step="64" placeholder=${String(image.width || "inherit")}
                .value=${this._width}
                @input=${(e: Event) => (this._width = (e.target as HTMLInputElement).value)} />
            </label>
            <label>height <ui-help label="height" text="Override the generated height in pixels."></ui-help>
              <input type="number" min="64" step="64" placeholder=${String(image.height || "inherit")}
                .value=${this._height}
                @input=${(e: Event) => (this._height = (e.target as HTMLInputElement).value)} />
            </label>
            <label>steps <ui-help label="steps" text="Override diffusion steps."></ui-help>
              <input type="number" min="1" placeholder=${String(image.steps || "inherit")}
                .value=${this._steps}
                @input=${(e: Event) => (this._steps = (e.target as HTMLInputElement).value)} />
            </label>
            <label>cfg <ui-help label="cfg" text="Override classifier-free guidance."></ui-help>
              <input type="number" min="0" step="0.5" placeholder=${String(image.cfg || "inherit")}
                .value=${this._cfg}
                @input=${(e: Event) => (this._cfg = (e.target as HTMLInputElement).value)} />
            </label>
            <label>seed <ui-help label="seed" text="Override the seed; the same seed plus prompt reproduces the image."></ui-help>
              <input type="number" placeholder="random"
                .value=${this._seed}
                @input=${(e: Event) => (this._seed = (e.target as HTMLInputElement).value)} />
            </label>
          </div>
          <div class="hint">
            Blank fields keep the source values; a blank seed lets the provider pick one. Regenerate
            queues a new variant and leaves this image untouched.
          </div>
          <div class="actions">
            <button ?disabled=${this._busy} @click=${this.regenerate}>
              ${this._busy ? "queueing…" : image.status === "error" ? "retry" : "regenerate"}
            </button>
            <button @click=${this.close}>cancel</button>
            <span class="spacer"></span>
            <button class="danger" @click=${this.removeImage}>delete</button>
          </div>
        </div>
      </div>
    `;
  }
}

customElements.define("image-inspector", ImageInspector);
