import { describe, expect, it } from "vitest";
import { defaultsSource } from "./defaults";
import type { Defaults } from "../api/types";

function defaults(sources: Record<string, string>): Defaults {
  return { app: { port: 8080, listen: "127.0.0.1" }, user: {}, sources };
}

describe("defaultsSource", () => {
  it("finds the exact key first", () => {
    const d = defaults({ "user.image.prompt": "metadata/override.json" });
    expect(defaultsSource(d, "user.image.prompt")).toBe("metadata/override.json");
  });

  it("walks up to the nearest labeled group", () => {
    const d = defaults({ "user.image": "defines/instructions.json" });
    expect(defaultsSource(d, "user.image.textgen_pre")).toBe("defines/instructions.json");
    expect(defaultsSource(defaults({ user: "configs/scroll.json" }), "user.scroll.budget")).toBe(
      "configs/scroll.json",
    );
  });

  it("returns an empty label without provenance", () => {
    expect(defaultsSource(null, "user.image")).toBe("");
    expect(defaultsSource(defaults({}), "app.port")).toBe("");
  });
});
