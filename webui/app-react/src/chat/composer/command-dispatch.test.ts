import { describe, expect, it, vi } from "vitest";
import { commandRequest, dispatchCommand, parseCommand } from "./command-dispatch";
import { fakeJobView } from "../../test/job-fixtures";

describe("parseCommand", () => {
  it("takes a leading token and keeps the arguments", () => {
    expect(parseCommand("/image a red fox")).toEqual({
      name: "image",
      token: "/image",
      rest: "a red fox",
      text: "/image a red fox",
    });
    expect(parseCommand("/party")?.name).toBe("party");
    expect(parseCommand("/db get back=0 field=summary")?.rest).toBe("get back=0 field=summary");
  });

  it("accepts the lowercase token only at the start of the draft", () => {
    expect(parseCommand("/IMG free")?.name).toBe("img");
    expect(parseCommand("/images a fox")).toBeNull();
    expect(parseCommand("see /img free")).toBeNull();
    expect(parseCommand("/unknown token")).toBeNull();
    expect(parseCommand("plain text")).toBeNull();
  });
});

describe("commandRequest", () => {
  it("maps the four dispatchable commands to their endpoints", () => {
    const image = parseCommand("/image a red fox");
    const img = parseCommand("/img env");
    const party = parseCommand("/party");
    const db = parseCommand("/db get back=0 field=summary");
    if (!image || !img || !party || !db) throw new Error("fixture parse failed");

    // `/image` is raw mode: no history, no prompt-writing model (image.go:79).
    expect(commandRequest(3, image, "req-1")).toEqual({
      path: "/chats/3/images",
      body: { prompt: "a red fox", mode: "raw", request_id: "req-1" },
      kind: "image",
    });
    // `/img` omits `mode` so the text model writes the description.
    expect(commandRequest(3, img, "req-1")).toEqual({
      path: "/chats/3/images",
      body: { prompt: "env", request_id: "req-1" },
      kind: "image",
    });
    expect(commandRequest(3, party, "req-1")).toEqual({
      path: "/chats/3/party/generate",
      body: { request_id: "req-1" },
      kind: "party",
    });
    expect(commandRequest(3, db, "req-1")).toEqual({
      path: "/chats/3/db",
      body: { command: "/db get back=0 field=summary" },
      kind: null,
    });
  });

  it("never posts the same images body for /image and /img", () => {
    const image = parseCommand("/image a red fox");
    const img = parseCommand("/img a red fox");
    if (!image || !img) throw new Error("fixture parse failed");
    const rawBody = commandRequest(1, image)?.body;
    const twoStepBody = commandRequest(1, img)?.body;
    expect(rawBody).toEqual({ prompt: "a red fox", mode: "raw" });
    expect(twoStepBody).toEqual({ prompt: "a red fox" });
    expect(twoStepBody).not.toHaveProperty("mode");
    expect(rawBody).not.toEqual(twoStepBody);
  });

  it("returns null for the two commands with no endpoint", () => {
    const search = parseCommand("/search dragon");
    const roll = parseCommand("/roll d20");
    if (!search || !roll) throw new Error("fixture parse failed");
    expect(commandRequest(1, search)).toBeNull();
    expect(commandRequest(1, roll)).toBeNull();
  });
});

describe("dispatchCommand", () => {
  it("posts the image command in raw mode and surfaces the returned job", async () => {
    const post = vi.fn(async () => ({
      image: { id: 9, url: "/chats/1/images/9" },
      job: fakeJobView({ id: "job_img", chat_id: 1, kind: "image" }),
    }));
    const command = parseCommand("/image a red fox");
    if (!command) throw new Error("fixture parse failed");

    const outcome = await dispatchCommand(1, command, { requestId: "req-9", post });
    expect(post).toHaveBeenCalledWith("/chats/1/images", {
      prompt: "a red fox",
      mode: "raw",
      request_id: "req-9",
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.job?.id).toBe("job_img");
    expect(outcome.imageUrl).toBe("/chats/1/images/9");
  });

  it("posts the img command without a mode", async () => {
    const post = vi.fn(async () => ({ job: fakeJobView({ id: "job_img2", kind: "image" }) }));
    const command = parseCommand("/img env");
    if (!command) throw new Error("fixture parse failed");
    await dispatchCommand(1, command, { requestId: "req-i", post });
    expect(post).toHaveBeenCalledWith("/chats/1/images", {
      prompt: "env",
      request_id: "req-i",
    });
  });

  it("posts the party command with only the request id", async () => {
    const post = vi.fn(async () => ({ job: fakeJobView({ id: "job_party", kind: "party" }) }));
    const command = parseCommand("/party");
    if (!command) throw new Error("fixture parse failed");
    const outcome = await dispatchCommand(2, command, { requestId: "req-2", post });
    expect(post).toHaveBeenCalledWith("/chats/2/party/generate", { request_id: "req-2" });
    expect(outcome.job?.id).toBe("job_party");
  });

  it("posts the db command with the full command line", async () => {
    const post = vi.fn(async () => ({ ok: true }));
    const command = parseCommand("/db get back=0 field=summary");
    if (!command) throw new Error("fixture parse failed");
    const outcome = await dispatchCommand(2, command, { post });
    expect(post).toHaveBeenCalledWith("/chats/2/db", {
      command: "/db get back=0 field=summary",
    });
    expect(outcome.ok).toBe(true);
    expect(outcome.job).toBeUndefined();
  });

  it("refuses /search and /roll without any request", async () => {
    const post = vi.fn(async () => ({}));
    for (const text of ["/search dragon", "/roll d20"]) {
      const command = parseCommand(text);
      if (!command) throw new Error("fixture parse failed");
      const outcome = await dispatchCommand(1, command, { post });
      expect(outcome.ok).toBe(false);
      expect(outcome.reason).toBe("unavailable");
      expect(outcome.error).toContain("not available yet");
    }
    expect(post).not.toHaveBeenCalled();
  });

  it("refuses an empty image prompt without a request", async () => {
    const post = vi.fn(async () => ({}));
    const command = parseCommand("/image");
    if (!command) throw new Error("fixture parse failed");
    const outcome = await dispatchCommand(1, command, { post });
    expect(outcome.ok).toBe(false);
    expect(outcome.reason).toBe("empty");
    expect(post).not.toHaveBeenCalled();
  });
});
