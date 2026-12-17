// Single surface registry (blueprint section 9): the only surface list.
// Openers, rail panels, placeholder slots, and /popout resolve through here.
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

const SURFACE_LIST: SurfaceDefinition[] = [
  {
    id: 'history-search',
    title: () => 'Search',
    contexts: ['chat', 'profile'],
    hosts: ['overlay', 'window'],
    defaultHost: 'overlay',
    instanceKey: chatInstanceKey,
    load: () => import('@/components/surfaces/SearchBrowser.vue'),
  },
  {
    id: 'party',
    title: () => 'Party',
    contexts: ['chat'],
    hosts: ['rail-left', 'window'],
    defaultHost: 'rail-left',
    instanceKey: chatInstanceKey,
    load: () => import('@/components/surfaces/PartyPanel.vue'),
  },
  {
    id: 'lore',
    title: () => 'Lore',
    contexts: ['chat'],
    hosts: ['rail-left', 'window'],
    defaultHost: 'rail-left',
    instanceKey: chatInstanceKey,
    load: () => import('@/components/surfaces/LorePanel.vue'),
  },
  {
    id: 'queue',
    title: () => 'Queue',
    contexts: ['profile'],
    hosts: ['rail-left', 'rail-right', 'overlay', 'window'],
    defaultHost: 'rail-right',
    instanceKey: () => profileInstanceKey(),
    load: () => import('@/components/surfaces/QueuePanel.vue'),
  },
  {
    id: 'notifications',
    title: () => 'Notifications',
    contexts: ['profile'],
    hosts: ['rail-right', 'overlay', 'window'],
    defaultHost: 'rail-right',
    instanceKey: () => profileInstanceKey(),
    load: () => import('@/components/surfaces/NotificationsPanel.vue'),
  },
  {
    id: 'media',
    title: () => 'Media',
    contexts: ['chat'],
    hosts: ['rail-right', 'window'],
    defaultHost: 'rail-right',
    instanceKey: chatInstanceKey,
    load: () => import('@/components/surfaces/MediaPanel.vue'),
  },
  {
    id: 'chat-settings',
    title: () => 'Chat settings',
    contexts: ['chat'],
    hosts: ['overlay', 'window'],
    defaultHost: 'overlay',
    instanceKey: chatInstanceKey,
    load: () => import('@/components/surfaces/ChatSettingsSurface.vue'),
  },
  {
    id: 'context',
    title: () => 'Context inspector',
    contexts: ['chat'],
    hosts: ['overlay', 'window'],
    defaultHost: 'overlay',
    instanceKey: turnInstanceKey,
    load: () => import('@/components/surfaces/ContextInspector.vue'),
  },
  {
    id: 'turn-detail',
    title: () => 'Turn details',
    contexts: ['chat'],
    hosts: ['overlay', 'window'],
    defaultHost: 'overlay',
    instanceKey: turnInstanceKey,
    load: () => import('@/components/surfaces/TurnDetail.vue'),
  },
  {
    id: 'starred',
    title: () => 'Starred notes',
    contexts: ['chat'],
    hosts: ['overlay', 'window'],
    defaultHost: 'overlay',
    instanceKey: chatInstanceKey,
    load: () => import('@/components/surfaces/StarredNotesPanel.vue'),
  },
  {
    id: 'extensions',
    title: () => 'Extension data',
    contexts: ['chat'],
    hosts: ['overlay', 'window'],
    defaultHost: 'overlay',
    instanceKey: chatInstanceKey,
    load: () => import('@/components/surfaces/ExtensionViewer.vue'),
  },
  {
    id: 'debug',
    title: () => 'Debug',
    contexts: ['profile', 'chat'],
    hosts: ['overlay', 'window'],
    defaultHost: 'overlay',
    instanceKey: chatInstanceKey,
    load: () => import('@/components/surfaces/DebugSurface.vue'),
  },
  {
    id: 'payload-preview',
    title: () => 'Payload preview',
    contexts: ['chat'],
    hosts: ['overlay', 'window'],
    defaultHost: 'overlay',
    instanceKey: chatInstanceKey,
    load: () => import('@/components/surfaces/PayloadPreview.vue'),
  },
  {
    id: 'lorebook',
    title: () => 'Lorebook',
    contexts: ['chat', 'entity'],
    hosts: ['overlay', 'window'],
    defaultHost: 'overlay',
    instanceKey: contextInstanceKey,
    load: () => import('@/components/surfaces/LorebookSurface.vue'),
  },
  {
    id: 'lightbox',
    title: () => 'Lightbox',
    contexts: ['chat', 'profile'],
    hosts: ['overlay'],
    defaultHost: 'overlay',
    instanceKey: () => profileInstanceKey(),
    load: () => import('@/components/surfaces/Lightbox.vue'),
    selfDialog: true,
  },
  {
    id: 'media-inspector',
    title: () => 'Image inspector',
    contexts: ['chat'],
    hosts: ['overlay'],
    defaultHost: 'overlay',
    instanceKey: chatInstanceKey,
    load: () => import('@/components/surfaces/MediaInspector.vue'),
    selfDialog: true,
  },
  {
    id: 'guided',
    title: () => 'Guided generation',
    contexts: ['profile', 'chat'],
    hosts: ['overlay'],
    defaultHost: 'overlay',
    instanceKey: () => profileInstanceKey(),
    load: () => import('@/components/surfaces/GuidedDialog.vue'),
    selfDialog: true,
  },
];

/** The one surface list (frozen order = display order in menus/selects). */
export const SURFACES: readonly SurfaceDefinition[] = Object.freeze(SURFACE_LIST);

const BY_ID = new Map<string, SurfaceDefinition>(SURFACES.map((def) => [def.id, def]));

export function getSurface(id: string | null | undefined): SurfaceDefinition | undefined {
  if (!id) return undefined;
  return BY_ID.get(id);
}

export function surfacesForHost(host: SurfaceHost): SurfaceDefinition[] {
  return SURFACES.filter((def) => def.hosts.includes(host));
}

/** All surfaces that can dock in a rail side, in registry order. */
export function railSurfaces(side: 'left' | 'right'): SurfaceDefinition[] {
  return surfacesForHost(side === 'left' ? 'rail-left' : 'rail-right').filter(
    (def) => !def.selfDialog,
  );
}

/** All surfaces that can open in a real browser window. */
export function windowSurfaces(): SurfaceDefinition[] {
  return surfacesForHost('window').filter((def) => !def.selfDialog);
}

/** Rail default surface ids when the layout row has no explicit assignment. */
export const DEFAULT_RAIL_SURFACES: Record<'left' | 'right', string> = {
  left: 'party',
  right: 'notifications',
};

/** Resolve the surface shown in a rail, falling back to the side default. */
export function resolveRailSurface(side: 'left' | 'right', stored?: string | null): string {
  const options = railSurfaces(side);
  if (stored && options.some((def) => def.id === stored)) return stored;
  const fallback = DEFAULT_RAIL_SURFACES[side];
  if (options.some((def) => def.id === fallback)) return fallback;
  return options[0]?.id ?? fallback;
}
