import { css } from "lit";
import { sharedStyles } from "../ui/styles";
import { overrideStyles, renderOverrideGroups, renderOverridePanel } from "../settings/override-views";
import { IMAGE_KEYS, imageGroups } from "../settings/override-domains";
import type { ImageKey } from "../settings/override-domains";
import { api } from "../../api/client";
import { store } from "../../state/store";
import { publishChange } from "../../state/changes";
import { toast } from "../../state/toast";
import { ChatScopeElement } from "./chat-scope-element";
import { SparseOverrides } from "../../state/overrides";
import { subscribeProfile } from "../../state/profile";
import type { FieldAccess } from "../../state/overrides";
import { connections, connectionsFor } from "../../state/connections";
import { cachedEffectiveConfig, loadEffectiveConfig } from "../../state/effective";
import type {
  ChatInfo,
  Connection,
  ImageSettings,
  ImageSettingsPatch,
} from "../../api/types";
import { errorMessage } from "../../api/errors";

const imageAccess: FieldAccess<ImageSettings, ImageKey> = {
  get: (config, key) => config[key],
  set: (config, key, value) => ({ ...config, [key]: value }) as ImageSettings,
};

// Chat-level image overrides: sparse fields layered over profile,
// universe, and image-target defaults.
export class ChatImagesPanel extends ChatScopeElement {
  static properties = {
    chatId: { type: Number },
    _o: { state: true },
    _connections: { state: true },
    _error: { state: true },
    _busy: { state: true },
  };

  static styles = [
    sharedStyles,
    overrideStyles,
    css`
      :host {
        display: grid;
        gap: 10px;
      }
    `,
  ];

  declare chatId: number;
  declare _o: SparseOverrides<ImageSettings, ImageSettingsPatch, ImageKey>;
  declare _connections: Connection[];
  declare _error: string;
  declare _busy: boolean;
  private _unsubscribeProfile: (() => void) | null = null;
  private unsubscribeStore?: () => void;
  private lastInfo: ChatInfo | null = null;
  /** Server-resolved profile image layer (never a client-side copy). */
  private _fallback: ImageSettings = cachedEffectiveConfig()?.image ?? ({} as ImageSettings);

  constructor() {
    super();
    this.chatId = 0;
    this._o = SparseOverrides.from(imageAccess, IMAGE_KEYS, this._fallback, this._fallback, {});
    this._connections = [];
    this._error = "";
    this._busy = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribeStore = store.subscribe(() => this.syncFromStore());
    this.startChatScope("chat-settings", 150);
    // Profile-level image settings (the inherited layer) can change in
    // Settings → Images or another window; re-resolve instead of showing a
    // stale "inherit — none" until a page reload.
    this._unsubscribeProfile = subscribeProfile(() => this.scheduleScopeReload(150));
    window.addEventListener("focus", this.onWindowFocus);
  }

  disconnectedCallback(): void {
    this._unsubscribeProfile?.();
    this._unsubscribeProfile = null;
    this.unsubscribeStore?.();
    this.unsubscribeStore = undefined;
    window.removeEventListener("focus", this.onWindowFocus);
    super.disconnectedCallback();
  }

  private onWindowFocus = (): void => this.scheduleScopeReload(150);

  protected canReload(): boolean {
    return !this._busy;
  }

  protected async loadChat(force = false): Promise<void> {
    if (!this.chatId) return;
    try {
      const [info, conns, effective] = await Promise.all([
        this.readInfo(force),
        connections.load(),
        loadEffectiveConfig(),
      ]);
      if (!info || info.id !== this.chatId) return;
      this._fallback = effective.image;
      this.applyInfo(info, conns);
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  /** Store snapshot first; the store owns the chat-session read path. */
  private async readInfo(force: boolean): Promise<ChatInfo | null> {
    const cached = store.chatInfo;
    if (!force && cached?.id === this.chatId) return cached;
    return store.refreshChatSettings();
  }

  /** A same-window write updates the inherited layers without a request. */
  private syncFromStore(): void {
    const info = store.chatInfo;
    if (!info || info.id !== this.chatId || info === this.lastInfo || this._busy) return;
    this.applyInfo(info, this._connections);
  }

  /**
   * Rebuilds the layers from the store snapshot. Pending edits are replayed on
   * top (unless a save just consumed them), so inherited values refresh while
   * a dirty draft survives.
   */
  private applyInfo(info: ChatInfo, connections: Connection[], keepDraft = true): void {
    const pending = this._o;
    let next = SparseOverrides.from(
      imageAccess,
      IMAGE_KEYS,
      this._fallback,
      info.image_inherited ?? info.image ?? this._fallback,
      info.image_overrides,
    );
    if (keepDraft && pending.dirty) {
      for (const [key, value] of Object.entries(pending.patch)) {
        next = next.withValue(key as ImageKey, value);
      }
      for (const key of pending.clear) next = next.withReset(key);
    }
    this._o = next;
    this._connections = connections;
    this.lastInfo = info;
  }

  private setField(key: ImageKey, value: unknown): void {
    this._o = this._o.withValue(key, value);
  }

  private reset(key: ImageKey): void {
    this._o = this._o.withReset(key);
  }

  private async save(): Promise<void> {
    if (!this.chatId) return;
    this._error = "";
    this._busy = true;
    try {
      const image = this._o.payload();
      if (!image) {
        this._busy = false;
        return;
      }
      const info = await api.chats.updateSettings(this.chatId, { image });
      store.setChatInfo(info);
      publishChange("chat-settings", { chatId: this.chatId });
      this.applyInfo(info, this._connections, false);
      toast("image settings saved", "success");
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    } finally {
      this._busy = false;
    }
  }

  private async resetAll(): Promise<void> {
    if (!this.chatId) return;
    this._busy = true;
    this._error = "";
    try {
      const info = await api.chats.updateSettings(this.chatId, {
        image: this._o.resetAllPayload(),
      });
      store.setChatInfo(info);
      publishChange("chat-settings", { chatId: this.chatId });
      this.applyInfo(info, this._connections, false);
      toast("image overrides cleared", "success");
    } catch (err) {
      const message = errorMessage(err);
      this._error = message;
      toast(message, "error");
    } finally {
      this._busy = false;
    }
  }

  render() {
    const groups = imageGroups(
      {
        image: connectionsFor(this._connections, "image"),
        text: connectionsFor(this._connections, "image_text"),
      },
      "chat",
    );
    return renderOverridePanel({
      title: "Images",
      description: "Chat overrides are layered over profile, universe, and image-target defaults.",
      error: this._error,
      busy: this._busy,
      dirty: this._o.dirty,
      saveLabel: "save image overrides",
      resetLabel: "reset all to defaults",
      onSave: () => void this.save(),
      onResetAll: () => void this.resetAll(),
      content: renderOverrideGroups(
        groups,
        this._o,
        (key, value) => this.setField(key, value),
        (key) => this.reset(key),
      ),
    });
  }
}

customElements.define("chat-images-panel", ChatImagesPanel);
