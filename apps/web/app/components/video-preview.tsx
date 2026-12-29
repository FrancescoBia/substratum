import { cn } from "cn";
import { LoaderCircleIcon, PlayIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useBuffering } from "~/components/video-player/use-video-player";
import { formatDuration } from "~/lib/media";

/**
 * What a video tile adds on top of its poster: a badge saying it is one and how
 * long it runs, and the clip itself while the pointer rests on the tile. The
 * badge's icon turns into a spinner while that clip is slow to arrive.
 *
 * Render it inside the tile's link, which must be `relative` and sized by the
 * poster. It listens on that parent rather than asking every grid to thread
 * hover state through its own markup.
 *
 * Nothing is fetched until a hover: the poster is the tile, and a grid of
 * twenty videos costs twenty thumbnails until someone points at one. There is
 * no lightweight preview file yet, so a hover streams the original — which is
 * why it stops, and lets go of the download, the moment the pointer leaves.
 */
export function VideoPreview({
  id,
  durationMs,
  className = "",
}: {
  id: string;
  durationMs: number | null;
  /** Fit classes matching the poster's, so the clip lines up with it exactly. */
  className?: string;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [hovered, setHovered] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [stalled, setStalled] = useState(false);
  const buffering = useBuffering(stalled);

  useEffect(() => {
    const tile = anchor.current?.parentElement;
    if (!tile) return;

    function enter(event: PointerEvent) {
      // Touch has no hover — a tap opens the viewer, which plays it there. And a
      // reader who asked for less motion gets the poster and the badge.
      if (event.pointerType !== "mouse") return;
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      setHovered(true);
      setStalled(true);
    }
    function leave() {
      setHovered(false);
      setPlaying(false);
      setStalled(false);
    }

    tile.addEventListener("pointerenter", enter);
    tile.addEventListener("pointerleave", leave);
    return () => {
      tile.removeEventListener("pointerenter", enter);
      tile.removeEventListener("pointerleave", leave);
    };
  }, []);

  return (
    <span ref={anchor} className="contents">
      {/* Mounted only while hovered: unmounting is what stops the download. It
          stays invisible until frames are actually coming, so the poster holds
          rather than flashing to an empty box while the first bytes arrive. */}
      {hovered && (
        <video
          data-testid="tile-video"
          src={`/img/${id}/original`}
          muted
          loop
          playsInline
          autoPlay
          aria-hidden
          onPlaying={() => {
            setPlaying(true);
            setStalled(false);
          }}
          onWaiting={() => setStalled(true)}
          // Not left to `onPlaying`: a browser that refuses to autoplay never gets there.
          onCanPlay={() => setStalled(false)}
          onError={() => setStalled(false)}
          className={cn(
            "pointer-events-none absolute inset-0 size-full rounded-inherit outline-image object-cover transition-opacity duration-200",
            playing ? "opacity-100" : "opacity-0",
            className,
          )}
        />
      )}
      <DurationBadge durationMs={durationMs} loading={buffering} />
    </span>
  );
}

/** Marks a tile as a video, with its length when the file said what it was. */
export function DurationBadge({
  durationMs,
  position = "right-2 bottom-2",
  loading = false,
}: {
  durationMs: number | null;
  position?: string;
  loading?: boolean;
}) {
  return (
    <span
      className={cn(
        "pointer-events-none absolute inline-flex items-center gap-1 rounded-md bg-black/60 px-1.5 py-0.5 text-xs leading-none font-medium text-white tabular-nums backdrop-blur-sm",
        position,
      )}
    >
      {loading ? (
        <LoaderCircleIcon
          data-testid="tile-video-loading"
          className="size-2.5 animate-spin"
          aria-hidden
        />
      ) : (
        <PlayIcon className="size-2.5 fill-current" aria-hidden />
      )}
      {durationMs !== null && formatDuration(durationMs)}
      <span className="sr-only">Video</span>
    </span>
  );
}
