// Quick-action chips (ui-composer-jobs.md C-4, A-5).
// The same data as the slash menu, rendered as chip-like toolbar items in row
// 2. A chip inserts at the caret; a chip named in `sendImmediately` commits
// through the composer's one `commit()` path, so it inherits Stop & Send and
// the confirm. There is no per-quick-reply server flag (A-5).

import { IconBolt } from "@tabler/icons-react";
import type { ToolbarItem } from "../../shell/overflow-toolbar";
import type { QuickReplyOption } from "./use-composer-data";

/** Row-2 chips before the overflow list takes over. */
export const QUICK_ACTION_LIMIT = 6;

export function isSendImmediately(names: readonly string[], name: string): boolean {
  return names.includes(name);
}

export interface QuickActionOptions {
  quickReplies: readonly QuickReplyOption[];
  sendImmediately: readonly string[];
  onInsert(reply: QuickReplyOption): void;
  onSendNow(reply: QuickReplyOption): void;
  limit?: number;
}

/**
 * Tier 1: the chips collapse before mode/connection and after the required
 * group, which is the C-1 priority for row 2. Hidden replies are simply not
 * built, so the toolbar never measures a phantom item.
 */
export function buildQuickActionItems(options: QuickActionOptions): ToolbarItem[] {
  const limit = Math.max(0, Math.trunc(options.limit ?? QUICK_ACTION_LIMIT));
  const items: ToolbarItem[] = [];
  for (const reply of options.quickReplies.slice(0, limit)) {
    const immediate = isSendImmediately(options.sendImmediately, reply.name);
    const shortcut = reply.shortcut ?? reply.name;
    items.push({
      id: `quick:${reply.name}`,
      tier: 1,
      icon: <IconBolt size={14} stroke={1.5} />,
      label: reply.name,
      compactLabel: shortcut,
      shortcut: reply.shortcut,
      onSelect: () => {
        if (immediate) options.onSendNow(reply);
        else options.onInsert(reply);
      },
    });
  }
  return items;
}
