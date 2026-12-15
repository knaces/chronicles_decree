// @vitest-environment happy-dom

import { describe, expect, it } from "vitest";
import {
  BOUND_LIMITS,
  EDITOR_CSS,
  EDITOR_CSS_ID,
  boundProps,
  boundStyle,
  ensureEditorStyles,
} from "./bounds";

describe("BOUND_LIMITS", () => {
  it("pins exactly three bounds", () => {
    expect(BOUND_LIMITS).toEqual({ form: 760, page: 960, fill: null });
  });
});

describe("boundStyle", () => {
  it("clamps form and page and leaves fill at 100%", () => {
    expect(boundStyle("form")).toEqual({
      width: "100%",
      maxWidth: "760px",
      marginInline: "auto",
    });
    expect(boundStyle("page").maxWidth).toBe("960px");
    expect(boundStyle("fill")).toEqual({
      width: "100%",
      maxWidth: "100%",
      marginInline: "auto",
    });
  });

  it("marks the bound on the element it is spread onto", () => {
    expect(boundProps("form")["data-ui-bound"]).toBe("form");
    expect(boundProps("page").style.maxWidth).toBe("960px");
    expect(boundProps("fill")["data-ui-bound"]).toBe("fill");
  });
});

describe("EDITOR_CSS", () => {
  it("declares the container query, the 760 breakpoint, both gutters, and prose", () => {
    expect(EDITOR_CSS).toContain("container-type");
    expect(EDITOR_CSS).toContain("data-ui-editor-root");
    expect(EDITOR_CSS).toContain("@container editor (min-width: 760px)");
    expect(EDITOR_CSS).toContain("padding-inline: 16px");
    expect(EDITOR_CSS).toContain("padding-inline: 24px");
    expect(EDITOR_CSS).toContain("64ch");
    expect(EDITOR_CSS).toContain("data-ui-action-region");
  });
});

describe("ensureEditorStyles", () => {
  it("injects exactly one element across repeated calls", () => {
    document.getElementById(EDITOR_CSS_ID)?.remove();
    ensureEditorStyles();
    ensureEditorStyles(document);
    ensureEditorStyles();

    const nodes = document.querySelectorAll(`#${EDITOR_CSS_ID}`);
    expect(nodes).toHaveLength(1);
    expect(nodes[0].textContent).toBe(EDITOR_CSS);
  });

  it("is a no-op when the element already exists", () => {
    const existing = document.getElementById(EDITOR_CSS_ID) as HTMLStyleElement | null;
    expect(existing).not.toBeNull();
    ensureEditorStyles();
    expect(document.querySelectorAll(`#${EDITOR_CSS_ID}`)).toHaveLength(1);
    expect(existing?.isConnected).toBe(true);
  });
});
