import { afterEach, describe, expect, it, vi } from 'vitest';
import { countRead, reading$ } from '../reading';

let count = -1;
reading$.subscribe((next) => {
  count = next;
});

function clicked(isActive: boolean) {
  vi.stubGlobal('navigator', { userActivation: { isActive } });
}

afterEach(() => vi.unstubAllGlobals());

describe('reads that wait', () => {
  it('counts a read a click started until it is answered or fails', async () => {
    clicked(true);
    let answer!: (value: string) => void;
    const first = countRead('chats.open', new Promise<string>((resolve) => (answer = resolve)));
    const second = countRead('chats.search', Promise.reject(new Error('gone')));
    expect(count).toBe(2);
    await expect(second).rejects.toThrow('gone');
    expect(count).toBe(1);
    answer('chat');
    await expect(first).resolves.toBe('chat');
    expect(count).toBe(0);
  });

  it('leaves out what the app refreshes by itself, and saves', () => {
    clicked(false);
    void countRead('chats.open', new Promise(() => {}));
    clicked(true);
    void countRead('health.ping', new Promise(() => {}));
    expect(count).toBe(0);
  });
});
