import { LitElement, html, css } from "lit";
import { sharedStyles } from "./ui/styles";
import { store } from "../state/store";
import { chatSyncClient } from "../state/chat-sync";
import { api } from "../api/client";
import { sync } from "../state/sync";
import { subscribeChange, publishChange } from "../state/changes";
import {
  openWindowFor,
  parseRoute,
  routeForLanding,
  type LibraryKind,
  type Route,
  type WindowKind,
} from "../router";
import type { CompressorConfig } from "../state/compressor";
import { sendPrompt } from "../state/send-flow";
import { auth } from "../state/auth";
import { ReplyRuntime } from "../state/reply-runtime";
import { HealthMonitor } from "../state/health-monitor";
import { ChatNavigator } from "../state/navigation";
import { CompressorRuntime } from "../state/compressor-runtime";
import { toast } from "../state/toast";
import { infoDialog, promptSecret } from "./overlays/prompt-dialog";
import { hasConnectionsFor, type ConnectionNeed } from "../state/connections";
import { loadQuickReplies } from "../state/quick-replies";
import { loadUi, reloadUi } from "../state/ui";
import { rails, type RailsSnapshot } from "../state/rails";
import type { Overlay } from "../state/windowing";
import type { AuthStatus, InviteInfo, SeedStatus, SeedUpdate } from "../api/types";
import { loadSeedUpdate, reimportSeeds, skipSeedUpdate } from "../state/seeds";
import { invalidateEffectiveConfig } from "../state/effective";
import { loadProfile } from "../state/profile";
import { AuthGate } from "../state/auth-gate";
import { installErrorBoundary } from "../state/error-boundary";
import type { ShellFault } from "../state/error-boundary";
import { renderShellWindow } from "./app-shell-windows";
import {
  renderChildOverlays,
  renderDefaultsPicker,
  renderFaultBanner,
  renderLoginGate,
  renderMasterShell,
  renderStepUpBanner,
} from "./shell-views";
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
import "./chat/chat-starred-window";
import "./debug/debug-screen";
import "./chat/context-inspector";
import "./overlays/toast-host";
import "./chat/turn-detail";
import "./ui/ui-kit";
import "./overlays/app-overlays";
import "./overlays/defaults-picker";
import "./overlays/seed-update";
import "./overlays/login-screen";
import { errorMessage } from "../api/errors";

// Master entry: route/window lifecycle, child-window dispatch, and the
// compressor that serializes background work for this window.
export class AppShell extends LitElement {
  static properties = {
    _rails: { state: true },
    _overlay: { state: true },
    _chatLabel: { state: true },
    _fault: { state: true },
    _defaultsPicker: { state: true },
    _seedUpdate: { state: true },
    _seedSeeds: { state: true },
    _seedReviewOpen: { state: true },
    _seedBusy: { state: true },
    _seedError: { state: true },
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
      .seed-banner {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        flex-wrap: wrap;
        padding: 4px 8px;
        border-bottom: 1px solid color-mix(in srgb, var(--accent) 55%, var(--border));
        background: color-mix(in srgb, var(--accent) 10%, var(--panel));
        color: var(--text);
        font-size: var(--font-label);
        flex: 0 0 auto;
      }
      .seed-banner .msg {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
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
      this.startChatSync(id);
      this.requestUpdate();
    },
    onCleared: () => {
      this.renderedChatId = null;
      this.stopChatSync();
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
  _rails: RailsSnapshot = rails.snapshot;
  private detachRails?: () => void;
  _overlay: Overlay | null = null;
  _chatLabel = "";
  private _fault: ShellFault | null = null;
  private _defaultsPicker: "starter" | "reload" | null = null;
  private _seedUpdate: SeedUpdate | null = null;
  private _seedSeeds: SeedStatus[] = [];
  private _seedReviewOpen = false;
  private _seedBusy = false;
  private _seedError = "";

  // Login/setup/invite gate. Routing is the shell's job, so the gate calls
  // back into it once a session exists.
  private gate = new AuthGate(
    () => this.requestUpdate(),
    () => this.applyRoute(),
    new URLSearchParams(location.search).get("invite"),
  );

  get _authStatus(): AuthStatus | null {
    return this.gate.status;
  }

  get _authReady(): boolean {
    return this.gate.ready;
  }

  get _authBusy(): boolean {
    return this.gate.busy;
  }

  get _authError(): string {
    return this.gate.error;
  }

  get _inviteInfo(): InviteInfo | null {
    return this.gate.invite;
  }

  get _inviteError(): string {
    return this.gate.inviteError;
  }

  get _partyOpen(): boolean {
    return this._rails.partyOpen;
  }

  get _activityOpen(): boolean {
    return this._rails.activityOpen;
  }

  get _mediaRailCollapsed(): boolean {
    return this._rails.mediaCollapsed;
  }

  private imageTimer?: ReturnType<typeof setInterval>;
  private syncedChatId: number | null = null;

  /** Starts one sync stream per open chat (every window owns its own view). */
  private startChatSync(chatId: number): void {
    if (this.syncedChatId === chatId) return;
    this.syncedChatId = chatId;
    chatSyncClient.start(chatId, {
      // A jump-to-turn owns a focused REST window; do not replace it.
      onHistory: (turns) => {
        if (store.focusedTurnId === null) store.applySyncHistory(turns);
      },
    });
  }

  private stopChatSync(): void {
    if (this.syncedChatId === null) return;
    this.syncedChatId = null;
    chatSyncClient.stop();
  }

  // Clientside compression (spec §4A): leader-elected background worker.
  private compressor = new CompressorRuntime();

  connectedCallback(): void {
    super.connectedCallback();
    this.detachFault = installErrorBoundary((fault) => {
      this._fault = fault;
    });
    this.detachRails = rails.subscribe((snapshot) => {
      this._rails = snapshot;
    });
    rails.closeNarrow();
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
      ["connections", "characters", "chat-settings", "lorebook"],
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
        if (change.domain === "lorebook") {
          // Edited lore text changes the prompt; refresh the budget meter.
          store.scheduleContextRefresh(100);
          return;
        }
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
        rails.afterPartyWindow();
        return;
      }
      if (msg.type === "MEDIA_WINDOW_CLOSED" && this.windowKind === null) {
        rails.afterMediaWindow();
        return;
      }
      if (msg.type === "UI_CHANGED") {
        void reloadUi();
        return;
      }
      if (!store.activeChatId || msg.chatId !== store.activeChatId) return;
      if (msg.type === "TURN_UPDATE") {
        void (async () => {
          await store.refreshTurns();
          await store.refreshImages();
        })();
        this.compressor.poke();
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
    // Only the master window polls; child windows receive the broadcasts and
    // refresh when they open or their chat changes.
    if (this.windowKind === null) {
      this.imageTimer = setInterval(() => {
        if (document.hidden || !store.activeChatId) return;
        if (store.images.some((img) => img.status === "queued" || img.status === "generating")) {
          void store.refreshImages();
        }
      }, 3000);
    }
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
    this.detachRails?.();
    this.detachRails = undefined;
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
    this.stopChatSync();
    if (this.imageTimer) clearInterval(this.imageTimer);
    this.imageTimer = undefined;
    this.compressor.dispose();
    super.disconnectedCallback();
  }

  private onOnline = (): void => {
    store.setNetworkOnline(true);
    this.health.checkNow();
    void chatSyncClient.check();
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

  onLogin = (e: CustomEvent<{ username: string; password: string }>): void => {
    void this.gate.login(e.detail.username, e.detail.password);
  };

  onSetup = (e: CustomEvent<{
    username: string;
    password: string;
    mode: "single" | "multi";
  }>): void => {
    void this.gate.setup(e.detail.username, e.detail.password, e.detail.mode);
  };

  onAcceptInvite = (e: CustomEvent<{ password: string }>): void => {
    void this.gate.acceptInvite(e.detail.password);
  };

  logout = async (): Promise<void> => {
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
    if (store.activeChatId !== null) this.startChatSync(store.activeChatId);
    else this.stopChatSync();
    void this.openActivityWhenNoConnections();
    void this.maybeShowStarterPicker();
    void this.maybeShowSeedUpdate();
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

  openDefaultsPicker = (): void => {
    this._defaultsPicker = "reload";
    this.requestUpdate();
  };

  /** Loads the proactive seed-update prompt once per shipped version. */
  private async maybeShowSeedUpdate(): Promise<void> {
    if (
      this.windowKind !== null ||
      !this._authReady ||
      !this._authStatus?.authenticated
    ) {
      return;
    }
    try {
      const { seeds, update } = await loadSeedUpdate();
      this._seedUpdate = update.prompt ? update : null;
      this._seedSeeds = seeds.filter((seed) => seed.outdated);
    } catch {
      // A transient read failure must not block the app.
    }
    this.requestUpdate();
  }

  private openSeedReview = (): void => {
    this._seedError = "";
    this._seedReviewOpen = true;
    this.requestUpdate();
  };

  private closeSeedReview = (): void => {
    if (this._seedBusy) return;
    this._seedReviewOpen = false;
    this.requestUpdate();
  };

  /** Applies every outdated unit, then clears the prompt from server state. */
  private onSeedAccept = async (): Promise<void> => {
    const update = this._seedUpdate;
    if (!update || this._seedBusy) return;
    this._seedBusy = true;
    this._seedError = "";
    try {
      const { report, seeds, update: next } = await reimportSeeds(update.outdated);
      this._seedUpdate = next.prompt ? next : null;
      this._seedSeeds = seeds.filter((seed) => seed.outdated);
      await loadProfile(true);
      invalidateEffectiveConfig();
      publishChange("profile", { reason: "seed-reimport" });
      this._seedReviewOpen = false;
      const count = report.updated.length;
      toast(
        count > 0
          ? `Applied ${count} shipped update${count === 1 ? "" : "s"}.`
          : "Shipped defaults already match.",
        "success",
      );
    } catch (err) {
      this._seedError = errorMessage(err);
    } finally {
      this._seedBusy = false;
      this.requestUpdate();
    }
  };

  /** Records the skip decision for this shipped version; writes no value. */
  private onSeedSkip = async (): Promise<void> => {
    if (!this._seedUpdate || this._seedBusy) return;
    this._seedBusy = true;
    this._seedError = "";
    try {
      const { update } = await skipSeedUpdate();
      this._seedUpdate = update.prompt ? update : null;
      await loadProfile(true);
      this._seedReviewOpen = false;
      toast("Kept your values for this shipped version.", "success");
    } catch (err) {
      this._seedError = errorMessage(err);
    } finally {
      this._seedBusy = false;
      this.requestUpdate();
    }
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
    void chatSyncClient.check();
  };

  toggleCompressor = (): void => {
    void this.compressor.toggle();
  };

  onCompressorRate = (e: CustomEvent<number>): void => {
    void this.compressor.setRate(e.detail);
  };

  togglePartyPanel = (): void => rails.toggleParty();

  toggleActivityPanel = (): void => rails.toggleActivity();

  toggleMediaRail = (): void => rails.toggleMedia();

  /** Drawer scrim / close button: both rails are closed together. */
  closeRails = (): void => rails.close();

  /** Opens the activity rail when no chat connection exists at all. */
  private async openActivityWhenNoConnections(): Promise<void> {
    if (!store.activeChatId || this.windowKind !== null) return;
    try {
      if (!(await hasConnectionsFor("chat"))) rails.openActivity();
    } catch {
      // keep the current state on a transient failure
    }
  }

  openPartyWindow = (): void => {
    rails.beforePartyWindow();
    openWindowFor("party-manager", store.activeChatId);
  };

  openMediaWindow = (): void => {
    rails.beforeMediaWindow();
    openWindowFor("media-rail", store.activeChatId);
  };

  openActivityWindow = (): void => {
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

  openSettings = (event?: Event): void => {
    const detail = (event as CustomEvent<{ tab?: string }> | undefined)?.detail;
    this._overlay = { kind: "settings", tab: settingsTab(detail?.tab) };
  };

  openUsers = (): void => {
    if (!auth.isAdmin) return;
    this._overlay = { kind: "users" };
  };

  closeOverlay = (): void => {
    this._overlay = null;
  };

  private closeChatOverlays(): void {
    if (
      this._overlay?.kind === "chat-settings" ||
      this._overlay?.kind === "chat-lorebook" ||
      this._overlay?.kind === "chat-starred" ||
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

  openChatSettings = (event?: Event): void => {
    if (store.activeChatId === null) return;
    const detail = (event as CustomEvent<{ tab?: string }> | undefined)?.detail;
    this._overlay = { kind: "chat-settings", tab: chatSettingsTab(detail?.tab) };
  };

  /** Opens the "you need a connection" guide for one blocked action. */
  private showConnectionGuide(need: ConnectionNeed, reason: "missing" | "unselected"): void {
    this._overlay = { kind: "connection-guide", need, reason };
  }

  openConnectionGuide = (event: Event): void => {
    const detail = (event as CustomEvent<{ need?: ConnectionNeed; reason?: "missing" | "unselected" }>).detail;
    const choice = connectionGuideChoice(detail?.need, detail?.reason);
    this.showConnectionGuide(choice.need, choice.reason);
  };

  // Server-originated not_configured failures (party turns, regex image
  // streamed reply) reach the shell through this window event.
  private onConnectionNeeded = (event: Event): void => {
    this.openConnectionGuide(event);
  };

  openChatLorebook = (event?: Event): void => {
    const detail = (event as CustomEvent<{ global?: boolean }> | undefined)?.detail;
    this._overlay = { kind: "chat-lorebook", global: !!detail?.global };
  };

  openContext = (): void => {
    if (store.activeChatId === null) return;
    this._overlay = { kind: "context" };
  };

  openStarred = (): void => {
    if (store.activeChatId === null) return;
    this._overlay = { kind: "chat-starred" };
  };

  openStarredWindow = (): void => {
    this._overlay = null;
    openWindowFor("chat-starred", store.activeChatId);
  };

  openContextWindow = (): void => {
    this._overlay = null;
    openWindowFor("context", store.activeChatId);
  };

  openHistoryWindow = (): void => {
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

  openHistoryBrowser = (): void => {
    if (store.activeChatId === null) return;
    this._overlay = { kind: "history" };
  };

  private openHistorySearch = (event?: Event): void => {
    const detail = (event as CustomEvent<{ scope?: "chat" | "profile" }> | undefined)?.detail;
    const scope = detail?.scope ?? (store.activeChatId !== null ? "chat" : "profile");
    this._overlay = { kind: "history", search: true, scope };
  };

  onSearchJump = async (event: CustomEvent<{ chatId?: number; turnId?: number }>): Promise<void> => {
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

  onJumpToTurn = async (event: CustomEvent<{ id: number }>): Promise<void> => {
    this.closeOverlay();
    if (store.activeChatId === null || !event.detail?.id) return;
    await store.focusTurn(event.detail.id);
  };

  onOpenLibrary = (e: CustomEvent<string>): void => {
    this._overlay = { kind: "library", library: e.detail as LibraryKind };
  };

  onCompressorConfig = (e: CustomEvent<CompressorConfig>): void => {
    void this.compressor.apply(e.detail);
  };

  onSend(e: CustomEvent<string>): void {
    void this.handleSend(e.detail);
  }

  generateParty = (e: CustomEvent<{ member?: number }>): void => {
    void this.runtime.startParty(e.detail?.member ?? 0);
  };

  private async handleSend(raw: string): Promise<void> {
    await sendPrompt(raw, this.runtime, {
      showSearch: (query) => {
        const workspace = this.renderRoot.querySelector("chat-workspace") as
          | (HTMLElement & { showSearch?: (query?: string) => void })
          | null;
        workspace?.showSearch?.(query);
      },
      showGuide: (need, reason) => this.showConnectionGuide(need, reason),
      showPreview: (payload, text) => {
        this._overlay = { kind: "preview", payload, text };
      },
      error: (message) => toast(message, "error"),
      restore: (text) => store.restorePrompt(text),
    });
  }

  confirmPreview = (): void => {
    const overlay = this._overlay;
    if (overlay?.kind !== "preview") return;
    this.runtime.enqueue(overlay.text);
    this._overlay = null;
  };

  cancelPreview = (): void => {
    const overlay = this._overlay;
    if (overlay?.kind === "preview" && overlay.text) store.restorePrompt(overlay.text);
    this._overlay = null;
  };

  onSelectChat = (e: CustomEvent<number>): void => {
    void this.navigator.open(e.detail, true);
  };

  closeChat = async (): Promise<void> => {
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

  onChatDeleted = (e: CustomEvent<number>): void => {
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

  private openFaultTerminal = (): void => {
    openWindowFor("debug", store.activeChatId, "terminal");
  };

  private clearFault = (): void => {
    this._fault = null;
  };

  private renderSeedBanner() {
    if (this.windowKind !== null || !this._seedUpdate) return null;
    const count = this._seedUpdate.outdated.length;
    return html`<div class="seed-banner" role="status">
      <span class="msg"
        >Shipped defaults changed for ${count} setting group${count === 1 ? "" : "s"}.</span
      >
      <span class="spacer"></span>
      <button type="button" @click=${this.openSeedReview}>review</button>
    </div>`;
  }

  private renderSeedReview() {
    if (!this._seedUpdate) return null;
    return html`<seed-update
      .open=${this._seedReviewOpen}
      .seeds=${this._seedSeeds}
      .busy=${this._seedBusy}
      .error=${this._seedError}
      @close=${this.closeSeedReview}
      @seed-accept=${this.onSeedAccept}
      @seed-skip=${this.onSeedSkip}
    ></seed-update>`;
  }

  render() {
    return html`${renderFaultBanner(this._fault, this.openFaultTerminal, this.clearFault)}${this.renderSeedBanner()}${this.renderContent()}${renderDefaultsPicker(
      this._defaultsPicker,
      this.windowKind !== null,
      this.closeDefaultsPicker,
      this.onDefaultsImported,
    )}${this.renderSeedReview()}`;
  }

  private renderContent() {
    if (!this._authReady || !this._authStatus?.authenticated) {
      return renderLoginGate(this);
    }
    if (this.windowKind) {
      return html`${renderStepUpBanner(this._authStatus?.risk, this.onStepUp)}${this.renderSingle(
        this.windowKind,
      )}<toast-host></toast-host>${renderChildOverlays(this)}`;
    }
    return renderMasterShell(this);
  }
}

customElements.define("app-shell", AppShell);

