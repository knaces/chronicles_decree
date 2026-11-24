import { afterEach, describe, expect, it, vi } from "vitest";
import type { Connection } from "../../api/types";
import { api } from "../../api/client";
import { connections } from "../../state/connections";
import { GuidedCardForm } from "./guided-card-form";
import "./guided-card-form";

function chatConnection(): Connection {
  return {
    id: 1,
    name: "Guided chat",
    api_id: 1,
    type: "chat",
    config: { model: "mock" },
  } as Connection;
}

describe("guided-card-form", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("sends the brief with the chosen connection and emits the draft", async () => {
    vi.spyOn(connections, "subscribe").mockReturnValue(() => {});
    vi.spyOn(connections, "load").mockResolvedValue([chatConnection()]);
    const draft = vi.spyOn(api.guided, "card").mockResolvedValue({
      kind: "character",
      name: "Glass Harbor",
      character: { name: "Glass Harbor" } as never,
    });

    const el = document.createElement("guided-card-form") as GuidedCardForm;
    const captured: { name?: string } = {};
    el.addEventListener("guided-generated", (e: Event) => {
      captured.name = (e as CustomEvent<{ name: string }>).detail.name;
    });
    document.body.append(el);
    await el.updateComplete;
    await Promise.resolve();
    await el.updateComplete;

    el.brief = "a fog-bound harbor";
    await el.updateComplete;
    (el.shadowRoot?.querySelector(".primary") as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(draft).toHaveBeenCalledWith("character", "a fog-bound harbor", 1);
    expect(captured.name).toBe("Glass Harbor");
    el.remove();
  });
});
