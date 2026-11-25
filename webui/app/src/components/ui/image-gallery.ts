// Tagged image gallery shared by character sheets and universe cards.
// The first asset is the default avatar/cover; tags are free-form
// (`expression:*`, `state:*`, `scene`, `alt`).
import { LitElement, html, css } from "lit";
import type { ImageAsset, ImagineRequest, JobView } from "../../api/types";
import { formStyles } from "./styles";
import { toast } from "../../state/toast";
import "./ui-help";
import { errorMessage } from "../../api/errors";

/** Async entity Imagine: start a job, poll it, then refresh the entity's list. */
export interface GalleryGenerateOps {
  start: (req: ImagineRequest) => Promise<JobView>;
  poll: (jobId: string) => Promise<JobView>;
  refresh: () => Promise<ImageAsset[]>;
}

/** Per-entity gallery operations; each returns the updated asset list. */
export interface GalleryOps {
  upload: (file: File, tags: string[], note: string) => Promise<ImageAsset[]>;
  update: (file: string, tags: string[], note: string) => Promise<ImageAsset[]>;
  remove: (file: string) => Promise<ImageAsset[]>;
  primary: (file: string) => Promise<ImageAsset[]>;
  /** Optional "Imagine" generation (profile image connection). */
  generate?: GalleryGenerateOps;
}

export class ImageGallery extends LitElement {
  static properties = {
    images: { attribute: false },
    imageUrl: { attribute: false },
    ops: { attribute: false },
    disabledHint: { type: String },
    _busy: { state: true },
    _generating: { state: true },
    _error: { state: true },
    _tags: { state: true },
    _note: { state: true },
    _imaginePrompt: { state: true },
    _imagineStyle: { state: true },
    _imagineNegative: { state: true },
    _imagineTags: { state: true },
  };

  declare images: ImageAsset[];
  declare imageUrl: (file: string) => string;
  /** null disables editing (new unsaved entity, read-only template). */
  declare ops: GalleryOps | null;
  declare disabledHint: string;
  declare _busy: boolean;
  declare _generating: JobView | null;
  declare _error: string;
  declare _tags: string;
  declare _note: string;
  declare _imaginePrompt: string;
  declare _imagineStyle: string;
  declare _imagineNegative: string;
  declare _imagineTags: string;

  private _pollTimer?: number;
  private _generationToken = 0;

  constructor() {
    super();
    this.images = [];
    this.imageUrl = () => "";
    this.ops = null;
    this.disabledHint = "Save the entity first to add images.";
    this._busy = false;
    this._generating = null;
    this._error = "";
    this._tags = "";
    this._note = "";
    this._imaginePrompt = "";
    this._imagineStyle = "";
    this._imagineNegative = "";
    this._imagineTags = "";
  }

  static styles = [
    formStyles,
    css`
      :host {
        display: block;
      }
      .gallery {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
        gap: 10px;
        margin: 8px 0;
      }
      .card {
        border: 1px solid var(--border, #34363d);
        border-radius: var(--radius-lg);
        padding: var(--space-2);
        display: flex;
        flex-direction: column;
        gap: 6px;
        background: var(--surface-2, #1d1f25);
      }
      .thumb {
        aspect-ratio: 1;
        border-radius: var(--radius);
        overflow: hidden;
        background: var(--surface-1, #17181d);
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .thumb img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
      }
      .card.primary {
        border-color: var(--accent, #7aa2f7);
      }
      .card-head {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: var(--font-hint);
        color: var(--muted, #9aa0aa);
      }
      .file {
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        flex: 1;
      }
      .card label {
        font-size: var(--font-hint);
      }
      .card input {
        width: 100%;
      }
      .card-actions {
        display: flex;
        gap: var(--space-1);
        flex-wrap: wrap;
      }
      .card-actions button {
        font-size: var(--font-hint);
        padding: 2px 6px;
      }
      .upload {
        border-top: 1px dashed var(--border, #34363d);
        padding-top: 8px;
        display: grid;
        gap: 6px;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
        align-items: end;
      }
      .upload .actions {
        grid-column: 1 / -1;
        display: flex;
        gap: 6px;
        align-items: end;
        flex-wrap: wrap;
      }
      .badge-default {
        font-size: calc(var(--font-hint) - 1px);
        color: var(--accent, #7aa2f7);
      }
      @media (max-width: 640px) {
        .upload {
          grid-template-columns: 1fr;
        }
      }
      .imagine {
        border-top: 1px dashed var(--border, #34363d);
        margin-top: 8px;
        padding-top: 8px;
      }
      .imagine summary {
        cursor: pointer;
        font-size: var(--font-label);
        color: var(--muted, #9aa0aa);
      }
      .imagine-form {
        display: grid;
        gap: 6px;
        margin-top: 6px;
      }
      .imagine-form .row {
        display: grid;
        gap: 6px;
        grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
      }
      .imagine-form textarea {
        min-height: 3em;
      }
      @media (max-width: 640px) {
        .imagine-form .row {
          grid-template-columns: 1fr;
        }
      }
    `,
  ];

  private async run(op: () => Promise<ImageAsset[]>): Promise<boolean> {
    if (!this.ops || this._busy) return false;
    this._busy = true;
    this._error = "";
    try {
      const images = await op();
      this.images = images ?? [];
      this.dispatchEvent(
        new CustomEvent<ImageAsset[]>("gallery-change", { detail: this.images }),
      );
      return true;
    } catch (err) {
      this._error = errorMessage(err);
      toast(this._error, "error");
      return false;
    } finally {
      this._busy = false;
    }
  }

  private async upload(): Promise<void> {
    const input = this.renderRoot.querySelector<HTMLInputElement>('input[type="file"]');
    const file = input?.files?.[0];
    if (!file) return;
    const ok = await this.run(() => this.ops!.upload(file, parseTags(this._tags), this._note.trim()));
    if (!ok) return;
    if (input) input.value = "";
    this._tags = "";
    this._note = "";
  }

  private async generate(): Promise<void> {
    const generate = this.ops?.generate;
    if (!generate || this._generating || this._busy) return;
    const req: ImagineRequest = {
      prompt: this._imaginePrompt.trim(),
      negative: this._imagineNegative.trim(),
      style: this._imagineStyle.trim(),
      tags: parseTags(this._imagineTags),
    };
    this._error = "";
    try {
      const job = await generate.start(req);
      this._generating = job;
      this._generationToken++;
      const token = this._generationToken;
      this.clearPollTimer();
      void this.pollGeneration(job.id, generate, token);
    } catch (err) {
      // Keep the user's direction when the request fails.
      this._error = errorMessage(err);
      toast(this._error, "error");
    }
  }

  private async pollGeneration(
    jobId: string,
    generate: GalleryGenerateOps,
    token: number,
  ): Promise<void> {
    let job: JobView;
    try {
      job = await generate.poll(jobId);
    } catch (err) {
      if (token !== this._generationToken) return;
      this._generating = null;
      this._error = errorMessage(err);
      toast(this._error, "error");
      return;
    }
    if (token !== this._generationToken) return;
    this._generating = job;
    if (job.state === "done") {
      this._generating = null;
      this.clearImagineFields();
      try {
        const images = await generate.refresh();
        if (token !== this._generationToken) return;
        this.images = images ?? [];
        this.dispatchEvent(
          new CustomEvent<ImageAsset[]>("gallery-change", { detail: this.images }),
        );
      } catch (err) {
        if (token !== this._generationToken) return;
        this._error = errorMessage(err);
        toast(this._error, "error");
      }
      return;
    }
    if (job.state === "error" || job.state === "cancelled") {
      this._generating = null;
      this._error =
        job.error ||
        (job.state === "cancelled" ? "Image generation was cancelled." : "Image generation failed.");
      toast(this._error, "error");
      return;
    }
    this._pollTimer = window.setTimeout(
      () => void this.pollGeneration(jobId, generate, token),
      1000,
    );
  }

  private clearPollTimer(): void {
    if (this._pollTimer !== undefined) {
      window.clearTimeout(this._pollTimer);
      this._pollTimer = undefined;
    }
  }

  private clearImagineFields(): void {
    this._imaginePrompt = "";
    this._imagineStyle = "";
    this._imagineNegative = "";
    this._imagineTags = "";
  }

  private generationStatus(job: JobView): string {
    if (job.state === "queued") {
      return job.queue_position
        ? `queued (position ${job.queue_position})…`
        : "queued…";
    }
    if (job.state === "running") {
      return job.phase ? `${job.phase}…` : "generating…";
    }
    return "generating…";
  }

  override disconnectedCallback(): void {
    this._generationToken++;
    this.clearPollTimer();
    super.disconnectedCallback();
  }

  private card(asset: ImageAsset, index: number) {
    const editable = this.ops !== null;
    return html`
      <div class="card ${index === 0 ? "primary" : ""}">
        <div class="thumb">
          <img src=${this.imageUrl(asset.file)} alt=${asset.file} loading="lazy" />
        </div>
        <div class="card-head">
          <span class="file" title=${asset.file}>${asset.file}</span>
          ${index === 0 ? html`<span class="badge-default">default</span>` : null}
        </div>
        <label>tags (comma) <ui-help label="image tags" text="Tags drive the filter and the future expression system: expression:*, state:*, scene, alt."></ui-help>
          <input
            .value=${(asset.tags ?? []).join(", ")}
            ?disabled=${!editable || this._busy}
            @change=${(e: Event) =>
              this.run(() =>
                this.ops!.update(
                  asset.file,
                  parseTags((e.target as HTMLInputElement).value),
                  asset.note ?? "",
                ),
              )}
          />
        </label>
        <label>note <ui-help label="image note" text="Metadata for this image; generated images store their final prompt here."></ui-help>
          <input
            .value=${asset.note ?? ""}
            ?disabled=${!editable || this._busy}
            @change=${(e: Event) =>
              this.run(() =>
                this.ops!.update(
                  asset.file,
                  asset.tags ?? [],
                  (e.target as HTMLInputElement).value.trim(),
                ),
              )}
          />
        </label>
        <div class="card-actions">
          ${index > 0
            ? html`<button type="button" ?disabled=${!editable || this._busy}
                @click=${() => this.run(() => this.ops!.primary(asset.file))}>set default</button>`
            : null}
          <button type="button" ?disabled=${!editable || this._busy}
            @click=${() => this.run(() => this.ops!.remove(asset.file))}>remove</button>
        </div>
      </div>
    `;
  }

  render() {
    const editable = this.ops !== null;
    const generating = this._generating !== null;
    return html`
      <div class="gallery">
        ${this.images.length
          ? this.images.map((asset, index) => this.card(asset, index))
          : html`<div class="hint">No images yet.</div>`}
      </div>
      ${this._error ? html`<div class="status-error">${this._error}</div>` : null}
      ${editable
        ? html`
            <div class="upload">
              <label>image file <ui-help label="image file" text="PNG, JPEG, WebP, or GIF up to 8 MiB."></ui-help>
                <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" ?disabled=${this._busy} />
              </label>
              <label>tags (comma) <ui-help label="image tags" text="Tags drive the filter and the future expression system: expression:*, state:*, scene, alt."></ui-help>
                <input .value=${this._tags} ?disabled=${this._busy}
                  placeholder="default, expression:happy"
                  @input=${(e: Event) => (this._tags = (e.target as HTMLInputElement).value)} />
              </label>
              <div class="actions">
                <label>note <ui-help label="image note" text="Metadata for this image; generated images store their final prompt here."></ui-help>
                  <input .value=${this._note} ?disabled=${this._busy}
                    @input=${(e: Event) => (this._note = (e.target as HTMLInputElement).value)} />
                </label>
                <button type="button" ?disabled=${this._busy} @click=${() => this.upload()}>
                  ${this._busy ? "working…" : "upload"}
                </button>
                <span class="hint">png / jpeg / webp / gif, up to 8 MiB</span>
              </div>
            </div>
            ${this.ops?.generate
              ? html`
                  <details class="imagine">
                    <summary>Imagine (generate with the profile image connection)</summary>
                    <div class="imagine-form">
                      <label>prompt / direction <ui-help label="imagine prompt" text="Subject and direction for the generated image; the profile image layer and active scenario style refine it."></ui-help>
                        <textarea .value=${this._imaginePrompt} ?disabled=${this._busy || generating}
                          placeholder="optional extra direction (subject, pose, mood…)"
                          @input=${(e: Event) =>
                            (this._imaginePrompt = (e.target as HTMLTextAreaElement).value)}></textarea>
                      </label>
                      <div class="row">
                        <label>style <ui-help label="imagine style" text="Style bias for this generation; empty uses the profile/scenario style."></ui-help>
                          <input .value=${this._imagineStyle} ?disabled=${this._busy || generating}
                            placeholder="inherits the profile/image-target style"
                            @input=${(e: Event) =>
                              (this._imagineStyle = (e.target as HTMLInputElement).value)} />
                        </label>
                        <label>negative <ui-help label="imagine negative" text="Optional exclusions for this generation."></ui-help>
                          <input .value=${this._imagineNegative} ?disabled=${this._busy || generating}
                            placeholder="inherits the image negative prompt"
                            @input=${(e: Event) =>
                              (this._imagineNegative = (e.target as HTMLInputElement).value)} />
                        </label>
                      </div>
                      <div class="row">
                        <label>tags (comma) <ui-help label="image tags" text="Tags drive the filter and the future expression system: expression:*, state:*, scene, alt."></ui-help>
                          <input .value=${this._imagineTags} ?disabled=${this._busy || generating}
                            placeholder="generated + these tags"
                            @input=${(e: Event) =>
                              (this._imagineTags = (e.target as HTMLInputElement).value)} />
                        </label>
                        <div class="actions">
                          <button type="button" ?disabled=${this._busy || generating} @click=${() => this.generate()}>
                            ${generating ? "generating…" : "generate"}
                          </button>
                          <span class="hint">
                            ${this._generating
                              ? this.generationStatus(this._generating)
                              : "No textgen connection? A metadata prompt is used."}
                          </span>
                        </div>
                      </div>
                    </div>
                  </details>
                `
              : null}
          `
        : html`<div class="hint">${this.disabledHint}</div>`}
    `;
  }
}

function parseTags(raw: string): string[] {
  return raw
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
}

customElements.define("image-gallery", ImageGallery);

declare global {
  interface HTMLElementTagNameMap {
    "image-gallery": ImageGallery;
  }
}
