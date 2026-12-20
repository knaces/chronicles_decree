// Pure surface-context <-> persisted JSON conversion (ui.windows record payload).
import type { JsonValue } from '@/contracts/common';
import type { SurfaceContext } from './types';
import { nonEmptyTrimmed, stripCanonicalExtras } from './urls';

/**
 * Serialize a surface context into the plain JSON payload stored in ui.windows.
 * Entity fields are symmetric with decode: empty or whitespace-only values are
 * absent (an incomplete kind/id pair keeps only the non-empty field), and
 * canonical keys are stripped from `extra`.
 */
export function surfaceContextToJson(ctx: SurfaceContext): JsonValue | undefined {
  const out: Record<string, JsonValue> = {};
  if (ctx.chatId) out.chat = ctx.chatId;
  if (ctx.tab) out.tab = ctx.tab;
  if (ctx.turn !== undefined && Number.isFinite(ctx.turn)) out.turn = ctx.turn;
  const entityKind = nonEmptyTrimmed(ctx.entityKind);
  if (entityKind) out.entity_kind = entityKind;
  const entityId = nonEmptyTrimmed(ctx.entityId);
  if (entityId) out.entity_id = entityId;
  const extra = stripCanonicalExtras(ctx.extra);
  if (extra) out.extra = extra;
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Rebuild a partial surface context from a persisted ui.windows payload.
 * Empty/whitespace-only entity fields are ignored; canonical keys in `extra`
 * are dropped (canonical top-level fields always win).
 */
export function surfaceContextFromJson(
  value: JsonValue | undefined,
): Partial<SurfaceContext> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const rec = value as Record<string, JsonValue>;
  const out: Partial<SurfaceContext> = {};
  if (typeof rec.chat === 'string' && rec.chat.length > 0) out.chatId = rec.chat;
  if (typeof rec.tab === 'string' && rec.tab.length > 0) out.tab = rec.tab;
  if (typeof rec.turn === 'number' && Number.isFinite(rec.turn)) out.turn = rec.turn;
  const entityKind = nonEmptyTrimmed(rec.entity_kind);
  if (entityKind) out.entityKind = entityKind;
  const entityId = nonEmptyTrimmed(rec.entity_id);
  if (entityId) out.entityId = entityId;
  if (rec.extra && typeof rec.extra === 'object' && !Array.isArray(rec.extra)) {
    const extra = stripCanonicalExtras(rec.extra as Record<string, unknown>);
    if (extra) out.extra = extra;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
