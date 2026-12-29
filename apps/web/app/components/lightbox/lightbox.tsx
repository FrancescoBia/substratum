import { cn } from "cn";
import { ArrowLeftIcon, ArrowRightIcon, FilePenIcon, XIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, buttonVariants } from "@repo/ui/components/button";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { DETAIL_PARAM } from "~/components/detail-panel";
import { type Fullscreen, useFullscreen } from "~/components/video-player/use-fullscreen";
import { VideoControls } from "~/components/video-player/video-controls";
import { isForSlider } from "~/components/video-player/video-keys";
import { formatBytes } from "~/lib/media";
import { isTileOnScreen, morphFromTile } from "./morph";
import { LIGHTBOX_PARAM } from "./routing";
import { Strip } from "./strip";

export type LightboxImage = {
  id: string;
  kind: "image" | "video";
  width: number;
  height: number;
  durationMs: number | null;
  format: string;
  byteSize: number;
  title: string | null;
  sourcePageUrl: string | null;
};

/**
 * The name the details column slides in and out under, in `app.css`. Toggling
 * it is a view transition, so the open Image also wears the morph name for it
 * and glides to its new size instead of cross-fading between the two.
 */
const PANEL_TRANSITION_NAME = "lightbox-panel";

/** The viewer itself, so that its captions and controls fade while the page behind stays live. */
const VIEWER_TRANSITION_NAME = "lightbox-viewer";

/** The rows of captions and controls around the strip. `--pull` is set by `onPull`. */
const CHROME =
  "opacity-[calc(1-var(--pull,0)*3)] transition-opacity duration-(--lightbox-duration) ease-(--lightbox-ease) in-data-pulling:transition-none";

/**
 * The full-size viewer: one Image on a plain surface, above whatever grid opened
 * it. The grid supplies the whole list it is showing, so ← and → walk the same
 * set in the same order the tiles are in.
 */
export function Lightbox({
  images,
  context,
  detailsHref,
  panel,
  onCloseDetails,
}: {
  images: LightboxImage[];
  /** Where the images are — a Board's name, `Stream` — shown top left. */
  context?: string;
  /** When set, an "Edit" control appears — the Owner's way to the panel. */
  detailsHref?: (id: string) => string;
  /**
   * The details column, when the Owner has asked for it. Rendered inside this
   * dialog rather than as a sheet of its own, so there is one backdrop, one
   * focus trap, and the Image stays visible next to what edits it.
   */
  panel?: React.ReactNode;
  /** Closes the panel, which is what Escape does while it is open. */
  onCloseDetails?: () => void;
}) {
  // The panel edits one Image, so while it is open the viewer holds still on
  // that one: no stepping, and no neighbours to step to.
  const detailsOpen = panel != null;
  const { index, image, step, close } = useLightboxNavigation(images, !detailsOpen);
  const popupRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  // The whole viewer goes fullscreen, not the video, so that the controls
  // below the strip come along.
  const fullscreen = useFullscreen(popupRef, video);

  // A still has no controls, and so no button to leave with.
  const isStill = image?.kind !== "video";
  useEffect(() => {
    if (fullscreen.active && isStill) document.exitFullscreen().catch(() => {});
  }, [fullscreen.active, isStill]);

  // A pull down to close lets the page show through the scrim and fades the
  // controls, as far as the pull has got. Settling back eases both home.
  const onPull = useCallback((progress: number, settling: boolean) => {
    const backdrop = backdropRef.current;
    const popup = popupRef.current;
    if (!backdrop || !popup) return;
    backdrop.style.transition = settling
      ? "opacity var(--lightbox-duration) var(--lightbox-ease)"
      : "none";
    backdrop.style.opacity = progress === 0 ? "" : `${1 - progress}`;
    popup.toggleAttribute("data-pulling", !settling && progress > 0);
    popup.style.setProperty("--pull", `${progress}`);
  }, []);

  return (
    // While the panel is open it is the layer on top, so it has to be left
    // before the viewer can be: Escape closes the panel rather than everything.
    <DialogPrimitive.Root
      open={image !== null}
      // The popup fills the screen, so nothing is outside it and the strip closes
      // on a click on the surround. But during a view transition it takes no clicks,
      // so they land behind it, which Base UI would take for a press outside.
      disablePointerDismissal
      onOpenChange={(open) => {
        if (open) return;
        // Some browsers also deliver the Escape that leaves fullscreen.
        if (document.fullscreenElement) return;
        if (detailsOpen) onCloseDetails?.();
        else close();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop
          ref={backdropRef}
          className="bg-background fixed inset-0 z-50 duration-(--lightbox-duration) ease-(--lightbox-ease) data-open:animate-in data-open:fade-in-0 data-closed:pointer-events-none data-closed:animate-out data-closed:fade-out-0"
        />
        <DialogPrimitive.Popup
          ref={popupRef}
          data-testid="lightbox"
          initialFocus={popupRef}
          style={{ viewTransitionName: VIEWER_TRANSITION_NAME }}
          // No `zoom-in`: that is a transform on an ancestor of the morphing
          // image, so the browser would capture the image's "after" frame at
          // 95% and snap it to full size when the transition ends. The expand
          // *is* this surface's entrance animation now.
          className={cn(
            "fixed inset-0 z-50 flex outline-none duration-(--lightbox-duration) ease-(--lightbox-ease) data-open:animate-in data-open:fade-in-0 data-closed:pointer-events-none data-closed:animate-out data-closed:fade-out-0",
            fullscreen.active && "dark text-muted-foreground bg-black data-idle:cursor-none",
          )}
        >
          <DialogPrimitive.Title className="sr-only">
            {image?.title || (image?.kind === "video" ? "Video" : "Image")}
          </DialogPrimitive.Title>

          {image && (
            <div className="relative flex min-h-0 flex-1">
              <div className="flex min-w-0 flex-1 flex-col">
                <LightboxBody
                  images={images}
                  index={index}
                  context={context}
                  detailsHref={detailsHref}
                  detailsOpen={detailsOpen}
                  onStep={step}
                  onClose={close}
                  onPull={onPull}
                  video={video}
                  videoRef={setVideo}
                  fullscreen={fullscreen}
                />
              </div>

              {/* Beside the Image from `md` up, over it below that — a phone or a
                  small tablet has no room for both, so there the panel shows its
                  own preview. */}
              {panel && (
                <aside
                  data-testid="details-panel"
                  aria-label="Image details"
                  style={{ viewTransitionName: PANEL_TRANSITION_NAME }}
                  className="bg-popover text-popover-foreground absolute inset-0 z-10 overflow-y-auto overscroll-contain pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] md:relative md:inset-auto md:z-auto md:w-105 md:shrink-0 md:border-l md:pt-0 md:pl-0"
                >
                  {panel}
                </aside>
              )}
            </div>
          )}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/**
 * The page takes clicks as soon as the viewer starts to close, so the second half
 * of a double-click that closed it would land on whatever is behind.
 */
function ignoreDoubleClick() {
  window.addEventListener(
    "click",
    (event) => {
      if (event.detail < 2) return;
      event.preventDefault();
      event.stopPropagation();
    },
    { capture: true, once: true },
  );
}

/**
 * Which Image the URL has open, and the two ways to move from it: `step` along
 * the set with ← and →, and `close` back to the grid.
 */
function useLightboxNavigation(images: LightboxImage[], canStep: boolean) {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const openId = searchParams.get(LIGHTBOX_PARAM);
  const index = openId ? images.findIndex((image) => image.id === openId) : -1;
  const image = index === -1 ? null : images[index];

  const close = useCallback(() => {
    morphFromTile(openId && isTileOnScreen(openId) ? openId : null);
    ignoreDoubleClick();

    const params = new URLSearchParams(location.search);
    params.delete(LIGHTBOX_PARAM);
    // The panel lives inside this dialog, so it cannot outlive it — a stray
    // `?image=` would otherwise keep the layout loading a selection nothing
    // renders.
    params.delete(DETAIL_PARAM);
    const query = params.toString();
    navigate(`${location.pathname}${query ? `?${query}` : ""}`, {
      preventScrollReset: true,
      viewTransition: true,
    });
  }, [location.pathname, location.search, navigate, openId]);

  // Where the last step was *aimed*, which is not always where the URL has got
  // to yet: held or hammered arrow keys land several presses before the first
  // navigation commits, and stepping from the rendered index would make them all
  // move the same single place. Only the ref compounds.
  const intendedId = useRef(openId);
  useEffect(() => {
    intendedId.current = openId;
  }, [openId]);

  // Stops at either end rather than wrapping round. Stepping `replace`s rather
  // than pushes, so however far you walk, one Escape or one Back returns to the
  // grid instead of unwinding the whole visit.
  const step = useCallback(
    (delta: number) => {
      const from = images.findIndex((image) => image.id === intendedId.current);
      if (from === -1) return;

      const to = from + delta;
      if (to < 0 || to >= images.length) return;
      const next = images[to];
      intendedId.current = next.id;

      // An open panel holds the viewer still, but one that has been asked for
      // and is still loading does not yet, so it has to follow the step.
      const params = new URLSearchParams(location.search);
      params.set(LIGHTBOX_PARAM, next.id);
      if (params.has(DETAIL_PARAM)) params.set(DETAIL_PARAM, next.id);

      navigate(`${location.pathname}?${params}`, {
        replace: true,
        preventScrollReset: true,
      });
    },
    [images, location.pathname, location.search, navigate],
  );

  // Off while stepping is: the arrow keys then belong to whatever has focus,
  // such as the caret in one of the panel's fields.
  useEffect(() => {
    if (index === -1 || !canStep) return;
    function onKey(event: KeyboardEvent) {
      if (isForSlider(event)) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        step(-1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        step(1);
      }
    }
    // Capture, not bubble: `Dialog.Popup` stops propagation of the arrow keys
    // so they cannot leak out of a popup into whatever is behind it. Here the
    // dialog *is* what they steer, and this listener is on the window, so it
    // only ever sees them on the way down. Moving it onto the popup would work
    // too while focus stays trapped inside; capturing keeps it independent of
    // where focus happens to be.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [index, canStep, step]);

  return { index, image, step, close };
}

function LightboxBody({
  images,
  index,
  context,
  detailsHref,
  detailsOpen,
  onStep,
  onClose,
  onPull,
  video,
  videoRef,
  fullscreen,
}: {
  images: LightboxImage[];
  index: number;
  context?: string;
  detailsHref?: (id: string) => string;
  detailsOpen: boolean;
  onStep: (delta: number) => void;
  onClose: () => void;
  onPull: (progress: number, settling: boolean) => void;
  video: HTMLVideoElement | null;
  videoRef: (video: HTMLVideoElement | null) => void;
  fullscreen: Fullscreen;
}) {
  const image = images[index];
  const total = images.length;
  const canStep = total > 1 && !detailsOpen;
  // With the panel open it is the one describing the Image, and the one to
  // leave first, so the viewer's captions and its way out both step aside. The
  // rows they sit in stay, empty, so the Image keeps its place between them.
  const captions = !detailsOpen;

  return (
    <>
      {/* The rows above and below the strip clear the notch, the status bar
          and the home indicator, and fade out as the Image is pulled away. */}
      <div
        className={cn(
          CHROME,
          "grid min-h-9 grid-cols-[1fr_auto] items-center gap-2 pt-[max(0.75rem,env(safe-area-inset-top))] pr-[max(0.75rem,env(safe-area-inset-right))] pb-3 pl-[max(1rem,env(safe-area-inset-left))] text-sm sm:grid-cols-[1fr_auto_1fr] sm:gap-4 sm:pt-[max(1.25rem,env(safe-area-inset-top))] sm:pr-[max(1.5rem,env(safe-area-inset-right))] sm:pb-5 sm:pl-[max(2.25rem,env(safe-area-inset-left))]",
          fullscreen.active && "hidden",
        )}
      >
        <span className="text-muted-foreground truncate">{captions && context}</span>
        {/* On a phone the row is the context and the controls; the title is
            one tap away, at the top of the details. */}
        <span
          data-testid="lightbox-title"
          className="text-foreground hidden max-w-[40vw] truncate text-center sm:block"
        >
          {captions && image.title}
        </span>

        <div className="flex items-center justify-end gap-1">
          {captions && total > 1 && (
            <span
              data-testid="lightbox-position"
              className="text-muted-foreground mr-1 tabular-nums sm:mr-3"
            >
              {index + 1} / {total}
            </span>
          )}
          {captions && detailsHref && (
            <Link
              data-testid="lightbox-edit"
              to={detailsHref(image.id)}
              preventScrollReset
              replace
              viewTransition
              onClick={() => morphFromTile(image.id)}
              aria-label="Edit"
              className={buttonVariants({ variant: "ghost", className: "max-sm:size-9" })}
            >
              <FilePenIcon /> <span className="max-sm:hidden">Edit</span>
            </Link>
          )}
          {captions && (
            <DialogPrimitive.Close
              render={
                <Button
                  data-testid="lightbox-close"
                  size="icon-lg"
                  variant="secondary"
                  className="rounded-full"
                >
                  <XIcon />
                  <span className="sr-only">Close</span>
                </Button>
              }
            />
          )}
        </div>
      </div>

      <Strip
        images={images}
        index={index}
        showNeighbours={!detailsOpen && !fullscreen.active}
        onStep={onStep}
        onClose={detailsOpen || fullscreen.active ? undefined : onClose}
        onPull={onPull}
        fill={fullscreen.active}
        videoRef={videoRef}
      />

      <div
        className={cn(
          CHROME,
          "grid min-h-16 items-center gap-4 in-data-idle:opacity-0 pt-3 pr-[max(0.75rem,env(safe-area-inset-right))] pb-[max(0.75rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))] sm:pt-5 sm:pr-[max(1rem,env(safe-area-inset-right))] sm:pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:pl-[max(1rem,env(safe-area-inset-left))]",
          image.kind === "video"
            ? "grid-cols-[auto_minmax(0,1fr)_auto] pointer-coarse:grid-cols-[0_minmax(0,1fr)_0] pointer-coarse:gap-0"
            : "grid-cols-[1fr_auto_1fr]",
        )}
      >
        <div>
          {canStep && !fullscreen.active && (
            <StepButton direction={-1} disabled={index === 0} onStep={onStep} />
          )}
        </div>

        {/* The controls stay while the panel is open: it describes the video,
            but does not play it. The keys are the panel's by then. */}
        {image.kind === "video" ? (
          <VideoControls
            key={image.id}
            video={video}
            asset={image}
            fullscreen={fullscreen}
            autoPlay
            shortcuts={!detailsOpen}
          />
        ) : (
          <div>{captions && <ImageFacts image={image} />}</div>
        )}

        <div className="flex justify-end">
          {canStep && !fullscreen.active && (
            <StepButton direction={1} disabled={index === total - 1} onStep={onStep} />
          )}
        </div>
      </div>
    </>
  );
}

function StepButton({
  direction,
  disabled,
  onStep,
}: {
  direction: -1 | 1;
  disabled: boolean;
  onStep: (delta: number) => void;
}) {
  const Icon = direction < 0 ? ArrowLeftIcon : ArrowRightIcon;
  return (
    <Button
      data-testid={direction < 0 ? "lightbox-previous" : "lightbox-next"}
      type="button"
      variant="secondary"
      size="icon-lg"
      // Not on a touch screen, where a swipe steps and the neighbours are
      // right there to tap.
      className="rounded-full pointer-coarse:hidden"
      disabled={disabled}
      onClick={() => onStep(direction)}
    >
      <Icon />
      <span className="sr-only">{direction < 0 ? "Previous image" : "Next image"}</span>
    </Button>
  );
}

/** What the file is: `500×500 · PNG · 1.2MB`. */
function ImageFacts({ image }: { image: LightboxImage }) {
  const facts = [
    `${image.width}×${image.height}`,
    image.format.toUpperCase(),
    formatBytes(image.byteSize).replace(" ", ""),
  ];

  return (
    <p
      data-testid="lightbox-facts"
      className="text-muted-foreground flex items-center gap-2 font-mono text-xs uppercase"
    >
      {facts.map((fact, i) => (
        <span key={i} className="flex shrink-0 items-center gap-2 whitespace-nowrap">
          {i > 0 && <span aria-hidden>·</span>}
          {fact}
        </span>
      ))}
    </p>
  );
}
