// The remembered workspace route: settings paths never become their own Close
// target, and the default is `/` rather than a history pop.

import { beforeEach, describe, expect, it } from "vitest";
import {
  rememberWorkspacePath,
  resetWorkspaceReturnPathForTests,
  workspaceReturnPath,
} from "./return-path";

beforeEach(() => {
  resetWorkspaceReturnPathForTests();
});

describe("workspace return path", () => {
  it("defaults to `/`", () => {
    expect(workspaceReturnPath()).toBe("/");
  });

  it("records the last non-settings router-space path", () => {
    rememberWorkspacePath("/chat/5");
    expect(workspaceReturnPath()).toBe("/chat/5");
    rememberWorkspacePath("/");
    expect(workspaceReturnPath()).toBe("/");
  });

  it("ignores settings paths and empty input", () => {
    rememberWorkspacePath("/chat/5");
    rememberWorkspacePath("/settings/defaults");
    rememberWorkspacePath("");
    expect(workspaceReturnPath()).toBe("/chat/5");
  });
});
