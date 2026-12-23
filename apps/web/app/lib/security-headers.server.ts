/**
 * Tells browsers to load and run only what this instance serves, and to never
 * show it inside another site.
 *
 * `nonce` lets a page's own inline scripts run. Without one, as on images and
 * API responses, no inline script can.
 */
export function setSecurityHeaders(headers: Headers, nonce?: string): void {
  headers.set(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      `script-src 'self'${nonce ? ` 'nonce-${nonce}'` : ""}`,
      // React renders `style` props as attributes, which can't carry a nonce.
      "style-src 'self' 'unsafe-inline'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; "),
  );
  headers.set("X-Content-Type-Options", "nosniff");
  // Keeps the address of a private instance from the sites it links to. Not
  // `no-referrer`: that turns the Origin of our own form posts into "null", and
  // React Router refuses them.
  headers.set("Referrer-Policy", "same-origin");
}
