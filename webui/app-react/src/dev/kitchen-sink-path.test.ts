// Dev route predicate (ui-chat-stream.md 9 A2.4): the sink is reachable at the
// root or under one UI folder segment, and nowhere deeper.

import { describe, expect, it } from "vitest";
import { isKitchenSinkPath } from "./kitchen-sink-path";

describe("isKitchenSinkPath", () => {
  it.each([
    "/dev/kitchen-sink",
    "/dev/kitchen-sink/",
    "/react/dev/kitchen-sink",
    "/react/dev/kitchen-sink/",
    "/default/dev/kitchen-sink",
    "/default/dev/kitchen-sink/",
    "//dev//kitchen-sink//",
    "/react//dev/kitchen-sink/",
  ])("accepts %s", (pathname) => {
    expect(isKitchenSinkPath(pathname)).toBe(true);
  });

  it.each([
    "",
    "/",
    "/dev",
    "/dev/",
    "/dev/kitchen",
    "/dev/kitchen-sink-extra",
    "/dev/kitchen-sink/sub",
    "/chat/dev/kitchen-sink",
    "/react/kitchen-sink",
    "/react/dev",
    "/unknown/dev/kitchen-sink",
    "/react/default/dev/kitchen-sink",
  ])("rejects %s", (pathname) => {
    expect(isKitchenSinkPath(pathname)).toBe(false);
  });
});
