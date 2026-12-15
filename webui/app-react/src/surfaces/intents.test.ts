// @vitest-environment happy-dom
// Cross-window intents (ui-remaining-surfaces.md 13 P5.3b row 14, D-19): the
// master applies a jump for its own chat and focuses, a popout publishes, and
// every target the master does not own is dropped without a word. The transport
// is faked, so the message path is asserted without a second window.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INTENT_TEXT_MAX } from "../host/sync";
import type { AppIntent, HostMessage } from "../host/sync";
import {
  insertComposer,
  installIntentHandler,
  isMasterDocument,
  openTurn,
  sendIntent,
} from "./intents";
import type { IntentTransport } from "./intents";
import { useDraftStore } from "../chat/composer/draft-store";
import { clearTurnJump, takeTurnJump } from "../chat/state/turn-jump";
import {
  rememberWorkspacePath,
  resetWorkspaceReturnPathForTests,
} from "../host/return-path";

interface FakeTransport {
  transport: IntentTransport;
  published: AppIntent[];
  subscribed(): number;
  deliver(message: HostMessage): void;
}

function fakeTransport(): FakeTransport {
  const handlers = new Set<(message: HostMessage) => void>();
  const published: AppIntent[] = [];
  return {
    published,
    transport: {
      subscribe(handler) {
        handlers.add(handler);
        return () => {
          handlers.delete(handler);
        };
      },
      publishIntent(intent) {
        published.push(intent);
      },
    },
    subscribed: () => handlers.size,
    deliver(message) {
      for (const handler of [...handlers]) handler(message);
    },
  };
}

function intent(overrides: Partial<AppIntent> = {}): HostMessage {
  return {
    type: "APP_INTENT",
    uiId: "react",
    sourceId: "popout",
    intent: "jump",
    chatId: 4,
    turnKey: "turn:9",
    ...overrides,
  };
}

function at(pathname: string): void {
  window.history.replaceState(null, "", pathname);
}

beforeEach(() => {
  clearTurnJump();
  resetWorkspaceReturnPathForTests();
  useDraftStore.setState({ byChat: {}, activeChat: null });
  at("/react/chat/4");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("sendIntent", () => {
  it("is a no-op before a transport is bound", () => {
    expect(() => sendIntent({ intent: "jump", chatId: 4 })).not.toThrow();
  });
});

describe("master document", () => {
  it("applies a jump for its own chat and focuses", () => {
    const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
    const fake = fakeTransport();
    const dispose = installIntentHandler(fake.transport);
    try {
      expect(isMasterDocument()).toBe(true);
      expect(fake.subscribed()).toBe(1);

      fake.deliver(intent());

      // Drain the same way the mounted stream does.
      expect(takeTurnJump(4)).toBe("turn:9");
      expect(focus).toHaveBeenCalledTimes(1);
    } finally {
      dispose();
    }
  });

  it("drops a jump for another chat, an unknown chat, and a malformed turn", () => {
    at("/react/chat/4");
    const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
    const fake = fakeTransport();
    const dispose = installIntentHandler(fake.transport);
    try {
      fake.deliver(intent({ chatId: 5 }));
      fake.deliver(intent({ chatId: 0 }));
      fake.deliver(intent({ chatId: -1 }));
      fake.deliver(intent({ chatId: undefined }));
      fake.deliver(intent({ turnKey: "orphan" }));
      fake.deliver(intent({ turnKey: undefined }));

      expect(takeTurnJump(4)).toBeNull();
      expect(focus).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it("drops a focus intent, the one kind with no consumer", () => {
    const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
    const fake = fakeTransport();
    const dispose = installIntentHandler(fake.transport);
    try {
      fake.deliver(intent({ intent: "focus" }));
      expect(takeTurnJump(4)).toBeNull();
      expect(focus).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it("appends an insert for its own chat and focuses once", () => {
    const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
    const fake = fakeTransport();
    const dispose = installIntentHandler(fake.transport);
    try {
      fake.deliver(intent({ intent: "insert", text: "note body" }));
      expect(useDraftStore.getState().byChat["4"]?.text).toBe("note body");
      expect(takeTurnJump(4)).toBeNull();
      expect(focus).toHaveBeenCalledTimes(1);
    } finally {
      dispose();
    }
  });

  it("appends behind the existing draft rather than replacing it", () => {
    vi.spyOn(window, "focus").mockImplementation(() => {});
    useDraftStore.getState().setText(4, "keep me");
    const fake = fakeTransport();
    const dispose = installIntentHandler(fake.transport);
    try {
      fake.deliver(intent({ intent: "insert", text: "note body" }));
      expect(useDraftStore.getState().byChat["4"]?.text).toBe("keep me\n\nnote body");
    } finally {
      dispose();
    }
  });

  it("drops an insert for another chat or with an unusable text", () => {
    const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
    const fake = fakeTransport();
    const dispose = installIntentHandler(fake.transport);
    try {
      fake.deliver(intent({ intent: "insert", text: "foreign", chatId: 5 }));
      fake.deliver(intent({ intent: "insert", text: "" }));
      fake.deliver(intent({ intent: "insert", text: "x".repeat(INTENT_TEXT_MAX + 1) }));
      fake.deliver(intent({ intent: "insert" }));

      expect(useDraftStore.getState().byChat["4"]).toBeUndefined();
      expect(focus).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it("reads the active chat from the remembered workspace route under an overlay", () => {
    at("/react/settings/images");
    rememberWorkspacePath("/chat/4");
    const fake = fakeTransport();
    const dispose = installIntentHandler(fake.transport);
    try {
      fake.deliver(intent());
      expect(takeTurnJump(4)).toBe("turn:9");
    } finally {
      dispose();
    }
  });

  it("jumps locally through openTurn without publishing", () => {
    const fake = fakeTransport();
    const dispose = installIntentHandler(fake.transport);
    try {
      openTurn(4, 9);
      expect(takeTurnJump(4)).toBe("turn:9");
      expect(fake.published).toEqual([]);
    } finally {
      dispose();
    }
  });

  it("inserts locally through insertComposer without publishing or focusing", () => {
    const focus = vi.spyOn(window, "focus").mockImplementation(() => {});
    const fake = fakeTransport();
    const dispose = installIntentHandler(fake.transport);
    try {
      insertComposer(4, "note body");
      expect(useDraftStore.getState().byChat["4"]?.text).toBe("note body");
      expect(fake.published).toEqual([]);
      expect(focus).not.toHaveBeenCalled();
    } finally {
      dispose();
    }
  });

  it("stops delivery and clears the transport on dispose", () => {
    const fake = fakeTransport();
    const dispose = installIntentHandler(fake.transport);
    dispose();
    expect(fake.subscribed()).toBe(0);

    sendIntent({ intent: "jump", chatId: 4, turnKey: "turn:9" });
    expect(fake.published).toEqual([]);
  });
});

describe("popout document", () => {
  it("publishes instead of applying", () => {
    at("/react/window/media?chat=4");
    const fake = fakeTransport();
    const dispose = installIntentHandler(fake.transport);
    try {
      expect(isMasterDocument()).toBe(false);
      expect(fake.subscribed()).toBe(0);

      openTurn(4, 9);
      expect(fake.published).toEqual([{ intent: "jump", chatId: 4, turnKey: "turn:9" }]);
      expect(takeTurnJump(4)).toBeNull();
    } finally {
      dispose();
    }
  });

  it("publishes an insert with its text instead of applying it", () => {
    at("/react/window/starred?chat=4");
    const fake = fakeTransport();
    const dispose = installIntentHandler(fake.transport);
    try {
      insertComposer(4, "note body");
      expect(fake.published).toEqual([{ intent: "insert", chatId: 4, text: "note body" }]);
      expect(useDraftStore.getState().byChat["4"]).toBeUndefined();
    } finally {
      dispose();
    }
  });
});
