// Single surface registry (blueprint section 9): the only surface list.
// Openers, panels, placeholder slots, and /popout resolve through here.
// Ids/hosts/defaultHost/instance keys follow the frozen information
// architecture table (ui/nuxtui/docs/information-architecture.md section 5).
import { icons } from '@/design/icons';
import { libraryImportFlowTitle } from './library-import';
import type { SurfaceContext, SurfaceDefinition, SurfaceHost } from './types';

/** Instance key helpers: singleton/profile, chat-scoped, entity-scoped, turn-scoped. */
export function profileInstanceKey(): string {
  return 'profile';
}

export function chatInstanceKey(ctx?: SurfaceContext): string {
  return ctx?.chatId ? `chat:${ctx.chatId}` : profileInstanceKey();
}

export function contextInstanceKey(ctx?: SurfaceContext): string {
  if (ctx?.entityKind && ctx?.entityId) return `entity:${ctx.entityKind}:${ctx.entityId}`;
  return chatInstanceKey(ctx);
}

export function turnInstanceKey(ctx?: SurfaceContext): string {
  const base = chatInstanceKey(ctx);
  if (ctx?.turn !== undefined && Number.isFinite(ctx.turn)) return `${base}:turn:${ctx.turn}`;
  return base;
}

/** Per-image identity for media surfaces: append `:image:<id>` from extra.image. */
export function imageInstanceKey(base: string, ctx?: SurfaceContext): string {
  const image = ctx?.extra?.image;
  return typeof image === 'string' && image.length > 0 ? `${base}:image:${image}` : base;
}

/** One display of the State panel in its own window; without one, the whole panel. */
export function stateDisplayInstanceKey(chatId: string, display?: string): string {
  const base = chatInstanceKey({ surfaceId: 'chat.state', chatId });
  return display ? `${base}:display:${display}` : base;
}

/** Host-agnostic placeholder loader for declared-only surfaces (auth.step-up). */
const placeholderSurface = () => import('@/components/surfaces/SurfacePlaceholder.vue');
const guidePanel = () => import('@/components/guide/GuidePanel.vue');
const newChatDialog = () => import('@/components/chat/NewChatDialog.vue');
const chatSettingsForm = () => import('@/components/settings/ChatSettingsDialog.vue');
const chatSearchPanel = () => import('@/components/panels/SearchPanel.vue');
const chatPartyPanel = () => import('@/components/panels/PartyPanel.vue');
const chatCardPanel = () => import('@/components/panels/CardPanel.vue');
const chatPromptsPanel = () => import('@/components/panels/PromptsPanel.vue');
const chatConnectionPanel = () => import('@/components/panels/ConnectionPanel.vue');
const chatLorePanel = () => import('@/components/panels/LorePanel.vue');
const chatActivityPanel = () => import('@/components/panels/ActivityPanel.vue');
const chatMediaPanel = () => import('@/components/panels/MediaPanel.vue');
const chatStatePanel = () => import('@/components/panels/StatePanel.vue');
const chatContextPanel = () => import('@/components/panels/ContextPanel.vue');
const chatTurnInfoPanel = () => import('@/components/panels/TurnInfoPanel.vue');
const mediaLightbox = () => import('@/components/media/MediaLightbox.vue');
const mediaInspector = () => import('@/components/media/MediaInspector.vue');
const libraryEditorHost = () => import('@/components/library/LibraryEditorHost.vue');
const connectionEditorHost = () => import('@/components/connections/ConnectionEditorHost.vue');
const chatLorebooks = () => import('@/components/panels/ChatLorebooks.vue');
const characterReader = () => import('@/components/library/CharacterReader.vue');
const lorebookReader = () => import('@/components/library/lorebook/LorebookReader.vue');
const libraryImportDialog = () => import('@/components/library/LibraryImportDialog.vue');
const guidedDialog = () => import('@/components/guided/GuidedDialog.vue');
const commandPaletteDialog = () => import('@/components/shell/CommandPaletteDialog.vue');
const shortcutsDialog = () => import('@/components/shell/ShortcutsDialog.vue');
const restoreWindowsDialog = () => import('@/components/shell/RestoreWindowsDialog.vue');

const SURFACE_LIST: SurfaceDefinition[] = [
  {
    id: 'chats.new',
    title: () => 'New chat',
    contexts: ['profile'],
    hosts: ['overlay'],
    defaultHost: 'overlay',
    instanceKey: () => profileInstanceKey(),
    wide: true,
    load: newChatDialog,
  },
  {
    id: 'chat.search',
    title: () => 'Search',
    contexts: ['chat'],
    hosts: ['panel', 'window'],
    defaultHost: 'panel',
    instanceKey: chatInstanceKey,
    windowSize: { width: 520, height: 720 },
    icon: icons.search,
    load: chatSearchPanel,
  },
  {
    id: 'chat.party',
    title: () => 'Party',
    contexts: ['chat'],
    hosts: ['panel', 'window', 'overlay'],
    defaultHost: 'panel',
    instanceKey: chatInstanceKey,
    icon: icons.users,
    load: chatPartyPanel,
  },
  {
    id: 'chat.card',
    title: () => 'Card',
    contexts: ['chat'],
    hosts: ['panel', 'window'],
    defaultHost: 'panel',
    instanceKey: chatInstanceKey,
    icon: icons.globe,
    load: chatCardPanel,
  },
  {
    id: 'chat.lore',
    title: () => 'Lore',
    contexts: ['chat'],
    hosts: ['panel', 'window', 'overlay'],
    defaultHost: 'panel',
    instanceKey: chatInstanceKey,
    icon: icons.book,
    load: chatLorePanel,
  },
  {
    id: 'chat.activity',
    title: () => 'Activity',
    contexts: ['profile', 'chat'],
    hosts: ['panel', 'overlay', 'window'],
    defaultHost: 'panel',
    instanceKey: chatInstanceKey,
    icon: icons.activity,
    load: chatActivityPanel,
  },
  {
    id: 'chat.media',
    title: () => 'Gallery',
    contexts: ['chat'],
    hosts: ['panel', 'window'],
    defaultHost: 'panel',
    instanceKey: chatInstanceKey,
    icon: icons.image,
    load: chatMediaPanel,
  },
  {
    id: 'chat.prompts',
    title: () => 'Prompts',
    contexts: ['chat'],
    hosts: ['panel', 'window'],
    defaultHost: 'panel',
    instanceKey: chatInstanceKey,
    icon: icons.list,
    load: chatPromptsPanel,
  },
  {
    id: 'chat.connection',
    title: () => 'Connection',
    contexts: ['chat'],
    hosts: ['panel', 'window'],
    defaultHost: 'panel',
    instanceKey: chatInstanceKey,
    icon: icons.plug,
    load: chatConnectionPanel,
  },
  {
    id: 'chat.settings',
    title: () => 'Chat settings',
    contexts: ['chat'],
    hosts: ['page', 'window'],
    defaultHost: 'page',
    instanceKey: chatInstanceKey,
    icon: icons.settings,
    load: chatSettingsForm,
  },
  {
    // `extra.entry` is the entry it opens, `extra.source` the lorebook.
    id: 'chat.lorebooks',
    title: () => 'Lorebooks of this chat',
    contexts: ['chat'],
    hosts: ['page', 'window'],
    defaultHost: 'page',
    instanceKey: chatInstanceKey,
    windowSize: { width: 1280, height: 820 },
    icon: icons.book,
    load: chatLorebooks,
  },
  {
    id: 'chat.state',
    title: (ctx) => ctx?.extra?.title ?? 'State',
    contexts: ['chat'],
    hosts: ['panel', 'window', 'overlay'],
    defaultHost: 'panel',
    instanceKey: (ctx) => stateDisplayInstanceKey(ctx?.chatId ?? '', ctx?.extra?.display),
    windowSize: { width: 460, height: 640 },
    icon: icons.info,
    load: chatStatePanel,
  },
  {
    id: 'chat.context',
    title: () => 'Context',
    contexts: ['chat'],
    hosts: ['panel', 'window', 'overlay'],
    defaultHost: 'panel',
    instanceKey: turnInstanceKey,
    icon: icons.list,
    load: chatContextPanel,
  },
  {
    id: 'chat.turn-info',
    title: (ctx) => {
      const turn = ctx?.turn;
      return typeof turn === 'number' && Number.isFinite(turn) ? `Turn ${turn} info` : 'Turn info';
    },
    contexts: ['chat'],
    hosts: ['overlay', 'window'],
    defaultHost: 'overlay',
    instanceKey: turnInstanceKey,
    load: chatTurnInfoPanel,
  },
  {
    id: 'media.lightbox',
    title: () => 'Lightbox',
    contexts: ['chat', 'entity'],
    hosts: ['overlay', 'window'],
    defaultHost: 'overlay',
    instanceKey: (ctx) => imageInstanceKey(contextInstanceKey(ctx), ctx),
    load: mediaLightbox,
    selfDialog: true,
  },
  {
    id: 'media.inspector',
    title: () => 'Image inspector',
    contexts: ['chat'],
    hosts: ['overlay', 'window'],
    defaultHost: 'overlay',
    instanceKey: (ctx) => imageInstanceKey(chatInstanceKey(ctx), ctx),
    load: mediaInspector,
    selfDialog: true,
  },
  {
    id: 'guided.dialog',
    title: () => 'Guided add',
    contexts: ['host-bound'],
    hosts: ['overlay'],
    defaultHost: 'overlay',
    instanceKey: () => profileInstanceKey(),
    load: guidedDialog,
    selfDialog: true,
  },
  {
    id: 'library.editor',
    title: () => 'Editor',
    contexts: ['kind+id'],
    hosts: ['page', 'window'],
    defaultHost: 'page',
    instanceKey: contextInstanceKey,
    load: libraryEditorHost,
  },
  {
    // In the app it is the body of ReaderDialog, on top of what opened it.
    id: 'lorebook.view',
    title: () => 'Lorebook',
    contexts: ['kind+id'],
    hosts: ['window'],
    defaultHost: 'window',
    instanceKey: contextInstanceKey,
    load: lorebookReader,
  },
  {
    // A character of a universe: the universe is the entity, `extra.character`
    // its key. In the app it is the body of ReaderDialog too.
    id: 'character.view',
    title: () => 'Character',
    contexts: ['kind+id'],
    hosts: ['window'],
    defaultHost: 'window',
    instanceKey: (ctx) => `${contextInstanceKey(ctx)}:character:${ctx?.extra?.character ?? ''}`,
    load: characterReader,
  },
  {
    id: 'library.import',
    title: (ctx) => libraryImportFlowTitle(ctx?.extra?.flow),
    contexts: ['library'],
    hosts: ['overlay'],
    defaultHost: 'overlay',
    instanceKey: () => profileInstanceKey(),
    load: libraryImportDialog,
  },
  {
    id: 'connection.editor',
    title: () => 'Connection editor',
    contexts: ['kind+id'],
    hosts: ['page', 'window'],
    defaultHost: 'page',
    instanceKey: contextInstanceKey,
    load: connectionEditorHost,
  },
  {
    // In the app it is also the body of GuideDialog, on top of what is open.
    // `tab` is the topic it opens on.
    id: 'app.guide',
    title: () => 'Guide',
    contexts: ['profile', 'chat'],
    hosts: ['panel', 'window'],
    defaultHost: 'panel',
    instanceKey: chatInstanceKey,
    browserTab: true,
    icon: icons.circleHelp,
    load: guidePanel,
  },
  {
    id: 'app.command-palette',
    title: () => 'Command palette',
    contexts: ['profile'],
    hosts: ['overlay'],
    defaultHost: 'overlay',
    instanceKey: () => profileInstanceKey(),
    load: commandPaletteDialog,
    selfDialog: true,
  },
  {
    id: 'app.shortcuts',
    title: () => 'Keyboard shortcuts',
    contexts: ['profile'],
    hosts: ['overlay'],
    defaultHost: 'overlay',
    informational: true,
    instanceKey: () => profileInstanceKey(),
    load: shortcutsDialog,
  },
  {
    id: 'app.restore-windows',
    title: () => 'Restore windows',
    contexts: ['profile'],
    hosts: ['overlay'],
    defaultHost: 'overlay',
    informational: true,
    instanceKey: () => profileInstanceKey(),
    load: restoreWindowsDialog,
  },
  {
    // Declared only: the overlay host's session-bound StepUpDialog and the
    // /step-up route (AuthView) own the verification UI. Never mount a second
    // step-up body through SurfaceHost or the generic flat overlay dialog.
    id: 'auth.step-up',
    title: () => 'Verify your session',
    contexts: ['app'],
    hosts: ['overlay', 'route'],
    defaultHost: 'overlay',
    instanceKey: () => profileInstanceKey(),
    load: placeholderSurface,
    declaredOnly: true,
  },
];

/** The one surface list (frozen order = display order in menus/selects). */
export const SURFACES: readonly SurfaceDefinition[] = Object.freeze(SURFACE_LIST);

const BY_ID = new Map<string, SurfaceDefinition>(SURFACES.map((def) => [def.id, def]));

export function getSurface(id: string | null | undefined): SurfaceDefinition | undefined {
  if (!id) return undefined;
  return BY_ID.get(id);
}

/** Surfaces declaring `host`, excluding declared-only entries. */
export function surfacesForHost(host: SurfaceHost): SurfaceDefinition[] {
  return SURFACES.filter((def) => !def.declaredOnly && def.hosts.includes(host));
}

/** Declared panel-hosted surfaces (symmetric left/right panel registry, IA order). */
export function panelSurfaces(): SurfaceDefinition[] {
  return surfacesForHost('panel');
}

/** All surfaces that can open in a real browser window. */
export function windowSurfaces(): SurfaceDefinition[] {
  return surfacesForHost('window');
}

/**
 * True when the definition can mount in the generic flat overlay host: hosts
 * include `overlay`, not a self-dialog, not declared-only.
 */
export function isFlatOverlaySurface(
  def: SurfaceDefinition | null | undefined,
): boolean {
  if (!def) return false;
  return !def.declaredOnly && !def.selfDialog && def.hosts.includes('overlay');
}

/**
 * True when the definition declares `host` and is not declared-only. Includes
 * self-dialog surfaces at the hosts their owning host renders them in (media
 * lightbox/inspector overlay + window, guided dialog overlay only); flat
 * overlay opening is narrower (`isFlatOverlaySurface`).
 */
export function canHostSurface(surfaceId: string | null | undefined, host: SurfaceHost): boolean {
  const def = getSurface(surfaceId);
  if (!def || def.declaredOnly) return false;
  return def.hosts.includes(host);
}
