import { describe, expect, it } from 'vitest';
import {
  OFFLINE_BLOCK_MS,
  SEND_BLOCK_REASONS,
  chatSendBlockReason,
  computeSendBlockReason,
  isOfflineBlocked,
} from '../health-core';

describe('offline threshold', () => {
  it('uses 30s threshold', () => {
    expect(OFFLINE_BLOCK_MS).toBe(30_000);
    expect(isOfflineBlocked(true, null, 100_000)).toBe(false);
    expect(isOfflineBlocked(false, null, 100_000)).toBe(true);
    expect(isOfflineBlocked(false, 10_000, 10_000 + 10_000)).toBe(false);
    expect(isOfflineBlocked(false, 10_000, 10_000 + 29_999)).toBe(false);
    expect(isOfflineBlocked(false, 10_000, 10_000 + 30_000)).toBe(true);
  });
});

describe('send block reasons', () => {
  it('allows sending when online, healthy chat, authenticated', () => {
    expect(
      computeSendBlockReason({
        online: true,
        offlineSince: null,
        now: 50_000,
        chatId: 'chat:1',
        chatHealth: {},
        syncState: 'authenticated',
      }),
    ).toBeNull();
  });

  it('blocks all chats only after the offline threshold', () => {
    const before = computeSendBlockReason({
      online: false,
      offlineSince: 10_000,
      now: 20_000,
      chatId: 'chat:1',
      chatHealth: {},
      syncState: 'authenticated',
    });
    expect(before).toBeNull();
    const after = computeSendBlockReason({
      online: false,
      offlineSince: 10_000,
      now: 10_000 + OFFLINE_BLOCK_MS,
      chatId: 'chat:1',
      chatHealth: {},
      syncState: 'authenticated',
    });
    expect(after).toBe(SEND_BLOCK_REASONS.offline);
  });

  it('per-chat outage blocks only that chat', () => {
    const health = { 'chat:1': 'offline' as const };
    const base = {
      online: true,
      offlineSince: null,
      now: 50_000,
      chatHealth: health,
      syncState: 'authenticated' as const,
    };
    expect(computeSendBlockReason({ ...base, chatId: 'chat:1' })).toBe(SEND_BLOCK_REASONS.chatOffline);
    expect(computeSendBlockReason({ ...base, chatId: 'chat:2' })).toBeNull();
    expect(computeSendBlockReason({ ...base, chatId: null })).toBeNull();
    expect(chatSendBlockReason(health, 'chat:1')).toBe(SEND_BLOCK_REASONS.chatOffline);
    expect(chatSendBlockReason(health, 'chat:2')).toBeNull();
  });

  it('resyncing blocks that chat; stale does not block send', () => {
    const resyncing = {
      online: true,
      offlineSince: null,
      now: 1,
      chatId: 'chat:1',
      chatHealth: { 'chat:1': 'resyncing' as const },
      syncState: 'authenticated' as const,
    };
    expect(computeSendBlockReason(resyncing)).toBe(SEND_BLOCK_REASONS.chatResyncing);
    const stale = { ...resyncing, chatHealth: { 'chat:1': 'stale' as const } };
    expect(computeSendBlockReason(stale)).toBeNull();
  });

  it('blocks when not authenticated', () => {
    expect(
      computeSendBlockReason({
        online: true,
        offlineSince: null,
        now: 1,
        chatId: 'chat:1',
        chatHealth: {},
        syncState: 'anonymous',
      }),
    ).toBe(SEND_BLOCK_REASONS.notConnected);
  });
});
