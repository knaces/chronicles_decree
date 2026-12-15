// @vitest-environment happy-dom
// Focus return (ui-foundation.md F-21, P5 Phase 6): one opener per key, restored
// only while it is still mounted, and never overwritten by a remount.

import { afterEach, describe, expect, it } from "vitest";
import { forgetFocus, rememberFocus, resetFocusReturn, restoreFocus } from "./focus-return";

function button(label: string): HTMLButtonElement {
  const element = document.createElement("button");
  element.textContent = label;
  document.body.appendChild(element);
  return element;
}

afterEach(() => {
  resetFocusReturn();
  document.body.innerHTML = "";
});

describe("focus return", () => {
  it("restores focus to the remembered opener", () => {
    const opener = button("Open party");
    opener.focus();
    rememberFocus("window:party:1");

    const overlay = button("Window root");
    overlay.focus();
    expect(document.activeElement).toBe(overlay);

    restoreFocus("window:party:1");
    expect(document.activeElement).toBe(opener);
  });

  it("keeps the first opener when the key is remembered again", () => {
    const opener = button("Open party");
    opener.focus();
    rememberFocus("window:party:1");

    const overlay = button("Window root");
    overlay.focus();
    rememberFocus("window:party:1");

    restoreFocus("window:party:1");
    expect(document.activeElement).toBe(opener);
  });

  it("skips and forgets an opener that left the document", () => {
    const opener = button("Open party");
    opener.focus();
    rememberFocus("window:party:1");

    const survivor = button("Elsewhere");
    survivor.focus();
    opener.remove();

    expect(() => restoreFocus("window:party:1")).not.toThrow();
    expect(document.activeElement).toBe(survivor);

    // One shot either way: the stale entry is gone.
    const later = button("Later");
    later.focus();
    restoreFocus("window:party:1");
    expect(document.activeElement).toBe(later);
  });

  it("isolates keys", () => {
    const first = button("First");
    const second = button("Second");
    const third = button("Third");

    first.focus();
    rememberFocus("a");
    second.focus();
    rememberFocus("b");

    third.focus();
    restoreFocus("a");
    expect(document.activeElement).toBe(first);

    third.focus();
    restoreFocus("b");
    expect(document.activeElement).toBe(second);
  });

  it("forgets one key without focusing it", () => {
    const opener = button("Open party");
    opener.focus();
    rememberFocus("window:party:1");

    const overlay = button("Window root");
    overlay.focus();

    forgetFocus("window:party:1");
    restoreFocus("window:party:1");
    expect(document.activeElement).toBe(overlay);
  });
});
