import { describe, expect, it, vi } from "vitest";
import { buildQuickActionItems, isSendImmediately, QUICK_ACTION_LIMIT } from "./quick-actions";
import type { QuickReplyOption } from "./use-composer-data";

const REPLIES: QuickReplyOption[] = [
  { name: "Greet", text: "Hello there.", shortcut: "/hi", position: 1 },
  { name: "Bow", text: "She bows.", shortcut: "/bow", position: 2 },
];

describe("buildQuickActionItems", () => {
  it("builds one tier-1 chip per quick reply", () => {
    const items = buildQuickActionItems({
      quickReplies: REPLIES,
      sendImmediately: [],
      onInsert: () => {},
      onSendNow: () => {},
    });
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({ id: "quick:Greet", tier: 1, label: "Greet" });
    expect(items[0]?.shortcut).toBe("/hi");
    expect(items[0]?.disabled).toBeUndefined();
  });

  it("inserts a plain chip and sends an immediate chip", () => {
    const onInsert = vi.fn();
    const onSendNow = vi.fn();
    const items = buildQuickActionItems({
      quickReplies: REPLIES,
      sendImmediately: ["Bow"],
      onInsert,
      onSendNow,
    });
    items[0]?.onSelect();
    items[1]?.onSelect();
    expect(onInsert).toHaveBeenCalledWith(REPLIES[0]);
    expect(onSendNow).toHaveBeenCalledWith(REPLIES[1]);
  });

  it("respects the chip limit", () => {
    const many = Array.from({ length: 10 }, (_, index) => ({
      name: `Reply ${index}`,
      text: "x",
      position: index,
    }));
    expect(
      buildQuickActionItems({
        quickReplies: many,
        sendImmediately: [],
        onInsert: () => {},
        onSendNow: () => {},
      }),
    ).toHaveLength(QUICK_ACTION_LIMIT);
  });
});

describe("isSendImmediately", () => {
  it("matches by name only", () => {
    expect(isSendImmediately(["Greet"], "Greet")).toBe(true);
    expect(isSendImmediately(["greet"], "Greet")).toBe(false);
  });
});
