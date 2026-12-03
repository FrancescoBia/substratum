import { Alert, AlertDescription } from "@repo/ui/components/alert";
import { buttonVariants } from "@repo/ui/components/button";
import { DownloadIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { OffscreenMessage, Recovery } from "@/lib/messages";

/**
 * Opened when a screenshot or recording couldn't be saved to the instance, so
 * it isn't lost: says why, and offers the file as a download. Its address
 * carries only an id; the capture itself is asked of the offscreen document,
 * which holds the file.
 */
export function Recover() {
  const [recovery, setRecovery] = useState<Recovery | null | undefined>(undefined);

  useEffect(() => {
    const id = new URLSearchParams(location.search).get("id") ?? "";
    const message: OffscreenMessage = { target: "offscreen", type: "recovery", id };
    void (browser.runtime.sendMessage(message) as Promise<Recovery | null>)
      .then((found) => setRecovery(found && isOwnBlob(found.fileUrl) ? found : null))
      .catch(() => setRecovery(null));
  }, []);

  if (recovery === undefined) return null;

  if (!recovery) {
    return (
      <Page title="This capture is gone">
        <p className="text-muted-foreground mt-3 text-sm">
          Captures that couldn't be saved are kept only until Chrome closes or the extension
          restarts.
        </p>
      </Page>
    );
  }

  const { media, fileUrl, filename, reason } = recovery;

  return (
    <Page title={`Your ${media} wasn't saved to Substratum`}>
      <Alert className="mt-5" variant="destructive">
        <AlertDescription>{reason}</AlertDescription>
      </Alert>

      <div className="bg-muted mt-6 overflow-hidden rounded-lg">
        {media === "recording" ? (
          // oxlint-disable-next-line jsx-a11y/media-has-caption -- a screen recording has no speech to caption
          <video src={fileUrl} controls autoPlay loop muted className="w-full" />
        ) : (
          <img src={fileUrl} alt={filename} className="w-full" />
        )}
      </div>

      <a href={fileUrl} download={filename} className={buttonVariants({ className: "mt-4" })}>
        <DownloadIcon />
        Download {media}
      </a>
      <p className="text-muted-foreground mt-3 text-xs">
        Download it before closing Chrome. You can upload the file to Substratum by hand later.
      </p>
    </Page>
  );
}

function Page({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="flex min-h-screen justify-center p-10">
      <div className="w-full max-w-2xl">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {children}
      </div>
    </main>
  );
}

/** Only a blob: URL of this extension's own origin is ever offered. */
function isOwnBlob(url: string): boolean {
  return url.startsWith(`blob:${location.origin}/`);
}
