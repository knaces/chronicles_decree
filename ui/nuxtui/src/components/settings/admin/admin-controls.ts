// System admin control descriptors (confirmation copy + button metadata) for
// the Admin System section. Pure helpers only so unit tests run in Node.

export type AdminControlKey = 'kick-all' | 'relisten' | 'restart' | 'rotate-key';

export type AdminControlColor = 'warning' | 'neutral' | 'error';

export interface AdminControlDef {
  key: AdminControlKey;
  label: string;
  title: string;
  message: string;
  confirmLabel: string;
  destructive: boolean;
  color: AdminControlColor;
}

export const SYSTEM_CONTROL_DEFS: readonly AdminControlDef[] = [
  {
    key: 'kick-all',
    label: 'Kick all sessions',
    title: 'Kick all sessions',
    message:
      'Sign out every session? Other devices must authenticate again. This window is also signed out.',
    confirmLabel: 'Kick all sessions',
    destructive: true,
    color: 'warning',
  },
  {
    key: 'relisten',
    label: 'Use the saved address',
    title: 'Use the saved address',
    message:
      'Answer on the saved address and port from now on? No restart is needed. A window that was opened with another address loses its connection.',
    confirmLabel: 'Use it',
    destructive: false,
    color: 'neutral',
  },
  {
    key: 'restart',
    label: 'Restart server',
    title: 'Restart server',
    message: 'Restart the server process? Active streams and requests are interrupted.',
    confirmLabel: 'Restart server',
    destructive: true,
    color: 'error',
  },
  {
    key: 'rotate-key',
    label: 'Rotate signing key',
    title: 'Rotate signing key',
    message:
      'Rotate the session signing key? Existing tokens are validated under retired keys only until they retire.',
    confirmLabel: 'Rotate signing key',
    destructive: false,
    color: 'warning',
  },
];

const CONTROL_BY_KEY: ReadonlyMap<string, AdminControlDef> = new Map(
  SYSTEM_CONTROL_DEFS.map((def) => [def.key, def]),
);

export function adminControlDef(key: AdminControlKey): AdminControlDef | undefined {
  return CONTROL_BY_KEY.get(key);
}
