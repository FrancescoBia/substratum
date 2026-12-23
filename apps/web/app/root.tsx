import { ThemeProvider, ThemeScript } from "@repo/ui/components/theme-provider";
import { useContext } from "react";
import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
} from "react-router";

import { NonceContext } from "./lib/nonce";
import { setSecurityHeaders } from "./lib/security-headers.server";
import type { Route } from "./+types/root";
import "./app.css";

// Fonts are bundled (@fontsource-variable/geist via app.css) rather than fetched
// from a third party — a self-hosted instance shouldn't phone home to Google.
// The SVG favicon follows the OS color scheme; the .ico is for browsers without
// SVG favicon support. Both are rendered from packages/ui/src/assets/logo.
export const links: Route.LinksFunction = () => [
  { rel: "icon", href: "/favicon.ico", sizes: "48x48" },
  { rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
];

/** Images, API answers and everything else that isn't a page: those get theirs in entry.server.tsx. */
export const middleware: Route.MiddlewareFunction[] = [
  async (_, next) => {
    const response = await next();
    if (!response.headers.has("Content-Security-Policy")) setSecurityHeaders(response.headers);
    return response;
  },
];

export function Layout({ children }: { children: React.ReactNode }) {
  const nonce = useContext(NonceContext);

  return (
    // ThemeScript sets a class on <html> before hydration, which React would
    // otherwise report as an unexpected attribute.
    <html lang="en" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        {/* `viewport-fit=cover` paints under the notch and home indicator; what
            sits at an edge pads itself back with `env(safe-area-inset-*)`. */}
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="theme-color" media="(prefers-color-scheme: light)" content="#fafafa" />
        <meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0a0a0a" />
        <Meta />
        <Links />
        <ThemeScript nonce={nonce} />
      </head>
      <body>
        <ThemeProvider>{children}</ThemeProvider>
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let message = "Oops!";
  let details = "An unexpected error occurred.";
  let stack: string | undefined;

  if (isRouteErrorResponse(error)) {
    message = error.status === 404 ? "404" : "Error";
    details =
      error.status === 404 ? "The requested page could not be found." : error.statusText || details;
  } else if (import.meta.env.DEV && error && error instanceof Error) {
    details = error.message;
    stack = error.stack;
  }

  return (
    <main className="pt-16 p-4 container mx-auto">
      <h1>{message}</h1>
      <p>{details}</p>
      {stack && (
        <pre className="w-full p-4 overflow-x-auto">
          <code>{stack}</code>
        </pre>
      )}
    </main>
  );
}
