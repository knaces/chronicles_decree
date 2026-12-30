import { expect, it } from 'vitest';
import { readLeftOut } from '../left-out';

it('reads the chats a profile file is without', () => {
  // As the server writes it (profile_file_header_test.go).
  const header = '%7B%22chats%22:%5B%7B%22name%22:%22H%C3%A4fen%20100%25%22%2C%22reason%22:%22older%22%7D%5D%2C%22count%22:1%7D';
  expect(readLeftOut(header)).toEqual({ count: 1, chats: [{ name: 'Häfen 100%', reason: 'older' }] });
  expect(readLeftOut(null)).toBeNull();
  // Something was left out, whatever a later server says about it.
  expect(readLeftOut('%')).toEqual({ count: 1, chats: [] });
});
