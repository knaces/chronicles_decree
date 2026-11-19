import { beforeEach, describe, expect, it, vi } from "vitest";

const listMock = vi.hoisted(() => vi.fn());

vi.mock("../api/client", () => ({ api: { connections: { list: listMock } } }));

import { connections, loadConnectionsFor } from "./connections";
import type { Connection } from "../api/types";

const sample = [
  { id: 1, type: "chat", name: "chat-model", api_id: 1 },
  { id: 2, type: "image", name: "image-target", api_id: 1 },
] as Connection[];

describe("connections reactor", () => {
  beforeEach(() => {
    listMock.mockReset();
    connections.invalidate();
  });

  it("shares one request between concurrent loads", async () => {
    listMock.mockResolvedValue({ connections: sample });
    const [chat, image] = await Promise.all([
      loadConnectionsFor("chat"),
      loadConnectionsFor("image"),
    ]);
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(chat.map((c) => c.id)).toEqual([1]);
    expect(image.map((c) => c.id)).toEqual([2]);
  });

  it("serves the cached list until invalidated", async () => {
    listMock.mockResolvedValue({ connections: sample });
    await loadConnectionsFor("chat");
    await loadConnectionsFor("chat");
    expect(listMock).toHaveBeenCalledTimes(1);
    await connections.reload();
    expect(listMock).toHaveBeenCalledTimes(2);
  });

  it("notifies subscribers on load and stops when they leave", async () => {
    listMock.mockResolvedValue({ connections: sample });
    const seen: number[] = [];
    const off = connections.subscribe((list) => seen.push(list.length));
    await vi.waitFor(() => expect(seen).toEqual([2]));
    off();
  });
});
