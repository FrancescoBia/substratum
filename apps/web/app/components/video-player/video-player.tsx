import { cn } from "cn";
import { type ComponentProps, useRef, useState } from "react";
import { useFullscreen } from "./use-fullscreen";
import { play } from "./use-video-player";
import { VideoControls } from "./video-controls";

/**
 * A video with its controls underneath, for anywhere outside the full-size
 * viewer, which lays the two out itself. Key it by asset.
 */
export function VideoPlayer({
  asset,
  label,
  autoPlay,
  shortcuts,
  preload,
  className,
  videoClassName,
  ...props
}: {
  asset: ComponentProps<typeof VideoControls>["asset"] & { id: string };
  label: string;
  autoPlay?: boolean;
  shortcuts?: boolean;
  preload?: "none";
  className?: string;
  /** How the video fits its space when it is not fullscreen. */
  videoClassName?: string;
  /** For the video itself. */
  "data-testid"?: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const fullscreen = useFullscreen(container, video);

  return (
    <div
      ref={container}
      className={cn(
        "flex flex-col items-center gap-3",
        className,
        fullscreen.active &&
          "dark text-muted-foreground bg-black pb-3 data-idle:cursor-none [&[data-idle]>:last-child]:opacity-0",
      )}
    >
      {/* oxlint-disable-next-line click-events-have-key-events -- the play button does the same */}
      <video
        ref={setVideo}
        data-testid={props["data-testid"]}
        src={`/img/${asset.id}/original`}
        poster={`/img/${asset.id}/medium`}
        muted
        loop
        playsInline
        preload={preload}
        aria-label={label}
        onClick={(event) => {
          if (event.currentTarget.paused) play(event.currentTarget);
          else event.currentTarget.pause();
        }}
        className={cn(
          "object-contain",
          fullscreen.active ? "min-h-0 w-full flex-1" : videoClassName,
        )}
      />
      <VideoControls
        video={video}
        asset={asset}
        fullscreen={fullscreen}
        autoPlay={autoPlay}
        shortcuts={shortcuts}
      />
    </div>
  );
}
