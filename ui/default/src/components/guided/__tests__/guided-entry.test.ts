import { describe, expect, it } from 'vitest';
import {
  characterHostContext,
  landingNewUniverseHost,
  libraryCreateHost,
  newCharacterDraft,
  newUniverseDraft,
  universeHostContext,
} from '../guided-entry';
import { guidedKindForHost, summarizeGuidedHostContext } from '@/stores';

describe('guided entry-point host builders', () => {
  it('builds universe hosts with identity, draft, and stepper/target hints', () => {
    const draft = { name: 'Ember', tags: ['a'], data: { scenarios: [] } };
    const host = universeHostContext(draft, 'uni:1', 'library:universes', {
      step: 'greeting',
      targetScenario: 'Tavern',
    });
    expect(host).toMatchObject({
      surface: 'library:universes',
      entityKind: 'universes',
      entityId: 'uni:1',
      draft,
      step: 'greeting',
      targetScenario: 'Tavern',
    });
    expect(guidedKindForHost(host)).toBe('greeting');
    const summary = summarizeGuidedHostContext(host);
    expect(summary).toContain('host_surface: library:universes');
    expect(summary).toContain('entity_kind: universes');
    expect(summary).toContain('entity_id: uni:1');
    expect(summary).toContain('"name": "Ember"');
    // UI-only hints never enter the server context summary.
    expect(summary).not.toContain('targetScenario');
    expect(summary).not.toContain('step');
  });

  it('builds character hosts, landing new-universe hosts, and library create hosts', () => {
    const characterDraft = newCharacterDraft();
    expect(characterDraft).toMatchObject({ name: '', tags: [], persona: false });
    const characterHost = characterHostContext(characterDraft, 'ch:1');
    expect(guidedKindForHost(characterHost)).toBe('character');
    expect(characterHost.entityKind).toBe('characters');

    const landing = landingNewUniverseHost();
    expect(landing.surface).toBe('landing:new-universe');
    expect(landing.entityId).toBeNull();
    expect(landing.step).toBe('universe');
    expect(landing.draft).toEqual(newUniverseDraft());

    const landingScenario = landingNewUniverseHost({ step: 'scenario' });
    expect(landingScenario.step).toBe('scenario');
    expect(guidedKindForHost(landingScenario)).toBe('scenario');

    const libraryCharacter = libraryCreateHost('characters');
    expect(libraryCharacter.entityKind).toBe('characters');
    expect(libraryCharacter.draft).toEqual(newCharacterDraft());
    const libraryUniverse = libraryCreateHost('universes', { name: 'X', data: {} });
    expect(libraryUniverse.entityKind).toBe('universes');
    expect((libraryUniverse.draft as Record<string, unknown>).name).toBe('X');
  });
});
