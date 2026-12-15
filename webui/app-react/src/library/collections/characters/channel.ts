// Character draft channels (ui-collections-guided.md 5.2, 6.7, 7.2). One
// channel per sheet: `GET /characters/{id}` and `PATCH /characters/{id}` behind
// the integer `updated_at` revision token. Create is `POST /characters` with no
// token. The token slot is the same-surface adoption seam for gallery child
// commands so the next parent Save does not 409 against its own write; a 404 at
// Save is never caught.

import type { Character } from "../../../api/entities";
import {
  createCharacter,
  getCharacter,
  patchCharacter,
} from "../../../api/entities";
import { parseSelectionKey } from "../../../collections/selection";
import type { DraftChannel } from "../../../editor/draft-controller";
import type { LibrarySurfaceContext } from "../../surface";
import {
  blankCharacter,
  characterSavePayload,
  characterToken,
  cloneCharacter,
  validateCharacterDraft,
} from "./payload";

interface TokenSlot {
  token: string;
}

const slots = new Map<string, TokenSlot>();

function slotFor(channelId: string): TokenSlot {
  let slot = slots.get(channelId);
  if (!slot) {
    slot = { token: "" };
    slots.set(channelId, slot);
  }
  return slot;
}

/** `library:characters#character:<id>`; the surface id plus the typed key. */
export function characterChannelId(surfaceId: string, selection: string): string {
  return `${surfaceId}#${selection}`;
}

/** Records a gallery/child write's token for the next parent Save. */
export function adoptCharacterToken(channelId: string, character: Character): void {
  slotFor(channelId).token = characterToken(character);
}

/** The selected character's channels; only one entity is loaded at a time. */
export function characterChannels(
  ctx: LibrarySurfaceContext,
  selection: string | null,
): DraftChannel<unknown>[] {
  if (selection === null) return [];
  const parsed = parseSelectionKey(selection);
  if (parsed === null || parsed.kind !== "character") return [];
  const channelId = characterChannelId(ctx.surfaceId, selection);
  const slot = slotFor(channelId);
  const id = parsed.id;

  if (id === "new") {
    return [
      {
        id: channelId,
        async load() {
          slot.token = "";
          return { value: blankCharacter(), token: "" };
        },
        async writer(next) {
          const saved = await createCharacter(characterSavePayload(next as Character));
          const token = characterToken(saved);
          slot.token = token;
          return { value: cloneCharacter(saved), token };
        },
        validate: (next) => validateCharacterDraft(next, { existing: false }),
      },
    ];
  }

  const numericId = Number(id);
  if (!Number.isFinite(numericId)) return [];

  return [
    {
      id: channelId,
      async load() {
        const character = await getCharacter(numericId);
        slot.token = characterToken(character);
        return { value: cloneCharacter(character), token: slot.token };
      },
      async writer(next, _token, opts) {
        const token = opts.overwrite ? "" : slot.token;
        const saved = await patchCharacter(
          numericId,
          characterSavePayload(next as Character),
          token,
        );
        const nextToken = characterToken(saved);
        slot.token = nextToken;
        return { value: cloneCharacter(saved), token: nextToken };
      },
      validate: (next) => validateCharacterDraft(next, { existing: true }),
    },
  ];
}
