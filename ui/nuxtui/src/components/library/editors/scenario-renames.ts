// A chat names its scenario, so the save of a card says which scenarios were
// renamed and the server lets their chats follow. The draft remembers under which
// name each scenario is stored; the card itself never holds it.
import type { Scenario } from '@/contracts/wire.generated';
import type { UniverseDraftValue } from './editor-helpers';

const WAS = '$stored_name';
type Tagged = Scenario & { [WAS]?: string };

/** The stored name of each scenario in the draft; empty for a new one. */
function storedNames(value: UniverseDraftValue): string[] {
  const list = value.data.scenarios ?? [];
  const known = value.scenario_names;
  if (!known) return list.map((scenario) => scenario.name);
  // Guided add and the JSON field change the list too: the name finds the entry then.
  return list.map(({ name }, index) =>
    (known[index]?.name === name ? known[index] : known.find((entry) => entry.name === name))?.was ?? '');
}

function withStoredNames(value: UniverseDraftValue, was: readonly string[]): UniverseDraftValue {
  const { scenario_names: _names, ...rest } = value;
  const names = (value.data.scenarios ?? []).map(({ name }, index) => ({ name, was: was[index] ?? '' }));
  return names.every((entry) => entry.was === entry.name) ? rest : { ...rest, scenario_names: names };
}

/** Changes the scenarios of a draft; each keeps its stored name through a rename or a move. */
export function changeScenarios(
  value: UniverseDraftValue,
  mutator: (list: Scenario[]) => Scenario[],
): UniverseDraftValue {
  const was = storedNames(value);
  const tagged = (value.data.scenarios ?? []).map((scenario, index): Tagged => ({ ...scenario, [WAS]: was[index] }));
  const taken = new Set<string>();
  const next: string[] = [];
  const scenarios = (mutator(tagged) as Tagged[]).map(({ [WAS]: stored = '', ...scenario }) => {
    // A copy stands after its original and is a new scenario.
    next.push(taken.has(stored) ? '' : stored);
    taken.add(stored);
    return scenario as Scenario;
  });
  return withStoredNames({ ...value, data: { ...value.data, scenarios } }, next);
}

/** What the save of this draft renames: stored name to new name. */
export function renamedScenarios(value: UniverseDraftValue): Record<string, string> {
  const names = (value.data.scenarios ?? []).map((scenario) => scenario.name.trim());
  return Object.fromEntries(
    storedNames(value).flatMap((was, index) => (was && was !== names[index] ? [[was, names[index]!]] : [])),
  );
}

/** A draft edited further while `renamed` was saved: those names are stored now. */
export function afterRename(value: UniverseDraftValue, renamed: Record<string, string>): UniverseDraftValue {
  return withStoredNames(value, storedNames(value).map((was) => renamed[was] ?? was));
}
