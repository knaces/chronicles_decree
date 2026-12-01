import { LitElement, html, css } from "lit";
import { sharedStyles } from "../ui/styles";
import { store } from "../../state/store";
import { auth } from "../../state/auth";
import "./app-menu";
import "./compress-control";
import type { MenuItem, MenuItemAction } from "./types";
import { divider, generationMenuItems, libraryMenuItems, settingsMenuItems } from "./builders";
import { dispatchMenuCommand } from "./commands";

// Chat-page menu: chat actions plus a Global dropdown for app-wide items.
export class ChatMenu extends LitElement {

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
        margin-right: 4px;
      }
      .actions {
        display: flex;
        align-items: center;
        gap: var(--space-2);
        min-width: 0;
      }
      /* Narrow headers collapse the action buttons into one More menu. */
      .more {
        display: none;
      }
      @media (max-width: 1120px) {
        .actions {
          display: none;
        }
        .more {
          display: flex;
        }
      }
    `,
  ];

  private menuItems(): MenuItem[] {
    const children: MenuItem[] = [
      ...generationMenuItems(),
      divider(),
      ...libraryMenuItems(),
      { id: "settings", label: "Settings", children: settingsMenuItems(auth.isAdmin) },
      {
        id: "debug",
        label: "Debug",
        children: [
          { id: "debug-overview", label: "Overview", command: { type: "open-debug" } },
          { id: "debug-capture", label: "Capture", command: { type: "open-debug", tab: "capture" } },
          { id: "debug-images", label: "Image lab", command: { type: "open-debug", tab: "images" } },
          { id: "debug-terminal", label: "Terminal", command: { type: "open-debug", tab: "terminal" } },
        ],
      },
      divider(),
      {
        kind: "custom",
        id: "compressor",
        render: () => html`<compress-control stack></compress-control>`,
      },
    ];
    return [{ id: "global", label: "Global", align: "right", children }];
  }

  private onMenuSelect = (event: CustomEvent<{ item?: MenuItemAction }>): void => {
    const command = event.detail?.item?.command;
    if (command) dispatchMenuCommand(this, command);
  };

  private toggleParty(): void {
    dispatchMenuCommand(this, { type: "toggle-party-panel" });
  }

  private toggleActivity(): void {
    dispatchMenuCommand(this, { type: "toggle-activity-panel" });
  }

  private openChatSettings(): void {
    dispatchMenuCommand(this, { type: "open-chat-settings" });
  }

  private openContext(): void {
    dispatchMenuCommand(this, { type: "open-context" });
  }

  private openSearch(): void {
    dispatchMenuCommand(this, { type: "open-search" });
  }

  private openChatLorebook(): void {
    dispatchMenuCommand(this, { type: "open-chat-lorebook", global: false });
  }

  private chatActionItems(): MenuItem[] {
    return [
      {
        id: "chat-settings",
        label: "Chat settings",
        disabled: !store.activeChatId,
        command: { type: "open-chat-settings" },
      },
      {
        id: "context",
        label: "Context",
        disabled: !store.activeChatId,
        command: { type: "open-context" },
      },
      {
        id: "search",
        label: "Search history",
        command: { type: "open-search" },
      },
      {
        id: "lorebooks",
        label: "Lorebooks",
        command: { type: "open-chat-lorebook", global: false },
      },
      { id: "party-panel", label: "Party panel", command: { type: "toggle-party-panel" } },
      {
        id: "activity-panel",
        label: "Activity panel",
        command: { type: "toggle-activity-panel" },
      },
    ];
  }

  render() {
    return html`
      <span class="brand">Chronicles Decree</span>
      <div class="actions">
        <button ?disabled=${!store.activeChatId} @click=${this.openChatSettings}>Chat settings</button>
        <button ?disabled=${!store.activeChatId} @click=${this.openContext}>Context</button>
        <button @click=${this.openSearch}>Search</button>
        <button @click=${this.openChatLorebook}>Lorebooks</button>
        <button @click=${this.toggleParty}>Party panel</button>
        <button @click=${this.toggleActivity}>Activity panel</button>
      </div>
      <app-menu
        class="more"
        label="More chat actions"
        .items=${[{ id: "more", label: "More", align: "right", children: this.chatActionItems() }]}
        @menu-select=${this.onMenuSelect}
      ></app-menu>
      <span class="spacer"></span>
      <app-menu .items=${this.menuItems()} @menu-select=${this.onMenuSelect}></app-menu>
    `;
  }
}

customElements.define("chat-menu", ChatMenu);

