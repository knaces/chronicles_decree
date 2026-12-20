// Pure guided-tour step registry: scopes, contextual steps, and DOM target
// lookup. No Vue, store, sync, or router imports.

export type TourScope = 'landing' | 'chat';

export interface TourStep {
  id: string;
  scope: TourScope;
  title: string;
  body: string;
  /** CSS selectors tried in order; first match is the pointed-at real control. */
  selectors: readonly string[];
}

export const TOUR_STEPS: readonly TourStep[] = [
  {
    id: 'landing-new-chat',
    scope: 'landing',
    title: 'Start a new chat',
    body: 'Pick a universe, scenario, and connection here, then create the chat. This panel gathers everything the first turn needs.',
    selectors: ['section[aria-label="New chat"]'],
  },
  {
    id: 'landing-explorer',
    scope: 'landing',
    title: 'Your chats live here',
    body: 'Resume any chat from the explorer, or search and filter the list to find an older one.',
    selectors: ['section[aria-label="Chat explorer"]'],
  },
  {
    id: 'chat-stream',
    scope: 'chat',
    title: 'The story stream',
    body: 'Messages stay anchored at the bottom while you are there; scroll up to release the lock and use Jump to latest to return.',
    selectors: ['[aria-label^="Jump to latest messages"]', '[role="log"][aria-label="Chat history"]'],
  },
  {
    id: 'chat-composer',
    scope: 'chat',
    title: 'Write and send',
    body: 'Type below and press Enter to send. While a reply streams, Send becomes Stop or Stop & Send so you can keep your draft.',
    selectors: ['section[aria-label="Message composer"]'],
  },
  {
    id: 'chat-slash',
    scope: 'chat',
    title: 'Slash commands and quick replies',
    body: 'Type / for commands like /image or /roll, or use quick-reply chips to insert or send a saved prompt.',
    selectors: [
      '[role="group"][aria-label="Quick replies"]',
      'textarea[aria-label="Message text"]',
      'section[aria-label="Message composer"]',
    ],
  },
  {
    id: 'chat-rails',
    scope: 'chat',
    title: 'Rails for party, lore, and jobs',
    body: 'The left rail holds Party, Lore, and Queue; the right rail holds Notifications and Media. Toggle either rail from the header.',
    selectors: [
      '#app-rail-left',
      '#app-rail-right',
      'button[aria-label="Toggle left rail"]',
      'button[aria-label="Toggle right rail"]',
      'aside[aria-label="Left rail"]',
    ],
  },
  {
    id: 'chat-connection',
    scope: 'chat',
    title: 'Quick-switch connections',
    body: 'Change the model connection for this chat right from the composer. The override is saved per chat until cleared.',
    selectors: ['[aria-label="Chat connection quick switch"]', '[aria-label="Chat connection"]'],
  },
  {
    id: 'chat-settings',
    scope: 'chat',
    title: 'Chat settings overlay',
    body: 'Open chat settings over the workspace to edit chat-scoped options. Closing the overlay returns you to the conversation.',
    selectors: ['[aria-label="Open chat settings"]'],
  },
];

export function tourScopeOfRoute(routeName: string | null | undefined): TourScope | null {
  if (routeName === 'landing') return 'landing';
  if (routeName === 'chat') return 'chat';
  return null;
}

export function tourStepsForRoute(routeName: string | null | undefined): TourStep[] {
  const scope = tourScopeOfRoute(routeName);
  if (scope === null) return [];
  return TOUR_STEPS.filter((step) => step.scope === scope);
}

export function resolveTourStep(
  steps: readonly TourStep[],
  stepId: string | null,
): TourStep | null {
  if (stepId !== null) {
    const found = steps.find((step) => step.id === stepId);
    if (found) return found;
  }
  return steps[0] ?? null;
}

export function nextTourStepId(
  steps: readonly TourStep[],
  currentId: string | null,
): string | null {
  const current = resolveTourStep(steps, currentId);
  if (!current) return null;
  const index = steps.indexOf(current);
  return steps[index + 1]?.id ?? null;
}

export function prevTourStepId(
  steps: readonly TourStep[],
  currentId: string | null,
): string | null {
  const current = resolveTourStep(steps, currentId);
  if (!current) return null;
  const index = steps.indexOf(current);
  return index > 0 ? (steps[index - 1]?.id ?? null) : null;
}

export function resolveTourTarget(
  selectors: readonly string[],
  root?: Pick<Document, 'querySelector'>,
): Element | null {
  const scope = root ?? (typeof document === 'undefined' ? null : document);
  if (!scope) return null;
  for (const selector of selectors) {
    const target = scope.querySelector(selector);
    if (target) return target;
  }
  return null;
}
