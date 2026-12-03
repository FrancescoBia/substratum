import { Alert, AlertDescription } from "@repo/ui/components/alert";
import { buttonVariants } from "@repo/ui/components/button";
import { DownloadIcon } from "lucide-react";

/**
 * Opened when a screenshot or recording couldn't be saved to the instance, so
 * it isn't lost: says why, and offers the file as a download. The file lives in
 * the offscreen document, which keeps its blob: URL alive.
 */
export function Recover() {
  const params = new URLSearchParams(location.search);
  const media = params.get("media") === "recording" ? "recording" : "screenshot";
  const file = params.get("file") ?? "";
  const name = params.get("name") ?? media;
  const reason = params.get("reason") ?? "";

  return (
    <main className="flex min-h-screen justify-center p-10">
      <div className="w-full max-w-2xl">
        <h1 className="text-2xl font-semibold tracking-tight">
          Your {media} wasn't saved to Substratum
        </h1>
        {reason && (
          <Alert className="mt-5" variant="destructive">
            <AlertDescription>{reason}</AlertDescription>
          </Alert>
        )}

        <div className="bg-muted mt-6 overflow-hidden rounded-lg">
          {media === "recording" ? (
            // oxlint-disable-next-line jsx-a11y/media-has-caption -- a screen recording has no speech to caption
            <video src={file} controls autoPlay loop muted className="w-full" />
          ) : (
            <img src={file} alt={name} className="w-full" />
          )}
        </div>

        <a href={file} download={name} className={buttonVariants({ className: "mt-4" })}>
          <DownloadIcon />
          Download {media}
        </a>
        <p className="text-muted-foreground mt-3 text-xs">
          Download it before closing Chrome. You can upload the file to Substratum by hand later.
        </p>
      </div>
    </main>
  );
}
