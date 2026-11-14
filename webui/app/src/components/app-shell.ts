import { LitElement, html, css } from "lit";
import { sharedStyles } from "./styles";
import { store } from "../state/store";
import { api } from "../api/client";
import { sync } from "../state/sync";
import { commitIfDirty } from "../state/swipe";
import { openWindowFor, parseRoute, routeForLanding, type Route } from "../router";
import type { CompressorConfig } from "../state/compressor";
import { debugConfig } from "../state/debug";
import { ReplyRuntime } from "../state/reply-runtime";
import { HealthMonitor } from "../state/health-monitor";
import { ChatNavigator } from "../state/navigation";
import { CompressorRuntime } from "../state/compressor-runtime";
import { toast } from "../state/toast";
import { infoDialog } from "./prompt-dialog";
import type { LibraryKind } from "./library-screen";
import type { Overlay } from "./app-overlays";

import "./landing-menu";
import "./chat-menu";
import "./chat-explorer";
import "./chat-workspace";
import "./chat-history";
import "./last-reply";
import "./prompt-bar";
import "./party-manager";
import "./media-rail";
import "./settings";
import "./toast-host";
import "./app-overlays";

// Master entry: route/window lifecycle, child-window dispatch, and the
// compressor that serializes background work for this window.
export class AppShell extends LitElement {
  static properties = {
    _partyOpen: { state: true },
    _mediaRailCollapsed: { state: true },
    _overlay: { state: true },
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

  private runtime = new ReplyRuntime({
    onCompressorPoke: () => this.compressor.poke(),
  });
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
  private _mediaRailCollapsed = false;
  private _mediaRailBeforeWindow = false;
  private _overlay: Overlay | null = null;
  private imageTimer?: ReturnType<typeof setInterval>;

  // Clientside compression (spec §4A): leader-elected background worker.
  private compressor = new CompressorRuntime();

  connectedCallback(): void {
    super.connectedCallback();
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
      if (!store.activeChatId || msg.chatId !== store.activeChatId) return;
      if (msg.type === "TURN_UPDATE" || msg.type === "SWIPE_COMMIT") {
        void store.refreshTurns();
        void store.refreshSwipes();
        this.compressor.poke();
      }
      if (msg.type === "SWIPE_UPDATE") {
        const payload = msg.payload as { member?: number } | undefined;
        void store.refreshSwipe(payload?.member ?? 0);
      }
      if (msg.type === "SWIPE_CLEAR") {
        void store.refreshSwipes();
      }
      if (msg.type === "SEND_PROMPT" && this.windowKind === null) {
        // A child prompt-bar window has no queue of its own.
        const payload = msg.payload as { text?: string } | undefined;
        const text = String(payload?.text ?? "");
        if (text.trim()) this.runtime.enqueue(text);
      }
    });
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("popstate", this.onPopState);
    window.addEventListener("online", this.onOnline);
    window.addEventListener("offline", this.onOffline);
    void this.applyRoute();
    void this.compressor.init();
    void this.health.init();
    this.imageTimer = setInterval(() => {
      if (document.hidden || !store.activeChatId) return;
      if (store.images.some((img) => img.status === "queued" || img.status === "generating")) {
        void store.refreshImages();
      }
    }, 3000);
  }

  disconnectedCallback(): void {
    this.unsubscribe?.();
    this.unsubscribeStore?.();
    this.unsubscribeQueue?.();
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("popstate", this.onPopState);
    window.removeEventListener("online", this.onOnline);
    window.removeEventListener("offline", this.onOffline);
    window.removeEventListener("pagehide", this.onChildWindowHide);
    this.health.dispose();
    if (this.imageTimer) clearInterval(this.imageTimer);
    this.imageTimer = undefined;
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
    } else {
      await this.navigator.bootstrap();
    }
    this.renderedChatId = store.activeChatId;
    this.requestUpdate();
  }

  private onVisibility = (): void => {
    if (document.hidden) {
      // Never hold the leader lock in a throttled background tab.
      this.compressor.pause();
      return;
    }
    this.compressor.sync();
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

  private openSettings = (): void => {
    this._overlay = { kind: "settings" };
  };

  private closeOverlay = (): void => {
    this._overlay = null;
  };

  private closeChatOverlays(): void {
    if (this._overlay?.kind === "chat-settings" || this._overlay?.kind === "chat-lorebook") {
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

  private openChatSettings = (): void => {
    if (store.activeChatId === null) return;
    this._overlay = { kind: "chat-settings" };
  };

  private openChatLorebook = (event?: Event): void => {
    const detail = (event as CustomEvent<{ global?: boolean }> | undefined)?.detail;
    this._overlay = { kind: "chat-lorebook", global: !!detail?.global };
  };

  private openHistoryWindow = (): void => {
    openWindowFor("chat-history", store.activeChatId);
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

  private async handleSend(text: string): Promise<void> {
    const chatId = store.activeChatId;
    if (!chatId || !text.trim()) return;
    if (text.trim().startsWith("/image") || !debugConfig().showPayloadBeforeSend) {
      try {
        await this.runtime.submit(text);
      } catch (err) {
        toast(err instanceof Error ? err.message : String(err), "error");
      }
      return;
    }
    try {
      const payload = await api.chats.previewPayload(chatId, text);
      this._overlay = { kind: "preview", payload, text, sending: false };
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
      store.restorePrompt(text);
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

  renderSingle(kind: string) {
    switch (kind) {
      case "chat-history":
        return html`<div class="single"><chat-history></chat-history></div>`;
      case "last-reply":
        return html`<div class="single"><last-reply></last-reply></div>`;
      case "prompt-bar":
        return html`<div class="single"><prompt-bar></prompt-bar></div>`;
      case "party-manager":
        return html`<div class="single"><party-manager></party-manager></div>`;
      case "media-rail":
        return html`<div class="single"><media-rail expanded></media-rail></div>`;
      case "settings":
        return html`<div class="single"><settings-screen
          @close=${this.closeSettings}
          @compressor-config=${this.onCompressorConfig}
        ></settings-screen></div>`;
      default:
        return html`<div class="notice">Unknown window.</div>`;
    }
  }

  render() {
    if (this.windowKind) {
      return html`${this.renderSingle(this.windowKind)}<toast-host></toast-host>
        ${this._overlay
          ? html`<app-overlays
              .overlay=${this._overlay}
              @close-overlay=${this.closeOverlay}
              @compressor-config=${this.onCompressorConfig}
              @confirm-preview=${this.confirmPreview}
              @cancel-preview=${this.cancelPreview}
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
        @open-party-window=${this.openPartyWindow}
        @chat-deleted=${this.onChatDeleted}
        @open-settings=${this.openSettings}
        @open-library=${this.onOpenLibrary}
        @open-chat-settings=${this.openChatSettings}
        @open-chat-lorebook=${this.openChatLorebook}
        @close-chat=${this.closeChat}
        @compressor-config=${this.onCompressorConfig}
      >
        ${active ? html`<chat-menu></chat-menu>` : html`<landing-menu></landing-menu>`}
      </header>
      ${active
        ? html`<chat-workspace
            .partyOpen=${this._partyOpen}
            .mediaCollapsed=${this._mediaRailCollapsed}
            @select-chat=${this.onSelectChat}
            @send-prompt=${this.onSend}
            @open-party-window=${this.openPartyWindow}
            @open-chat-settings=${this.openChatSettings}
            @open-chat-lorebook=${this.openChatLorebook}
            @open-history-window=${this.openHistoryWindow}
            @open-media-window=${this.openMediaWindow}
            @toggle-media-rail=${() => (this._mediaRailCollapsed = !this._mediaRailCollapsed)}
          ></chat-workspace>`
        : html`<chat-explorer
            @select-chat=${this.onSelectChat}
            @chat-deleted=${this.onChatDeleted}
          ></chat-explorer>`}
      <app-overlays
        .overlay=${this._overlay}
        @close-overlay=${this.closeOverlay}
        @compressor-config=${this.onCompressorConfig}
        @confirm-preview=${this.confirmPreview}
        @cancel-preview=${this.cancelPreview}
      ></app-overlays>
      <toast-host></toast-host>
    `;
  }
}

customElements.define("app-shell", AppShell);
