import { describe, expect, it } from 'vitest';
import { effectScope, nextTick } from 'vue';
import { useLiveAnnouncement } from '../use-live-announcement';

async function settle(): Promise<void> {
  await nextTick();
  await nextTick();
}

describe('useLiveAnnouncement', () => {
  it('clears then sets on the next tick and re-announces identical consecutive messages', async () => {
    const { message, announce } = useLiveAnnouncement();
    expect(message.value).toBe('');

    announce('Saved');
    expect(message.value).toBe('');
    await settle();
    expect(message.value).toBe('Saved');

    announce('Saved');
    expect(message.value).toBe('');
    await settle();
    expect(message.value).toBe('Saved');
  });

  it('lets the last announcement win when superseded during the tick', async () => {
    const { message, announce } = useLiveAnnouncement();
    announce('First');
    announce('Second');
    announce('Third');
    await settle();
    expect(message.value).toBe('Third');
  });

  it('clear cancels a pending announcement', async () => {
    const { message, announce, clear } = useLiveAnnouncement();
    announce('Pending');
    clear();
    await settle();
    expect(message.value).toBe('');

    announce('Done');
    await settle();
    expect(message.value).toBe('Done');
    clear();
    expect(message.value).toBe('');
  });

  it('cancels pending writes and clears the region on scope disposal', async () => {
    const scope = effectScope();
    const controller = scope.run(() => useLiveAnnouncement());
    expect(controller).toBeDefined();
    controller!.announce('Pending dispose');
    scope.stop();
    await settle();
    expect(controller!.message.value).toBe('');

    const secondScope = effectScope();
    const second = secondScope.run(() => useLiveAnnouncement())!;
    second.announce('Visible');
    await settle();
    expect(second.message.value).toBe('Visible');
    secondScope.stop();
    expect(second.message.value).toBe('');
    second.announce('After dispose');
    await settle();
    expect(second.message.value).toBe('');
  });
});
