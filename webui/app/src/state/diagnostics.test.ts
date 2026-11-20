import { describe, expect, it } from "vitest";
import { buildDiagnosticBundle, diagnosticFilename } from "./diagnostics";
import type { LogEntry } from "./log";

function logEntry(i: number): LogEntry {
  return { seq: i, ts: i, level: "info", source: "test", text: `line ${i}`, origin: "master" };
}

describe("diagnostic bundle", () => {
  it("maps the chat and trims the terminal tail", () => {
    const log = Array.from({ length: 250 }, (_, i) => logEntry(i));
    const bundle = buildDiagnosticBundle({
      system: { auth_mode: "multi", listen: "127.0.0.1", port: "8080", version: "0.1.0" },
      chat: {
        id: 7,
        name: "Night Watch",
        universe: "7L7_Mira",
        scenario: "Dawn",
        connection_id: 3,
        created_at: 0,
        last_activity: 0,
        turns: 12,
      },
      chatId: 7,
      context: null,
      jobs: [],
      capture: [],
      log,
      now: new Date("2026-11-20T01:02:03.000Z"),
    });

    expect(bundle.format).toBe("chronicles-diagnostics");
    expect(bundle.version).toBe(1);
    expect(bundle.created_at).toBe("2026-11-20T01:02:03.000Z");
    expect(bundle.chat).toEqual({
      id: 7,
      name: "Night Watch",
      universe: "7L7_Mira",
      scenario: "Dawn",
      connection_id: 3,
      turns: 12,
    });
    expect(bundle.terminal).toHaveLength(200);
    expect(bundle.terminal[0].text).toBe("line 50");
    expect(bundle.terminal[199].text).toBe("line 249");
  });

  it("omits the chat block on the landing page", () => {
    const bundle = buildDiagnosticBundle({
      system: null,
      chat: null,
      chatId: null,
      context: null,
      jobs: [],
      capture: [],
      log: [],
      now: new Date("2026-11-20T00:00:00.000Z"),
    });
    expect(bundle.chat).toBeNull();
    expect(bundle.system).toBeNull();
  });

  it("names the download from the timestamp", () => {
    expect(diagnosticFilename(new Date("2026-11-20T01:02:03.000Z"))).toBe(
      "chronicles-diagnostics-2026-11-20T01-02-03-000Z.json",
    );
  });
});
