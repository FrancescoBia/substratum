import { Button, buttonVariants } from "@repo/ui/components/button";
import { Kbd } from "@repo/ui/components/kbd";
import { CheckIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, redirect, useNavigate, useRouteLoaderData, useSearchParams } from "react-router";
import { requireOwnerSession } from "~/auth/session.server";
import { DETAIL_PARAM, AssetEditorForm, useAssetEditor } from "~/components/asset-editor";
import { VideoPlayer } from "~/components/video-player/video-player";
import { fullSizeSrcSet, naturalFit } from "~/lib/image-variants";
import { listUntriaged, type ImageDetail } from "~/lib/library.server";
import { countLabel } from "~/lib/media";
import type { loader as libraryLoader } from "~/routes/library";
import type { Route } from "./+types/triage";
import { ViewHeader } from "~/components/image-grid";

/** Set instead of `?image=` once the queue has been walked to the end. */
const DONE_PARAM = "done";

export function meta() {
  return [{ title: "Triage · Substratum" }];
}

export async function loader({ request }: Route.LoaderArgs) {
  await requireOwnerSession(request);

  const queue = await listUntriaged();

  // The current item lives in `?image=`, which the library layout loads as the
  // full `ImageDetail` the edit form needs. Entering triage pins it to the
  // first item, so the server HTML already has the form.
  //
  // Not `url.pathname`: on a client navigation that is `/triage.data`.
  const params = new URL(request.url).searchParams;
  if (queue.length > 0 && !params.has(DETAIL_PARAM) && !params.has(DONE_PARAM)) {
    params.set(DETAIL_PARAM, queue[0].id);
    throw redirect(`/triage?${params}`);
  }

  return { queue };
}

/**
 * The focused inbox: one asset at a time, boards on number keys, the same edit
 * form as the detail panel. Built for clearing a backlog in one sitting.
 *
 * The queue is captured once on entry and walked locally. Filing an asset makes
 * it triaged, so a live-updating queue would reshuffle underneath the cursor.
 */
export default function Triage({ loaderData }: Route.ComponentProps) {
  const library = useRouteLoaderData<typeof libraryLoader>("routes/library");
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  // Snapshotted, and this genuinely matters: every save revalidates the loader
  // and shrinks its queue. Reading that live would pull items out from under
  // the cursor. Re-taken only when the URL points at an asset the snapshot has
  // never seen — something captured since, reached through the sidebar link.
  const [queue, setQueue] = useState(() => loaderData.queue);
  const currentId = searchParams.get(DETAIL_PARAM);
  if (currentId && !queue.some((item) => item.id === currentId)) {
    if (loaderData.queue.some((item) => item.id === currentId)) setQueue(loaderData.queue);
  }

  const done = searchParams.has(DONE_PARAM);
  const cursor = currentId ? queue.findIndex((item) => item.id === currentId) : -1;
  const current = cursor >= 0 ? queue[cursor] : undefined;
  const total = queue.length;

  // Replacing, not pushing: stepping through a queue is not history worth
  // walking back through. Skipping with unsaved edits is held by the form's
  // guard, which asks first.
  function advance() {
    const next = queue[cursor + 1];
    navigate(next ? `?${DETAIL_PARAM}=${next.id}` : `?${DONE_PARAM}`, {
      replace: true,
      preventScrollReset: true,
    });
  }

  if (done || !current) {
    return (
      <div
        data-testid="triage-done"
        className="flex min-h-[70svh] items-center justify-center p-6 lg:h-full lg:min-h-0"
      >
        <div className="text-center">
          <CheckIcon className="text-muted-foreground mx-auto size-8" />
          <h1 className="mt-3 text-xl font-semibold tracking-tight">
            {total === 0 ? "Nothing to triage" : "End of the queue"}
          </h1>
          <p className="text-muted-foreground mt-1 text-sm">
            {total === 0
              ? "Everything is on a board."
              : // Not "you filed N" — skipping is a normal move, and anything
                // skipped is still untriaged and waiting here next time.
                `Worked through ${countLabel(queue)}. Anything you skipped is still waiting.`}
          </p>
          <Link
            to="/"
            className={buttonVariants({
              variant: "outline",
              size: "sm",
              className: "mt-4",
            })}
          >
            Back to Stream
          </Link>
        </div>
      </div>
    );
  }

  const boards = library?.boards ?? [];
  // Lags a step behind while the next asset's detail loads.
  const detail = library?.selected?.id === current.id ? library.selected : null;

  return (
    // Side by side from `lg`, in a frame the window's height. Below that it is
    // a page like the others: the asset, then the form under it, whose actions
    // stay pinned to the bottom of the screen as it scrolls.
    <div className="lg:flex lg:h-full lg:flex-col">
      <ViewHeader title="Triage" border>
        <span
          data-testid="triage-position"
          className="text-muted-foreground mr-3 tabular-nums text-xs"
        >
          {cursor + 1} of {total}
        </span>
        {/* Only where there is likely a keyboard to press them on. */}
        <span className="text-muted-foreground ml-auto hidden items-center gap-1.5 text-xs font-mono pointer-fine:flex">
          <Kbd>↵</Kbd> save & next · <Kbd>S</Kbd> skip
        </span>
      </ViewHeader>

      <div className="lg:grid lg:min-h-0 lg:flex-1 lg:grid-cols-[1fr_360px]">
        <div className="flex h-[45svh] items-center justify-center overflow-hidden p-4 [container-type:size] sm:p-6 lg:h-auto">
          {current.kind === "video" ? (
            <VideoPlayer
              key={current.id}
              data-testid="triage-video"
              asset={current}
              label={detail?.displayTitle ?? "Video"}
              autoPlay
              shortcuts
              className="size-full justify-center"
              videoClassName="min-h-0 max-w-full rounded-lg bg-black shadow-lg"
            />
          ) : (
            <img
              key={current.id}
              src={`/img/${current.id}/medium`}
              // Same reasoning as the lightbox: this pane fills most of a wide
              // window, so `medium` alone is upscaled on a large retina display.
              // `100vw` overstates the box — the image is `object-contain` between
              // a header and a sidebar — which biases the browser toward the
              // original. That is the right way to be wrong on a view whose whole
              // job is judging one image.
              srcSet={fullSizeSrcSet(current)}
              sizes="100vw"
              alt=""
              draggable={false}
              style={naturalFit(current, "100cqw", "100cqh")}
              className="rounded-lg shadow-lg"
            />
          )}
        </div>

        <div className="bg-popover border-t lg:overflow-y-auto lg:border-t-0 lg:border-l">
          {detail && (
            <TriageEditor
              key={detail.id}
              asset={detail}
              boards={boards}
              allTags={library?.tags ?? []}
              onNext={advance}
            />
          )}
        </div>
      </div>
    </div>
  );
}

function TriageEditor({
  asset,
  boards,
  allTags,
  onNext,
}: {
  asset: ImageDetail;
  boards: { id: string; name: string; published: boolean }[];
  allTags: { name: string }[];
  onNext: () => void;
}) {
  const editor = useAssetEditor(asset, {
    onSaved: () => {
      editor.leaveWithoutAsking();
      onNext();
    },
  });

  function saveAndNext() {
    if (editor.dirty) editor.submit();
    else onNext();
  }

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const element = document.activeElement;
      if (
        element instanceof HTMLInputElement ||
        element instanceof HTMLTextAreaElement ||
        element instanceof HTMLButtonElement
      ) {
        return;
      }

      if (event.key === "Enter") {
        event.preventDefault();
        saveAndNext();
        return;
      }
      if (event.key === "s" || event.key === "ArrowRight") {
        event.preventDefault();
        onNext();
      }
    }

    window.addEventListener("keydown", onKey);
    // The server HTML already shows the queue, so a key that arrives before
    // this effect is dropped. The attribute is only present while the listener
    // is, which is what the triage shortcut test waits on.
    document.documentElement.setAttribute("data-triage-keys", "true");
    return () => {
      window.removeEventListener("keydown", onKey);
      document.documentElement.removeAttribute("data-triage-keys");
    };
  });

  return (
    <AssetEditorForm
      editor={editor}
      boards={boards}
      allTags={allTags}
      onSubmit={saveAndNext}
      onTrashed={onNext}
      actions={
        <>
          <Button type="button" variant="ghost" onClick={onNext}>
            Skip
          </Button>
          <Button type="submit" disabled={editor.saving}>
            {editor.saving ? "Saving…" : "Save & next"}
          </Button>
        </>
      }
    />
  );
}
