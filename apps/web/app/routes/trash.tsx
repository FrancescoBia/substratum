import { Button } from "@repo/ui/components/button";
import { RotateCcwIcon, XIcon } from "lucide-react";
import { useFetcher } from "react-router";
import { EmptyState, ViewHeader } from "~/components/image-grid";
import { DurationBadge } from "~/components/video-preview";
import { requireOwnerSession } from "~/auth/session.server";
import { listTrash } from "~/lib/library.server";
import { countLabel } from "~/lib/media";
import type { Route } from "./+types/trash";

export function meta() {
  return [{ title: "Trash · Substratum" }];
}

export async function loader({ request }: Route.LoaderArgs) {
  await requireOwnerSession(request);
  return { images: await listTrash() };
}

/**
 * Trashed Images are already gone from the Stream, every Board, and public
 * serving — this is only about recovering them or letting them go for good.
 * Anything left past the retention window is purged by the sweep in
 * `purge.server.ts` without the Owner having to come here.
 */
export default function Trash({ loaderData }: Route.ComponentProps) {
  const { images } = loaderData;
  const act = useFetcher();

  return (
    <div>
      <ViewHeader
        title="Trash"
        subtitle={
          images.length === 0 ? "Empty" : `${countLabel(images)} · recoverable until purged`
        }
      />

      {images.length === 0 ? (
        <EmptyState title="Nothing in the Trash" />
      ) : (
        <section className="@container px-4 py-6 sm:px-6 sm:pt-8">
          <div className="tile-grid">
            {images.map((image) => (
              <div key={image.id} data-testid="trash-tile" className="group relative">
                <img
                  // See `image-grid.tsx`: the 400px `thumb` is too small for a
                  // ~300 CSS px tile on a retina display.
                  src={`/img/${image.id}/medium`}
                  alt={image.title ?? ""}
                  loading="lazy"
                  draggable={false}
                  className="bg-muted aspect-square w-full rounded-lg object-cover opacity-60"
                />
                {/* Up top, clear of the Restore and Delete buttons along the bottom. */}
                {image.kind === "video" && (
                  <DurationBadge durationMs={image.durationMs} position="top-2 right-2" />
                )}
                {/* Shown on hover, or always where there is no hover to show
                  them, and whenever focus is on one. */}
                <div className="absolute inset-x-1 bottom-1 flex gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
                  <Button
                    size="sm"
                    variant="secondary"
                    data-testid="trash-restore"
                    className="h-7 flex-1"
                    onClick={() =>
                      act.submit(
                        { intent: "restore" },
                        { method: "post", action: `/image/${image.id}` },
                      )
                    }
                  >
                    <RotateCcwIcon className="size-3" /> Restore
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    className="text-destructive h-7"
                    title="Delete permanently"
                    onClick={() => {
                      if (
                        confirm(`Delete this ${image.kind} permanently? This cannot be undone.`)
                      ) {
                        act.submit(
                          { intent: "purge" },
                          { method: "post", action: `/image/${image.id}` },
                        );
                      }
                    }}
                  >
                    <XIcon className="size-3" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
