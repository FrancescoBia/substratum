import { Alert, AlertDescription } from "@repo/ui/components/alert";
import { Button } from "@repo/ui/components/button";
import { Checkbox } from "@repo/ui/components/checkbox";
import { Input } from "@repo/ui/components/input";
import { Label } from "@repo/ui/components/label";
import { Switch } from "@repo/ui/components/switch";
import { useEffect, useState } from "react";
import { isBetaOn, onBetaChanged, setBetaOn } from "@/lib/beta";
import {
  getInstanceUrl,
  hasPermission,
  requestPermission,
  setInstanceUrl,
  toOrigin,
} from "@/lib/instance";
import {
  disableSite,
  enableSite,
  getAddedSites,
  isSiteEnabled,
  removeAddedSite,
  SITES,
  type Site,
} from "@/lib/sites";

type Status =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "ok"; message: string }
  | { kind: "bad"; message: string };

export function Options() {
  const [input, setInput] = useState("");
  const [paired, setPaired] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  useEffect(() => {
    getInstanceUrl().then((url) => {
      if (!url) return;
      setPaired(url);
      setInput(url);
    });
  }, []);

  /**
   * Pair, then immediately check the session. That check is the whole auth
   * spike: if it reports the signed-in email, Chrome sent our SameSite=Lax
   * session cookie on an extension-originated request, which is what the
   * session model assumes. If it reports "not signed in" while the app clearly
   * is, the assumption is wrong and we fall back to token auth.
   */
  async function pair() {
    const origin = toOrigin(input);
    if (!origin) {
      setStatus({
        kind: "bad",
        message: "That doesn't look like a URL. Try http://localhost:3000",
      });
      return;
    }

    setStatus({ kind: "checking" });

    if (!(await hasPermission(origin)) && !(await requestPermission(origin))) {
      setStatus({
        kind: "bad",
        message: "Permission denied — the extension can't reach that instance.",
      });
      return;
    }

    await setInstanceUrl(origin);
    setPaired(origin);
    await checkSession(origin);
  }

  async function checkSession(origin: string) {
    setStatus({ kind: "checking" });
    try {
      const response = await fetch(`${origin}/api/session`, {
        credentials: "include",
      });
      const body = (await response.json()) as {
        authenticated: boolean;
        email?: string;
      };

      setStatus(
        body.authenticated
          ? { kind: "ok", message: `Connected, signed in as ${body.email}.` }
          : {
              kind: "bad",
              message:
                "Reached the instance, but it doesn't see you as signed in. Sign in to Substratum in this browser, then check again.",
            },
      );
    } catch (error) {
      setStatus({
        kind: "bad",
        message: `Couldn't reach ${origin} — ${error instanceof Error ? error.message : "request failed"}`,
      });
    }
  }

  const busy = status.kind === "checking";

  return (
    <main className="flex min-h-screen justify-center p-10">
      <div className="w-full max-w-md">
        <h1 className="text-2xl font-semibold tracking-tight">Substratum</h1>
        <p className="text-muted-foreground mt-2 text-sm">
          Point this extension at your own Substratum instance. Then right-click any image or video
          on the web and choose{" "}
          <strong className="text-foreground font-medium">Save to Substratum</strong>.
        </p>

        <div className="mt-8 flex flex-col gap-2">
          <Label htmlFor="instance">Instance URL</Label>
          <Input
            id="instance"
            type="url"
            placeholder="https://substratum.example.com"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && pair()}
          />
        </div>

        <div className="mt-3 flex gap-2">
          <Button onClick={pair} disabled={busy}>
            {paired === toOrigin(input) && paired ? "Re-pair" : "Pair instance"}
          </Button>
          {paired && (
            <Button variant="outline" onClick={() => checkSession(paired)} disabled={busy}>
              Check connection
            </Button>
          )}
        </div>

        {status.kind !== "idle" && (
          // The success case has no variant of its own — `destructive` is the
          // only one the design system offers — so a passing check is a plain
          // alert and only a failure is coloured.
          <Alert className="mt-5" variant={status.kind === "bad" ? "destructive" : "default"}>
            <AlertDescription>{busy ? "Checking…" : status.message}</AlertDescription>
          </Alert>
        )}

        {paired && (
          <p className="text-muted-foreground mt-6 text-xs">
            Paired with <code className="bg-muted rounded px-1 py-0.5">{paired}</code>
          </p>
        )}

        <SiteFixes />
        <BetaFeatures />
      </div>
    </main>
  );
}

/**
 * Opt-in fixes for sites that cover their images and videos so right-click
 * can't reach them. Each one asks for that site's permission, and nothing more.
 */
function SiteFixes() {
  const [enabled, setEnabled] = useState<Record<string, boolean>>({});
  const [added, setAdded] = useState<string[]>([]);

  useEffect(() => {
    const refresh = () => {
      readEnabled().then(setEnabled);
      getAddedSites().then(setAdded);
    };
    refresh();
    // A click on the toolbar icon, or a revoke in chrome://extensions, can
    // change either list while this page is open.
    browser.storage.onChanged.addListener(refresh);
    browser.permissions.onRemoved.addListener(refresh);
    return () => {
      browser.storage.onChanged.removeListener(refresh);
      browser.permissions.onRemoved.removeListener(refresh);
    };
  }, []);

  async function toggle(site: Site, on: boolean) {
    // The permission prompt needs the click's user gesture, so it's requested
    // before anything else is awaited.
    await (on ? enableSite(site) : disableSite(site));
    setEnabled(await readEnabled());
  }

  return (
    <section className="mt-10">
      <h2 className="text-sm font-semibold">Hidden images and videos</h2>
      <p className="text-muted-foreground mt-1 text-sm">
        Some sites lay an invisible layer over their images and videos, so right-click never reaches
        them. Switching a site on lets Substratum see through that layer when you right-click — and
        needs permission to run on that site.
      </p>
      <div className="mt-4 flex flex-col gap-3">
        {SITES.map((site) => (
          <label key={site.id} className="flex cursor-pointer items-center gap-2 text-sm">
            <Checkbox
              checked={enabled[site.id] ?? false}
              onCheckedChange={(checked) => toggle(site, checked)}
            />
            <span>{site.name}</span>
          </label>
        ))}
        {added.map((origin) => (
          <div key={origin} className="flex items-center justify-between gap-2 text-sm">
            <code className="bg-muted truncate rounded px-1 py-0.5">{new URL(origin).host}</code>
            <Button variant="outline" size="xs" onClick={() => removeAddedSite(origin)}>
              Remove
            </Button>
          </div>
        ))}
      </div>
      <p className="text-muted-foreground mt-3 text-xs">
        For any other site, click the Substratum icon in the toolbar while you're on it; click again
        to switch it off. Tabs already open on a site you switch off keep the fix until they're
        reloaded.
      </p>
    </section>
  );
}
/**
 * One switch for every feature still in beta. Nothing is hidden: the list says
 * what switching it on brings.
 */
function BetaFeatures() {
  const [on, setOn] = useState(false);

  useEffect(() => {
    const refresh = () => void isBetaOn().then(setOn);
    refresh();
    return onBetaChanged(refresh);
  }, []);

  return (
    <section className="mt-10">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor="beta" className="text-sm font-semibold">
          Try beta features
        </Label>
        {/* Straight from the click: switching on asks for permission. */}
        <Switch
          id="beta"
          checked={on}
          onCheckedChange={(checked) => void setBetaOn(checked).then(setOn)}
        />
      </div>
      <p className="text-muted-foreground mt-1 text-sm">
        Features that work, but aren't finished. Switching this on brings:
      </p>
      <ul className="text-muted-foreground mt-2 list-disc pl-5 text-sm">
        <li>
          <strong className="text-foreground font-medium">Screenshots and recordings</strong> of the
          tab you're on, saved straight to your library. The toolbar icon opens a menu for them, and
          the overlay switch moves into it. Recording asks for permission to capture tabs.
        </li>
      </ul>
      <p className="text-muted-foreground mt-3 text-xs">
        To capture with the keyboard, set shortcuts in chrome://extensions/shortcuts.
      </p>
    </section>
  );
}

async function readEnabled(): Promise<Record<string, boolean>> {
  const entries = await Promise.all(
    SITES.map(async (site) => [site.id, await isSiteEnabled(site)] as const),
  );
  return Object.fromEntries(entries);
}
