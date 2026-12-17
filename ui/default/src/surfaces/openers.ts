// Shared overlay openers for surfaces that need production entry points from
// chat/turn/shell flows (context inspector, turn detail, extension data,
// chat settings, debug diagnostics). Context shapes match the registry
// instance keys and popout URL builders so in-window overlays and popout
// windows share one definition.
import { openOverlay } from './overlay';
import type { SurfaceContext } from './types';

function chatContext(surfaceId: string, chatId?: string | null): SurfaceContext {
  const ctx: SurfaceContext = { surfaceId };
  if (typeof chatId === 'string' && chatId.length > 0) ctx.chatId = chatId;
  return ctx;
}

/** Open the read-only context inspector for a chat (optionally a turn). */
export function openContextInspector(chatId: string | null | undefined, turn?: number): boolean {
  const ctx = chatContext('context', chatId);
  if (turn !== undefined && Number.isFinite(turn)) ctx.turn = turn;
  return openOverlay('context', ctx);
}

/** Open the turn/row metadata detail surface for one turn ordinal. */
export function openTurnDetail(chatId: string | null | undefined, turn: number): boolean {
  if (typeof chatId !== 'string' || chatId.length === 0) return false;
  if (!Number.isFinite(turn)) return false;
  return openOverlay('turn-detail', { surfaceId: 'turn-detail', chatId, turn });
}

/** Open the read-only extension data viewer for a chat. */
export function openExtensionViewer(chatId?: string | null): boolean {
  return openOverlay('extensions', chatContext('extensions', chatId));
}

/** Open the chat settings editor overlay for a chat. */
export function openChatSettings(chatId: string | null | undefined): boolean {
  if (typeof chatId !== 'string' || chatId.length === 0) return false;
  return openOverlay('chat-settings', { surfaceId: 'chat-settings', chatId });
}

/** Open the debug/diagnostics surface (profile or chat scoped). */
export function openDebugDiagnostics(chatId?: string | null): boolean {
  return openOverlay('debug', chatContext('debug', chatId));
}
