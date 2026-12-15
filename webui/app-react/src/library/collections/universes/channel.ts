// Universe draft channels (ui-collections-guided.md 5.2, 6.7, 7.2). One channel
// per card: `GET /universes/{name}` behind the envelope `updated_at` token and
// `PUT /universes/{name}` with `expected_updated_at`. The token slot is the
// same-surface adoption seam: a child command (character CRUD, gallery) returns
// the written card and records its token here, so the parent Save compares
// against the latest write instead of 409ing on its own child. A 404 at Save is
// never caught: the error travels out and the draft stays.
//
// `universe:new` is a create channel: token `""`, a plain `PUT` without a token.

import type { UniverseCard } from "../../../api/entities";
import { getUniverse, saveUniverse } from "../../../api/entities";
import { parseSelectionKey } from "../../../collections/selection";
import type { DraftChannel } from "../../../editor/draft-controller";
import type { LibrarySurfaceContext } from "../../surface";
import { blankUniverseCard, cardSavePayload, cloneCard } from "./payload";
import { validateUniverseDraft } from "./validation";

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

/** `library:universes#universe:<name>`; the surface id plus the typed key. */
export function universeChannelId(surfaceId: string, selection: string): string {
  return `${surfaceId}#${selection}`;
}

/**
 * Records the token of a card the surface just wrote through a child command,
 * so the next parent Save is compared against that write, not the stale load.
 */
export function adoptUniverseToken(channelId: string, card: UniverseCard): void {
  slotFor(channelId).token = card.updated_at ?? "";
}

/** The selected universe's channels; only one entity is loaded at a time. */
export function universeChannels(
  ctx: LibrarySurfaceContext,
  selection: string | null,
): DraftChannel<unknown>[] {
  if (selection === null) return [];
  const parsed = parseSelectionKey(selection);
  if (parsed === null || parsed.kind !== "universe") return [];
  const channelId = universeChannelId(ctx.surfaceId, selection);
  const slot = slotFor(channelId);
  const id = parsed.id;

  if (id === "new") {
    return [
      {
        id: channelId,
        async load() {
          slot.token = "";
          return { value: blankUniverseCard(), token: "" };
        },
        async writer(next, _token, opts) {
          const card = next as UniverseCard;
          const name = card.name.trim();
          if (name === "") throw new Error("universe name is required");
          const saved = await saveUniverse(name, cardSavePayload(card), {
            overwrite: opts.overwrite,
            expectedUpdatedAt: "",
          });
          const token = saved.updated_at ?? "";
          slot.token = token;
          return { value: cloneCard(saved) as UniverseCard, token };
        },
        validate: (next) => validateUniverseDraft(next, { existing: false }),
      },
    ];
  }

  return [
    {
      id: channelId,
      async load() {
        const card = await getUniverse(id);
        slot.token = card.updated_at ?? "";
        return { value: cloneCard(card) as UniverseCard, token: slot.token };
      },
      async writer(next, _token, opts) {
        const token = opts.overwrite ? "" : slot.token;
        const saved = await saveUniverse(id, cardSavePayload(next as UniverseCard), {
          overwrite: opts.overwrite,
          expectedUpdatedAt: token,
        });
        const nextToken = saved.updated_at ?? "";
        slot.token = nextToken;
        return { value: cloneCard(saved) as UniverseCard, token: nextToken };
      },
      validate: (next) => validateUniverseDraft(next, { existing: true }),
    },
  ];
}
