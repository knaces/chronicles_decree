// Pure surface-context <-> persisted JSON conversion (ui.windows record payload).
import type { JsonValue } from '@/contracts/common';
import type { SurfaceContext } from './types';

/** Serialize a surface context into the plain JSON payload stored in ui.windows. */
export function surfaceContextToJson(ctx: SurfaceContext): JsonValue | undefined {
  const out: Record<string, JsonValue> = {};
  if (ctx.chatId) out.chat = ctx.chatId;
  if (ctx.tab) out.tab = ctx.tab;
  if (ctx.turn !== undefined && Number.isFinite(ctx.turn)) out.turn = ctx.turn;
  if (ctx.entityKind) out.entity_kind = ctx.entityKind;
  if (ctx.entityId) out.entity_id = ctx.entityId;
  if (ctx.extra) {
    const extra: Record<string, JsonValue> = {};
    for (const [key, value] of Object.entries(ctx.extra)) {
      if (typeof value === 'string' && value.length > 0) extra[key] = value;
    }
    if (Object.keys(extra).length > 0) out.extra = extra;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Rebuild a partial surface context from a persisted ui.windows payload. */
export function surfaceContextFromJson(
  value: JsonValue | undefined,
): Partial<SurfaceContext> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const rec = value as Record<string, JsonValue>;
  const out: Partial<SurfaceContext> = {};
  if (typeof rec.chat === 'string' && rec.chat.length > 0) out.chatId = rec.chat;
  if (typeof rec.tab === 'string' && rec.tab.length > 0) out.tab = rec.tab;
  if (typeof rec.turn === 'number' && Number.isFinite(rec.turn)) out.turn = rec.turn;
  if (typeof rec.entity_kind === 'string') out.entityKind = rec.entity_kind;
  if (typeof rec.entity_id === 'string') out.entityId = rec.entity_id;
  if (rec.extra && typeof rec.extra === 'object' && !Array.isArray(rec.extra)) {
    const extra: Record<string, string> = {};
    for (const [key, entry] of Object.entries(rec.extra)) {
      if (typeof entry === 'string' && entry.length > 0) extra[key] = entry;
    }
    if (Object.keys(extra).length > 0) out.extra = extra;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
