import { index, integer, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * Exactly one Owner per instance. Created on first run; there is no
 * sign-up flow beyond that.
 */
export const owner = sqliteTable("owner", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  passwordHash: text("password_hash").notNull(),
  createdAt: integer("created_at").notNull(),
  /** Every grid follows it, published Boards included. */
  gridLayout: text("grid_layout", { enum: ["flat", "mosaic"] })
    .notNull()
    .default("flat"),
});

/**
 * Where the library's bytes live, as a single row. Only the migration command
 * changes it: environment variables that disagree stop the app from starting
 * rather than pointing it somewhere new. `instance_id` is what the bucket's
 * marker object holds — see `LIBRARY_MARKER_KEY`.
 */
export const storageLocation = sqliteTable("storage_location", {
  id: integer("id").primaryKey(),
  backend: text("backend", { enum: ["disk", "bucket"] }).notNull(),
  instanceId: text("instance_id").notNull(),
  updatedAt: integer("updated_at").notNull(),
});

/** Server-side sessions. The cookie carries only the session id. */
export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  expiresAt: integer("expires_at").notNull(),
});

/**
 * One saved Image. Every save creates a row — there is no deduplication
 * anywhere, by decision, so source metadata lives inline rather than in a
 * shared source entity.
 *
 * "Image" is the word for anything saved, still or moving: a video is an Image
 * whose `kind` says so. It keeps the name because everything else — Boards,
 * Tags, the Trash, publishing, export — treats the two identically, and only
 * ingest and the surfaces that render one ever need to tell them apart.
 *
 * The three source_* columns are nullable: an Image captured while browsing has
 * a source page, but one the Owner uploaded by hand does not.
 */
export const images = sqliteTable(
  "images",
  {
    id: text("id").primaryKey(),
    kind: text("kind", { enum: ["image", "video"] })
      .notNull()
      .default("image"),
    storageKey: text("storage_key").notNull(),
    /**
     * Where the bytes were first stored. An audit trail, never read to serve
     * them: the whole library lives in one place, `storage_location`. Null on
     * rows from before that was recorded, until startup fills them in, and left
     * null where startup couldn't tell.
     */
    backend: text("backend", { enum: ["disk", "bucket"] }),
    /** For a video, as displayed — already turned for any rotation it carries. */
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    /** The image format, or for a video its container (`mp4`, `mov`, `webm`). */
    format: text("format").notNull(),
    byteSize: integer("byte_size").notNull(),
    /**
     * Null for a still, and for the odd video whose container never says how
     * long it is — a WebM straight out of a browser's MediaRecorder, say.
     */
    durationMs: integer("duration_ms"),
    /**
     * The Owner's own name for the Image. Null means nobody has named it, and
     * the captured page title stands in — see `displayTitle`. Kept apart from
     * source_page_title so renaming never rewrites what the source page was
     * actually called.
     */
    title: text("title"),
    filename: text("filename"),
    sourceImageUrl: text("source_image_url"),
    sourcePageUrl: text("source_page_url"),
    sourcePageTitle: text("source_page_title"),
    note: text("note").notNull().default(""),
    savedAt: integer("saved_at").notNull(),
    /** Null means live; set means in the Trash, awaiting purge. */
    deletedAt: integer("deleted_at"),
  },
  (table) => [index("images_stream_idx").on(table.deletedAt, table.savedAt)],
);

/**
 * A named, curated set of Images — a view, not a container. Deleting a Board
 * removes it and its memberships; the Images live on in the Stream.
 */
export const boards = sqliteTable("boards", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /**
   * Null until first publish, then frozen: renaming a Board must never break a
   * link someone already shared.
   */
  slug: text("slug").unique(),
  published: integer("published", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at").notNull(),
});

export const boardImages = sqliteTable(
  "board_images",
  {
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    imageId: text("image_id")
      .notNull()
      .references(() => images.id, { onDelete: "cascade" }),
    addedAt: integer("added_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.boardId, table.imageId] }),
    index("board_images_image_idx").on(table.imageId),
  ],
);

/** Flat, freeform, lowercase. Always private, and only ever on Images. */
export const tags = sqliteTable("tags", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
});

export const imageTags = sqliteTable(
  "image_tags",
  {
    imageId: text("image_id")
      .notNull()
      .references(() => images.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.imageId, table.tagId] }),
    index("image_tags_tag_idx").on(table.tagId),
  ],
);

export type Owner = typeof owner.$inferSelect;
export type Image = typeof images.$inferSelect;
export type ImageKind = Image["kind"];
export type Board = typeof boards.$inferSelect;
export type Tag = typeof tags.$inferSelect;
