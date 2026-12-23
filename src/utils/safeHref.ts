/**
 * Validates untrusted external URLs before rendering them in `<a href>` elements
 * so `javascript:`, `data:`, `vbscript:`, or malformed URIs can never execute.
 */
export function sanitizeExternalHref(raw?: string | null): string | null {
  const clean = String(raw ?? '').trim();
  if (!clean) return null;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}
