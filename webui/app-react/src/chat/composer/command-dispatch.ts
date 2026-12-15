// Leading-command dispatch (ui-composer-jobs.md P2-5, C-6).
// A `/token` at the start of the draft wins the send: it is not a composer
// mode, because commands carry arguments a mode enum cannot express. This
// module owns the token parse and the three endpoint mappings; the send
// controller owns attempt bookkeeping and failure classification.
//
// `/image` and `/img` share `POST /chats/{id}/images` but are not the same
// request (`server/src/chat/image.go:59-84`): `/image` sends `mode: "raw"`,
// which skips history and the prompt-writing model and hands `prompt` straight
// to the image driver, while `/img` omits `mode` and takes the two-step path.
// `/party` -> `POST /chats/{id}/party/generate`; `/db` ->
// `POST /chats/{id}/db {command}`. `/search` and `/roll` have no endpoint in
// this phase: they are refused inline and the typed text is kept.

import { apiJSON } from "../../api/http";
import { isJobView } from "../../jobs/job-types";
import type { JobKind } from "../../jobs/job-types";
import type { JobView } from "../data/wire";

export const COMMAND_NAMES = ["image", "img", "party", "db", "search", "roll"] as const;
export type CommandName = (typeof COMMAND_NAMES)[number];

export interface ParsedCommand {
  name: CommandName;
  /** The token including the slash, lowercased (`/image`). */
  token: string;
  /** Everything after the token, trimmed; may be `""`. */
  rest: string;
  /** The full typed draft, kept so any failure restores exactly what was sent. */
  text: string;
}

export function isCommandName(value: string): value is CommandName {
  return (COMMAND_NAMES as readonly string[]).includes(value);
}

/** The leading token only: `/images` and `x /img` are plain text. */
export function parseCommand(text: string): ParsedCommand | null {
  const trimmed = text.trim();
  const match = /^\/([A-Za-z]+)(?:[ \t]+([\s\S]*))?$/.exec(trimmed);
  if (!match) return null;
  const name = match[1].toLowerCase();
  if (!isCommandName(name)) return null;
  return { name, token: `/${name}`, rest: (match[2] ?? "").trim(), text };
}

/** `null` for the two commands with no endpoint in this phase. */
export function commandRequest(
  chatId: number,
  command: ParsedCommand,
  requestId?: string,
): { path: string; body: Record<string, unknown>; kind: JobKind | null } | null {
  switch (command.name) {
    case "image":
    case "img": {
      const body: Record<string, unknown> = { prompt: command.rest };
      // `/image` is the raw driver call; `/img` leaves `mode` out so the text
      // model writes the description (image.go:78-84).
      if (command.name === "image") body.mode = "raw";
      if (requestId !== undefined) body.request_id = requestId;
      return { path: `/chats/${chatId}/images`, body, kind: "image" };
    }
    case "party": {
      const body: Record<string, unknown> = {};
      if (requestId !== undefined) body.request_id = requestId;
      return { path: `/chats/${chatId}/party/generate`, body, kind: "party" };
    }
    case "db":
      return {
        path: `/chats/${chatId}/db`,
        body: { command: command.text.trim() },
        kind: null,
      };
    case "search":
    case "roll":
      return null;
  }
}

export type CommandPost = (path: string, body: Record<string, unknown>) => Promise<unknown>;

const defaultPost: CommandPost = (path, body) => apiJSON<unknown>(path, { method: "POST", body });

export interface CommandOutcome {
  command: ParsedCommand;
  request: { path: string; body: Record<string, unknown>; kind: JobKind | null } | null;
  ok: boolean;
  reason?: "unavailable" | "empty";
  error?: string;
  job?: JobView;
  imageUrl?: string;
  result?: unknown;
}

function imageUrlOf(body: unknown): string {
  if (typeof body !== "object" || body === null) return "";
  const image = (body as Record<string, unknown>).image;
  if (typeof image !== "object" || image === null) return "";
  const url = (image as Record<string, unknown>).url;
  return typeof url === "string" ? url : "";
}

/**
 * Runs one parsed command. Throws `ApiError`/transport errors for the caller's
 * single classifier; every refusal is a returned outcome so no request fires.
 */
export async function dispatchCommand(
  chatId: number,
  command: ParsedCommand,
  options: { requestId?: string; post?: CommandPost } = {},
): Promise<CommandOutcome> {
  const request = commandRequest(chatId, command, options.requestId);
  if (!request) {
    return {
      command,
      request: null,
      ok: false,
      reason: "unavailable",
      error: `${command.token} is not available yet.`,
    };
  }
  if (request.kind === "image" && command.rest === "") {
    return {
      command,
      request: null,
      ok: false,
      reason: "empty",
      error: `Write a prompt after ${command.token}.`,
    };
  }

  const post = options.post ?? defaultPost;
  const response = await post(request.path, request.body);
  const body = typeof response === "object" && response !== null ? response : {};
  const job = isJobView((body as Record<string, unknown>).job)
    ? ((body as Record<string, unknown>).job as JobView)
    : undefined;
  const imageUrl = imageUrlOf(body);
  const outcome: CommandOutcome = { command, request, ok: true, result: response };
  if (job) outcome.job = job;
  if (imageUrl !== "") outcome.imageUrl = imageUrl;
  return outcome;
}
