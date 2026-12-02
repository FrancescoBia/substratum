import { isNotNull } from "drizzle-orm";
import { Outlet, useLocation } from "react-router";
import { DETAIL_PARAM } from "~/components/detail-panel";
import { skipLightboxRevalidation } from "~/components/lightbox/routing";
import { MobileNav } from "~/components/sidebar/mobile-nav";
import { Sidebar } from "~/components/sidebar/sidebar";
import { UploadDropzone, type UploadDestination } from "~/components/upload-dropzone";
import { requireOwnerSession } from "~/auth/session.server";
import { db, schema } from "~/db/index.server";
import { getImageDetail, listBoards, listStream, listTags } from "~/lib/library.server";
import { getAvailableUpdate } from "~/lib/update-check.server";
import type { Route } from "./+types/library";
import { TAGS_ENABLED } from "~/lib/features";

// Opening or stepping the full-size viewer only moves `?view=`, which no loader
// here reads. Without this, every arrow key would re-run these queries.
export const shouldRevalidate = skipLightboxRevalidation;

/**
 * The shell every library view renders inside: sidebar and the page-wide upload
 * dropzone. The selected Image is loaded here rather than per-view, so the
 * details panel works identically from the Stream, a Board or a Tag — but it is
 * rendered inside the full-size viewer (see `ImageGrid`), which reads this
 * route's data back with `useRouteLoaderData`.
 */
export async function loader({ request }: Route.LoaderArgs) {
  const owner = await requireOwnerSession(request);

  const selectedId = new URL(request.url).searchParams.get(DETAIL_PARAM);

  const [boards, tags, stream, trashRows, selected] = await Promise.all([
    listBoards(),
    listTags(),
    listStream(),
    db
      .select({ id: schema.images.id })
      .from(schema.images)
      .where(isNotNull(schema.images.deletedAt)),
    selectedId ? getImageDetail(selectedId) : Promise.resolve(null),
  ]);

  return {
    email: owner.email,
    gridLayout: owner.gridLayout,
    boards,
    tags,
    untriagedCount: stream.filter((image) => image.untriaged).length,
    trashCount: trashRows.length,
    selected,
    // Not awaited: it streams in, so a slow GitHub never holds up the page.
    availableUpdate: getAvailableUpdate(),
  };
}

export default function Library({ loaderData }: Route.ComponentProps) {
  const { boards, tags, untriagedCount, availableUpdate } = loaderData;
  const location = useLocation();

  // Which view the drop lands on, if it is one an Image can be filed into. The
  // Stream, the Trash and triage have no destination, so a drop there just
  // imports.
  const board = boards.find((board) => location.pathname === `/boards/${board.id}`);
  const tag = tags.find((tag) => location.pathname === `/tag/${encodeURIComponent(tag.name)}`);
  const destination: UploadDestination | undefined = board
    ? { kind: "board", id: board.id, name: board.name }
    : TAGS_ENABLED && tag
      ? { kind: "tag", name: tag.name }
      : undefined;

  return (
    <UploadDropzone destination={destination}>
      {/* From `lg` up the sidebar is a column and the page scrolls beside it.
          Below that the page scrolls itself, under `MobileNav`'s bar. */}
      <div className="lg:flex lg:h-dvh">
        <Sidebar
          boards={boards}
          tags={tags}
          untriagedCount={untriagedCount}
          availableUpdate={availableUpdate}
          className="hidden lg:flex"
        />
        <MobileNav
          boards={boards}
          tags={tags}
          untriagedCount={untriagedCount}
          availableUpdate={availableUpdate}
        />

        <main className="min-w-0 lg:flex-1 lg:overflow-y-auto">
          <Outlet />
        </main>
      </div>
    </UploadDropzone>
  );
}
