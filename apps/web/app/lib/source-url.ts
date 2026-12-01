/**
 * Turns what the Owner typed into a source page URL into the one to store:
 * `""` for blank, `null` if it isn't usable. Only http and https are ever
 * stored, and a bare address like `example.com/page` is taken as https.
 */
export function normalizeSourceUrl(input: string): string | null {
  const value = input.trim();
  if (!value) return "";
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value);
  let url: URL;
  try {
    url = new URL(hasScheme ? value : `https://${value}`);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  // Without a scheme, a lone word is more likely a typo than an intranet host,
  // and `mailto:me@example.com` would otherwise parse as credentials.
  if (!hasScheme && (!url.hostname.includes(".") || url.username || url.password)) return null;
  return url.href;
}
