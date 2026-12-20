// Browser download helpers for editor Advanced export actions (JSON bundle /
// archive blob). The store returns data; components create the detached anchor
// and object URL here (never fetch).

export function safeExportSlug(text: string, fallback = 'export'): string {
  const slug = (text ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return slug.length > 0 ? slug : fallback;
}

export function downloadBlob(blob: Blob, filename: string): boolean {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return false;
  }
  let url = '';
  try {
    url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    return true;
  } catch {
    return false;
  } finally {
    if (url.length > 0) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Revocation is best-effort; the download already started.
      }
    }
  }
}

export function downloadJson(value: unknown, filename: string): boolean {
  const text = JSON.stringify(value, null, 2) ?? 'null';
  return downloadBlob(new Blob([text], { type: 'application/json' }), filename);
}
