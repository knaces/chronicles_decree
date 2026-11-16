import type { TurnMeta } from "../api/types";
import { store } from "./store";

function ownerName(meta: TurnMeta): string {
  switch (meta.owner_kind) {
    case "party":
      return store.memberName(meta.owner_member ?? 0);
    case "universe":
      return "Universe";
    case "greeting":
      return "Greeting";
    case "user":
      return "User";
    case "system":
      return "System";
    default:
      return meta.owner_kind ?? "";
  }
}

function targetName(meta: TurnMeta): string {
  switch (meta.target_kind) {
    case "party":
      return store.memberName(meta.target_member ?? 0);
    case "party_group":
      return (meta.target_members ?? []).map((id) => store.memberName(id)).join(", ");
    case "universe":
      return "Universe";
    case "user":
      return "User";
    case "system":
      return "System";
    default:
      return meta.target_kind ?? "";
  }
}

/** Human-readable ownership/target label for history and transient boxes. */
export function turnMetaLabel(meta: TurnMeta | undefined): string {
  if (!meta) return "";
  const owner = ownerName(meta);
  const target = targetName(meta);
  if (owner && target) return `${owner} → ${target}`;
  return owner || target;
}

/** Provider "thinking" stored on a turn/draft, or "" when there is none. */
export function reasoningOf(meta: TurnMeta | undefined | null): string {
  const raw = meta?.extra?.["reasoning"];
  return typeof raw === "string" ? raw.trim() : "";
}
