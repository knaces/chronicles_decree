// The promptbook draft value and its two channels (ui-collections-guided.md 6.7,
// 7.2). One channel per selected name: an entity channel behind the row token
// (`updated_at` / `updated_at_token`) for a persisted entry, and a create
// channel (token `""`) for the pinned New row.
//
// The load is the list row, never a GET-by-name route, so a missing name is the
// gone state: both the load and the write refuse it, and no save ever recreates
// a deleted entry (6.1 upsert-route rule). A gone load surfaces as the draft's
// load error; a gone write surfaces as the footer's save Alert.

import { listPromptbook, putPromptbook } from "../../../api/entities";
import type { PromptbookEntry, PromptbookInput } from "../../../api/entities";
import { createChannel, entityChannel, tokenOf } from "../../../collections/channels";
import type { DraftChannel } from "../../../editor/draft-controller";
import type { CollectionSelection } from "../../../collections/selection";
import {
  PROMPTBOOK_KIND,
  PROMPTBOOK_NEW_ID,
  allScopes,
  promptbookRowId,
  scopeSelection,
} from "./rows";
import type { ScopeKey } from "./rows";

/** The editable shape of one promptbook entry; `name` is the channel identity. */
export interface PromptbookDraft {
  name: string;
  note: string;
  text: string;
  placement: "instruction" | "post";
  scope: ScopeKey[];
  created_by: string;
  version: string;
}

/**
 * The one inline gone-entity message. A 404-capable route would use the 404 rule
 * instead; `PUT /promptbook/{name}` is an upsert, so the list check is load-
 * bearing and this copy must say "discard", never "recreate".
 */
export const PROMPTBOOK_GONE =
  "This promptbook entry no longer exists. Discard your changes; saving will not recreate it.";

/** A new entry starts with every surface selected and an empty body. */
export function blankPromptbookDraft(): PromptbookDraft {
  return {
    name: "",
    note: "",
    text: "",
    placement: "instruction",
    scope: allScopes(),
    created_by: "",
    version: "",
  };
}

/** Server row -> editable draft; a missing placement is the static block. */
export function promptbookDraftOf(entry: PromptbookEntry): PromptbookDraft {
  return {
    name: entry.name,
    note: entry.note ?? "",
    text: entry.text,
    placement: entry.placement === "post" ? "post" : "instruction",
    scope: scopeSelection(entry.scope),
    created_by: entry.created_by ?? "",
    version: entry.version ?? "",
  };
}

/** Editable draft -> write body; the name stays in the URL, never the body. */
export function promptbookInputOf(draft: PromptbookDraft): PromptbookInput {
  return {
    text: draft.text,
    note: draft.note,
    placement: draft.placement,
    scope: scopeSelection(draft.scope),
    created_by: draft.created_by,
    version: draft.version,
  };
}

/** The channel id for a selection; `""` when the key is not a promptbook key. */
export function promptbookChannelId(surfaceId: string, selection: CollectionSelection): string {
  const id = promptbookRowId(selection);
  return id === null ? "" : `${surfaceId}#${PROMPTBOOK_KIND}:${id}`;
}

function textError(draft: PromptbookDraft): Record<string, string> | null {
  return draft.text.trim() === "" ? { text: "Text is required" } : null;
}

function createError(draft: PromptbookDraft): Record<string, string> | null {
  const errors: Record<string, string> = {};
  if (draft.name.trim() === "") errors.name = "Name is required";
  const body = textError(draft);
  if (body) Object.assign(errors, body);
  return Object.keys(errors).length > 0 ? errors : null;
}

async function findEntry(name: string): Promise<PromptbookEntry | undefined> {
  const entries = await listPromptbook();
  return entries.find((entry) => entry.name === name);
}

/**
 * Channels for one selection: `[]` for no row, a create channel for the New row,
 * else the entity channel. The writer re-reads the list first so a deleted entry
 * is a hard error instead of an upsert that resurrects it.
 */
export function promptbookChannels(
  surfaceId: string,
  selection: CollectionSelection,
): DraftChannel<unknown>[] {
  const id = promptbookRowId(selection);
  if (id === null) return [];
  const channelId = promptbookChannelId(surfaceId, selection);
  if (id === PROMPTBOOK_NEW_ID) {
    return [
      createChannel<PromptbookDraft>({
        id: channelId,
        empty: blankPromptbookDraft(),
        validate: createError,
        async write(next) {
          const saved = await putPromptbook(next.name.trim(), promptbookInputOf(next), "");
          return { value: promptbookDraftOf(saved), token: tokenOf(saved) };
        },
      }),
    ];
  }
  return [
    entityChannel<PromptbookDraft>({
      id: channelId,
      async load() {
        const entry = await findEntry(id);
        if (!entry) throw new Error(PROMPTBOOK_GONE);
        return { value: promptbookDraftOf(entry), token: tokenOf(entry) };
      },
      async write(next, token) {
        const entry = await findEntry(id);
        if (!entry) throw new Error(PROMPTBOOK_GONE);
        const saved = await putPromptbook(id, promptbookInputOf(next), token);
        return { value: promptbookDraftOf(saved), token: tokenOf(saved) };
      },
      validate: textError,
    }),
  ];
}
