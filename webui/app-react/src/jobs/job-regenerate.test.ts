// Image job Regenerate adapter (flow 9): posts the existing image regenerate
// route with the inherit body, merges the returned job into the one store, and
// invalidates the images query; guards chatless/image-less records and logs
// failures without a fake card.

import { afterEach, describe, expect, it, vi } from "vitest";
import { chatKeys } from "../chat/data/keys";
import { getChatQueryClient } from "../chat/data/query-client";
import { createFakeChatServer } from "../test/chat-server";
import { fakeJobView } from "../test/job-fixtures";
import { regenerateJob } from "./job-regenerate";
import { jobStore } from "./job-store";

function resetStore(): void {
  for (const id of [...jobStore.getState().order]) jobStore.remove(id);
}

afterEach(() => {
  resetStore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("regenerateJob", () => {
  it("posts the inherit body, merges the returned job, and invalidates images", async () => {
    const server = createFakeChatServer();
    vi.stubGlobal("fetch", server.fetch);
    const returned = fakeJobView({
      id: "job_new",
      chat_id: 1,
      kind: "image",
      image_id: 8,
      state: "queued",
      phase: "queued",
      created_at: 1_700_000_500,
    });
    server.route("/chats/1/images/7/regenerate", () => ({
      status: 202,
      body: { image: { id: 8 }, job: returned },
    }));
    const invalidate = vi.spyOn(getChatQueryClient(), "invalidateQueries");
    jobStore.mergeSnapshot([
      fakeJobView({
        id: "job_old",
        chat_id: 1,
        kind: "image",
        image_id: 7,
        state: "error",
        phase: "error",
        error: "provider lost",
        created_at: 1_700_000_100,
      }),
    ]);

    regenerateJob("job_old");

    await vi.waitFor(() =>
      expect(server.requests.some((request) => request.path === "/chats/1/images/7/regenerate")).toBe(
        true,
      ),
    );
    const post = server.requests.find(
      (request) => request.path === "/chats/1/images/7/regenerate",
    );
    expect(post?.method).toBe("POST");
    expect(post?.body).toEqual({});

    await vi.waitFor(() => expect(jobStore.getState().byId.job_new).toBeDefined());
    expect(jobStore.getState().byId.job_new?.imageId).toBe(8);
    expect(jobStore.getState().byId.job_new?.phase).toBe("queued");
    expect(jobStore.getState().byId.job_old?.phase).toBe("error");

    await vi.waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: chatKeys.images(1) }),
    );
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it("does nothing without a chat scope or an image id", async () => {
    const server = createFakeChatServer();
    vi.stubGlobal("fetch", server.fetch);
    jobStore.mergeSnapshot([
      fakeJobView({
        id: "job_entity",
        chat_id: 0,
        kind: "entity_image",
        image_id: 9,
        state: "done",
        phase: "done",
      }),
      fakeJobView({
        id: "job_no_image",
        chat_id: 1,
        kind: "image",
        state: "done",
        phase: "done",
      }),
    ]);

    regenerateJob("job_entity");
    regenerateJob("job_no_image");
    regenerateJob("job_missing");

    expect(server.requests).toHaveLength(0);
  });

  it("warns and leaves the store untouched when the route rejects", async () => {
    const server = createFakeChatServer();
    vi.stubGlobal("fetch", server.fetch);
    server.route("/chats/1/images/7/regenerate", () => ({
      status: 500,
      body: { error: "image connection is not configured", code: "not_configured" },
    }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const invalidate = vi.spyOn(getChatQueryClient(), "invalidateQueries");
    jobStore.mergeSnapshot([
      fakeJobView({
        id: "job_old",
        chat_id: 1,
        kind: "image",
        image_id: 7,
        state: "error",
        phase: "error",
      }),
    ]);

    regenerateJob("job_old");

    await vi.waitFor(() =>
      expect(server.requests.some((request) => request.path === "/chats/1/images/7/regenerate")).toBe(
        true,
      ),
    );
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    expect(jobStore.getState().order).toEqual(["job_old"]);
    expect(jobStore.getState().byId.job_old?.phase).toBe("error");
    expect(invalidate).not.toHaveBeenCalled();
  });
});
