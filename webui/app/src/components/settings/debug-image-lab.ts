import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { api } from "../../api/client";
import "../ui/ui-help";
import { store } from "../../state/store";
import { toast } from "../../state/toast";
import type { ImageView, JobView } from "../../api/types";
import { errorMessage } from "../../api/errors";

const FOCUS = ["freefocus", "environment", "user", "npc", "target"];

// Debug image lab: run the same manual image paths as the composer commands
// without hiding failures behind the chat tail.
export class DebugImageLab extends LitElement {
  static properties = {
    _mode: { state: true },
    _prompt: { state: true },
    _focus: { state: true },
    _focusText: { state: true },
    _busy: { state: true },
    _error: { state: true },
    _image: { state: true },
    _job: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        gap: 10px;
        max-width: 820px;
      }
      fieldset {
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        padding: 9px 10px;
        display: grid;
        gap: var(--space-2);
      }
      legend {
        padding: 0 4px;
        font-size: var(--font-hint);
        letter-spacing: 0.05em;
        text-transform: uppercase;
        color: var(--muted);
      }
      label {
        display: grid;
        gap: 2px;
        font-size: var(--font-label);
      }
      textarea {
        min-height: 4em;
      }
      .row {
        display: flex;
        gap: 6px;
        align-items: center;
        flex-wrap: wrap;
      }
      .hint {
        font-size: var(--font-hint);
        color: var(--muted);
      }
      .error {
        color: var(--danger);
        font-size: var(--font-label);
      }
      .result {
        display: grid;
        gap: var(--space-1);
        padding: var(--space-2);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        font-size: var(--font-label);
      }
      code {
        color: var(--accent);
      }
    `,
  ];

  declare _mode: "scene" | "raw";
  declare _prompt: string;
  declare _focus: string;
  declare _focusText: string;
  declare _busy: boolean;
  declare _error: string;
  declare _image: ImageView | null;
  declare _job: JobView | null;

  constructor() {
    super();
    this._mode = "scene";
    this._prompt = "";
    this._focus = "freefocus";
    this._focusText = "";
    this._busy = false;
    this._error = "";
    this._image = null;
    this._job = null;
  }

  private async submit(): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId) {
      toast("no active chat", "error");
      return;
    }
    this._busy = true;
    this._error = "";
    try {
      const body =
        this._mode === "raw"
          ? { mode: "raw" as const, prompt: this._prompt.trim() }
          : {
              focus: this._focus || undefined,
              focus_text: this._focusText.trim() || undefined,
            };
      const res = await api.chats.startImage(chatId, body);
      this._image = res.image;
      this._job = res.job;
      await store.refreshImages();
      toast(`image job ${res.job.id} queued`, "success");
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    } finally {
      this._busy = false;
    }
  }

  render() {
    const info = store.chatInfo;
    return html`
      <fieldset>
        <legend>Image lab</legend>
        <div class="hint">
          ${store.activeChatId
            ? `chat #${store.activeChatId} · image connection ${info?.image?.image_connection || "unset"}`
            : "Open a chat to run image tests."}
        </div>
        <label>mode <ui-help label="image mode" text="scene lets the text model write the description from history; raw sends the prompt text directly."></ui-help>
          <select .value=${this._mode} @change=${(e: Event) => (this._mode = (e.target as HTMLSelectElement).value as "scene" | "raw")}>
            <option value="scene">scene (history + textgen)</option>
            <option value="raw">raw prompt (skip textgen)</option>
          </select>
        </label>
        ${this._mode === "raw"
          ? html`<label>raw prompt <ui-help label="raw prompt" text="Exact prompt sent to the image provider; no text model is used."></ui-help>
              <textarea
                .value=${this._prompt}
                placeholder="Exact prompt sent to the image driver…"
                @input=${(e: Event) => (this._prompt = (e.target as HTMLTextAreaElement).value)}
              ></textarea>
            </label>`
          : html`
              <label>focus <ui-help label="focus" text="What the written description should focus on."></ui-help>
                <select .value=${this._focus} @change=${(e: Event) => (this._focus = (e.target as HTMLSelectElement).value)}>
                  ${FOCUS.map((focus) => html`<option value=${focus}>${focus}</option>`)}
                </select>
              </label>
              <label>focus <ui-help label="focus" text="What the written description should focus on."></ui-help> text (optional)
                <textarea
                  .value=${this._focusText}
                  placeholder="Extra subject/action direction…"
                  @input=${(e: Event) => (this._focusText = (e.target as HTMLTextAreaElement).value)}
                ></textarea>
              </label>
            `}
        <div class="row">
          <button ?disabled=${this._busy || !store.activeChatId} @click=${this.submit}>
            ${this._busy ? "queueing…" : "queue image"}
          </button>
          <span class="hint">Raw mode does not call the text model. Scene mode uses the current Scroll context.</span>
        </div>
        ${this._error ? html`<div class="error">${this._error}</div>` : null}
        ${this._image && this._job
          ? html`<div class="result">
              <div>image <code>#${this._image.id}</code> · ${this._image.status}</div>
              <div>job <code>${this._job.id}</code> · ${this._job.state}${this._job.error ? ` · ${this._job.error}` : ""}</div>
              <div class="hint">Watch the media rail and generation queue for the result.</div>
            </div>`
          : null}
      </fieldset>
    `;
  }
}

customElements.define("debug-image-lab", DebugImageLab);
