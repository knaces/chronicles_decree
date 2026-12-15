// Guided validation and fit guards (ui-collections-guided.md 5.7): duplicate
// scenario names and the server-owned output cap.

import { describe, expect, it } from "vitest";
import type { UniverseCard } from "../../api/entities";
import { fitsGuidedContext, guidedFitWarning, scenarioNameError } from "./validate";

const CARD: UniverseCard = {
  name: "7L7_Harbor",
  instructions: [{ name: "core", instructions: "Keep moving." }],
  scenarios: [
    { name: "low_tide", instruction: "Fog." },
    { name: "high_tide", instruction: "Storm." },
  ],
};

describe("guided validation", () => {
  it("rejects empty and duplicate scenario names", () => {
    expect(scenarioNameError(CARD, "")).toContain("required");
    expect(scenarioNameError(CARD, "  ")).toContain("required");
    expect(scenarioNameError(CARD, "low_tide")).toContain("already used");
    expect(scenarioNameError(CARD, "low_tide ")).toContain("already used");
    expect(scenarioNameError(CARD, "new_scene")).toBeNull();
  });

  it("fits the payload plus the connection's output cap", () => {
    expect(fitsGuidedContext(1000, 32000)).toBe(true);
    expect(fitsGuidedContext(32000 - 1536, 32000, 1536)).toBe(true);
    expect(fitsGuidedContext(32000 - 1536 + 1, 32000, 1536)).toBe(false);
    expect(fitsGuidedContext(32000, 32000)).toBe(false);
    expect(fitsGuidedContext(999999, 0)).toBe(true);
  });

  it("renders the guard label from the server cap", () => {
    expect(guidedFitWarning(1536)).toContain("1,536");
    expect(guidedFitWarning(0)).not.toContain("4,096");
    expect(guidedFitWarning(0)).toContain("provider");
  });
});
