// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest';
import { makeRoomForKeyboard } from '../keyboard-room';

const PLAIN = 'width=device-width, initial-scale=1.0';
const content = () => document.querySelector('meta[name="viewport"]')?.getAttribute('content');

beforeEach(() => {
  document.head.innerHTML = `<meta name="viewport" content="${PLAIN}">`;
});

it('asks Firefox on Android to shrink the page for the keyboard', () => {
  makeRoomForKeyboard('Mozilla/5.0 (Android 15; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0');
  expect(content()).toBe(`${PLAIN}, interactive-widget=resizes-content`);
});

it.each([
  'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:146.0) Gecko/20100101 Firefox/146.0',
])('leaves the tag alone in %s', (agent) => {
  makeRoomForKeyboard(agent);
  expect(content()).toBe(PLAIN);
});
