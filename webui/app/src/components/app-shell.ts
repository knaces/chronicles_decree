import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { api, ApiError } from "../api/client";
import { displayName } from "../api/naming";
import { sync } from "../state/sync";
import { commitIfDirty } from "../state/drafts";
import { openWindowFor, parseRoute, routeForLanding, type Route } from "../router";
import type { CompressorConfig } from "../state/compressor";
import { debugConfig } from "../state/debug";
import { auth } from "../state/auth";
import { ReplyRuntime } from "../state/reply-runtime";
import { HealthMonitor } from "../state/health-monitor";
import { ChatNavigator } from "../state/navigation";
import { CompressorRuntime } from "../state/compressor-runtime";
import { toast } from "../state/toast";
import { infoDialog } from "./prompt-dialog";
import { hasConnectionsFor, type ConnectionNeed } from "../state/connections";
import { loadQuickReplies, resolveQuickReply } from "../state/quick-replies";
import { loadUi, reloadUi } from "../state/ui";
import type { LibraryKind } from "./library-types";
import type { SettingsTab } from "./settings-tabs";
import type { Overlay } from "./overlay-types";
import type { AuthStatus, InviteInfo } from "../api/types";

import "./landing-menu";
import "./chat-menu";
import "./chat-explorer";
import "./chat-workspace";
import "./chat-history";
import "./party-manager";
import "./media-rail";
import "./settings";
import "./chat-settings";
import "./debug-screen";
import "./context-inspector";
import "./toast-host";
import "./turn-detail";
import "./ui-kit";
import "./app-overlays";
import "./login-screen";

// Master entry: route/window lifecycle, child-window dispatch, and the
// compressor that serializes background work for this window.
export class AppShell extends LitElement {
  static properties = {
    _partyOpen: { state: true },
    _activityOpen: { state: true },
    _mediaRailCollapsed: { state: true },
    _overlay: { state: true },
    _authStatus: { state: true },
    _authReady: { state: true },
    _authBusy: { state: true },
    _authError: { state: true },
    _inviteInfo: { state: true },
    _inviteError: { state: true },
    _chatLabel: { state: true },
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
      header {
        display: flex;
        align-items: center;
        gap: 8px;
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
        font-size: 12px;
        color: var(--muted);
        flex: 0 1 auto;
      }
      .single {
        padding: 8px;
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
        padding: 8px;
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
  private unsubscribeStore?: () => void;
  private unsubscribeQueue?: () => void;
  private route: Route = parseRoute();
  private windowKind = this.route.windowKind;
  private renderedChatId: number | null = null;
  private _partyOpen = true;
  private _partyBeforeWindow = true;
  private _activityOpen = false;
  private _mediaRailCollapsed = false;
  private _mediaRailBeforeWindow = false;
  private _overlay: Overlay | null = null;
  private _authStatus: AuthStatus | null = null;
  private _authReady = false;
  private _authBusy = false;
  private _authError = "";
  private _inviteInfo: InviteInfo | null = null;
  private _inviteError = "";
  private _chatLabel = "";
  private inviteToken: string | null = new URLSearchParams(location.search).get("invite");
  private imageTimer?: ReturnType<typeof setInterval>;
  private draftTimer?: ReturnType<typeof setInterval>;

  // Clientside compression (spec §4A): leader-elected background worker.
  private compressor = new CompressorRuntime();

  connectedCallback(): void {
    super.connectedCallback();
    this.addEventListener("open-history-browser", this.openHistoryBrowser);
    this.addEventListener("open-debug-window", this.openDebugWindow);
    this.addEventListener("open-lorebook-window", this.openLorebookWindow);
    this.addEventListener("open-chat-settings-window", this.openChatSettingsWindow);
    this.addEventListener("open-ui-kit", this.openUiKitWindow);
    window.addEventListener("chronicles:connections-changed", this.onConnectionsChanged);
    window.addEventListener("chronicles:connection-needed", this.onConnectionNeeded);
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
      if (msg.type === "CONNECTIONS_CHANGED") {
        void this.openActivityWhenNoConnections();
        return;
      }
      if (msg.type === "CHARACTERS_CHANGED") {
        void store.refreshCharacters();
        return;
      }
      if (msg.type === "UI_CHANGED") {
        void reloadUi();
        return;
      }
      if (!store.activeChatId || msg.chatId !== store.activeChatId) return;
      if (msg.type === "CHAT_SETTINGS_CHANGED") {
        void (async () => {
          await store.refreshChatSettings();
          await Promise.all([store.refreshTurns(), store.refreshImages()]);
        })();
        return;
      }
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
    this.removeEventListener("open-debug-window", this.openDebugWindow);
    this.removeEventListener("open-lorebook-window", this.openLorebookWindow);
    this.removeEventListener("open-chat-settings-window", this.openChatSettingsWindow);
    this.removeEventListener("open-ui-kit", this.openUiKitWindow);
    window.removeEventListener("chronicles:connections-changed", this.onConnectionsChanged);
    window.removeEventListener("chronicles:connection-needed", this.onConnectionNeeded);
    this.unsubscribe?.();
    this.unsubscribeStore?.();
    this.unsubscribeQueue?.();
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("popstate", this.onPopState);
    window.removeEventListener("online", this.onOnline);
    window.removeEventListener("offline", this.onOffline);
    window.removeEventListener("auth-expired", this.onAuthExpired);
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

  private async initAuth(): Promise<void> {
    try {
      this._authStatus = await auth.load();
      if (this.inviteToken && !this._authStatus.authenticated) {
        try {
          this._inviteInfo = await auth.validateInvite(this.inviteToken);
        } catch (err) {
          this._inviteError = err instanceof Error ? err.message : String(err);
        }
      }
    } catch (err) {
      this._authError = err instanceof Error ? err.message : String(err);
    }
    // Load the routed chat before revealing a child window, so components
    // such as chat-settings do not mount against an empty store.
    if (this._authStatus?.authenticated) {
      await this.applyRoute();
    }
    this._authReady = true;
    this.requestUpdate();
  }

  private onAuthExpired = (): void => {
    void (async () => {
      try {
        this._authStatus = await auth.load();
      } catch {
        // keep the current login surface
      }
      this._authReady = true;
      this._overlay = null;
      this.requestUpdate();
    })();
  };

  private async onLogin(e: CustomEvent<{ username: string; password: string }>): Promise<void> {
    this._authBusy = true;
    this._authError = "";
    try {
      await auth.login(e.detail.username, e.detail.password);
      this._authStatus = auth.status;
      await this.applyRoute();
    } catch (err) {
      this._authError = err instanceof Error ? err.message : String(err);
    } finally {
      this._authBusy = false;
      this.requestUpdate();
    }
  }

  private async onSetup(e: CustomEvent<{
    username: string;
    password: string;
    mode: "single" | "multi";
  }>): Promise<void> {
    this._authBusy = true;
    this._authError = "";
    try {
      await auth.setup(e.detail.username, e.detail.password, e.detail.mode);
      this._authStatus = auth.status;
      await this.applyRoute();
    } catch (err) {
      this._authError = err instanceof Error ? err.message : String(err);
    } finally {
      this._authBusy = false;
      this.requestUpdate();
    }
  }

  private async onAcceptInvite(e: CustomEvent<{ password: string }>): Promise<void> {
    if (!this.inviteToken) return;
    this._authBusy = true;
    this._authError = "";
    this._inviteError = "";
    try {
      await auth.acceptInvite(this.inviteToken, e.detail.password);
      this._authStatus = auth.status;
      this._inviteInfo = null;
      this.inviteToken = null;
      const url = new URL(location.href);
      url.searchParams.delete("invite");
      history.replaceState({}, "", url.pathname + url.search);
      await this.applyRoute();
    } catch (err) {
      this._authError = err instanceof Error ? err.message : String(err);
    } finally {
      this._authBusy = false;
      this.requestUpdate();
    }
  }

  private async logout(): Promise<void> {
    try {
      await auth.logout();
    } finally {
      this._authStatus = auth.status;
      this._overlay = null;
      store.clearChat();
      this.renderedChatId = null;
      this.requestUpdate();
    }
  }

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
    this.requestUpdate();
  }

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
  };

  private toggleActivityPanel = (): void => {
    this._activityOpen = !this._activityOpen;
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

  private onConnectionsChanged = (): void => {
    void this.openActivityWhenNoConnections();
  };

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

  private onChildWindowHide = (): void => {
    if (this.windowKind === "party-manager") {
      sync.post({ type: "PARTY_WINDOW_CLOSED", chatId: store.activeChatId ?? undefined });
    }
    if (this.windowKind === "media-rail") {
      sync.post({ type: "MEDIA_WINDOW_CLOSED", chatId: store.activeChatId ?? undefined });
    }
  };

  private openSettings = (event?: Event): void => {
    const detail = (event as CustomEvent<{ tab?: SettingsTab }> | undefined)?.detail;
    this._overlay = { kind: "settings", tab: detail?.tab };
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
    const tab = detail?.tab;
    this._overlay = { kind: "chat-settings", tab: tab === "images" || tab === "history" || tab === "state" ? tab : tab === "general" ? "general" : undefined };
  };

  /** Opens the "you need a connection" guide for one blocked action. */
  private showConnectionGuide(need: ConnectionNeed, reason: "missing" | "unselected"): void {
    this._overlay = { kind: "connection-guide", need, reason };
  }

  private openConnectionGuide = (event: Event): void => {
    const detail = (event as CustomEvent<{ need?: ConnectionNeed; reason?: "missing" | "unselected" }>).detail;
    this.showConnectionGuide(
      detail?.need === "image" ? "image" : "chat",
      detail?.reason === "unselected" ? "unselected" : "missing",
    );
  };

  // Server-originated not_configured failures (party turns, auto image,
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
    const tab =
      detail?.tab === "terminal" || detail?.tab === "capture" ? detail.tab : null;
    this._overlay = null;
    openWindowFor("debug", store.activeChatId, tab);
  };

  private openLorebookWindow = (event: Event): void => {
    const global = !!(event as CustomEvent<{ global?: boolean }>).detail?.global;
    this._overlay = null;
    openWindowFor(global ? "global-lorebook" : "chat-lorebook", global ? null : store.activeChatId);
  };

  private openUiKitWindow = (): void => {
    this._overlay = null;
    openWindowFor("ui-kit");
  };

  private openHistoryBrowser = (): void => {
    if (store.activeChatId === null) return;
    this._overlay = { kind: "history" };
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

  private async handleSend(raw: string): Promise<void> {
    const chatId = store.activeChatId;
    const text = resolveQuickReply(raw);
    if (!chatId || !text.trim()) return;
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
        toast(err instanceof Error ? err.message : String(err), "error");
      }
      return;
    }
    try {
      const payload = await api.chats.previewPayload(chatId, text);
      this._overlay = { kind: "preview", payload, text, sending: false };
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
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
    const info = store.chatInfo;
    const fallback = info
      ? `${displayName(info.universe)}${info.scenario ? " / " + info.scenario : ""}`
      : store.activeChatId
        ? `chat #${store.activeChatId}`
        : "";
    return info?.name && info.name !== info.scenario && info.name !== info.universe
      ? info.name
      : fallback;
  }

  renderSingle(kind: string) {
    switch (kind) {
      case "chat-history":
        return html`<div class="single"><chat-history></chat-history></div>`;
      case "party-manager":
        return html`<div class="single"><party-manager></party-manager></div>`;
      case "media-rail":
        return html`<div class="single"><media-rail expanded></media-rail></div>`;
      case "settings":
        return html`<div class="single"><settings-screen
          .initialTab=${(this.route?.tab ?? "") as SettingsTab | ""}
          @close=${this.closeSettings}
          @compressor-config=${this.onCompressorConfig}
          @logout=${this.logout}
        ></settings-screen></div>`;
      case "chat-settings":
        return html`<div class="single"><chat-settings
          .initialTab=${this.route?.tab ?? ""}
          .standalone=${true}
          @close=${this.closeSettings}
        ></chat-settings></div>`;
      case "debug":
        return html`<debug-screen
          .initialTab=${(this.route?.tab ?? "") as "overview" | "capture" | "terminal" | ""}
          @close=${this.closeSettings}
        ></debug-screen>`;
      case "context":
        return html`<div class="single">
          <context-inspector class="plain" @close=${this.closeSettings}></context-inspector>
        </div>`;
      case "turn-detail":
        return html`<div class="single">
          <turn-detail .turnId=${this.route?.turnId ?? 0} .draftKey=${this.route?.draftKey ?? ""}></turn-detail>
        </div>`;
      case "chat-lorebook":
        return html`<div class="single">
          <chat-lorebook standalone .global=${false} @close=${this.closeSettings}></chat-lorebook>
        </div>`;
      case "global-lorebook":
        return html`<div class="single">
          <chat-lorebook standalone .global=${true} @close=${this.closeSettings}></chat-lorebook>
        </div>`;
      case "ui-kit":
        return html`<div class="single"><ui-kit></ui-kit></div>`;
      default:
        return html`<div class="notice">Unknown window.</div>`;
    }
  }

  render() {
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
      return html`${this.renderSingle(this.windowKind)}<toast-host></toast-host>
        ${this._overlay
          ? html`<app-overlays
              .overlay=${this._overlay}
              @close-overlay=${this.closeOverlay}
              @compressor-config=${this.onCompressorConfig}
              @confirm-preview=${this.confirmPreview}
              @cancel-preview=${this.cancelPreview}
              @jump-to-turn=${this.onJumpToTurn}
              @logout=${this.logout}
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
          ? html`<chat-menu></chat-menu>${this._chatLabel
              ? html`<span class="chat-label" title=${this._chatLabel}>${this._chatLabel}</span>`
              : null}`
          : html`<landing-menu></landing-menu>`}
      </header>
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
            @toggle-media-rail=${() => (this._mediaRailCollapsed = !this._mediaRailCollapsed)}
            @open-connection-guide=${this.openConnectionGuide}
            @open-context=${this.openContext}
          ></chat-workspace>`
        : html`<chat-explorer
            @select-chat=${this.onSelectChat}
            @chat-deleted=${this.onChatDeleted}
            @open-connection-guide=${this.openConnectionGuide}
          ></chat-explorer>`}
      <app-overlays
        .overlay=${this._overlay}
        @close-overlay=${this.closeOverlay}
        @open-settings=${this.openSettings}
        @open-chat-settings=${this.openChatSettings}
        @open-context-window=${this.openContextWindow}
        @compressor-config=${this.onCompressorConfig}
        @confirm-preview=${this.confirmPreview}
        @cancel-preview=${this.cancelPreview}
        @jump-to-turn=${this.onJumpToTurn}
        @logout=${this.logout}
      ></app-overlays>
      <toast-host></toast-host>
    `;
  }
}

customElements.define("app-shell", AppShell);
