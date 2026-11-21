import { LitElement, css } from "lit";
import { sharedStyles } from "./styles";
import { overrideStyles, renderOverrideGroups, renderOverridePanel } from "./override-views";
import { IMAGE_KEYS, defaultImageSettings, imageGroups } from "./override-domains";
import type { ImageKey } from "./override-domains";
import { api } from "../api/client";
import { store } from "../state/store";
import { publishChange, subscribeChange } from "../state/changes";
import { toast } from "../state/toast";
import { SparseOverrides } from "../state/overrides";
import { subscribeProfile } from "../state/profile";
import type { FieldAccess } from "../state/overrides";
import { connections, connectionsFor } from "../state/connections";
import type {
  ChatInfo,
  Connection,
  ImageAutoSettings,
  ImageSettings,
  ImageSettingsPatch,
} from "../api/types";
import { errorMessage } from "../api/errors";

// The auto block is exposed as flat keys on the chat patch.
const AUTO_KEYS = ["enabled", "every_n", "probability", "source", "regex"] as const;
type AutoKey = (typeof AUTO_KEYS)[number];

function isAutoKey(key: ImageKey): key is AutoKey {
  return (AUTO_KEYS as readonly string[]).includes(key);
}

const imageAccess: FieldAccess<ImageSettings, ImageKey> = {
  get: (config, key) => (isAutoKey(key) ? config.auto[key] : config[key]),
  set: (config, key, value) => {
    if (isAutoKey(key)) {
      return { ...config, auto: { ...config.auto, [key]: value } as ImageAutoSettings };
    }
    return { ...config, [key]: value } as ImageSettings;
  },
};

// Chat-level image overrides: sparse fields layered over profile,
// universe, and image-target defaults.
export class ChatImagesPanel extends LitElement {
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
  private _detachChanges?: () => void;
  private _refreshTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    super();
    this.chatId = 0;
    this._o = SparseOverrides.from(
      imageAccess,
      IMAGE_KEYS,
      defaultImageSettings(),
      defaultImageSettings(),
      {},
    );
    this._connections = [];
    this._error = "";
    this._busy = false;
  }

  connectedCallback(): void {
    super.connectedCallback();
    void this.load();
    // Profile-level image settings (the inherited layer) can change in
    // Settings → Images or another window; re-resolve instead of showing a
    // stale "inherit — none" until a page reload.
    this._unsubscribeProfile = subscribeProfile(() => this.scheduleRefresh());
    this._detachChanges = subscribeChange(
      "chat-settings",
      (change) => {
        const chatId = Number(change.detail?.chatId ?? 0);
        if (chatId && chatId !== this.chatId) return;
        this.scheduleRefresh();
      },
      { remoteOnly: true },
    );
    window.addEventListener("focus", this.onWindowFocus);
  }

  disconnectedCallback(): void {
    this._unsubscribeProfile?.();
    this._unsubscribeProfile = null;
    this._detachChanges?.();
    this._detachChanges = undefined;
    window.removeEventListener("focus", this.onWindowFocus);
    if (this._refreshTimer) clearTimeout(this._refreshTimer);
    this._refreshTimer = null;
    super.disconnectedCallback();
  }

  private onWindowFocus = (): void => this.scheduleRefresh();

  private scheduleRefresh(): void {
    // Never clobber an unsaved override draft.
    if (this._o.dirty || this._busy) return;
    if (this._refreshTimer) clearTimeout(this._refreshTimer);
    this._refreshTimer = setTimeout(() => {
      this._refreshTimer = null;
      void this.load();
    }, 150);
  }

  private async load(): Promise<void> {
    if (!this.chatId) return;
    try {
      const [info, conns] = await Promise.all([
        api.chats.get(this.chatId),
        connections.load(),
      ]);
      if (this._o.dirty) return; // a save started while we were loading
      this.applyInfo(info, conns);
    } catch (err) {
      this._error = errorMessage(err);
    }
  }

  private applyInfo(info: ChatInfo, connections: Connection[]): void {
    this._o = SparseOverrides.from(
      imageAccess,
      IMAGE_KEYS,
      info.image ?? defaultImageSettings(),
      info.image_inherited ?? info.image ?? defaultImageSettings(),
      info.image_overrides,
    );
    this._connections = connections;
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
      this.applyInfo(info, this._connections);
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
      this.applyInfo(info, this._connections);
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
