import { describe, expect, it, vi } from "vitest";
import { CHANNEL_PREFIX, HostSync, INTENT_TEXT_MAX, channelName, newSourceId } from "./sync";
import type { HostChannel, HostMessage } from "./sync";

interface FakeChannel extends HostChannel {
  name: string;
  sent: unknown[];
  closed: boolean;
}

function makeChannel(name: string): FakeChannel {
  const channel: FakeChannel = {
    name,
    sent: [],
    closed: false,
    onmessage: null,
    postMessage: (message) => {
      channel.sent.push(message);
    },
    close: () => {
      channel.closed = true;
    },
  };
  return channel;
}

function setup(sourceId = "self") {
  const channels: FakeChannel[] = [];
  const sync = new HostSync({
    uiId: "react",
    sourceId,
    createChannel: (name) => {
      const channel = makeChannel(name);
      channels.push(channel);
      return channel;
    },
  });
  const channel = channels[0];
  const handler = vi.fn();
  const unsubscribe = sync.subscribe(handler);
  return { sync, channel, handler, unsubscribe };
}

function deliver(channel: FakeChannel, data: unknown): void {
  channel.onmessage?.({ data });
}

describe("channelName", () => {
  it("prefixes the ui id", () => {
    expect(CHANNEL_PREFIX).toBe("chronicles-decree");
    expect(channelName("react")).toBe("chronicles-decree.react");
  });
});

describe("newSourceId", () => {
  it("returns a distinct id", () => {
    expect(newSourceId()).not.toBe(newSourceId());
  });
});

describe("HostSync publishing", () => {
  it("opens the per-ui channel and stamps the envelope", () => {
    const { sync, channel } = setup("self");
    expect(channel.name).toBe("chronicles-decree.react");
    sync.publishStateChanged({ namespace: "theme", key: "active", scope: "ui", revision: 3 });
    sync.publishPopoutOpened("party:5");
    expect(channel.sent).toEqual([
      {
        type: "UI_STATE_CHANGED",
        uiId: "react",
        sourceId: "self",
        namespace: "theme",
        key: "active",
        scope: "ui",
        revision: 3,
      },
      { type: "POPOUT_OPENED", uiId: "react", sourceId: "self", key: "party:5" },
    ]);
  });
});

describe("HostSync receiving", () => {
  it("delivers a remote state change with its address fields", () => {
    const { channel, handler } = setup();
    const message: HostMessage = {
      type: "UI_STATE_CHANGED",
      uiId: "react",
      namespace: "theme",
      key: "active",
      scope: "ui",
      revision: 9,
      sourceId: "remote",
    };
    deliver(channel, message);
    expect(handler).toHaveBeenCalledWith(message);
  });

  it("drops its own echo", () => {
    const { sync, channel, handler } = setup("self");
    sync.publishStateChanged({ namespace: "theme", key: "active", scope: "ui", revision: 1 });
    deliver(channel, channel.sent[0]);
    expect(handler).not.toHaveBeenCalled();
  });

  it("drops a foreign ui id", () => {
    const { channel, handler } = setup();
    deliver(channel, { type: "POPOUT_CLOSED", uiId: "other", key: "party", sourceId: "remote" });
    expect(handler).not.toHaveBeenCalled();
  });

  it("drops malformed payloads", () => {
    const { channel, handler } = setup();
    for (const payload of [
      null,
      "nope",
      42,
      {},
      { type: "UI_STATE_CHANGED", uiId: "react" },
      { type: "UI_STATE_CHANGED", uiId: "react", namespace: "theme", key: "active", scope: "ui", revision: "1", sourceId: "remote" },
      { type: "POPOUT_CLOSED", uiId: "react", sourceId: "remote" },
      { type: "UNKNOWN", uiId: "react", key: "party", sourceId: "remote" },
    ]) {
      deliver(channel, payload);
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it("stops delivery after unsubscribe", () => {
    const { channel, handler, unsubscribe } = setup();
    const message: HostMessage = { type: "POPOUT_CLOSE_REQUEST", uiId: "react", key: "party:5", sourceId: "remote" };
    deliver(channel, message);
    expect(handler).toHaveBeenCalledTimes(1);
    unsubscribe();
    deliver(channel, message);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("closes the channel and stops posting", () => {
    const { sync, channel, handler } = setup();
    sync.close();
    expect(channel.closed).toBe(true);
    expect(channel.onmessage).toBeNull();
    sync.publishPopoutClosed("party");
    expect(channel.sent).toHaveLength(0);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("HostSync intents", () => {
  it("publishes an APP_INTENT with the envelope and its ids", () => {
    const { sync, channel } = setup("self");
    sync.publishIntent({ intent: "jump", chatId: 4, turnKey: "turn:9" });
    expect(channel.sent).toEqual([
      {
        type: "APP_INTENT",
        uiId: "react",
        sourceId: "self",
        intent: "jump",
        chatId: 4,
        turnKey: "turn:9",
      },
    ]);
  });

  it("delivers a remote intent", () => {
    const { channel, handler } = setup();
    const message: HostMessage = {
      type: "APP_INTENT",
      uiId: "react",
      sourceId: "remote",
      intent: "focus",
      chatId: 4,
    };
    deliver(channel, message);
    expect(handler).toHaveBeenCalledWith(message);
  });

  it("drops its own intent echo", () => {
    const { sync, channel, handler } = setup("self");
    sync.publishIntent({ intent: "jump", chatId: 4, turnKey: "turn:9" });
    deliver(channel, channel.sent[0]);
    expect(handler).not.toHaveBeenCalled();
  });

  it("rejects an unknown kind or a mistyped payload", () => {
    const { channel, handler } = setup();
    for (const payload of [
      { type: "APP_INTENT", uiId: "react", sourceId: "remote" },
      { type: "APP_INTENT", uiId: "react", sourceId: "remote", intent: "explode" },
      { type: "APP_INTENT", uiId: "react", sourceId: "remote", intent: "jump", chatId: "4" },
      { type: "APP_INTENT", uiId: "react", sourceId: "remote", intent: "jump", turnKey: 9 },
      { type: "APP_INTENT", uiId: "react", intent: "jump", chatId: 4 },
    ]) {
      deliver(channel, payload);
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it("accepts an insert carrying a non-empty bounded text", () => {
    const { channel, handler } = setup();
    const text = "x".repeat(INTENT_TEXT_MAX);
    deliver(channel, {
      type: "APP_INTENT",
      uiId: "react",
      sourceId: "remote",
      intent: "insert",
      chatId: 4,
      text,
    });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0][0]).toMatchObject({ intent: "insert", chatId: 4, text });
  });

  it("drops an insert with a missing, empty, mistyped, or oversized text", () => {
    const { channel, handler } = setup();
    for (const text of [undefined, "", 7, "x".repeat(INTENT_TEXT_MAX + 1)]) {
      deliver(channel, {
        type: "APP_INTENT",
        uiId: "react",
        sourceId: "remote",
        intent: "insert",
        chatId: 4,
        text,
      });
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it("keeps jump and focus text-free", () => {
    const { channel, handler } = setup();
    deliver(channel, {
      type: "APP_INTENT",
      uiId: "react",
      sourceId: "remote",
      intent: "jump",
      chatId: 4,
      turnKey: "turn:9",
      text: "stray",
    });
    deliver(channel, {
      type: "APP_INTENT",
      uiId: "react",
      sourceId: "remote",
      intent: "focus",
      chatId: 4,
      text: "stray",
    });
    expect(handler).not.toHaveBeenCalled();

    deliver(channel, {
      type: "APP_INTENT",
      uiId: "react",
      sourceId: "remote",
      intent: "jump",
      chatId: 4,
      turnKey: "turn:9",
    });
    expect(handler).toHaveBeenCalledTimes(1);
  });
});
