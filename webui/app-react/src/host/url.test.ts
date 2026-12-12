import { describe, expect, it } from "vitest";
import {
  canWriteHistory,
  chatPath,
  isPopoutPath,
  libraryPath,
  normalizeLegacyRoute,
  settingsPath,
  uiBasePath,
  windowPath,
} from "./url";

describe("path builders", () => {
  it("builds the grammar from ui-host.md section 7", () => {
    expect(uiBasePath("react")).toBe("/react");
    expect(chatPath("react", 5)).toBe("/react/chat/5");
    expect(chatPath("react", "abc")).toBe("/react/chat/abc");
    expect(windowPath("react", "party")).toBe("/react/window/party");
    expect(windowPath("react", "party", { chat: 5 })).toBe("/react/window/party?chat=5");
    expect(windowPath("react", "party", { chat: 5, tab: "log" })).toBe("/react/window/party?chat=5&tab=log");
    expect(windowPath("react", "party", { chat: 5, turn: "3" })).toBe("/react/window/party?chat=5&turn=3");
    expect(settingsPath("react", "theme")).toBe("/react/settings/theme");
    expect(libraryPath("react", "lore")).toBe("/react/library/lore");
  });
});

describe("popout history ownership", () => {
  it("flags only /<ui>/window/... as popout paths", () => {
    expect(isPopoutPath("/react/window/party", "react")).toBe(true);
    expect(isPopoutPath("/react/window/party/x", "react")).toBe(true);
    expect(isPopoutPath("/react/chat/5", "react")).toBe(false);
    expect(isPopoutPath("/react/", "react")).toBe(false);
    expect(isPopoutPath("/other/window/party", "react")).toBe(false);
  });

  it("keeps canWriteHistory the inverse of isPopoutPath", () => {
    expect(canWriteHistory("/react/chat/5", "react")).toBe(true);
    expect(canWriteHistory("/react/window/party", "react")).toBe(false);
  });
});

function normalize(path: string, uiId = "react"): string | null {
  return normalizeLegacyRoute(new URL(path, "https://host.test"), uiId);
}

describe("normalizeLegacyRoute", () => {
  it("rewrites ?chat=<id> into the chat route", () => {
    expect(normalize("/react/?chat=5")).toBe("/react/chat/5");
    expect(normalize("/react?chat=5")).toBe("/react/chat/5");
  });

  it("rewrites ?landing=1 to the ui root", () => {
    expect(normalize("/react/?landing=1")).toBe("/react/");
  });

  it("drops ?window=<kind> because the surface registry owns the mapping", () => {
    expect(normalize("/react/?window=party")).toBe("/react/");
    expect(normalize("/react/chat/5?window=party")).toBe("/react/chat/5");
  });

  it("keeps chat and drops window when both are present", () => {
    expect(normalize("/react/?chat=5&window=party")).toBe("/react/chat/5");
  });

  it("strips every legacy param from the surviving search", () => {
    expect(normalize("/react/?chat=5&tab=log")).toBe("/react/chat/5");
    expect(normalize("/react/chat/5?turn=2&window=party")).toBe("/react/chat/5");
    expect(normalize("/react/?chat=bad!id")).toBe("/react/");
  });

  it("preserves unknown params", () => {
    expect(normalize("/react/?window=party&sort=name")).toBe("/react/?sort=name");
    expect(normalize("/react/?chat=5&debug=1")).toBe("/react/chat/5?debug=1");
  });

  it("returns null when the url is already normalized", () => {
    expect(normalize("/react/chat/5")).toBeNull();
    expect(normalize("/react/")).toBeNull();
    expect(normalize("/react/settings/theme")).toBeNull();
  });

  it("returns null for paths outside the ui segment", () => {
    expect(normalize("/other/?chat=5")).toBeNull();
    expect(normalize("/?chat=5")).toBeNull();
  });

  it("is idempotent", () => {
    const once = normalize("/react/?chat=5&window=party&debug=1");
    expect(once).toBe("/react/chat/5?debug=1");
    expect(normalize(once as string)).toBeNull();
  });
});
