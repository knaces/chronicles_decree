// Pure helpers for failed UI-state outbox rows. No Vue/sync runtime imports
// so unit tests can exercise the logic in Node.

export interface FailedUiWriteRow {
  path?: string;
  messageKey: string;
  error?: { code?: string; message?: string };
}

export interface FailedUiWriteDescription {
  label: string;
  detail: string;
  code: string;
}

export const FAILED_UI_WRITE_DEFAULT_DETAIL =
  'The write failed; writes to this area are paused until retried or discarded.';

const DEFAULT_CODE = 'error';

interface ParsedUiMessageKey {
  namespace: string;
  key: string;
  deleteIntent: boolean;
}

/** Parse `ui:<namespace>:<key>:<scope>[:delete]` (scope may contain colons). */
function parseUiMessageKey(messageKey: string): ParsedUiMessageKey | null {
  if (!messageKey.startsWith('ui:')) return null;
  let body = messageKey.slice(3);
  let deleteIntent = false;
  if (body.endsWith(':delete')) {
    deleteIntent = true;
    body = body.slice(0, -':delete'.length);
  }
  const first = body.indexOf(':');
  if (first <= 0) return null;
  const second = body.indexOf(':', first + 1);
  if (second <= first + 1) return null;
  const namespace = body.slice(0, first);
  const key = body.slice(first + 1, second);
  const scope = body.slice(second + 1);
  if (!namespace || !key || !scope) return null;
  return { namespace, key, deleteIntent };
}

export function describeFailedUiWrite(row: FailedUiWriteRow): FailedUiWriteDescription {
  const parsed = parseUiMessageKey(row.messageKey);
  const label = parsed
    ? `${parsed.namespace} / ${parsed.key}${parsed.deleteIntent ? ' (delete)' : ''}`
    : row.messageKey || row.path || 'UI write';
  const errorMessage = row.error?.message;
  const detail =
    typeof errorMessage === 'string' && errorMessage.trim().length > 0
      ? errorMessage.trim()
      : FAILED_UI_WRITE_DEFAULT_DETAIL;
  const code = row.error?.code && row.error.code.length > 0 ? row.error.code : DEFAULT_CODE;
  return { label, detail, code };
}
