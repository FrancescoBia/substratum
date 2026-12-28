import { subscribe } from "node:diagnostics_channel";
import type { IncomingMessage } from "node:http";

/**
 * This server only speaks http, so behind a TLS proxy React Router sees
 * `http://host` while the browser sends `Origin: https://host`, and it rejects
 * the form post as cross-site. Restates that one origin as the http one; any
 * other host is left for React Router to refuse.
 */
export function originBehindTlsProxy(origin: string, host: string): string {
  if (!URL.canParse(origin) || !URL.canParse(`https://${host}`)) return origin;
  if (new URL(origin).origin !== new URL(`https://${host}`).origin) return origin;
  return new URL(`http://${host}`).origin;
}

// Preloaded with `node --import`, ahead of react-router-serve, which has no hook
// of its own. This channel fires before the server hands the request on.
subscribe("http.server.request.start", (message) => {
  const { headers } = (message as { request: IncomingMessage }).request;
  if (headers.origin && headers.host) {
    headers.origin = originBehindTlsProxy(headers.origin, headers.host);
  }
});
