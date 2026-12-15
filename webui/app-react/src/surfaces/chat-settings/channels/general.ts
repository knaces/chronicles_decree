// The General channel (ui-remaining-surfaces.md 13 P5.5 D-5a-5). Value = the
// general block of the chat session; writer = one diff against the baseline the
// last `load()`/write adopted; Save = one `PATCH`.
//
// Two rules the diff exists for:
// - `scenario` is sent ONLY when it changed. A present scenario finalizes pending
//   drafts and resets `greeting_index` server-side (`settings.go:105-129`), so an
//   unconditional send would silently rewind the greeting on every save.
// - A blank name is never sent: the server falls back to the scenario, then the
//   universe, and an empty string is not a rename.
//
// Reset toggles is a draft edit, not a command (D-166): the tab writes three empty
// maps and the same Save sends them, which is the legacy "back to card defaults"
// payload (`chat-settings.ts:424-428`). Never a `clear` list: these maps carry the
// chat overrides directly.
//
// The write invalidates `chatKeys.session` and never adopts the response (C-13).

import type { QueryClient } from "@tanstack/react-query";
import type { DraftChannel } from "../../../editor/draft-controller";
import { deepEqual } from "../../../host/ui-state-client";
import { patchChatSettings, invalidateChatSettings } from "../../../chat/data/chat-settings";
import type { ChatSettingsPatch } from "../../../chat/data/chat-settings";
import type { ChatSessionInfo } from "../../../chat/data/wire";
import { getChatQueryClient } from "../../../chat/data/query-client";
import { loadChatSettingsSession } from "../chat-settings-queries";

/** The one channel id of this tab (`general.<field>` is a form path). */
export const GENERAL_CHANNEL = "general";

/** The general block: everything the General tab owns, and nothing else. */
export interface GeneralValue {
  name: string;
  scenario: string;
  connection_id: number;
  instructions: Record<string, boolean>;
  post_instructions: Record<string, boolean>;
  promptbook: Record<string, boolean>;
  promptbook_refs: string[];
}

/** The three toggle maps the reset and the mute toggles write. */
export type GeneralToggleMap = "instructions" | "post_instructions" | "promptbook";

function toggleMap(value: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) return out;
  for (const [name, flag] of Object.entries(value as Record<string, unknown>)) {
    if (typeof flag === "boolean") out[name] = flag;
  }
  return out;
}

function refList(value: unknown): string[] {
  const refs: string[] = [];
  if (!Array.isArray(value)) return refs;
  for (const entry of value) {
    if (typeof entry === "string" && entry !== "" && !refs.includes(entry)) refs.push(entry);
  }
  return refs;
}

/** The session row projected onto the general block. Total over junk. */
export function generalValueFrom(session: ChatSessionInfo): GeneralValue {
  return {
    name: typeof session.name === "string" ? session.name : "",
    scenario: typeof session.scenario === "string" ? session.scenario : "",
    connection_id:
      typeof session.connection_id === "number" && Number.isFinite(session.connection_id)
        ? session.connection_id
        : 0,
    instructions: toggleMap(session.instructions),
    post_instructions: toggleMap(session.post_instructions),
    promptbook: toggleMap(session.promptbook),
    promptbook_refs: refList(session.promptbook_refs),
  };
}

/**
 * The changed top-level keys only. `scenario` rides the same diff, so an
 * untouched picker never rewinds the greeting; `promptbook_refs` is compared as a
 * list (attach order matters for the prompt), the toggle maps as records.
 */
export function generalPatch(baseline: GeneralValue, next: GeneralValue): ChatSettingsPatch {
  const patch: ChatSettingsPatch = {};
  const name = next.name.trim();
  if (name !== "" && name !== baseline.name) patch.name = name;
  if (next.scenario !== baseline.scenario) patch.scenario = next.scenario;
  if (next.connection_id !== baseline.connection_id) patch.connection_id = next.connection_id;
  if (!deepEqual(next.instructions, baseline.instructions)) patch.instructions = next.instructions;
  if (!deepEqual(next.post_instructions, baseline.post_instructions)) {
    patch.post_instructions = next.post_instructions;
  }
  if (!deepEqual(next.promptbook, baseline.promptbook)) patch.promptbook = next.promptbook;
  if (!deepEqual(next.promptbook_refs, baseline.promptbook_refs)) {
    patch.promptbook_refs = next.promptbook_refs;
  }
  return patch;
}

/** The reset payload: three empty maps, exactly like the legacy reset. */
export function resetTogglesValue(value: GeneralValue): GeneralValue {
  return { ...value, instructions: {}, post_instructions: {}, promptbook: {} };
}

/**
 * One General channel per chat. The baseline lives in this closure: `load()`
 * captures it, a successful write advances it, and nothing else writes it -- so
 * the writer's diff never depends on `form.getInitialValues()` being in step with
 * the server echo.
 */
export function generalChannel(
  chatId: number,
  options: { client?: QueryClient } = {},
): DraftChannel<GeneralValue> {
  const client = options.client ?? getChatQueryClient();
  let baseline: GeneralValue | null = null;

  return {
    id: GENERAL_CHANNEL,
    async load() {
      const value = generalValueFrom(await loadChatSettingsSession(chatId));
      baseline = value;
      return { value, token: "" };
    },
    async writer(next) {
      const base = baseline ?? next;
      const patch = generalPatch(base, next);
      if (Object.keys(patch).length > 0) {
        await patchChatSettings(chatId, patch);
        // C-13: the echo has no `turns`; the session row is re-read, not adopted.
        await invalidateChatSettings(client, chatId);
      }
      baseline = next;
      return { value: next, token: "" };
    },
  };
}
