// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JobView } from "../../api/types";
import { ImageGallery, type GalleryOps } from "./ui-image-gallery";
import "./ui-image-gallery";

function job(state: JobView["state"], extra: Partial<JobView> = {}): JobView {
  return {
    id: "job-1",
    chat_id: 0,
    member: 0,
    kind: "entity_image",
    operation: "image",
    state,
    phase: state === "running" ? "rendering" : "queued",
    priority: 0,
    created_at: 1,
    ...extra,
  };
}

const refreshed = [{ file: "one.png", tags: ["generated"] }];

function mount(generate: GalleryOps["generate"]): ImageGallery {
  const el = document.createElement("image-gallery") as ImageGallery;
  el.images = [];
  el.imageUrl = (file) => `/images/${file}`;
  el.ops = {
    upload: vi.fn(async () => []),
    update: vi.fn(async () => []),
    remove: vi.fn(async () => []),
    primary: vi.fn(async () => []),
    generate,
  };
  document.body.appendChild(el);
  return el;
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("image-gallery Imagine", () => {
  it("polls to completion, refreshes, emits, and clears fields", async () => {
    vi.useFakeTimers();
    const start = vi.fn(async () => job("queued", { queue_position: 2 }));
    const poll = vi.fn(async (): Promise<JobView> => job("running"));
    poll.mockResolvedValueOnce(job("running")).mockResolvedValueOnce(job("done"));
    const refresh = vi.fn(async () => refreshed);
    const el = mount({ start, poll, refresh });
    await el.updateComplete;
    const changes: string[][] = [];
    el.addEventListener("gallery-change", (e) => {
      changes.push((e as CustomEvent<{ file: string }[]>).detail.map((i) => i.file));
    });

    el._imaginePrompt = "a moonlit harbor";
    el._imagineTags = "scene, alt";
    const generated = (el as unknown as { generate(): Promise<void> }).generate();
    await vi.advanceTimersByTimeAsync(0);
    await generated;
    await el.updateComplete;

    expect(start).toHaveBeenCalledWith({
      prompt: "a moonlit harbor",
      negative: "",
      style: "",
      tags: ["scene", "alt"],
    });
    expect(poll).toHaveBeenCalledWith("job-1");
    expect(el._generating?.state).toBe("running");
    expect(el._imaginePrompt).toBe("a moonlit harbor");

    await vi.advanceTimersByTimeAsync(1000);
    await el.updateComplete;

    expect(poll).toHaveBeenCalledTimes(2);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(el.images).toEqual(refreshed);
    expect(changes).toEqual([["one.png"]]);
    expect(el._generating).toBeNull();
    expect(el._imaginePrompt).toBe("");
    expect(el._imagineTags).toBe("");
  });

  it("keeps the request fields when the job fails", async () => {
    vi.useFakeTimers();
    const start = vi.fn(async () => job("queued"));
    const poll = vi.fn(async () =>
      job("error", { error: "provider denied the request" }),
    );
    const refresh = vi.fn(async () => []);
    const el = mount({ start, poll, refresh });
    await el.updateComplete;

    el._imaginePrompt = "a red fox";
    const generated = (el as unknown as { generate(): Promise<void> }).generate();
    await vi.advanceTimersByTimeAsync(0);
    await generated;
    await el.updateComplete;

    expect(el._generating).toBeNull();
    expect(el._error).toBe("provider denied the request");
    expect(el._imaginePrompt).toBe("a red fox");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("stops polling when the gallery disconnects", async () => {
    vi.useFakeTimers();
    const start = vi.fn(async () => job("queued"));
    const poll = vi.fn(async () => job("running"));
    const el = mount({ start, poll, refresh: vi.fn(async () => []) });
    await el.updateComplete;

    const generated = (el as unknown as { generate(): Promise<void> }).generate();
    await vi.advanceTimersByTimeAsync(0);
    await generated;
    expect(poll).toHaveBeenCalledTimes(1);

    el.remove();
    await vi.advanceTimersByTimeAsync(5000);
    expect(poll).toHaveBeenCalledTimes(1);
  });
});
