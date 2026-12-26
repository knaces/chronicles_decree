// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { rememberWindowSpot, windowSpot, windowSpotKey } from '../window-spots';

beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  vi.stubGlobal('menubar', { visible: false });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('saves only what the person changes, and one spot per display', () => {
  const key = windowSpotKey('chat.state', { surfaceId: 'chat.state', chatId: 'c1', extra: { display: 'a/b/c' } });
  expect(key).toBe('chat.state:a/b/c');
  vi.stubGlobal('screenX', 10);
  vi.stubGlobal('screenY', 20);
  const stop = rememberWindowSpot(key);
  vi.advanceTimersByTime(3000);
  expect(windowSpot(key)).toEqual({});
  vi.stubGlobal('screenX', -900);
  vi.advanceTimersByTime(1000);
  expect(windowSpot(key)).toEqual({ left: -900, top: 20 });
  expect(windowSpot('chat.state')).toEqual({});
  stop();
  vi.stubGlobal('screenX', 5);
  vi.advanceTimersByTime(3000);
  expect(windowSpot(key).left).toBe(-900);
});

it('reads a damaged store as nothing', () => {
  window.localStorage.setItem('chronicles-window-spots', '{"a":{"left":"x","top":3},"b":1');
  expect(windowSpot('a')).toEqual({});
  window.localStorage.setItem('chronicles-window-spots', '{"a":{"left":"x","top":3}}');
  expect(windowSpot('a')).toEqual({ top: 3 });
});
