import { isRecord } from '@/stores/helpers';

/**
 * Reads a ComfyUI workflow in API format. It catches the usual mistake, the
 * file ComfyUI's screen saves; the server checks the rest when it is saved.
 */
export function readWorkflow(source: string): {
  workflow: Record<string, unknown> | null;
  error: string;
} {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    return { workflow: null, error: 'This is not a JSON file.' };
  }
  if (!isRecord(value) || Object.keys(value).length === 0) {
    return { workflow: null, error: 'There is no workflow in it.' };
  }
  if (Array.isArray(value.nodes)) {
    return {
      workflow: null,
      error: "This is the workflow as ComfyUI's screen saves it. In ComfyUI choose Export (API) and use that file.",
    };
  }
  return { workflow: value, error: '' };
}
