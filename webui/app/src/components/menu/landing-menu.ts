import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { loadProfile } from "../../state/profile";
import { subscribeChange } from "../../state/changes";
import { isNarrowLayout, NARROW_LAYOUT_QUERY } from "../../state/viewport";
import { auth } from "../../state/auth";
import "./app-menu";
import "./compress-control";
import type { MenuItem, MenuItemAction } from "./types";
import { generationMenuItems, libraryMenuItems, settingsMenuItems } from "./builders";
import { dispatchMenuCommand } from "./commands";

// Landing-page menu: global actions only (no chat/party/pop-out items).
export class LandingMenu extends LitElement {
  static properties = {
    _user: { state: true },
    _narrow: { state: true },
  };

  static styles = [
    sharedStyles,
    css`
      :host {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        flex-wrap: wrap;
        min-width: 0;
      }
      .brand {
        font-weight: 600;
        margin-right: 8px;
        min-width: 0;
      }
      .user {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      /* Narrow screens: one compact trigger, and the compress state + user name
         fold onto the same single header line. The element renders one menu in
         either mode, so item ids are never duplicated. */
      @media (max-width: 900px) {
        :host {
          flex-wrap: nowrap;
          gap: 6px;
        }
        .brand {
          margin-right: 2px;
          font-size: var(--font-body);
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          flex: 0 1 auto;
        }
      }
    `,
  ];

  declare _user: string;
  declare _narrow: boolean;
  private unsubscribeProfile?: () => void;
  private media: MediaQueryList | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    this._user = "";
    this._narrow = isNarrowLayout();
    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      this.media = window.matchMedia(NARROW_LAYOUT_QUERY);
      this._narrow = this.media.matches;
      this.media.addEventListener("change", this.onNarrowChange);
    }
    this.unsubscribeProfile = subscribeChange("profile", () => void this.loadUser());
    void this.loadUser();
  }

  disconnectedCallback(): void {
    this.media?.removeEventListener("change", this.onNarrowChange);
    this.media = null;
    this.unsubscribeProfile?.();
    this.unsubscribeProfile = undefined;
    super.disconnectedCallback();
  }

  private onNarrowChange = (): void => {
    this._narrow = this.media?.matches ?? isNarrowLayout();
  };

  private async loadUser(): Promise<void> {
    try {
      this._user = (await loadProfile()).name;
    } catch {
      this._user = "";
    }
  }

  private menuItems(): MenuItem[] {
    return [
      ...generationMenuItems(),
      ...libraryMenuItems(),
      { id: "settings", label: "Settings", children: settingsMenuItems(auth.isAdmin) },
      { id: "search", label: "Search history", command: { type: "open-search" } },
    ];
  }

  private onMenuSelect = (event: CustomEvent<{ item?: MenuItemAction }>): void => {
    const command = event.detail?.item?.command;
    if (command) dispatchMenuCommand(this, command);
  };

  render() {
    return html`
      <span class="brand">Chronicles Decree</span>
      <app-menu
        class="main-menu"
        .compact=${this._narrow}
        .compactLabel=${"Menu"}
        label="Main menu"
        .items=${this.menuItems()}
        @menu-select=${this.onMenuSelect}
      ></app-menu>
      <span class="spacer"></span>
      <compress-control></compress-control>
      <span class="muted user">${this._user}</span>
    `;
  }
}

customElements.define("landing-menu", LandingMenu);

