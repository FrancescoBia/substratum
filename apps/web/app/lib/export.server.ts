import type { Readable } from "node:stream";
import { asc, eq, isNull } from "drizzle-orm";
import { db, schema } from "~/db/index.server";
import { FORMAT_EXTENSIONS } from "./download-name";
import { createZipStream, type ExportEntry } from "./export-archive.server";
import { storage, StorageNotFound } from "./storage.server";

/**
 * Bumped if the manifest's shape ever changes, so importers can tell. 3 added
 * `kind` and `durationMs`, when Images could be videos.
 */
const MANIFEST_VERSION = 3;

type ManifestImage = {
  id: string;
  kind: "image" | "video";
  file: string;
  width: number;
  height: number;
  format: string;
  byteSize: number;
  /** Null for a still, and for a video whose container never said. */
  durationMs: number | null;
  /** The Owner's own name for the Image, or null if they never gave it one. */
  title: string | null;
  savedAt: string;
  /** Null for an Image the Owner uploaded by hand — it has no source page. */
  source: { imageUrl: string; pageUrl: string; pageTitle: string } | null;
  note: string;
  tags: string[];
  boards: string[];
};

export type Manifest = {
  manifestVersion: number;
  exportedAt: string;
  /** Trashed Images are excluded; they are on their way out, not part of the library. */
  trashedImagesExcluded: true;
  counts: { images: number; boards: number; tags: number };
  boards: Array<{ id: string; name: string; slug: string | null; published: boolean }>;
  images: ManifestImage[];
};

export type Export = {
  manifest: Manifest;
  /** Where each manifest image's original is stored, in manifest order. */
  originals: ExportEntry[];
};

/**
 * Everything needed to rebuild the library elsewhere: which images exist, where
 * each came from, and how they were organized. Derivatives are left out — they
 * are regenerable from the originals.
 */
export async function buildExport(exportedAt = new Date()): Promise<Export> {
  const [images, boards, boardLinks, tagLinks] = await Promise.all([
    db
      .select()
      .from(schema.images)
      .where(isNull(schema.images.deletedAt))
      .orderBy(asc(schema.images.savedAt)),
    db.select().from(schema.boards).orderBy(asc(schema.boards.name)),
    db.select().from(schema.boardImages),
    db
      .select({ imageId: schema.imageTags.imageId, name: schema.tags.name })
      .from(schema.imageTags)
      .innerJoin(schema.tags, eq(schema.tags.id, schema.imageTags.tagId)),
  ]);

  const boardNames = new Map(boards.map((board) => [board.id, board.name]));

  const boardsByImage = new Map<string, string[]>();
  for (const link of boardLinks) {
    const name = boardNames.get(link.boardId);
    if (!name) continue;
    boardsByImage.set(link.imageId, [...(boardsByImage.get(link.imageId) ?? []), name]);
  }

  const tagsByImage = new Map<string, string[]>();
  for (const link of tagLinks) {
    tagsByImage.set(link.imageId, [...(tagsByImage.get(link.imageId) ?? []), link.name]);
  }

  const tagNames = new Set(tagLinks.map((link) => link.name));
  const fileFor = (image: (typeof images)[number]) =>
    `images/${image.id}.${FORMAT_EXTENSIONS[image.format] ?? image.format}`;

  const manifest: Manifest = {
    manifestVersion: MANIFEST_VERSION,
    exportedAt: exportedAt.toISOString(),
    trashedImagesExcluded: true,
    counts: { images: images.length, boards: boards.length, tags: tagNames.size },
    boards: boards.map((board) => ({
      id: board.id,
      name: board.name,
      slug: board.slug,
      published: board.published,
    })),
    images: images.map((image) => ({
      id: image.id,
      kind: image.kind,
      file: fileFor(image),
      width: image.width,
      height: image.height,
      format: image.format,
      byteSize: image.byteSize,
      durationMs: image.durationMs,
      title: image.title,
      savedAt: new Date(image.savedAt).toISOString(),
      source: image.sourcePageUrl
        ? {
            imageUrl: image.sourceImageUrl ?? "",
            pageUrl: image.sourcePageUrl,
            pageTitle: image.sourcePageTitle ?? "",
          }
        : null,
      note: image.note,
      tags: (tagsByImage.get(image.id) ?? []).sort(),
      boards: (boardsByImage.get(image.id) ?? []).sort(),
    })),
  };

  return {
    manifest,
    originals: images.map((image) => ({ name: fileFor(image), key: image.storageKey })),
  };
}

/** Streams a zip of the manifest plus every original. */
export function createExportArchive({ manifest, originals }: Export): Readable {
  return createZipStream(manifest, originals, async (key) => {
    try {
      return (await storage.open(key)).body;
    } catch (error) {
      // A file that is genuinely gone shouldn't abort the whole export — the
      // manifest still records that the image existed.
      if (!(error instanceof StorageNotFound)) throw error;
      console.error(`[export] skipped missing ${key}:`, error);
      return null;
    }
  });
}
