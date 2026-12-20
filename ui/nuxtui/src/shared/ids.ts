// Client intent/id tokens shared by stores and sync. Formats match the
// existing idempotency/message-key builders: UUID when crypto.randomUUID is
// available, otherwise a timestamp + random base36 suffix.

export function randomToken(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Prefixed client id/token (`<prefix>:<randomToken>`). */
export function prefixedId(prefix = 'id'): string {
  return `${prefix}:${randomToken()}`;
}
