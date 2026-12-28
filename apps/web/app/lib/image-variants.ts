import type { CSSProperties } from "react";

/**
 * The shape of the derivatives `ingest.server.ts` writes, in the one place both
 * sides can read it. The edges are a storage decision, but the components that
 * build a `srcSet` have to know what width the bytes actually came out at — so
 * this module is deliberately client-safe and dependency-free.
 */

/** Long edge of each derivative, in pixels. */
export const THUMB_EDGE = 400;
export const MEDIUM_EDGE = 1200;

/**
 * What `sharp`'s `fit: "inside"` resize leaves a derivative's width at. Small
 * images are never enlarged (`withoutEnlargement`), so anything already inside
 * the edge keeps its own width.
 */
export function variantWidth(width: number, height: number, edge: number): number {
  const longest = Math.max(width, height);
  return longest <= edge ? width : Math.round((width * edge) / longest);
}

/**
 * Candidates for a surface showing one Image at full attention: the `medium`
 * derivative, plus the original for displays with the pixels to use it.
 *
 * Undefined when the original is no larger than `medium` — a single-candidate
 * `srcSet` is just a slower way to write `src` — and always for a video, whose
 * original is the clip itself and never something an `<img>` can show.
 */
export function fullSizeSrcSet(image: {
  id: string;
  kind: "image" | "video";
  width: number;
  height: number;
}): string | undefined {
  if (image.kind === "video") return undefined;
  const mediumWidth = variantWidth(image.width, image.height, MEDIUM_EDGE);
  if (image.width <= mediumWidth) return undefined;
  return `/img/${image.id}/medium ${mediumWidth}w, /img/${image.id}/original ${image.width}w`;
}

/**
 * Fits an Image inside a box of `maxWidth` by `maxHeight` (any CSS lengths),
 * without ever showing it larger than its own pixels: at most one image pixel
 * per CSS pixel, as a browser shows a file opened on its own. A retina display
 * still upscales a small image 2×, but by the same amount it upscales
 * everything else, so it reads as its true size next to the rest of the UI.
 *
 * Only the width is set; `aspect-ratio` gives the height, so the box is known
 * before a byte of the image has loaded and never letterboxes.
 */
export function naturalFit(
  image: { width: number; height: number },
  maxWidth: string,
  maxHeight: string,
): CSSProperties {
  return {
    width: `min(${image.width}px, ${maxWidth}, ${maxHeight} * ${image.width} / ${image.height})`,
    aspectRatio: `${image.width} / ${image.height}`,
  };
}
