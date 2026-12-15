// The six chat-settings tabs, in IA order (ui-remaining-surfaces.md 13 P5.5
// D-6, contract row 9). One row per tab: id, label, icon, and the render that
// paints it inside the shell body. Every row renders -- the tab set is fixed at
// six, and a row id is also that tab's channel id, so the body can gate one tab
// on its own channel without a second lookup table.
//
// `createElement` keeps this a `.ts` module: it holds no JSX, only the row table.

import { createElement } from "react";
import type { ReactNode } from "react";
import {
  IconAdjustments,
  IconGauge,
  IconHistory,
  IconPhoto,
  IconRegex,
  IconUsers,
} from "@tabler/icons-react";
import type { DraftController } from "../../editor/draft-controller";
import { CompressionTab } from "./compression-tab";
import { GeneralTab } from "./general-tab";
import { HistoryTab } from "./history-tab";
import { ImagesTab } from "./images-tab";
import { PartyTab } from "./party-tab";
import { RegexTab } from "./regex-tab";

export type ChatSettingsTabId =
  | "general"
  | "party"
  | "images"
  | "history"
  | "regex"
  | "compression";

/** What one tab body receives: the chat, and the surface's one draft. */
export interface ChatTabProps {
  chatId: number;
  draft: DraftController;
}

export interface ChatTabRow {
  /** The tab id, and the channel id its body reads. */
  id: ChatSettingsTabId;
  label: string;
  icon: ReactNode;
  render(props: ChatTabProps): ReactNode;
}

/** The tab a `?tab=` value or the store falls back to. */
export const DEFAULT_CHAT_TAB: ChatSettingsTabId = "general";

const ICON_SIZE = 14;

export const CHAT_TAB_MAP: readonly ChatTabRow[] = [
  {
    id: "general",
    label: "General",
    icon: createElement(IconAdjustments, { size: ICON_SIZE }),
    render: (props) => createElement(GeneralTab, props),
  },
  {
    id: "party",
    label: "Party",
    icon: createElement(IconUsers, { size: ICON_SIZE }),
    render: (props) => createElement(PartyTab, props),
  },
  {
    id: "images",
    label: "Images",
    icon: createElement(IconPhoto, { size: ICON_SIZE }),
    render: (props) => createElement(ImagesTab, props),
  },
  {
    id: "history",
    label: "History",
    icon: createElement(IconHistory, { size: ICON_SIZE }),
    render: (props) => createElement(HistoryTab, props),
  },
  {
    id: "regex",
    label: "Regex",
    icon: createElement(IconRegex, { size: ICON_SIZE }),
    render: (props) => createElement(RegexTab, props),
  },
  {
    id: "compression",
    label: "Compression",
    icon: createElement(IconGauge, { size: ICON_SIZE }),
    render: (props) => createElement(CompressionTab, props),
  },
];

/** The section strip: every row, in IA order. */
export function renderedChatTabs(): readonly ChatTabRow[] {
  return CHAT_TAB_MAP;
}

/**
 * The row a stored tab id names. An unknown id (junk from an old link) falls
 * back to `general`: the strip and the active section never disagree.
 */
export function chatTabFor(id: string): ChatTabRow {
  const match = CHAT_TAB_MAP.find((row) => row.id === id);
  if (match !== undefined) return match;
  const fallback = CHAT_TAB_MAP.find((row) => row.id === DEFAULT_CHAT_TAB);
  if (fallback === undefined) {
    throw new Error("chat settings: the general tab is not registered");
  }
  return fallback;
}
