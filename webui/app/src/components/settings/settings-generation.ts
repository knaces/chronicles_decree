import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { configObject, loadProfile, saveUserConfig } from "../../state/profile";
import "../ui/ui-help";
import { errorMessage } from "../../api/errors";

// Generation tab: queue caps and adaptive throttling policy.
export class SettingsGeneration extends LitElement {
  static properties = {
    _globalQueue: { state: true },
    _chatQueue: { state: true },
    _adaptive: { state: true },
    _min: { state: true },
    _poolMax: { state: true },
    _increment: { state: true },
    _initialCooldown: { state: true },
    _maxCooldown: { state: true },
    _maxRetryWait: { state: true },
    _maxAttempts: { state: true },
    _status: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: grid;
        gap: 10px;
        max-width: 720px;
      }
      fieldset {
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        padding: 8px 10px;
        display: grid;
        gap: var(--space-2);
      }
      legend {
        font-size: var(--font-hint);
        color: var(--muted);
        text-transform: uppercase;
      }
      label {
        display: grid;
        gap: 2px;
        font-size: var(--font-label);
      }
      input,
      select {
        font: inherit;
        background: var(--bg);
        color: var(--fg);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        padding: 3px 5px;
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
        gap: 6px;
      }
      .check {
        display: flex;
        gap: 6px;
        align-items: center;
      }
      .hint {
        color: var(--muted);
        font-size: var(--font-hint);
      }
    `,
  ];

  declare _globalQueue: number;
  declare _chatQueue: number;
  declare _adaptive: boolean;
  declare _min: number;
  declare _poolMax: number;
  declare _increment: number;
  declare _initialCooldown: number;
  declare _maxCooldown: number;
  declare _maxRetryWait: number;
  declare _maxAttempts: number;
  declare _status: string;

  constructor() {
    super();
    this._globalQueue = 32;
    this._chatQueue = 32;
    this._adaptive = true;
    this._min = 1;
    this._poolMax = 32;
    this._increment = 60;
    this._initialCooldown = 5;
    this._maxCooldown = 60;
    this._maxRetryWait = 60;
    this._maxAttempts = 5;
    this._status = "";
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const gen = configObject(await loadProfile(), "generation");
      const ad = (gen["adaptive"] ?? {}) as Record<string, unknown>;
      this._globalQueue = Number(gen["global_queue_max"] ?? 32) || 32;
      this._chatQueue = Number(gen["per_chat_queue_max"] ?? 32) || 32;
      this._adaptive = ad["enabled"] !== false;
      this._min = Number(ad["min_concurrency"] ?? 1) || 1;
      this._poolMax = Number(ad["pool_max"] ?? 32) || 32;
      this._increment = Number(ad["increment_timer_secs"] ?? 60) || 60;
      this._initialCooldown = Number(ad["initial_cooldown_secs"] ?? 5) || 5;
      this._maxCooldown = Number(ad["max_cooldown_secs"] ?? 60) || 60;
      this._maxRetryWait = Number(ad["max_retry_wait_secs"] ?? 60) || 60;
      this._maxAttempts = Number(ad["max_attempts"] ?? 5) || 5;
    } catch {
      // defaults stand
    }
  }

  private async save(): Promise<void> {
    try {
      const existing = configObject(await loadProfile(), "generation");
      await saveUserConfig({
        generation: {
          ...existing,
          global_queue_max: this._globalQueue,
          per_chat_queue_max: this._chatQueue,
          adaptive: {
            ...((existing["adaptive"] as Record<string, unknown> | undefined) ?? {}),
            enabled: this._adaptive,
            min_concurrency: this._min,
            pool_max: this._poolMax,
            increment_timer_secs: this._increment,
            initial_cooldown_secs: this._initialCooldown,
            max_cooldown_secs: this._maxCooldown,
            max_retry_wait_secs: this._maxRetryWait,
            max_attempts: this._maxAttempts,
          },
        },
      });
      this._status = "saved";
    } catch (err) {
      this._status = errorMessage(err);
    }
  }

  render() {
    return html`
      <fieldset>
        <legend>Queue</legend>
        <div class="grid">
          <label>Global pending max <ui-help label="global pending max" text="Queued generation jobs allowed across the whole app."></ui-help>
            <input type="number" min="1" .value=${String(this._globalQueue)} @change=${(e: Event) => (this._globalQueue = Number((e.target as HTMLInputElement).value) || 1)} />
          </label>
          <label>Per-chat pending max <ui-help label="per-chat pending max" text="Queued generation jobs allowed for one chat."></ui-help>
            <input type="number" min="1" .value=${String(this._chatQueue)} @change=${(e: Event) => (this._chatQueue = Number((e.target as HTMLInputElement).value) || 1)} />
          </label>
        </div>
      </fieldset>

      <fieldset>
        <legend>Adaptive throttling</legend>
        <label class="check">
          <input type="checkbox" .checked=${this._adaptive} @change=${(e: Event) => (this._adaptive = (e.target as HTMLInputElement).checked)} />
          enabled
        </label>
        <div class="grid">
          <label>Minimum concurrency <ui-help label="minimum concurrency" text="Floor for the adaptive concurrency cap."></ui-help>
            <input type="number" min="1" .value=${String(this._min)} @change=${(e: Event) => (this._min = Number((e.target as HTMLInputElement).value) || 1)} />
          </label>
          <label>Pool max <ui-help label="pool max" text="Ceiling for the adaptive pool, further clamped by the matching connection caps."></ui-help>
            <input type="number" min="1" .value=${String(this._poolMax)} @change=${(e: Event) => (this._poolMax = Number((e.target as HTMLInputElement).value) || 1)} />
          </label>
          <label>Increment timer (s) <ui-help label="increment timer" text="Seconds between successful-request cap increments."></ui-help>
            <input type="number" min="1" .value=${String(this._increment)} @change=${(e: Event) => (this._increment = Number((e.target as HTMLInputElement).value) || 60)} />
          </label>
          <label>Initial cooldown (s) <ui-help label="initial cooldown" text="Backoff before the first retry after a retryable failure."></ui-help>
            <input type="number" min="1" .value=${String(this._initialCooldown)} @change=${(e: Event) => (this._initialCooldown = Number((e.target as HTMLInputElement).value) || 5)} />
          </label>
          <label>Max cooldown (s) <ui-help label="max cooldown" text="Upper bound of the exponential retry backoff."></ui-help>
            <input type="number" min="1" .value=${String(this._maxCooldown)} @change=${(e: Event) => (this._maxCooldown = Number((e.target as HTMLInputElement).value) || 60)} />
          </label>
          <label>Max retry wait (s) <ui-help label="max retry wait" text="Cap on any single retry wait."></ui-help>
            <input type="number" min="1" .value=${String(this._maxRetryWait)} @change=${(e: Event) => (this._maxRetryWait = Number((e.target as HTMLInputElement).value) || 60)} />
          </label>
          <label>Max attempts <ui-help label="max attempts" text="How many attempts a generation makes before failing."></ui-help>
            <input type="number" min="1" .value=${String(this._maxAttempts)} @change=${(e: Event) => (this._maxAttempts = Number((e.target as HTMLInputElement).value) || 5)} />
          </label>
        </div>
        <span class="hint">The adaptive cap starts at the configured pool ceiling, drops on provider denials, and rises one step after a successful request and the timer.</span>
      </fieldset>

      ${this._status ? html`<div class="hint">${this._status}</div>` : null}
      <div><button @click=${this.save}>save generation</button></div>
    `;
  }
}

customElements.define("settings-generation", SettingsGeneration);
