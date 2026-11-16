import { describe, expect, it } from "vitest";
import {
  advancedFromChat,
  defaultChatDraft,
  draftFromChat,
  mergeChat,
  splitParams,
  validateChatDraft,
} from "./chat-options";

describe("chat option helpers", () => {
  it("splits params.chat from other sections", () => {
    const { chat, other } = splitParams({ chat: { temperature: 0.5 }, top_k: 9 });
    expect(chat).toEqual({ temperature: 0.5 });
    expect(other).toEqual({ top_k: 9 });
  });

  it("keeps unmanaged chat keys advanced", () => {
    const advanced = advancedFromChat({
      temperature: 0.7,
      max_tokens: 100,
      request_json: { x: 1 },
      request_reasoning: true,
      path: "/v1/chat/completions",
      stop: ["END"],
    });
    expect(advanced).toEqual({ path: "/v1/chat/completions", stop: ["END"] });
  });

  it("reads a draft including the modern max-token key", () => {
    const draft = draftFromChat({
      context_size: 32000,
      max_completion_tokens: 512,
      temperature: 0.6,
      top_p: 0.9,
      top_k: 40,
      reasoning_effort: "high",
      request_reasoning: true,
    });
    expect(draft.context_size).toBe(32000);
    expect(draft.max_response).toBe(512);
    expect(draft.max_key).toBe("max_completion_tokens");
    expect(draft.temperature).toBe(0.6);
    expect(draft.reasoning_effort).toBe("high");
    expect(draft.request_reasoning).toBe(true);
  });

  it("prefers max_tokens when both are present", () => {
    const draft = draftFromChat({ max_tokens: 128, max_completion_tokens: 256 });
    expect(draft.max_key).toBe("max_tokens");
    expect(draft.max_response).toBe(128);
  });

  it("reads reasoning token bounds and extended effort values", () => {
    const draft = draftFromChat({
      reasoning_effort: "xhigh",
      reasoning_min_tokens: 64,
      reasoning_max_tokens: 4096,
    });
    expect(draft.reasoning_effort).toBe("xhigh");
    expect(draft.reasoning_min_tokens).toBe(64);
    expect(draft.reasoning_max_tokens).toBe(4096);
  });

  it("merges reasoning token bounds and effort", () => {
    const draft = {
      ...defaultChatDraft(),
      reasoning_effort: "minimal" as const,
      reasoning_min_tokens: 32,
      reasoning_max_tokens: 512,
    };
    const chat = mergeChat(draft, {});
    expect(chat).toEqual({
      reasoning_effort: "minimal",
      reasoning_min_tokens: 32,
      reasoning_max_tokens: 512,
    });
  });

  it("merges only set values and preserves advanced keys", () => {
    const draft = { ...defaultChatDraft(), temperature: 0, top_p: 0.8, top_k: 50 };
    const chat = mergeChat(draft, { path: "/chat", stop: ["X"] }, { seed: 1 });
    expect(chat).toEqual({
      path: "/chat",
      stop: ["X"],
      temperature: 0,
      top_p: 0.8,
      top_k: 50,
      request_json: { seed: 1 },
    });
    expect(chat).not.toHaveProperty("min_p");
    expect(chat).not.toHaveProperty("request_reasoning");
  });

  it("switches the max-token key and never keeps both", () => {
    const base = {
      ...defaultChatDraft(),
      max_response: 1024,
      max_key: "max_tokens" as const,
    };
    const classic = mergeChat(base, {});
    expect(classic.max_tokens).toBe(1024);
    expect(classic).not.toHaveProperty("max_completion_tokens");

    const modern = mergeChat({ ...base, max_key: "max_completion_tokens" }, { max_tokens: 99 });
    expect(modern.max_completion_tokens).toBe(1024);
    expect(modern).not.toHaveProperty("max_tokens");
  });

  it("omits request_json when the body editor is empty", () => {
    const chat = mergeChat({ ...defaultChatDraft(), request_reasoning: true }, {}, null);
    expect(chat.request_reasoning).toBe(true);
    expect(chat).not.toHaveProperty("request_json");
  });

  it("defaults streaming on and only stores the off switch", () => {
    expect(defaultChatDraft().stream).toBe(true);
    expect(draftFromChat({ stream: false }).stream).toBe(false);
    expect(draftFromChat({}).stream).toBe(true);
    expect(mergeChat(defaultChatDraft(), {})).not.toHaveProperty("stream");
    expect(mergeChat({ ...defaultChatDraft(), stream: false }, {})).toEqual({ stream: false });
  });

  it("validates the hard ranges", () => {
    expect(validateChatDraft({ ...defaultChatDraft(), temperature: 3 })).toContain("temperature");
    expect(validateChatDraft({ ...defaultChatDraft(), top_p: -0.1 })).toContain("top_p");
    expect(validateChatDraft({ ...defaultChatDraft(), frequency_penalty: -2.5 })).toContain(
      "frequency_penalty",
    );
    expect(validateChatDraft({ ...defaultChatDraft(), top_k: 1.5 })).toContain("top_k");
    expect(validateChatDraft({ ...defaultChatDraft(), context_size: -1 })).toContain("context size");
    expect(validateChatDraft({ ...defaultChatDraft(), reasoning_min_tokens: -1 })).toContain(
      "min reasoning tokens",
    );
    expect(
      validateChatDraft({ ...defaultChatDraft(), reasoning_min_tokens: 900, reasoning_max_tokens: 100 }),
    ).toContain("min reasoning tokens must be <= max reasoning tokens");
    expect(validateChatDraft({ ...defaultChatDraft(), temperature: 0.7 })).toBeNull();
  });
});
