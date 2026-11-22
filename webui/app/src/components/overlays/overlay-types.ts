// App-shell overlay state, kept separate from overlay rendering.
import type { PayloadPreview } from "../../api/types";
import type { LibraryKind } from "../library/library-types";
import type { SettingsTab } from "../settings/settings-tabs";
import type { ConnectionNeed } from "../../state/connections";
import type { ConnectionGuideReason } from "./connection-guide";

/** Chat-settings tabs (kept in sync with chat-settings.ts). */
export type ChatSettingsTab = "general" | "images" | "history";

export type Overlay =
  | { kind: "settings"; tab?: SettingsTab }
  | { kind: "library"; library: LibraryKind }
  | { kind: "chat-settings"; tab?: ChatSettingsTab }
  | { kind: "chat-lorebook"; global: boolean }
  | { kind: "users" }
  | { kind: "history"; focus?: number }
  | { kind: "search"; chatId?: number; query?: string }
  | { kind: "connection-guide"; need: ConnectionNeed; reason: ConnectionGuideReason }
  | { kind: "context" }
  | { kind: "chat-state" }
  | { kind: "preview"; payload: PayloadPreview; text: string; sending: boolean };
