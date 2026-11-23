import { html, type TemplateResult } from "lit";
import type { Route, WindowKind } from "../router";
import type { SettingsTab } from "./settings/settings-tabs";
import type { CompressorConfig } from "../state/compressor";
import { debugWindowTab } from "../state/windowing";

/** Callbacks a child window's rendered element needs from the shell. */
export interface ShellWindowHandlers {
  close(): void;
  compressorConfig(e: CustomEvent<CompressorConfig>): void;
  logout(): void;
  defaultsPicker(): void;
}

/** One child window (`?window=...`) rendered standalone with its route args. */
export function renderShellWindow(
  kind: WindowKind,
  route: Route,
  handlers: ShellWindowHandlers,
): TemplateResult {
  switch (kind) {
    case "chat-history":
      return html`<div class="single">
        <history-browser @close=${handlers.close}></history-browser>
      </div>`;
    case "party-manager":
      return html`<div class="single"><party-manager></party-manager></div>`;
    case "media-rail":
      return html`<div class="single"><media-rail expanded></media-rail></div>`;
    case "activity":
      return html`<div class="single"><activity-panel standalone></activity-panel></div>`;
    case "settings":
      return html`<div class="single"><settings-screen
        .initialTab=${(route?.tab ?? "") as SettingsTab | ""}
        @close=${handlers.close}
        @compressor-config=${handlers.compressorConfig}
        @logout=${handlers.logout}
        @open-defaults-picker=${handlers.defaultsPicker}
      ></settings-screen></div>`;
    case "chat-starred":
      return html`<div class="single"><chat-starred-window @close=${handlers.close}></chat-starred-window></div>`;
    case "chat-settings":
      return html`<div class="single"><chat-settings
        .initialTab=${route?.tab ?? ""}
        .standalone=${true}
        @close=${handlers.close}
      ></chat-settings></div>`;
    case "debug":
      return html`<debug-screen
        .initialTab=${debugWindowTab(route?.tab ?? undefined)}
        @close=${handlers.close}
      ></debug-screen>`;
    case "context":
      return html`<div class="single">
        <context-inspector class="plain" @close=${handlers.close}></context-inspector>
      </div>`;
    case "turn-detail":
      return html`<div class="single">
        <turn-detail .turnId=${route?.turnId ?? 0} .draftKey=${route?.draftKey ?? ""}></turn-detail>
      </div>`;
    case "chat-lorebook":
      return html`<div class="single">
        <chat-lorebook standalone .global=${false} @close=${handlers.close}></chat-lorebook>
      </div>`;
    case "global-lorebook":
      return html`<div class="single">
        <chat-lorebook standalone .global=${true} @close=${handlers.close}></chat-lorebook>
      </div>`;
    case "ui-kit":
      return html`<div class="single"><ui-kit></ui-kit></div>`;
    default:
      return html`<div class="notice">Unknown window.</div>`;
  }
}
