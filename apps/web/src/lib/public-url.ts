/**
 * The address people reach Sutra at, from PUBLIC_URL (the same setting the API builds share links from). Next
 * resolves the link-preview picture and page address against it, so a chat page shared on WhatsApp or Instagram
 * points at the real website rather than at localhost. Without a usable PUBLIC_URL: this computer's web app.
 */
export function publicBase(value: string | undefined = process.env.PUBLIC_URL, port: string | undefined = process.env.PORT): URL {
  try {
    const u = new URL((value ?? '').trim());
    if (u.protocol === 'https:' || u.protocol === 'http:') return new URL(u.origin);
  } catch {
    // not an address: fall back below
  }
  return new URL(`http://localhost:${port || 4800}`);
}
