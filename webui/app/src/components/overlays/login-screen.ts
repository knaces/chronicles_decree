import { LitElement, html, css } from "lit";
import { sharedStyles, uiStyles } from "../ui/styles";
import "../ui/ui-field";
import "../ui/ui-help";
import type { InviteInfo } from "../../api/types";

// Login / first-run setup / invitation acceptance surface.
export class LoginScreen extends LitElement {
  static properties = {
    setup: { type: Boolean },
    busy: { type: Boolean },
    error: { type: String },
    invite: { attribute: false },
    inviteError: { type: String },
    username: { state: true },
    password: { state: true },
    mode: { state: true },
  };

  static styles = [
    sharedStyles,
    uiStyles,
    css`
      :host {
        position: fixed;
        inset: 0;
        z-index: 200;
        display: grid;
        place-items: center;
        background: var(--bg);
      }
      .card {
        width: min(420px, 92vw);
        border: 1px solid var(--border);
        border-radius: 10px;
        background: var(--panel);
        padding: 20px;
        display: grid;
        gap: 10px;
      }
      h1 {
        margin: 0 0 4px;
        font-size: 20px;
      }
      p {
        margin: 0 0 6px;
        color: var(--muted);
        font-size: var(--font-label);
      }
      label {
        display: grid;
        gap: 3px;
        font-size: var(--font-label);
      }
      .modes {
        display: flex;
        gap: var(--space-3);
      }
      .modes label {
        display: flex;
        gap: 5px;
        align-items: center;
      }

      .error {
        color: var(--danger);
        font-size: var(--font-label);
      }
      button {
        margin-top: 4px;
      }
    `,
  ];

  declare setup: boolean;
  declare busy: boolean;
  declare error: string;
  declare invite: InviteInfo | null;
  declare inviteError: string;
  declare username: string;
  declare password: string;
  declare mode: "single" | "multi";

  constructor() {
    super();
    this.setup = false;
    this.busy = false;
    this.error = "";
    this.invite = null;
    this.inviteError = "";
    this.username = "";
    this.password = "";
    this.mode = "single";
  }

  protected willUpdate(changed: Map<string, unknown>): void {
    if (changed.has("invite") && this.invite) {
      this.username = this.invite.username;
      this.password = "";
      this.error = "";
    }
    if (changed.has("setup") && this.setup && !this.username) {
      this.username = "user";
    }
  }

  private submit(e: Event): void {
    e.preventDefault();
    if (this.busy) return;
    const username = this.username.trim() || (this.setup && this.mode === "single" ? "user" : "");
    if (this.invite) {
      if (!this.password) {
        this.error = "a password is required";
        return;
      }
      this.dispatchEvent(
        new CustomEvent("accept-invite", {
          detail: { password: this.password },
          bubbles: true,
          composed: true,
        }),
      );
      return;
    }
    if (this.setup) {
      if (!username) {
        this.error = "username is required";
        return;
      }
      if (this.mode === "multi" && !this.password) {
        this.error = "multiuser setup requires a password";
        return;
      }
      this.dispatchEvent(
        new CustomEvent("setup", {
          detail: { username, password: this.password, mode: this.mode },
          bubbles: true,
          composed: true,
        }),
      );
      return;
    }
    if (!username || !this.password) {
      this.error = "username and password are required";
      return;
    }
    this.dispatchEvent(
      new CustomEvent("login", {
        detail: { username, password: this.password },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private description(): string {
    if (this.invite) {
      return `Accept the invitation for ${this.invite.username}. Set a password to activate the account.`;
    }
    if (this.setup) {
      return "Create the first profile. Use localhost for setup, then expose the server on your LAN.";
    }
    return "Sign in to your profile.";
  }

  render() {
    const accepting = this.invite !== null;
    const passwordRequired = accepting || !this.setup || this.mode === "multi";
    return html`
      <form class="card" @submit=${this.submit}>
        <h1>Chronicles Decree</h1>
        <p>${this.description()}</p>
        <ui-field variant="boxed" label="Username">
          <input
            name="username"
            autocomplete="username"
            .value=${this.username}
            @input=${(e: Event) => (this.username = (e.target as HTMLInputElement).value)}
            ?disabled=${this.busy || accepting}
            required
          />
        </ui-field>
        <ui-field
          variant="boxed"
          label="Password"
          .hint=${this.setup && this.mode === "single" && !accepting
            ? "Optional. Leave blank to enable single-user autologin."
            : ""}
        >
          <input
            name="password"
            type="password"
            autocomplete=${this.setup || accepting ? "new-password" : "current-password"}
            .value=${this.password}
            @input=${(e: Event) => (this.password = (e.target as HTMLInputElement).value)}
            ?disabled=${this.busy}
            ?required=${passwordRequired}
          />
        </ui-field>
        ${this.setup && !accepting
          ? html`<div class="modes">
              <label><input type="radio" name="mode" value="single" .checked=${this.mode === "single"}
                @change=${() => (this.mode = "single")} /> single-user <ui-help label="single-user mode" text="Autologin the only account while it has no password; setup allows a blank password."></ui-help></label>
              <label><input type="radio" name="mode" value="multi" .checked=${this.mode === "multi"}
                @change=${() => (this.mode = "multi")} /> multiuser login <ui-help label="multiuser mode" text="Session logins, invitations, and admin user management; a password is required."></ui-help></label>
            </div>`
          : null}
        ${this.error || this.inviteError
          ? html`<div class="error">${this.error || this.inviteError}</div>`
          : null}
        <button type="submit" ?disabled=${this.busy}>
          ${this.busy
            ? "working…"
            : accepting
              ? "accept invite"
              : this.setup
                ? "create profile"
                : "sign in"}
        </button>
      </form>
    `;
  }
}

customElements.define("login-screen", LoginScreen);
