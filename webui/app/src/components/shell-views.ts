// Master-shell chrome: login gate, fault/step-up banners, landing/chat header,
// workspace or explorer, defaults picker, and the overlay host. The element
// keeps lifecycle, routing, and action ownership; these functions own the
// markup and call back into it (the connection-form-views/party-manager-views
// pattern). Custom-element tags are registered by `app-shell.ts`.
import { html, type TemplateResult } from "lit";
import type { AuthStatus, InviteInfo } from "../api/types";
import type { CompressorConfig } from "../state/compressor";
import type { ShellFault } from "../state/error-boundary";
import { store } from "../state/store";
import type { Overlay } from "./overlays/overlay-types";

export type DefaultsPickerMode = "starter" | "reload";

/** Login/setup/invite gate inputs; the gate element owns its own form state. */
export interface LoginGateHost {
  _authStatus: AuthStatus | null;
  _authReady: boolean;
  _authBusy: boolean;
  _authError: string;
  _inviteInfo: InviteInfo | null;
  _inviteError: string;
  onLogin(e: CustomEvent<{ username: string; password: string }>): void;
  onSetup(
    e: CustomEvent<{ username: string; password: string; mode: "single" | "multi" }>,
  ): void;
  onAcceptInvite(e: CustomEvent<{ password: string }>): void;
}

/** Master-window layout and every action its markup dispatches. */
export interface ShellViewHost {
  _chatLabel: string;
  _partyOpen: boolean;
  _activityOpen: boolean;
  _mediaRailCollapsed: boolean;
  _overlay: Overlay | null;

  onSelectChat(e: CustomEvent<number>): void;
  toggleCompressor(): void;
  onCompressorRate(e: CustomEvent<number>): void;
  togglePartyPanel(): void;
  toggleActivityPanel(): void;
  openPartyWindow(): void;
  onChatDeleted(e: CustomEvent<number>): void;
  openSettings(e?: Event): void;
  openUsers(): void;
  onOpenLibrary(e: CustomEvent<string>): void;
  openChatSettings(e?: Event): void;
  openChatLorebook(e?: Event): void;
  openConnectionGuide(e: Event): void;
  openContext(): void;
  closeChat(): Promise<void>;
  onSend(e: CustomEvent<string>): void;
  openHistoryWindow(): void;
  openHistoryBrowser(): void;
  openMediaWindow(): void;
  openActivityWindow(): void;
  toggleMediaRail(): void;
  generateParty(e: CustomEvent<{ member?: number }>): void;
  openChatState(): void;
  closeRails(): void;
  onJumpToTurn(e: CustomEvent<{ id: number }>): void;
  closeOverlay(): void;
  openChatStateWindow(): void;
  openContextWindow(): void;
  confirmPreview(): void;
  cancelPreview(): void;
  onSearchJump(e: CustomEvent<{ chatId?: number; turnId?: number }>): Promise<void>;
  logout(): Promise<void>;
  openDefaultsPicker(): void;
  onCompressorConfig(e: CustomEvent<CompressorConfig>): void;
}

export function renderLoginGate(host: LoginGateHost): TemplateResult {
  return html`
    <login-screen
      .setup=${host._authStatus?.setup_required ?? false}
      .busy=${host._authBusy}
      .error=${host._authError}
      .invite=${host._inviteInfo}
      .inviteError=${host._inviteError}
      @login=${host.onLogin}
      @setup=${host.onSetup}
      @accept-invite=${host.onAcceptInvite}
    ></login-screen>
    <toast-host></toast-host>
  `;
}

/** Error-boundary banner at the top of every shell. */
export function renderFaultBanner(
  fault: ShellFault | null,
  onTerminal: () => void,
  onDismiss: () => void,
): TemplateResult | null {
  if (!fault) return null;
  return html`
    <div class="fault" role="alert">
      <strong>Something failed in this view</strong>
      <span class="msg" title=${fault.stack || fault.message}>${fault.message}</span>
      <span class="src">${fault.source}</span>
      <span class="spacer"></span>
      <button type="button" @click=${onTerminal}>terminal</button>
      <button type="button" @click=${onDismiss}>dismiss</button>
    </div>
  `;
}

/** Session-risk banner: reads stay available, writes wait for a step-up. */
export function renderStepUpBanner(
  risk: string | undefined,
  onStepUp: () => void,
): TemplateResult | null {
  if (!risk) return null;
  return html`
    <div class="step-up-banner" role="status">
      <span class="msg">Session risk: ${risk}. Write actions are paused.</span>
      <span class="spacer"></span>
      <button type="button" @click=${onStepUp}>Verify password</button>
    </div>
  `;
}

/** First-load starter picker or the explicit reload; the master owns starter. */
export function renderDefaultsPicker(
  mode: DefaultsPickerMode | null,
  childWindow: boolean,
  onClose: () => void,
  onImported: () => void,
): TemplateResult | null {
  if (!mode) return null;
  if (mode === "starter" && childWindow) return null;
  return html`
    <defaults-picker
      .open=${true}
      .mode=${mode}
      @close=${onClose}
      @defaults-imported=${onImported}
    ></defaults-picker>
  `;
}

/** Landing or chat header plus the workspace/explorer body. */
export function renderMasterShell(host: ShellViewHost): TemplateResult {
  const active = store.activeChatId !== null;
  return html`
    <header
      @select-chat=${host.onSelectChat}
      @toggle-compressor=${host.toggleCompressor}
      @compressor-rate=${host.onCompressorRate}
      @toggle-party-panel=${host.togglePartyPanel}
      @toggle-activity-panel=${host.toggleActivityPanel}
      @open-party-window=${host.openPartyWindow}
      @chat-deleted=${host.onChatDeleted}
      @open-settings=${host.openSettings}
      @open-users=${host.openUsers}
      @open-library=${host.onOpenLibrary}
      @open-chat-settings=${host.openChatSettings}
      @open-chat-lorebook=${host.openChatLorebook}
      @open-connection-guide=${host.openConnectionGuide}
      @open-context=${host.openContext}
      @close-chat=${host.closeChat}
      @compressor-config=${host.onCompressorConfig}
      @logout=${host.logout}
    >
      ${active
        ? html`<chat-menu></chat-menu>
            <span class="spacer"></span>
            <button
              class="danger close-chat"
              title="Close this chat and return to the landing page"
              @click=${host.closeChat}
            >Close chat</button>
            ${host._chatLabel
              ? html`<span class="chat-label" title=${host._chatLabel}>${host._chatLabel}</span>`
              : null}`
        : html`<landing-menu></landing-menu>`}
    </header>
    ${active
      ? html`<chat-workspace
          .partyOpen=${host._partyOpen}
          .activityOpen=${host._activityOpen}
          .mediaCollapsed=${host._mediaRailCollapsed}
          @select-chat=${host.onSelectChat}
          @send-prompt=${host.onSend}
          @open-party-window=${host.openPartyWindow}
          @open-chat-settings=${host.openChatSettings}
          @open-chat-lorebook=${host.openChatLorebook}
          @open-history-window=${host.openHistoryWindow}
          @open-history-browser=${host.openHistoryBrowser}
          @open-media-window=${host.openMediaWindow}
          @open-activity-window=${host.openActivityWindow}
          @toggle-media-rail=${host.toggleMediaRail}
          @open-connection-guide=${host.openConnectionGuide}
          @generate-party=${host.generateParty}
          @open-context=${host.openContext}
          @open-chat-state=${host.openChatState}
          @close-rails=${host.closeRails}
          @jump-to-turn=${host.onJumpToTurn}
        ></chat-workspace>`
      : html`<chat-explorer
          @select-chat=${host.onSelectChat}
          @chat-deleted=${host.onChatDeleted}
          @open-connection-guide=${host.openConnectionGuide}
        ></chat-explorer>`}
    ${renderMasterOverlays(host)}
    <toast-host></toast-host>
  `;
}

/** Master-window modal host: every overlay kind plus settings hand-offs. */
export function renderMasterOverlays(host: ShellViewHost): TemplateResult | null {
  if (!host._overlay) return null;
  return html`
    <app-overlays
      .overlay=${host._overlay}
      @close-overlay=${host.closeOverlay}
      @open-chat-state-window=${host.openChatStateWindow}
      @open-settings=${host.openSettings}
      @open-chat-settings=${host.openChatSettings}
      @open-context-window=${host.openContextWindow}
      @compressor-config=${host.onCompressorConfig}
      @confirm-preview=${host.confirmPreview}
      @cancel-preview=${host.cancelPreview}
      @jump-to-turn=${host.onJumpToTurn}
      @search-jump=${host.onSearchJump}
      @logout=${host.logout}
      @open-defaults-picker=${host.openDefaultsPicker}
    ></app-overlays>
  `;
}

/** Child-window modal host: no master-only library/settings hand-offs. */
export function renderChildOverlays(host: ShellViewHost): TemplateResult | null {
  if (!host._overlay) return null;
  return html`
    <app-overlays
      .overlay=${host._overlay}
      @close-overlay=${host.closeOverlay}
      @open-chat-state-window=${host.openChatStateWindow}
      @compressor-config=${host.onCompressorConfig}
      @confirm-preview=${host.confirmPreview}
      @cancel-preview=${host.cancelPreview}
      @jump-to-turn=${host.onJumpToTurn}
      @search-jump=${host.onSearchJump}
      @logout=${host.logout}
      @open-defaults-picker=${host.openDefaultsPicker}
    ></app-overlays>
  `;
}
