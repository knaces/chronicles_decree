import { expect, it } from 'vitest';
import type { Chat } from '@/contracts/wire.generated';
import { chatListItem } from '../chat-list-core';

const lastLine = (text: string): string =>
  chatListItem({ id: 'c1', name: 'One', preview: { last_text: text } } as unknown as Chat, new Map(), new Set()).lastLine;

it('the last line of a chat shows words, not markup', () => {
  expect(lastLine('The last one **fresh**. | Mark | Meaning | |---|:--| | Circle | paid |')).toBe(
    'The last one fresh. Mark Meaning Circle paid',
  );
  expect(lastLine('A tally. | Mark | Meaning | |---|--')).toBe('A tally. Mark Meaning');
  expect(lastLine('She nods. > Keep it low.')).toBe('She nods. Keep it low.');
  expect(lastLine('## The stair')).toBe('The stair');
  expect(lastLine('Hi - what now? 5-6 people, #1 of all.')).toBe('Hi - what now? 5-6 people, #1 of all.');
});
