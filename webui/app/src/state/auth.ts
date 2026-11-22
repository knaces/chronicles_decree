// Global auth state shared by the shell and settings screens.
import { api } from "../api/client";
import type { Account, AuthStatus, InviteInfo } from "../api/types";

class AuthController {
  status: AuthStatus | null = null;

  get user(): Account | null {
    return this.status?.user ?? null;
  }

  get isAdmin(): boolean {
    return this.user?.role === "admin";
  }

  get needsLogin(): boolean {
    if (!this.status) return true;
    return !this.status.authenticated && !this.status.setup_required;
  }

  get risk(): string {
    return this.status?.risk ?? "";
  }

  get needsSetup(): boolean {
    return this.status?.setup_required === true;
  }

  async load(): Promise<AuthStatus> {
    this.status = await api.auth.status();
    return this.status;
  }

  async setup(username: string, password: string, mode: "single" | "multi"): Promise<void> {
    await api.auth.setup(username, password, mode);
    await this.load();
  }

  async login(username: string, password: string): Promise<void> {
    await api.auth.login(username, password);
    await this.load();
  }

  async logout(): Promise<void> {
    await api.auth.logout();
    await this.load();
  }

  async stepUp(password: string): Promise<void> {
    await api.auth.stepUp(password);
    await this.load();
  }

  async validateInvite(token: string): Promise<InviteInfo> {
    return api.auth.validateInvite(token);
  }

  async acceptInvite(token: string, password: string): Promise<void> {
    await api.auth.acceptInvite(token, password);
    await this.load();
  }
}

export const auth = new AuthController();
