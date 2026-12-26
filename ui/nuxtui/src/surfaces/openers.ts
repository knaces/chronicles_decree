// Shared overlay openers for surfaces that need production entry points from
// chat/shell flows. Context shapes match the registry instance keys and
// popout URL builders so in-window overlays and popout windows share one
// definition.
import { ref } from 'vue';
import { closeOverlay, openOverlay } from './overlay';
import { getSurface } from './registry';
import type { LibraryImportFlow } from './library-import';
import type { SurfaceContext } from './types';
import { nonEmptyTrimmed, stripCanonicalExtras } from './urls';

function chatContext(surfaceId: string, chatId?: string | null): SurfaceContext {
  const ctx: SurfaceContext = { surfaceId };
  if (typeof chatId === 'string' && chatId.length > 0) ctx.chatId = chatId;
  return ctx;
}

/**
 * Activity overlay context rule: carry the active chatId only when the shell
 * is on the `chat` route with an active chat; every other shell context
 * (chats home, library, connections, activity, settings) opens the profile-scoped
 * activity surface with chatId omitted. Callers resolve route + active chat
 * and pass the result to `openActivity(chatId?)`.
 */
export function activityChatIdFor(
  routeName: unknown,
  activeChatId: string | null | undefined,
): string | undefined {
  if (routeName !== 'chat') return undefined;
  return nonEmptyTrimmed(activeChatId);
}

/** Open the read-only context inspector for a chat (optionally a turn). */
export function openChatContext(chatId: string | null | undefined, turn?: number): boolean {
  const ctx = chatContext('chat.context', chatId);
  if (turn !== undefined && Number.isFinite(turn)) ctx.turn = turn;
  return openOverlay('chat.context', ctx);
}

/**
 * Open the per-turn Info surface for a chat. `turn` is the turn ordinal
 * (`SurfaceContext.turn` / `chat:<id>:turn:<n>` instance key); optional
 * `rowId` anchors the panel to one row via the non-canonical `extra.row`.
 */
export function openChatTurnInfo(
  chatId: string | null | undefined,
  turn?: number,
  rowId?: string | null,
): boolean {
  const ctx = chatContext('chat.turn-info', chatId);
  if (turn !== undefined && Number.isFinite(turn)) ctx.turn = turn;
  const row = nonEmptyTrimmed(rowId);
  if (row) ctx.extra = { row };
  return openOverlay('chat.turn-info', ctx);
}

/** Open the chat settings editor overlay for a chat. */
export function openChatSettings(chatId: string | null | undefined): boolean {
  if (typeof chatId !== 'string' || chatId.length === 0) return false;
  return openOverlay('chat.settings', { surfaceId: 'chat.settings', chatId });
}

/** Open the activity surface (chat scoped for a resolved chat, else profile). */
export function openActivity(chatId?: string | null): boolean {
  return openOverlay('chat.activity', chatContext('chat.activity', chatId));
}

/** Open the new chat form overlay (the one opener), optionally with a universe picked. */
export function openNewChat(universeId?: string): boolean {
  return openOverlay('chats.new', {
    surfaceId: 'chats.new',
    ...(universeId ? { entityKind: 'universe', entityId: universeId } : {}),
  });
}

export interface LibraryImportContext {
  entityKind?: string;
  entityId?: string;
  extra?: Record<string, string>;
}

/**
 * Open the library import overlay with the flow and optional canonical book
 * context (`entityKind`/`entityId`); canonical-key extras are stripped and the
 * non-canonical flow selector lives in `extra.flow`.
 */
export function openLibraryImport(
  flow: LibraryImportFlow,
  context: LibraryImportContext = {},
): boolean {
  const extra = stripCanonicalExtras(context.extra) ?? {};
  const entityKind = nonEmptyTrimmed(context.entityKind);
  const entityId = nonEmptyTrimmed(context.entityId);
  return openOverlay('library.import', {
    surfaceId: 'library.import',
    ...(entityKind ? { entityKind } : {}),
    ...(entityId ? { entityId } : {}),
    extra: { ...extra, flow },
  });
}

// --- Command palette (self-dialog, store-less owning state) ------------------
// `app.command-palette` is a selfDialog surface (it owns its DialogContainer),
// so it is not routed through the flat overlay state; this module holds the
// ephemeral open flag SelfDialogHost mounts it from.

/** Open state for the `app.command-palette` self-dialog surface. */
export const commandPaletteOpen = ref(false);

/** Open the command palette (dismisses any flat overlay dialog first). */
export function openCommandPalette(): boolean {
  const def = getSurface('app.command-palette');
  if (!def || !def.hosts.includes('overlay')) return false;
  // Flat overlay dialogs and the self-dialog palette never stack together.
  closeOverlay();
  commandPaletteOpen.value = true;
  return true;
}

export function closeCommandPalette(): void {
  if (commandPaletteOpen.value) commandPaletteOpen.value = false;
}

/** Open the shortcuts help overlay. */
export function openShortcuts(): boolean {
  closeCommandPalette();
  return openOverlay('app.shortcuts', { surfaceId: 'app.shortcuts' });
}

/** Open the restore-windows dialog overlay. */
export function openRestoreWindows(): boolean {
  closeCommandPalette();
  return openOverlay('app.restore-windows', { surfaceId: 'app.restore-windows' });
}
