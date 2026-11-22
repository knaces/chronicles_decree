import { afterEach, describe, expect, it } from "vitest";
import { registerCommands, resetCommands, runCommand } from "./command-bus";

afterEach(() => resetCommands());

describe("command bus", () => {
  it("runs the first claiming handler and unregisters cleanly", () => {
    const seen: string[] = [];
    const off = registerCommands((command) => {
      seen.push(`first:${command.type}`);
      return command.type === "open-context";
    });
    registerCommands((command) => {
      seen.push(`second:${command.type}`);
      return true;
    });
    expect(runCommand({ type: "open-context" })).toBe(true);
    expect(seen).toEqual(["first:open-context"]);
    expect(runCommand({ type: "open-users" })).toBe(true);
    expect(seen).toEqual(["first:open-context", "first:open-users", "second:open-users"]);
    off();
    seen.length = 0;
    runCommand({ type: "open-users" });
    expect(seen).toEqual(["second:open-users"]);
  });

  it("reports unclaimed commands", () => {
    expect(runCommand({ type: "close-chat" })).toBe(false);
    registerCommands(() => false);
    expect(runCommand({ type: "close-chat" })).toBe(false);
  });
});
