// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { installErrorBoundary } from "./error-boundary";
import type { ShellFault } from "./error-boundary";

let uninstall: (() => void) | null = null;

afterEach(() => {
  uninstall?.();
  uninstall = null;
});

describe("shell error boundary", () => {
  it("reports uncaught errors with their source", () => {
    const faults: ShellFault[] = [];
    uninstall = installErrorBoundary((fault) => faults.push(fault));
    window.dispatchEvent(
      new ErrorEvent("error", {
        error: new Error("render exploded"),
        message: "render exploded",
        filename: `${location.origin}/default/app.js`,
      }),
    );
    expect(faults).toHaveLength(1);
    expect(faults[0].message).toBe("render exploded");
    expect(faults[0].source).toContain("/default/app.js");
  });

  it("reports rejected promises", () => {
    const faults: ShellFault[] = [];
    uninstall = installErrorBoundary((fault) => faults.push(fault));
    const event = new Event("unhandledrejection") as PromiseRejectionEvent;
    Object.defineProperty(event, "reason", { value: new Error("job failed") });
    window.dispatchEvent(event);
    expect(faults.map((fault) => fault.message)).toEqual(["job failed"]);
    expect(faults[0].source).toBe("promise");
  });

  it("dedupes the same fault in a short window", () => {
    const faults: ShellFault[] = [];
    uninstall = installErrorBoundary((fault) => faults.push(fault));
    const err = new Error("looping render");
    for (let i = 0; i < 3; i++) {
      window.dispatchEvent(new ErrorEvent("error", { error: err, message: err.message, filename: "" }));
    }
    expect(faults).toHaveLength(1);
  });

  it("ignores errors from another origin", () => {
    const faults: ShellFault[] = [];
    uninstall = installErrorBoundary((fault) => faults.push(fault));
    window.dispatchEvent(
      new ErrorEvent("error", {
        error: new Error("extension noise"),
        message: "extension noise",
        filename: "https://example.invalid/extension.js",
      }),
    );
    expect(faults).toHaveLength(0);
  });

  it("ignores ResizeObserver loop notifications", () => {
    const faults: ShellFault[] = [];
    uninstall = installErrorBoundary((fault) => faults.push(fault));
    window.dispatchEvent(
      new ErrorEvent("error", {
        message: "ResizeObserver loop completed with undelivered notifications.",
        filename: "",
      }),
    );
    expect(faults).toHaveLength(0);
  });
});
