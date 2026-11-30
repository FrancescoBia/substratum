import { and, eq, inArray, notInArray } from "drizzle-orm";
import { requireOwnerSession } from "~/auth/session.server";
import { db, schema } from "~/db/index.server";
import { normalizeTag, pruneOrphanTags, resolveTagId } from "~/lib/library.server";
import { storage, storageKeys } from "~/lib/storage.server";
import type { Route } from "./+types/image.$id";

/**
 * Every edit to a single Image. One endpoint with an intent rather than a route
 * each, because they all revalidate the same views and share the same guard.
 */
export async function action({ request, params }: Route.ActionArgs) {
  await requireOwnerSession(request);

  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");
  const imageId = params.id;

  switch (intent) {
    case "toggle-board": {
      const boardId = String(form.get("boardId") ?? "");
      const existing = await db
        .select()
        .from(schema.boardImages)
        .where(
          and(eq(schema.boardImages.imageId, imageId), eq(schema.boardImages.boardId, boardId)),
        );

      if (existing.length > 0) {
        await db
          .delete(schema.boardImages)
          .where(
            and(eq(schema.boardImages.imageId, imageId), eq(schema.boardImages.boardId, boardId)),
          );
      } else {
        await db
          .insert(schema.boardImages)
          .values({ boardId, imageId, addedAt: Date.now() })
          .onConflictDoNothing();
      }
      return { ok: true };
    }

    case "add-tag": {
      const name = normalizeTag(String(form.get("tag") ?? ""));
      if (!name) return { ok: false, error: "Empty tag." };

      // Tags are created the moment they're first used.
      const tagId = await resolveTagId(name);

      await db.insert(schema.imageTags).values({ imageId, tagId }).onConflictDoNothing();
      return { ok: true };
    }

    // The details panel's "Save changes": every field it edits, as it should
    // now stand, applied in one go so a save never lands half-way.
    //
    // The title is the Owner's own name, kept apart from the captured page
    // title so a rename never rewrites provenance; blank clears it and the page
    // title stands in again. The source URL is editable because a captured one
    // can be wrong and an upload has none; blank drops it back to "no source".
    case "save": {
      const title = String(form.get("title") ?? "")
        .trim()
        .slice(0, 200);
      const sourcePageUrl = String(form.get("sourcePageUrl") ?? "").trim();
      if (sourcePageUrl && !isHttpUrl(sourcePageUrl)) {
        return { ok: false, error: "Enter an http or https URL." };
      }
      const note = String(form.get("note") ?? "");
      const boardIds = new Set(form.getAll("boardId").map(String));
      const tagNames = new Set(form.getAll("tag").map(String).map(normalizeTag).filter(Boolean));

      // Created up front, outside the transaction: better-sqlite3 runs one
      // synchronously, and these are async.
      const tagIds = new Set(await Promise.all([...tagNames].map(resolveTagId)));

      db.transaction((tx) => {
        tx.update(schema.images)
          .set({ title: title || null, sourcePageUrl: sourcePageUrl || null, note })
          .where(eq(schema.images.id, imageId))
          .run();

        // Diffed rather than replaced, so a Board the Image was already on
        // keeps its `addedAt`, which is the order the Board shows it in.
        const onBoards = tx
          .select({ boardId: schema.boardImages.boardId })
          .from(schema.boardImages)
          .where(eq(schema.boardImages.imageId, imageId))
          .all()
          .map((row) => row.boardId);
        const leaving = onBoards.filter((id) => !boardIds.has(id));
        const joining = [...boardIds].filter((id) => !onBoards.includes(id));
        if (leaving.length > 0) {
          tx.delete(schema.boardImages)
            .where(
              and(
                eq(schema.boardImages.imageId, imageId),
                inArray(schema.boardImages.boardId, leaving),
              ),
            )
            .run();
        }
        if (joining.length > 0) {
          const addedAt = Date.now();
          tx.insert(schema.boardImages)
            .values(joining.map((boardId) => ({ boardId, imageId, addedAt })))
            .onConflictDoNothing()
            .run();
        }

        tx.delete(schema.imageTags)
          .where(
            and(
              eq(schema.imageTags.imageId, imageId),
              notInArray(schema.imageTags.tagId, [...tagIds]),
            ),
          )
          .run();
        if (tagIds.size > 0) {
          tx.insert(schema.imageTags)
            .values([...tagIds].map((tagId) => ({ imageId, tagId })))
            .onConflictDoNothing()
            .run();
        }
      });

      await pruneOrphanTags();
      return { ok: true };
    }

    case "set-note": {
      await db
        .update(schema.images)
        .set({ note: String(form.get("note") ?? "") })
        .where(eq(schema.images.id, imageId));
      return { ok: true };
    }

    // Trashing hides an Image from the Stream, every Board, and public serving
    // at once — it stays recoverable until it is purged.
    case "trash": {
      await db
        .update(schema.images)
        .set({ deletedAt: Date.now() })
        .where(eq(schema.images.id, imageId));
      return { ok: true };
    }

    case "restore": {
      await db.update(schema.images).set({ deletedAt: null }).where(eq(schema.images.id, imageId));
      return { ok: true };
    }

    case "purge": {
      try {
        await storage.deletePrefix(storageKeys.prefix(imageId));
      } catch (error) {
        console.error(`[purge] could not remove image ${imageId}:`, error);
        return { ok: false, error: "Couldn't delete the stored image. Try again." };
      }
      await db.delete(schema.images).where(eq(schema.images.id, imageId));
      await pruneOrphanTags();
      return { ok: true };
    }

    default:
      return { ok: false, error: `Unknown intent: ${intent}` };
  }
}

/** Same gate as ingestion uses: only http and https ever get stored. */
function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}
