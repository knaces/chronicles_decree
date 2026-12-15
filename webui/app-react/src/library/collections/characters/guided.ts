// Character guided insertion (ui-collections-guided.md 5.4, 6.7, 9.4). The
// window generates one sheet; `apply` merges it into the open/create character
// draft and marks the written paths. It never writes the server. A result with
// no display name throws so the window keeps the card open with the message.

import { useEffect, useRef } from "react";
import type { Character } from "../../../api/entities";
import type { DraftController } from "../../../editor/draft-controller";
import { registerGuidedHost } from "../../../guided/hosts";
import { markGuided } from "../../../guided/origin";
import type { GuidedContext, GuidedKind, GuidedResult } from "../../../guided/types";

/** One host draft the guided window inserts into; functions read it live. */
export interface CharacterGuidedTarget {
  surfaceId: string;
  channelId: string;
  draft: DraftController;
  character(): Character;
}

/** The paths a character insert writes (guided-origin shade). */
export function characterPaths(channelId: string): string[] {
  return [
    `${channelId}.name`,
    `${channelId}.note`,
    `${channelId}.personality`,
    `${channelId}.example`,
    `${channelId}.description`,
    `${channelId}.notes`,
    `${channelId}.entries`,
    `${channelId}.tags`,
    `${channelId}.config`,
  ];
}

/** Read-only host context shown in the guided inputs pane. */
export function characterGuidedContext(character: Character): GuidedContext {
  return {
    surface: "character",
    name: character.name,
    note: character.note ?? "",
    persona: character.persona === true,
    tags: [...(character.tags ?? [])],
    entries: Object.keys(character.entries ?? {}),
  };
}

/** Applies one accepted character result to the host draft (never the server). */
export function applyCharacterGuided(
  target: CharacterGuidedTarget,
  result: GuidedResult,
): void {
  if (result.kind !== "character") {
    throw new Error(`${result.kind} results do not apply to a character draft`);
  }
  const generated = result.character;
  if (!generated) throw new Error("the guided character is empty");
  const name = (result.name ?? generated.name ?? "").trim();
  if (name === "") throw new Error("character name is required");
  const host = target.character();
  const next: Character = {
    ...host,
    id: host.id,
    name,
    note: generated.note ?? host.note,
    created_by: generated.created_by ?? host.created_by,
    version: generated.version ?? host.version,
    persona: generated.persona === true,
    personality: generated.personality ?? "",
    example: generated.example ?? "",
    description: generated.description ?? host.description,
    notes: generated.notes ?? host.notes,
    entries: { ...(generated.entries ?? {}) },
    tags: [...(generated.tags ?? [])],
    config: { ...(generated.config ?? {}) },
  };
  target.draft.setValue(target.channelId, "", next);
  markGuided(target.surfaceId, characterPaths(target.channelId));
}

/** What the surface hands the guided binding hook. */
export interface CharacterGuidedBindingArgs {
  surfaceId: string;
  /** The character id or `new`; the binding key's second segment. */
  entityKey: string;
  kind: GuidedKind;
  context: GuidedContext;
  enabled: boolean;
  apply(result: GuidedResult): void;
}

/** Binds the open character draft while it is selected. */
export function useCharacterGuidedBinding(args: CharacterGuidedBindingArgs): void {
  const latest = useRef(args);
  latest.current = args;
  const { surfaceId, entityKey, kind, enabled } = args;
  const contextKey = JSON.stringify(args.context);

  useEffect(() => {
    if (!enabled) return;
    const current = latest.current;
    return registerGuidedHost({
      key: `${current.surfaceId}#${current.entityKey}`,
      kind: current.kind,
      context: current.context,
      apply: (result) => latest.current.apply(result),
    });
  }, [surfaceId, entityKey, kind, enabled, contextKey]);
}
