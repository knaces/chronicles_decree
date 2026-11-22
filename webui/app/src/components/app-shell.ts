import { LitElement, html, css } from "lit";
import { sharedStyles } from "./ui/styles";
import { store } from "../state/store";
import { api, ApiError } from "../api/client";
import { sync } from "../state/sync";
import { subscribeChange } from "../state/changes";
import { commitIfDirty } from "../state/drafts";
import {
  openWindowFor,
  parseRoute,
  routeForLanding,
  type Route,
  type WindowKind,
} from "../router";
import type { CompressorConfig } from "../state/compressor";
import { debugConfig } from "../state/debug";
import { auth } from "../state/auth";
import { ReplyRuntime } from "../state/reply-runtime";
import { HealthMonitor } from "../state/health-monitor";
import { ChatNavigator } from "../state/navigation";
import { CompressorRuntime } from "../state/compressor-runtime";
import { toast } from "../state/toast";
import { infoDialog, promptSecret } from "./overlays/prompt-dialog";
import { hasConnectionsFor, type ConnectionNeed } from "../state/connections";
import { loadQuickReplies, resolveQuickReply } from "../state/quick-replies";
import { parseSearchCommand } from "../state/commands";
import { loadUi, reloadUi } from "../state/ui";
import { isNarrowLayout } from "../state/viewport";
import type { LibraryKind } from "./library/library-types";
import type { Overlay } from "./overlays/overlay-types";
import type { AuthStatus, InviteInfo } from "../api/types";
import { AuthGate } from "../state/auth-gate";
import { installErrorBoundary } from "../state/error-boundary";
import type { ShellFault } from "../state/error-boundary";
import { renderShellWindow } from "./app-shell-windows";
import { registerCommands, runCommand } from "../state/command-bus";
import type { MenuCommand } from "../state/command-bus";
import { matchShortcut } from "../state/shortcuts";
import {
  chatLabel,
  chatSettingsTab,
  connectionGuideChoice,
  debugLinkTab,
  lorebookWindow,
  settingsTab,
} from "../state/windowing";

import "./menu/landing-menu";
import "./menu/chat-menu";
import "./chat/chat-explorer";
import "./chat/chat-workspace";
import "./chat/chat-history";
import "./chat/history-browser";
import "./chat/party-manager";
import "./chat/media-rail";
import "./chat/activity-panel";
import "./settings/settings";
import "./chat/chat-settings";
import "./chat/chat-state-window";
import "./settings/debug-screen";
import "./chat/context-inspector";
import "./overlays/toast-host";
import "./chat/turn-detail";
import "./ui/ui-kit";
import "./overlays/app-overlays";
import "./library/defaults-picker";
import "./overlays/login-screen";
import { errorMessage } from "../api/errors";

// Master entry: route/window lifecycle, child-window dispatch, and the
// compressor that serializes background work for this window.
export class AppShell extends LitElement {
  static properties = {
    _partyOpen: { state: true },
    _activityOpen: { state: true },
    _mediaRailCollapsed: { state: true },
    _overlay: { state: true },
    _chatLabel: { state: true },
    _fault: { state: true },
    _defaultsPicker: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        height: 100vh;
        height: 100dvh;
        overflow: hidden;
        background: var(--bg);
      }
      .fault {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        flex-wrap: wrap;
        padding: 4px 8px;
        border-bottom: 1px solid var(--danger);
        background: color-mix(in srgb, var(--danger) 12%, var(--panel));
        color: var(--text);
        font-size: var(--font-label);
        flex: 0 0 auto;
      }
      .fault .msg {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .fault .src {
        color: var(--muted);
        font-size: var(--font-hint);
      }
      .fault .spacer {
        flex: 1;
      }
      .step-up-banner {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        flex-wrap: wrap;
        padding: 4px 8px;
        border-bottom: 1px solid var(--warning, var(--accent));
        background: color-mix(in srgb, var(--warning, var(--accent)) 12%, var(--panel));
        color: var(--text);
        font-size: var(--font-label);
        flex: 0 0 auto;
      }
      .step-up-banner .msg {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .step-up-banner .spacer {
        flex: 1;
      }
      header {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        padding: 6px 8px;
        border-bottom: 1px solid var(--border);
        background: var(--panel);
        flex-wrap: wrap;
        min-width: 0;
      }
      header .chat-label {
        margin-left: auto;
        min-width: 0;
        max-width: min(40vw, 420px);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        text-align: right;
        font-size: var(--font-label);
        color: var(--muted);
        flex: 0 1 auto;
      }
      header .spacer {
        flex: 1;
        min-width: 0;
      }
      header .close-chat {
        flex: 0 0 auto;
      }
      .single {
        padding: var(--space-2);
        height: 100%;
        overflow: auto;
        display: flex;
        flex-direction: column;
      }
      .single > * {
        flex: 1;
        min-height: 0;
      }
      .notice {
        padding: var(--space-2);
        color: var(--muted);
      }
    `,
  ];

  private runtime = new ReplyRuntime();
  private health = new HealthMonitor({
    isChildWindow: () => this.windowKind !== null,
  });
  private navigator = new ChatNavigator({
    isMaster: () => this.windowKind === null,
    onLoaded: (id) => {
      this.renderedChatId = id;
      this.requestUpdate();
    },
    onCleared: () => {
      this.renderedChatId = null;
      this.requestUpdate();
    },
    attach: (id) => void this.runtime.attach(id),
  });

  private unsubscribe?: () => void;
  private detachChanges?: () => void;
  private detachCommands?: () => void;
  private unsubscribeStore?: () => void;
  private unsubscribeQueue?: () => void;
  private detachFault?: () => void;
  private route: Route = parseRoute();
  private windowKind = this.route.windowKind;
  private renderedChatId: number | null = null;
  private _partyOpen = true;
  private _partyBeforeWindow = true;
  private _activityOpen = false;
  private _mediaRailCollapsed = false;
  private _mediaRailBeforeWindow = false;
  private _overlay: Overlay | null = null;
  private _chatLabel = "";
  private _fault: ShellFault | null = null;
  private _defaultsPicker: "starter" | "reload" | null = null;

  // Login/setup/invite gate. Routing is the shell's job, so the gate calls
  // back into it once a session exists.
  private gate = new AuthGate(
    () => this.requestUpdate(),
    () => this.applyRoute(),
    new URLSearchParams(location.search).get("invite"),
  );

  private get _authStatus(): AuthStatus | null {
    return this.gate.status;
  }

  private get _authReady(): boolean {
    return this.gate.ready;
  }

  private get _authBusy(): boolean {
    return this.gate.busy;
  }

  private get _authError(): string {
    return this.gate.error;
  }

  private get _inviteInfo(): InviteInfo | null {
    return this.gate.invite;
  }

  private get _inviteError(): string {
    return this.gate.inviteError;
  }

  private imageTimer?: ReturnType<typeof setInterval>;
  private draftTimer?: ReturnType<typeof setInterval>;

  // Clientside compression (spec Â§4A): leader-elected background worker.
  private compressor = new CompressorRuntime();

  connectedCallback(): void {
    super.connectedCallback();
    this.detachFault = installErrorBoundary((fault) => {
      this._fault = fault;
    });
    if (isNarrowLayout()) {
      this._partyOpen = false;
      this._activityOpen = false;
    }
    if (this.windowKind === null) {
      this.detachCommands = registerCommands(this.handleAppCommand);
      document.addEventListener("keydown", this.onShortcut);
    }
    this.addEventListener("open-history-browser", this.openHistoryBrowser);
    this.addEventListener("open-history-search", this.openHistorySearch);
    this.addEventListener("open-debug-window", this.openDebugWindow);
    this.addEventListener("open-lorebook-window", this.openLorebookWindow);
    this.addEventListener("open-chat-settings-window", this.openChatSettingsWindow);
    this.addEventListener("open-ui-kit", this.openUiKitWindow);
    window.addEventListener("chronicles:connection-needed", this.onConnectionNeeded);
    this.detachChanges = subscribeChange(
      ["connections", "characters", "chat-settings"],
      (change) => {
        if (change.domain === "connections") {
          void this.openActivityWhenNoConnections();
          return;
        }
        if (change.domain === "characters") {
          void store.refreshCharacters();
          return;
        }
        const chatId = Number(change.detail?.chatId ?? 0);
        if (!store.activeChatId || (chatId && chatId !== store.activeChatId)) return;
        void (async () => {
          await store.refreshChatSettings();
          await Promise.all([store.refreshTurns(), store.refreshImages()]);
        })();
      },
    );
    void loadQuickReplies();
    void loadUi();
    if (this.windowKind !== null) {
      window.addEventListener("pagehide", this.onChildWindowHide);
    }
    this.unsubscribeQueue = this.runtime.subscribeQueue((items) => store.setQueue(items));
    this.unsubscribeStore = store.subscribe(() => {
      if (store.activeChatId !== this.renderedChatId) {
        this.renderedChatId = store.activeChatId;
        this.closeChatOverlays();
        this.requestUpdate();
      }
      const label = this.computeChatLabel();
      if (label !== this._chatLabel) {
        this._chatLabel = label;
        this.requestUpdate();
      }
      this.compressor.sync();
      this.health.sync();
    });
    // Cross-window updates: refresh reads when another window commits
    // a turn or swipe state.
    this.unsubscribe = sync.on((msg) => {
      if (msg.type === "PARTY_WINDOW_CLOSED" && this.windowKind === null) {
        this._partyOpen = this._partyBeforeWindow;
        return;
      }
      if (msg.type === "MEDIA_WINDOW_CLOSED" && this.windowKind === null) {
        this._mediaRailCollapsed = this._mediaRailBeforeWindow;
        return;
      }
      if (msg.type === "UI_CHANGED") {
        void reloadUi();
        return;
      }
      if (!store.activeChatId || msg.chatId !== store.activeChatId) return;
      if (msg.type === "TURN_UPDATE" || msg.type === "DRAFT_COMMIT") {
        void (async () => {
          await store.refreshTurns();
          await store.refreshDrafts();
          await store.refreshImages();
        })();
        this.compressor.poke();
      }
      if (msg.type === "DRAFT_UPDATE") {
        void store.refreshDrafts();
      }
    });
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("popstate", this.onPopState);
    window.addEventListener("online", this.onOnline);
    window.addEventListener("offline", this.onOffline);
    window.addEventListener("auth-expired", this.onAuthExpired);
    window.addEventListener("auth-step-up", this.onAuthStepUp);
    void this.initAuth();
    void this.compressor.init();
    void this.health.init();
    this.imageTimer = setInterval(() => {
      if (document.hidden || !store.activeChatId) return;
      if (store.images.some((img) => img.status === "queued" || img.status === "generating")) {
        void store.refreshImages();
      }
    }, 3000);
    // The server commits transient groups on its own timer; poll while any
    // draft exists so a server-side auto-commit lands without a manual refresh.
    this.draftTimer = setInterval(() => {
      if (document.hidden || !store.activeChatId) return;
      if (store.generation.streaming) return;
      if (Object.values(store.partyJobs).some((job) => job.state !== "done")) return;
      if (!Object.values(store.drafts).some((draft) => draft.total > 0)) return;
      void (async () => {
        const before = Object.keys(store.drafts).length;
        await store.refreshDrafts();
        if (Object.keys(store.drafts).length < before) await store.refreshTurns();
      })();
    }, 5000);
  }

  disconnectedCallback(): void {
    this.removeEventListener("open-history-browser", this.openHistoryBrowser);
    this.removeEventListener("open-history-search", this.openHistorySearch);
    this.removeEventListener("open-debug-window", this.openDebugWindow);
    this.removeEventListener("open-lorebook-window", this.openLorebookWindow);
    this.removeEventListener("open-chat-settings-window", this.openChatSettingsWindow);
    this.removeEventListener("open-ui-kit", this.openUiKitWindow);
    window.removeEventListener("chronicles:connection-needed", this.onConnectionNeeded);
    this.detachFault?.();
    this.detachFault = undefined;
    this.detachCommands?.();
    this.detachCommands = undefined;
    document.removeEventListener("keydown", this.onShortcut);
    this.detachChanges?.();
    this.detachChanges = undefined;
    this.unsubscribe?.();
    this.unsubscribeStore?.();
    this.unsubscribeQueue?.();
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("popstate", this.onPopState);
    window.removeEventListener("online", this.onOnline);
    window.removeEventListener("offline", this.onOffline);
    window.removeEventListener("auth-expired", this.onAuthExpired);
    window.removeEventListener("auth-step-up", this.onAuthStepUp);
    window.removeEventListener("pagehide", this.onChildWindowHide);
    this.health.dispose();
    if (this.imageTimer) clearInterval(this.imageTimer);
    this.imageTimer = undefined;
    if (this.draftTimer) clearInterval(this.draftTimer);
    this.draftTimer = undefined;
    this.compressor.dispose();
    super.disconnectedCallback();
  }

  private onOnline = (): void => {
    store.setNetworkOnline(true);
    this.health.checkNow();
  };

  private onOffline = (): void => {
    store.setNetworkOnline(false);
  };

  private onPopState = (): void => {
    void this.applyRoute();
  };

  /** Master-window handler for the shared menu/shortcut command surface. */
  private handleAppCommand = (command: MenuCommand): boolean => {
    if (this.windowKind !== null || !this._authReady || !this._authStatus?.authenticated) {
      return false;
    }
    switch (command.type) {
      case "open-library":
        this._overlay = { kind: "library", library: command.library };
        return true;
      case "open-settings":
        this.openSettings(
          new CustomEvent("open-settings", { detail: { tab: command.tab } }),
        );
        return true;
      case "open-users":
        this.openUsers();
        return true;
      case "open-chat-settings":
        this.openChatSettings();
        return true;
      case "open-chat-lorebook":
        this.openChatLorebook(
          new CustomEvent("open-chat-lorebook", { detail: { global: command.global } }),
        );
        return true;
      case "open-context":
        this.openContext();
        return true;
      case "open-search":
        this.openHistorySearch();
        return true;
      case "open-debug":
        this.openDebugWindow(
          new CustomEvent("open-debug-window", {
            detail: command.tab ? { tab: command.tab } : undefined,
          }),
        );
        return true;
      case "close-chat":
        void this.closeChat();
        return true;
      case "toggle-party-panel":
        this.togglePartyPanel();
        return true;
      case "toggle-activity-panel":
        this.toggleActivityPanel();
        return true;
      case "toggle-compressor":
        this.toggleCompressor();
        return true;
      case "compressor-rate":
        this.onCompressorRate(new CustomEvent("compressor-rate", { detail: command.rate }));
        return true;
      default: {
        const exhaustive: never = command;
        void exhaustive;
        return false;
      }
    }
  };

  private onShortcut = (event: KeyboardEvent): void => {
    if (this.windowKind !== null || !this._authReady || !this._authStatus?.authenticated) {
      return;
    }
    const shortcut = matchShortcut(event, store.activeChatId !== null);
    if (!shortcut) return;
    event.preventDefault();
    event.stopPropagation();
    runCommand(shortcut.command);
  };

  private async initAuth(): Promise<void> {
    await this.gate.init();
    void this.maybeShowStarterPicker();
  }

  private onAuthExpired = (): void => {
    void (async () => {
      await this.gate.refresh();
      this._overlay = null;
      this.requestUpdate();
    })();
  };

  private onAuthStepUp = (): void => {
    void this.gate.refresh();
  };

  private onStepUp = async (): Promise<void> => {
    const password = await promptSecret(
      "Verify your password",
      `A device, browser, or network change was detected (${this._authStatus?.risk}). Write actions stay paused until you verify.`,
      "password",
    );
    if (!password) return;
    try {
      await auth.stepUp(password);
      await this.gate.refresh();
      toast("session verified", "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  private onLogin = (e: CustomEvent<{ username: string; password: string }>): void => {
    void this.gate.login(e.detail.username, e.detail.password);
  };

  private onSetup = (e: CustomEvent<{
    username: string;
    password: string;
    mode: "single" | "multi";
  }>): void => {
    void this.gate.setup(e.detail.username, e.detail.password, e.detail.mode);
  };

  private onAcceptInvite = (e: CustomEvent<{ password: string }>): void => {
    void this.gate.acceptInvite(e.detail.password);
  };

  private logout = async (): Promise<void> => {
    await this.gate.logout();
    this._overlay = null;
    store.clearChat();
    this.renderedChatId = null;
    this.requestUpdate();
  };

  /** Loads the chat the URL asks for, or returns to the landing page. */
  private async applyRoute(): Promise<void> {
    this.route = parseRoute();
    this.windowKind = this.route.windowKind;
    if (this.route.chatId !== null) {
      if (this.route.chatId !== store.activeChatId) {
        await this.navigator.open(this.route.chatId, false);
      }
    } else if (this.windowKind === null) {
      // Landing page: never auto-resume the remembered chat.
      if (store.activeChatId !== null) {
        store.clearChat();
        this.renderedChatId = null;
      }
    } else if (this.windowKind === "debug" || this.windowKind === "global-lorebook") {
      // These windows are useful without a chat; do not auto-resume one.
    } else {
      await this.navigator.bootstrap();
    }
    this.renderedChatId = store.activeChatId;
    void this.openActivityWhenNoConnections();
    void this.maybeShowStarterPicker();
    this.requestUpdate();
  }

  /** Opens the first-load starter picker when the profile has not imported. */
  private async maybeShowStarterPicker(): Promise<void> {
    if (
      this.windowKind !== null ||
      this._defaultsPicker !== null ||
      !this._authReady ||
      !this._authStatus?.authenticated
    ) {
      return;
    }
    try {
      const profile = await api.user.get();
      const config = (profile.config ?? {}) as Record<string, unknown>;
      if (config["defaults_imported"] !== true) this._defaultsPicker = "starter";
      this.requestUpdate();
    } catch {
      // A transient profile read failure must not block the app.
    }
  }

  private openDefaultsPicker = (): void => {
    this._defaultsPicker = "reload";
    this.requestUpdate();
  };

  private closeDefaultsPicker = (): void => {
    this._defaultsPicker = null;
    this.requestUpdate();
  };

  private onDefaultsImported = (): void => {
    this._defaultsPicker = null;
    this.requestUpdate();
  };

  private onVisibility = (): void => {
    if (document.hidden) {
      // Never hold the leader lock in a throttled background tab.
      this.compressor.pause();
      return;
    }
    this.compressor.sync();
    if (
      !store.generation.streaming &&
      !Object.values(store.partyJobs).some((job) => job.state !== "done") &&
      Object.values(store.drafts).some((draft) => draft.total > 0)
    ) {
      void (async () => {
        const before = Object.keys(store.drafts).length;
        await store.refreshDrafts();
        if (Object.keys(store.drafts).length < before) await store.refreshTurns();
      })();
    }
  };

  private toggleCompressor = (): void => {
    void this.compressor.toggle();
  };

  private onCompressorRate = (e: CustomEvent<number>): void => {
    void this.compressor.setRate(e.detail);
  };

  private togglePartyPanel = (): void => {
    this._partyOpen = !this._partyOpen;
    // Only one drawer fits a narrow pane; opening one closes the other.
    if (this._partyOpen && isNarrowLayout()) this._activityOpen = false;
  };

  private toggleActivityPanel = (): void => {
    this._activityOpen = !this._activityOpen;
    if (this._activityOpen && isNarrowLayout()) this._partyOpen = false;
  };

  /** Drawer scrim / close button: both rails are closed together. */
  private closeRails = (): void => {
    this._partyOpen = false;
    this._activityOpen = false;
  };

  /** Opens the activity rail when no chat connection exists at all. */
  private async openActivityWhenNoConnections(): Promise<void> {
    if (!store.activeChatId || this.windowKind !== null) return;
    try {
      if (!(await hasConnectionsFor("chat"))) this._activityOpen = true;
    } catch {
      // keep the current state on a transient failure
    }
  }

  private openPartyWindow = (): void => {
    this._partyBeforeWindow = this._partyOpen;
    this._partyOpen = false;
    openWindowFor("party-manager", store.activeChatId);
  };

  private openMediaWindow = (): void => {
    this._mediaRailBeforeWindow = this._mediaRailCollapsed;
    this._mediaRailCollapsed = true;
    openWindowFor("media-rail", store.activeChatId);
  };

  private openActivityWindow = (): void => {
    openWindowFor("activity", store.activeChatId);
  };

  private onChildWindowHide = (): void => {
    if (this.windowKind === "party-manager") {
      sync.post({ type: "PARTY_WINDOW_CLOSED", chatId: store.activeChatId ?? undefined });
    }
    if (this.windowKind === "media-rail") {
      sync.post({ type: "MEDIA_WINDOW_CLOSED", chatId: store.activeChatId ?? undefined });
    }
  };

  private openSettings = (event?: Event): void => {
    const detail = (event as CustomEvent<{ tab?: string }> | undefined)?.detail;
    this._overlay = { kind: "settings", tab: settingsTab(detail?.tab) };
  };

  private openUsers = (): void => {
    if (!auth.isAdmin) return;
    this._overlay = { kind: "users" };
  };

  private closeOverlay = (): void => {
    this._overlay = null;
  };

  private closeChatOverlays(): void {
    if (
      this._overlay?.kind === "chat-settings" ||
      this._overlay?.kind === "chat-lorebook" ||
      this._overlay?.kind === "history"
    ) {
      this._overlay = null;
    }
  }

  /** Closes the settings surface: overlay in the master, window in a child. */
  private closeSettings = (): void => {
    if (this.windowKind !== null) {
      window.close();
      return;
    }
    this.closeOverlay();
  };

  private openChatSettings = (event?: Event): void => {
    if (store.activeChatId === null) return;
    const detail = (event as CustomEvent<{ tab?: string }> | undefined)?.detail;
    this._overlay = { kind: "chat-settings", tab: chatSettingsTab(detail?.tab) };
  };

  /** Opens the "you need a connection" guide for one blocked action. */
  private showConnectionGuide(need: ConnectionNeed, reason: "missing" | "unselected"): void {
    this._overlay = { kind: "connection-guide", need, reason };
  }

  private openConnectionGuide = (event: Event): void => {
    const detail = (event as CustomEvent<{ need?: ConnectionNeed; reason?: "missing" | "unselected" }>).detail;
    const choice = connectionGuideChoice(detail?.need, detail?.reason);
    this.showConnectionGuide(choice.need, choice.reason);
  };

  // Server-originated not_configured failures (party turns, regex image
  // streamed reply) reach the shell through this window event.
  private onConnectionNeeded = (event: Event): void => {
    this.openConnectionGuide(event);
  };

  private openChatLorebook = (event?: Event): void => {
    const detail = (event as CustomEvent<{ global?: boolean }> | undefined)?.detail;
    this._overlay = { kind: "chat-lorebook", global: !!detail?.global };
  };

  private openContext = (): void => {
    if (store.activeChatId === null) return;
    this._overlay = { kind: "context" };
  };

  private openChatState = (): void => {
    if (store.activeChatId === null) return;
    this._overlay = { kind: "chat-state" };
  };

  private openChatStateWindow = (): void => {
    this._overlay = null;
    openWindowFor("chat-state", store.activeChatId);
  };

  private openContextWindow = (): void => {
    this._overlay = null;
    openWindowFor("context", store.activeChatId);
  };

  private openHistoryWindow = (): void => {
    openWindowFor("chat-history", store.activeChatId);
  };

  private openChatSettingsWindow = (event: Event): void => {
    const tab = (event as CustomEvent<{ tab?: string }>).detail?.tab ?? "";
    this._overlay = null;
    openWindowFor("chat-settings", store.activeChatId, tab || null);
  };

  private openDebugWindow = (event?: Event): void => {
    const detail = (event as CustomEvent<{ tab?: string }> | undefined)?.detail;
    this._overlay = null;
    openWindowFor("debug", store.activeChatId, debugLinkTab(detail?.tab));
  };

  private openLorebookWindow = (event: Event): void => {
    const global = !!(event as CustomEvent<{ global?: boolean }>).detail?.global;
    this._overlay = null;
    const target = lorebookWindow(global, store.activeChatId);
    openWindowFor(target.kind, target.chatId);
  };

  private openUiKitWindow = (): void => {
    this._overlay = null;
    openWindowFor("ui-kit");
  };

  private openHistoryBrowser = (): void => {
    if (store.activeChatId === null) return;
    this._overlay = { kind: "history" };
  };

  private openHistorySearch = (event?: Event): void => {
    const detail = (event as CustomEvent<{ scope?: "chat" | "profile" }> | undefined)?.detail;
    const scope = detail?.scope ?? (store.activeChatId !== null ? "chat" : "profile");
    this._overlay = { kind: "history", search: true, scope };
  };

  private onSearchJump = async (event: CustomEvent<{ chatId?: number; turnId?: number }>): Promise<void> => {
    this._overlay = null;
    const chatId = Number(event.detail?.chatId ?? 0);
    const turnId = Number(event.detail?.turnId ?? 0);
    if (!chatId || !turnId) return;
    if (store.activeChatId !== chatId) {
      await this.navigator.open(chatId, true);
      if (store.activeChatId !== chatId) return;
    }
    this._overlay = { kind: "history", focus: turnId };
  };

  private onJumpToTurn = async (event: CustomEvent<{ id: number }>): Promise<void> => {
    this.closeOverlay();
    if (store.activeChatId === null || !event.detail?.id) return;
    await store.focusTurn(event.detail.id);
  };

  private onOpenLibrary = (e: CustomEvent<string>): void => {
    this._overlay = { kind: "library", library: e.detail as LibraryKind };
  };

  private onCompressorConfig = (e: CustomEvent<CompressorConfig>): void => {
    void this.compressor.apply(e.detail);
  };

  private onSend(e: CustomEvent<string>): void {
    void this.handleSend(e.detail);
  }

  private generateParty = (e: CustomEvent<{ member?: number }>): void => {
    void this.runtime.startParty(e.detail?.member ?? 0);
  };

  private async handleSend(raw: string): Promise<void> {
    const chatId = store.activeChatId;
    const text = resolveQuickReply(raw);
    if (!chatId || !text.trim()) return;
    const search = parseSearchCommand(text);
    if (search) {
      const workspace = this.renderRoot.querySelector("chat-workspace") as
        | (HTMLElement & { showSearch?: (query?: string) => void })
        | null;
      workspace?.showSearch?.(search.query);
      return;
    }
    const wantsImage = text.trim().startsWith("/image");
    const info = store.chatInfo;
    if (wantsImage) {
      if (!info?.image || (info.image.image_connection ?? 0) < 1) {
        store.restorePrompt(raw);
        this.showConnectionGuide("image", (await hasConnectionsFor("image")) ? "unselected" : "missing");
        return;
      }
    } else if (info && !info.connection_id) {
      store.restorePrompt(raw);
      this.showConnectionGuide("chat", (await hasConnectionsFor("chat")) ? "unselected" : "missing");
      return;
    }
    if (wantsImage || !debugConfig().showPayloadBeforeSend) {
      try {
        await this.runtime.submit(text);
      } catch (err) {
        if (err instanceof ApiError && err.code === "not_configured") {
          const need: ConnectionNeed = wantsImage ? "image" : "chat";
          this.showConnectionGuide(need, (await hasConnectionsFor(need)) ? "unselected" : "missing");
          if (!wantsImage) store.restorePrompt(raw);
          return;
        }
        toast(errorMessage(err), "error");
      }
      return;
    }
    try {
      const payload = await api.chats.previewPayload(chatId, text);
      this._overlay = { kind: "preview", payload, text, sending: false };
    } catch (err) {
      toast(errorMessage(err), "error");
      store.restorePrompt(raw);
    }
  }

  private confirmPreview = (): void => {
    const overlay = this._overlay;
    if (overlay?.kind !== "preview") return;
    this._overlay = { ...overlay, sending: true };
    this.runtime.enqueue(overlay.text);
    this._overlay = null;
  };

  private cancelPreview = (): void => {
    const overlay = this._overlay;
    if (overlay?.kind === "preview" && overlay.text) store.restorePrompt(overlay.text);
    this._overlay = null;
  };

  private onSelectChat = (e: CustomEvent<number>): void => {
    void this.navigator.open(e.detail, true);
  };

  private closeChat = async (): Promise<void> => {
    const chatId = store.activeChatId;
    if (!chatId) return;
    if (this.runtime.isBusy()) {
      void infoDialog(
        "Generation in progress",
        "Wait for the current generation to finish before closing the chat.",
      );
      return;
    }
    try {
      await commitIfDirty(chatId);
    } catch {
      // Closing is still allowed; the server autosave timer is the fallback.
    }
    try {
      await api.chats.close(chatId);
    } catch {
      // Closing the local view must not depend on the stale-mark round trip.
    }
    store.clearChat();
    localStorage.removeItem("chronicles.lastChat");
    this.renderedChatId = null;
    if (this.windowKind === null) history.pushState({}, "", routeForLanding());
    this.requestUpdate();
  };

  private onChatDeleted = (e: CustomEvent<number>): void => {
    if (store.activeChatId !== e.detail) return;
    store.clearChat();
    localStorage.removeItem("chronicles.lastChat");
    this.renderedChatId = null;
    if (this.windowKind === null) history.replaceState({}, "", routeForLanding());
    this.requestUpdate();
  };

  private computeChatLabel(): string {
    return chatLabel(store.chatInfo, store.activeChatId);
  }

  private renderSingle(kind: WindowKind) {
    return renderShellWindow(kind, this.route, {
      close: this.closeSettings,
      compressorConfig: this.onCompressorConfig,
      logout: this.logout,
      defaultsPicker: this.openDefaultsPicker,
    });
  }

  private renderFault() {
    const fault = this._fault;
    if (!fault) return null;
    return html`
      <div class="fault" role="alert">
        <strong>Something failed in this view</strong>
        <span class="msg" title=${fault.stack || fault.message}>${fault.message}</span>
        <span class="src">${fault.source}</span>
        <span class="spacer"></span>
        <button type="button" @click=${this.openFaultTerminal}>terminal</button>
        <button type="button" @click=${() => (this._fault = null)}>dismiss</button>
      </div>
    `;
  }

  private openFaultTerminal = (): void => {
    openWindowFor("debug", store.activeChatId, "terminal");
  };

  render() {
    return html`${this.renderFault()}${this.renderContent()}${this.renderDefaultsPicker()}`;
  }

  private renderDefaultsPicker() {
    if (!this._defaultsPicker) return null;
    // The first-load prompt belongs to the master window; an explicit reload
    // may run from a popped-out Settings window.
    if (this._defaultsPicker === "starter" && this.windowKind !== null) return null;
    return html`
      <defaults-picker
        .open=${true}
        .mode=${this._defaultsPicker}
        @close=${this.closeDefaultsPicker}
        @defaults-imported=${this.onDefaultsImported}
      ></defaults-picker>
    `;
  }

  private renderStepUp() {
    const risk = this._authStatus?.risk;
    if (!risk) return null;
    return html`
      <div class="step-up-banner" role="status">
        <span class="msg">Session risk: ${risk}. Write actions are paused.</span>
        <span class="spacer"></span>
        <button type="button" @click=${this.onStepUp}>Verify password</button>
      </div>
    `;
  }

  private renderContent() {
    if (!this._authReady || !this._authStatus?.authenticated) {
      return html`
        <login-screen
          .setup=${this._authStatus?.setup_required ?? false}
          .busy=${this._authBusy}
          .error=${this._authError}
          .invite=${this._inviteInfo}
          .inviteError=${this._inviteError}
          @login=${this.onLogin}
          @setup=${this.onSetup}
          @accept-invite=${this.onAcceptInvite}
        ></login-screen>
        <toast-host></toast-host>
      `;
    }
    if (this.windowKind) {
      return html`${this.renderStepUp()}${this.renderSingle(this.windowKind)}<toast-host></toast-host>
        ${this._overlay
          ? html`<app-overlays
              .overlay=${this._overlay}
              @close-overlay=${this.closeOverlay}
              @open-chat-state-window=${this.openChatStateWindow}
              @compressor-config=${this.onCompressorConfig}
              @confirm-preview=${this.confirmPreview}
              @cancel-preview=${this.cancelPreview}
              @jump-to-turn=${this.onJumpToTurn}
              @search-jump=${this.onSearchJump}
              @logout=${this.logout}
              @open-defaults-picker=${this.openDefaultsPicker}
            ></app-overlays>`
          : null}`;
    }
    const active = store.activeChatId !== null;
    return html`
      <header
        @select-chat=${this.onSelectChat}
        @toggle-compressor=${this.toggleCompressor}
        @compressor-rate=${this.onCompressorRate}
        @toggle-party-panel=${this.togglePartyPanel}
        @toggle-activity-panel=${this.toggleActivityPanel}
        @open-party-window=${this.openPartyWindow}
        @chat-deleted=${this.onChatDeleted}
        @open-settings=${this.openSettings}
        @open-users=${this.openUsers}
        @open-library=${this.onOpenLibrary}
        @open-chat-settings=${this.openChatSettings}
        @open-chat-lorebook=${this.openChatLorebook}
        @open-connection-guide=${this.openConnectionGuide}
        @open-context=${this.openContext}
        @close-chat=${this.closeChat}
        @compressor-config=${this.onCompressorConfig}
        @logout=${this.logout}
      >
        ${active
          ? html`<chat-menu></chat-menu>
              <span class="spacer"></span>
              <button
                class="danger close-chat"
                title="Close this chat and return to the landing page"
                @click=${this.closeChat}
              >Close chat</button>
              ${this._chatLabel
                ? html`<span class="chat-label" title=${this._chatLabel}>${this._chatLabel}</span>`
                : null}`
          : html`<landing-menu></landing-menu>`}
      </header>
      ${this.renderStepUp()}
      ${active
        ? html`<chat-workspace
            .partyOpen=${this._partyOpen}
            .activityOpen=${this._activityOpen}
            .mediaCollapsed=${this._mediaRailCollapsed}
            @select-chat=${this.onSelectChat}
            @send-prompt=${this.onSend}
            @open-party-window=${this.openPartyWindow}
            @open-chat-settings=${this.openChatSettings}
            @open-chat-lorebook=${this.openChatLorebook}
            @open-history-window=${this.openHistoryWindow}
            @open-history-browser=${this.openHistoryBrowser}
            @open-media-window=${this.openMediaWindow}
            @open-activity-window=${this.openActivityWindow}
            @toggle-media-rail=${() => (this._mediaRailCollapsed = !this._mediaRailCollapsed)}
            @open-connection-guide=${this.openConnectionGuide}
            @generate-party=${this.generateParty}
            @open-context=${this.openContext}
            @open-chat-state=${this.openChatState}
            @close-rails=${this.closeRails}
            @jump-to-turn=${this.onJumpToTurn}
          ></chat-workspace>`
        : html`<chat-explorer
            @select-chat=${this.onSelectChat}
            @chat-deleted=${this.onChatDeleted}
            @open-connection-guide=${this.openConnectionGuide}
          ></chat-explorer>`}
      <app-overlays
        .overlay=${this._overlay}
        @close-overlay=${this.closeOverlay}
              @open-chat-state-window=${this.openChatStateWindow}
        @open-settings=${this.openSettings}
        @open-chat-settings=${this.openChatSettings}
        @open-context-window=${this.openContextWindow}
        @compressor-config=${this.onCompressorConfig}
        @confirm-preview=${this.confirmPreview}
        @cancel-preview=${this.cancelPreview}
        @jump-to-turn=${this.onJumpToTurn}
        @search-jump=${this.onSearchJump}
        @logout=${this.logout}
        @open-defaults-picker=${this.openDefaultsPicker}
      ></app-overlays>
      <toast-host></toast-host>
    `;
  }
}

customElements.define("app-shell", AppShell);

