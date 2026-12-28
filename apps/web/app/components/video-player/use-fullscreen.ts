import { type RefObject, useEffect, useState } from "react";

/** Only iPhones need this: Safari there has fullscreen for a video, not for a page's own elements. */
type IPhoneVideo = HTMLVideoElement & {
  webkitSupportsFullscreen?: boolean;
  webkitEnterFullscreen?: () => void;
};

export type Fullscreen = {
  supported: boolean;
  active: boolean;
  toggle: () => void;
  target: RefObject<HTMLElement | null>;
};

/**
 * Fullscreen for `target`, an element holding both the video and its controls.
 * The video alone would leave them behind, since they sit outside it.
 *
 * An iPhone can only show the video itself, in the system player with the
 * system's controls, so there `active` never turns on: the page is not what
 * went fullscreen.
 */
export function useFullscreen(
  target: RefObject<HTMLElement | null>,
  video: HTMLVideoElement | null,
): Fullscreen {
  const [active, setActive] = useState(false);
  const [supported, setSupported] = useState(false);

  useEffect(() => {
    const sync = () =>
      setActive(target.current !== null && document.fullscreenElement === target.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, [target]);

  useEffect(() => {
    if (!video) return;
    const sync = () =>
      setSupported(
        document.fullscreenEnabled || (video as IPhoneVideo).webkitSupportsFullscreen === true,
      );
    sync();
    // The iPhone flag is false until the video's metadata has loaded.
    video.addEventListener("loadedmetadata", sync);
    return () => video.removeEventListener("loadedmetadata", sync);
  }, [video]);

  return {
    supported,
    active,
    target,
    toggle() {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else if (document.fullscreenEnabled) target.current?.requestFullscreen().catch(() => {});
      else (video as IPhoneVideo | null)?.webkitEnterFullscreen?.();
    },
  };
}
