import { LitElement, html, css } from "lit";
import type { PayloadPreview } from "../api/types";
import type { LibraryKind } from "./library-screen";
import "./settings";
import "./library-screen";
import "./chat-settings";
import "./chat-lorebook";
import "./payload-preview";

// One active modal/overlay at a time. Child-window routing is handled by
// the shell; this component only composes the master-window overlays.
export type Overlay =
  | { kind: "settings" }
  | { kind: "library"; library: LibraryKind }
  | { kind: "chat-settings" }
  | { kind: "chat-lorebook"; global: boolean }
  | { kind: "preview"; payload: PayloadPreview; text: string; sending: boolean };

export class AppOverlays extends LitElement {
  static properties = {
    overlay: { attribute: false },
  };

  static styles = [
    css`
      :host {
        display: contents;
      }
    `,
  ];

  declare overlay: Overlay | null;

  constructor() {
    super();
    this.overlay = null;
  }

  private close(): void {
    this.dispatchEvent(new CustomEvent("close-overlay"));
  }

  private emit(name: string): void {
    this.dispatchEvent(new CustomEvent(name));
  }

  render() {
    const overlay = this.overlay;
    if (!overlay) return null;
    switch (overlay.kind) {
      case "settings":
        return html`<settings-screen @close=${this.close}></settings-screen>`;
      case "library":
        return html`<library-screen .kind=${overlay.library} @close=${this.close}></library-screen>`;
      case "chat-settings":
        return html`<chat-settings @close=${this.close}></chat-settings>`;
      case "chat-lorebook":
        return html`<chat-lorebook
          .global=${overlay.global}
          @close=${this.close}
        ></chat-lorebook>`;
      case "preview":
        return html`<payload-preview
          .payload=${overlay.payload}
          .sending=${overlay.sending}
          @confirm-send=${() => this.emit("confirm-preview")}
          @cancel-send=${() => this.emit("cancel-preview")}
        ></payload-preview>`;
    }
  }
}

customElements.define("app-overlays", AppOverlays);
