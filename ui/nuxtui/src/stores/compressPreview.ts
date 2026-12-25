import { sync } from '@/sync';
import { toUiError } from './helpers';
import type { UiError } from './types';

// Manual compression of one text for the user to review: the server compresses
// it and stores nothing. Saving the result is an ordinary edit by the caller.

export type CompressPreviewResult =
  | { ok: true; text: string; model: string }
  | { ok: false; error: UiError };

export async function previewCompression(text: string): Promise<CompressPreviewResult> {
  try {
    const out = await sync.compression.preview({ text });
    return { ok: true, text: out.text, model: out.model };
  } catch (cause) {
    return { ok: false, error: toUiError(cause) };
  }
}
