import { Button } from "@repo/ui/components/button";
import { Slider } from "@repo/ui/components/slider";
import { cn } from "cn";
import {
  CircleAlertIcon,
  LoaderCircleIcon,
  MaximizeIcon,
  MinimizeIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  Volume2Icon,
  VolumeXIcon,
} from "lucide-react";
import { type KeyboardEvent as ReactKeyboardEvent, useEffect } from "react";
import { formatBytes, formatDuration } from "~/lib/media";
import type { Fullscreen } from "./use-fullscreen";
import { useVideoPlayer, type VideoPlayer } from "./use-video-player";
import { runVideoAction, timelineStep, videoAction } from "./video-keys";

/** How long the pointer rests before fullscreen playback hides the controls, in ms. */
const IDLE_DELAY = 2500;

type VideoFacts = {
  width: number;
  height: number;
  format: string;
  byteSize: number;
  durationMs: number | null;
};

/**
 * The controls for a `<video>`, which sit beside it rather than over it. The
 * line of facts about the file is the timeline: it fills as the video plays,
 * and dragging across it seeks.
 */
export function VideoControls({
  video,
  asset,
  fullscreen,
  autoPlay = false,
  shortcuts = false,
}: {
  video: HTMLVideoElement | null;
  asset: VideoFacts;
  fullscreen: Fullscreen;
  autoPlay?: boolean;
  /** Listens for keys anywhere on the page, so at most one player may set it. */
  shortcuts?: boolean;
}) {
  const player = useVideoPlayer(video, { durationMs: asset.durationMs, autoPlay });
  useShortcuts(shortcuts, player, fullscreen.toggle);
  useIdle(fullscreen, !player.paused);

  if (player.failed) {
    return (
      <div
        data-testid="video-error"
        role="alert"
        className="flex h-9 w-full items-center justify-center gap-2 text-sm"
      >
        <CircleAlertIcon className="text-destructive size-4 shrink-0" />
        <span className="truncate">This video couldn't be played</span>
        <Button
          data-testid="video-retry"
          type="button"
          variant="outline"
          size="sm"
          onClick={player.retry}
        >
          Try again
        </Button>
        {/* Nothing else is left to leave fullscreen with. */}
        {fullscreen.active && <FullscreenButton fullscreen={fullscreen} />}
      </div>
    );
  }

  return (
    <div
      data-testid="video-controls"
      role="group"
      aria-label="Video controls"
      className="@container flex w-full justify-center"
    >
      <div
        role="presentation"
        className="flex w-full max-w-128 items-center gap-1"
        onPointerUp={releaseFocus}
        onClick={(event) => {
          if (event.detail > 0) releaseFocus(event);
        }}
      >
        <PlayButton player={player} />
        <Timeline player={player} asset={asset} />
        {fullscreen.supported && <FullscreenButton fullscreen={fullscreen} />}
        <Volume player={player} />
      </div>
    </div>
  );
}

/**
 * Lets go of a control used with a pointer. Focus left on it would keep the
 * page's own keys from working: Space would press it again, and triage ignores
 * its keys while a button or a field has focus. A frame later, because that is
 * when the slider takes focus after a quick click.
 */
function releaseFocus({ currentTarget }: { currentTarget: HTMLElement }) {
  requestAnimationFrame(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && currentTarget.contains(focused)) focused.blur();
  });
}

function useShortcuts(enabled: boolean, player: VideoPlayer, toggleFullscreen: () => void) {
  useEffect(() => {
    if (!enabled) return;
    function onKey(event: KeyboardEvent) {
      const action = videoAction(event);
      if (!action) return;
      event.preventDefault();
      if (event.repeat && (action === "toggle" || action === "mute" || action === "fullscreen")) {
        return;
      }
      runVideoAction(action, player, toggleFullscreen);
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });
}

/** Marks the fullscreen element `data-idle` once a playing video has been left alone. */
function useIdle({ active, target }: Fullscreen, playing: boolean) {
  useEffect(() => {
    const element = target.current;
    if (!active || !playing || !element) return;
    let timer: ReturnType<typeof setTimeout>;
    const wake = () => {
      element.removeAttribute("data-idle");
      clearTimeout(timer);
      timer = setTimeout(() => element.setAttribute("data-idle", ""), IDLE_DELAY);
    };
    wake();
    for (const event of ["pointermove", "pointerdown", "keydown"] as const) {
      window.addEventListener(event, wake, true);
    }
    return () => {
      clearTimeout(timer);
      element.removeAttribute("data-idle");
      for (const event of ["pointermove", "pointerdown", "keydown"] as const) {
        window.removeEventListener(event, wake, true);
      }
    };
  }, [active, playing, target]);
}

function PlayButton({ player }: { player: VideoPlayer }) {
  const label = player.ended ? "Replay" : player.paused ? "Play" : "Pause";
  const Icon = player.ended ? RotateCcwIcon : player.paused ? PlayIcon : PauseIcon;
  return (
    <Button
      data-testid="video-play"
      type="button"
      variant="ghost"
      size="icon-lg"
      className="text-foreground rounded-full"
      aria-label={label}
      aria-busy={player.buffering}
      onClick={player.toggle}
    >
      {player.buffering ? (
        <LoaderCircleIcon
          data-testid="video-buffering"
          className="animate-spin motion-reduce:animate-none"
        />
      ) : (
        <Icon className={cn(!player.ended && "fill-current")} />
      )}
    </Button>
  );
}

function Timeline({ player, asset }: { player: VideoPlayer; asset: VideoFacts }) {
  // Rounded down, so the clock never says a second has passed before it has.
  const elapsed = formatDuration(Math.floor(player.time) * 1000);
  const total = formatDuration(player.duration * 1000);

  function onKeyDown(event: ReactKeyboardEvent) {
    const step = timelineStep(event);
    if (step === null) return;
    event.preventDefault();
    event.stopPropagation();
    player.skip(step);
  }

  return (
    <div
      data-testid="video-timeline"
      className="bg-muted has-focus-visible:ring-ring/50 @container relative h-9 min-w-0 flex-1 overflow-hidden rounded-full has-focus-visible:ring-3"
      onKeyDownCapture={onKeyDown}
    >
      <Slider
        value={[Math.min(player.time, player.duration)]}
        max={player.duration || 1}
        step={0.01}
        disabled={player.duration === 0}
        onValueChange={(value) => player.seek(Array.isArray(value) ? value[0] : value)}
        thumbProps={{ "aria-label": "Seek", getAriaValueText: () => `${elapsed} of ${total}` }}
        className="*:h-9 *:cursor-pointer **:data-[slot=slider-range]:bg-foreground/12 **:data-[slot=slider-thumb]:h-9 **:data-[slot=slider-thumb]:w-0.5 **:data-[slot=slider-thumb]:rounded-none **:data-[slot=slider-thumb]:border-0 **:data-[slot=slider-thumb]:bg-foreground/25 **:data-[slot=slider-thumb]:ring-0! **:data-[slot=slider-track]:h-full! **:data-[slot=slider-track]:rounded-none **:data-[slot=slider-track]:bg-transparent"
      />
      <span className="text-muted-foreground pointer-events-none absolute inset-0 flex items-center justify-center gap-2 font-mono text-xs whitespace-nowrap uppercase tabular-nums">
        <span data-testid="video-time" className="text-foreground">
          {elapsed} / {total}
        </span>
        <span className="@max-[12rem]:hidden">
          · {asset.width}×{asset.height}
        </span>
        <span className="@max-[22rem]:hidden">· {asset.format}</span>
        <span className="@max-[22rem]:hidden">
          · {formatBytes(asset.byteSize).replace(" ", "")}
        </span>
      </span>
    </div>
  );
}

function FullscreenButton({ fullscreen }: { fullscreen: Fullscreen }) {
  const Icon = fullscreen.active ? MinimizeIcon : MaximizeIcon;
  return (
    <Button
      data-testid="video-fullscreen"
      type="button"
      variant="ghost"
      size="icon-lg"
      className="rounded-full"
      aria-label={fullscreen.active ? "Exit fullscreen" : "Enter fullscreen"}
      onClick={fullscreen.toggle}
    >
      <Icon />
    </Button>
  );
}

/**
 * Mute, and a volume slider that comes out beside it where there is room. It is
 * outside the row's width, so nothing moves under the pointer as it appears.
 */
function Volume({ player }: { player: VideoPlayer }) {
  const Icon = player.muted ? VolumeXIcon : Volume2Icon;
  const level = player.muted ? 0 : player.volume;
  return (
    <div className="group/volume relative flex">
      <Button
        data-testid="video-mute"
        type="button"
        variant="ghost"
        size="icon-lg"
        className="rounded-full"
        aria-label={player.muted ? "Unmute" : "Mute"}
        onClick={player.toggleMute}
      >
        <Icon />
      </Button>
      {player.canSetVolume && (
        <div
          data-testid="video-volume"
          className="pointer-events-none absolute top-0 left-full hidden w-20 px-1 opacity-0 transition-opacity duration-150 group-focus-within/volume:pointer-events-auto group-focus-within/volume:opacity-100 group-hover/volume:pointer-events-auto group-hover/volume:opacity-100 @2xl:block"
        >
          <Slider
            value={[level]}
            max={1}
            step={0.05}
            onValueChange={(value) => player.setVolume(Array.isArray(value) ? value[0] : value)}
            thumbProps={{
              "aria-label": "Volume",
              getAriaValueText: () => `${Math.round(level * 100)}%`,
            }}
            className="*:h-9 **:data-[slot=slider-range]:bg-foreground **:data-[slot=slider-track]:bg-foreground/15"
          />
        </div>
      )}
    </div>
  );
}
