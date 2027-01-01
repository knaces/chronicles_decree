import { expect, it } from 'vitest';
import type { Scenario } from '@/contracts/wire.generated';
import { duplicateArrayItem, moveArrayItem } from '../editor-helpers';
import type { UniverseDraftValue } from '../editor-helpers';
import { afterRename, changeScenarios, renamedScenarios } from '../scenario-renames';

const draft = (...names: string[]): UniverseDraftValue => ({
  name: 'Mill', created_by: '', created_date: '', version: '', tags: [],
  data: { scenarios: names.map((name) => ({ name })) },
});
const rename = (value: UniverseDraftValue, index: number, name: string) =>
  changeScenarios(value, (list) => list.map((item, at) => (at === index ? { ...item, name } : item)));
const namesOf = (value: UniverseDraftValue) => value.data.scenarios!.map((item) => item.name);

it('a rename is followed through typing, and undoing it leaves the draft as it was', () => {
  const typed = ['Midnigh', 'Midnight '].reduce((value, name) => rename(value, 0, name), draft('Night', 'Day'));
  expect(renamedScenarios(typed)).toEqual({ Night: 'Midnight' });
  expect(typed.data.scenarios).toEqual([{ name: 'Midnight ' }, { name: 'Day' }]);
  expect(rename(typed, 0, 'Night')).toEqual(draft('Night', 'Day'));
});

it('two scenarios can swap names, also through a moment when both are the same', () => {
  const same = rename(draft('Night', 'Day'), 1, 'Night');
  expect(renamedScenarios(rename(same, 0, 'Day'))).toEqual({ Night: 'Day', Day: 'Night' });
});

it('deleting one and adding another is no rename, nor is a copy', () => {
  const removed = changeScenarios(draft('Night', 'Day'), (list) => list.slice(1));
  const added = changeScenarios(removed, (list) => [...list, { name: 'Scenario' } as Scenario]);
  expect(renamedScenarios(rename(added, 1, 'Dusk'))).toEqual({});
  const copied = changeScenarios(draft('Night', 'Day'), (list) => duplicateArrayItem(list, 0, 'name'));
  expect(namesOf(copied)).toEqual(['Night', 'Night copy', 'Day']);
  expect(renamedScenarios(rename(copied, 1, 'Dusk'))).toEqual({});
  const moved = changeScenarios(rename(copied, 0, 'Midnight'), (list) => moveArrayItem(list, 0, 2));
  expect(renamedScenarios(moved)).toEqual({ Night: 'Midnight' });
});

it('a new scenario under the old name does not take the chats of the renamed one', () => {
  const again = changeScenarios(rename(draft('Night'), 0, 'Midnight'), (list) => [...list, { name: 'Night' } as Scenario]);
  expect(renamedScenarios(again)).toEqual({ Night: 'Midnight' });
});

it('typing on while the rename is saved goes on from the saved name', () => {
  const sent = rename(draft('Night'), 0, 'Midnight');
  expect(renamedScenarios(afterRename(rename(sent, 0, 'Midnight hour'), renamedScenarios(sent)))).toEqual({
    Midnight: 'Midnight hour',
  });
  expect(afterRename({ ...sent, name: 'Mill 2' }, { Night: 'Midnight' })).toEqual({ ...draft('Midnight'), name: 'Mill 2' });
});
