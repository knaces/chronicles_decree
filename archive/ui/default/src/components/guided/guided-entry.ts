import type { JsonObject } from '@/contracts/common';
import type { GuidedHostContext, GuidedScopeKind } from '@/stores';

// Pure guided host-context builders for creation/launch entry points
// (landing new-universe, library create flows, universe editor scenario and
// greeting adds, character editor). Hosts carry the current draft as read-only
// context and UI-only stepper/target hints; the host editor's binding performs
// the finish merge (guided never writes the server).

export interface GuidedHostHint {
  step?: GuidedScopeKind;
  targetScenario?: string | null;
}

export function newUniverseDraft(): JsonObject {
  return { name: '', tags: [], data: {} };
}

export function newCharacterDraft(): JsonObject {
  return {
    name: '',
    tags: [],
    persona: false,
    data: {
      description: { description: '' },
      notes: { description: '' },
    },
  };
}

function withHint(host: GuidedHostContext, hint?: GuidedHostHint): GuidedHostContext {
  if (hint?.step) host.step = hint.step;
  if (hint && hint.targetScenario !== undefined) host.targetScenario = hint.targetScenario;
  return host;
}

export function universeHostContext(
  draft: JsonObject | null | undefined,
  entityId: string | null = null,
  surface = 'library:universes',
  hint?: GuidedHostHint,
): GuidedHostContext {
  return withHint(
    {
      surface,
      entityKind: 'universes',
      entityId,
      draft: draft ?? newUniverseDraft(),
    },
    hint,
  );
}

export function characterHostContext(
  draft: JsonObject | null | undefined,
  entityId: string | null = null,
  surface = 'library:characters',
  hint?: GuidedHostHint,
): GuidedHostContext {
  return withHint(
    {
      surface,
      entityKind: 'characters',
      entityId,
      draft: draft ?? newCharacterDraft(),
    },
    hint,
  );
}

export function landingNewUniverseHost(hint?: GuidedHostHint): GuidedHostContext {
  return universeHostContext(newUniverseDraft(), null, 'landing:new-universe', {
    step: hint?.step ?? 'universe',
    targetScenario: hint?.targetScenario,
  });
}

export function libraryCreateHost(
  kind: 'universes' | 'characters',
  draft?: JsonObject | null,
  hint?: GuidedHostHint,
): GuidedHostContext {
  if (kind === 'characters') {
    return characterHostContext(draft ?? newCharacterDraft(), null, 'library:characters', hint);
  }
  return universeHostContext(draft ?? newUniverseDraft(), null, 'library:universes', hint);
}
