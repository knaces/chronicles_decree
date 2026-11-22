// Login/setup/invite/logout state for the app shell.
//
// The shell owns routing and overlays; this gate owns the auth surface state
// and the one post-login hook (load the routed view).
import { auth } from "./auth";
import type { AuthStatus, InviteInfo } from "../api/types";
import { errorMessage } from "../api/errors";

/** Removes `?invite=` from the address bar after acceptance. */
function stripInviteParam(): void {
  if (typeof location === "undefined") return;
  const url = new URL(location.href);
  url.searchParams.delete("invite");
  history.replaceState({}, "", url.pathname + url.search);
}

export class AuthGate {
  status: AuthStatus | null = null;
  ready = false;
  busy = false;
  error = "";
  invite: InviteInfo | null = null;
  inviteError = "";
  private token: string | null;

  constructor(
    private readonly changed: () => void,
    private readonly onAuthenticated: () => Promise<void>,
    token: string | null = null,
  ) {
    this.token = token;
  }

  /** Loads the session, validates a pending invite token, then routes. */
  async init(): Promise<void> {
    const startedAt = performance.now();
    console.info("[chronicles] boot: checking session…");
    try {
      this.status = await auth.load();
      if (this.token && !this.status.authenticated) {
        try {
          this.invite = await auth.validateInvite(this.token);
        } catch (err) {
          this.inviteError = errorMessage(err);
        }
      }
    } catch (err) {
      this.error = errorMessage(err);
    }
    // Load the routed chat before revealing a child window, so components
    // such as chat-settings do not mount against an empty store.
    if (this.status?.authenticated) {
      await this.onAuthenticated();
    }
    this.ready = true;
    this.changed();
    console.info(
      `[chronicles] boot: session ready in ${Math.round(performance.now() - startedAt)}ms`,
      {
        authenticated: this.status?.authenticated ?? false,
        setupRequired: this.status?.setup_required ?? false,
      },
    );
  }

  async login(username: string, password: string): Promise<void> {
    await this.attempt(() => auth.login(username, password));
  }

  async setup(username: string, password: string, mode: "single" | "multi"): Promise<void> {
    await this.attempt(() => auth.setup(username, password, mode));
  }

  /** Accepts the invite token from the URL, then routes into the app. */
  async acceptInvite(password: string): Promise<void> {
    if (!this.token) return;
    this.busy = true;
    this.error = "";
    this.inviteError = "";
    try {
      await auth.acceptInvite(this.token, password);
      this.status = auth.status;
      this.invite = null;
      this.token = null;
      stripInviteParam();
      await this.onAuthenticated();
    } catch (err) {
      this.error = errorMessage(err);
    } finally {
      this.busy = false;
      this.changed();
    }
  }

  async logout(): Promise<void> {
    try {
      await auth.logout();
    } catch (err) {
      // A failed logout still clears the local surface; the next request
      // reports the stale session.
      this.error = errorMessage(err);
    } finally {
      this.status = auth.status;
      this.changed();
    }
  }

  /** Re-reads the session after the server reports it expired. */
  async refresh(): Promise<void> {
    try {
      this.status = await auth.load();
    } catch {
      // keep the current login surface
    }
    this.ready = true;
    this.changed();
  }

  private async attempt(action: () => Promise<unknown>): Promise<void> {
    this.busy = true;
    this.error = "";
    try {
      await action();
      this.status = auth.status;
      await this.onAuthenticated();
    } catch (err) {
      this.error = errorMessage(err);
    } finally {
      this.busy = false;
      this.changed();
    }
  }
}
