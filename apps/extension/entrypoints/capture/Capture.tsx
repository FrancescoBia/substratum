import { Button } from "@repo/ui/components/button";
import { Separator } from "@repo/ui/components/separator";
import { Switch } from "@repo/ui/components/switch";
import { CameraIcon, CircleIcon, SquareIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { PopupMessage, PopupStatus } from "@/lib/messages";
import { isSiteFixOn, toggleSiteFix, type ToggleOutcome } from "@/lib/sites";

type Tab = { id: number; windowId: number; url?: string };

/**
 * The toolbar popup, while the beta is on: screenshot or record the visible
 * tab, and the overlay fix that a click on the icon switches without it.
 */
export function Capture() {
  const [tab, setTab] = useState<Tab | null>(null);
  const [status, setStatus] = useState<PopupStatus | null>(null);
  const [overlay, setOverlay] = useState(false);
  const [overlayNote, setOverlayNote] = useState<string | null>(null);

  useEffect(() => {
    void browser.tabs.query({ active: true, currentWindow: true }).then(([active]) => {
      if (active?.id === undefined) return;
      setTab({ id: active.id, windowId: active.windowId, url: active.url });
      void isSiteFixOn(active.url).then(setOverlay);
    });
    void send<PopupStatus>({ type: "status" }).then(setStatus);
  }, []);

  if (!tab || !status) return <Shell />;

  if (!status.paired) {
    return (
      <Shell>
        <p className="text-muted-foreground text-sm">
          Pair your Substratum instance to save screenshots and recordings.
        </p>
        <Button className="mt-3 w-full" onClick={() => void browser.runtime.openOptionsPage()}>
          Open options
        </Button>
      </Shell>
    );
  }

  function act(message: PopupMessage) {
    void send(message);
    window.close();
  }

  function switchOverlay() {
    if (!tab) return;
    // Straight from the click: the permission prompt needs its user gesture.
    void toggleSiteFix(tab).then((outcome) => {
      setOverlayNote(overlayMessage(outcome));
      return isSiteFixOn(tab.url).then(setOverlay);
    });
  }

  return (
    <Shell>
      <div className="flex flex-col gap-2">
        <Button
          variant="outline"
          className="justify-start"
          onClick={() => act({ type: "screenshot", tabId: tab.id, windowId: tab.windowId })}
        >
          <CameraIcon />
          Take screenshot
        </Button>
        {status.recording ? (
          <Button
            variant="destructive"
            className="justify-start"
            onClick={() => act({ type: "record-stop" })}
          >
            <SquareIcon />
            Stop and save
          </Button>
        ) : (
          <Button
            variant="outline"
            className="justify-start"
            onClick={() => act({ type: "record-start", tabId: tab.id })}
          >
            <CircleIcon className="fill-destructive text-destructive" />
            Start recording
          </Button>
        )}
      </div>

      <Separator className="my-3" />

      <label className="flex cursor-pointer items-center justify-between gap-3 text-sm">
        <span>See through overlays on this site</span>
        <Switch checked={overlay} onCheckedChange={switchOverlay} />
      </label>
      {overlayNote && <p className="text-muted-foreground mt-2 text-xs">{overlayNote}</p>}
    </Shell>
  );
}

function Shell({ children }: { children?: ReactNode }) {
  return (
    <main className="w-72 p-3">
      <h1 className="mb-3 text-sm font-semibold">Substratum</h1>
      {children}
    </main>
  );
}

function overlayMessage(outcome: ToggleOutcome): string | null {
  switch (outcome.kind) {
    case "off":
      return "Tabs already open on this site keep the fix until they're reloaded.";
    case "instance":
      return "That's your Substratum instance, so there's nothing to switch here.";
    case "not-a-site":
      return "Seeing through overlays only works on websites served over http or https.";
    default:
      return null;
  }
}

function send<T = void>(message: PopupMessage): Promise<T> {
  return browser.runtime.sendMessage(message) as Promise<T>;
}
