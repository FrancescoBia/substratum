import { Button } from "@repo/ui/components/button";
import { XIcon } from "lucide-react";
import { AssetEditorForm, useAssetEditor } from "~/components/asset-editor";
import { naturalFit } from "~/lib/image-variants";
import type { ImageDetail } from "~/lib/library.server";

export { DETAIL_PARAM } from "~/components/asset-editor";

type Board = { id: string; name: string; published: boolean };
type Tag = { name: string };

/**
 * The editing surface for one asset, rendered as a column inside the full-size
 * viewer rather than as a sheet of its own — see `Lightbox`. Two overlapping
 * modal dialogs would fight over the backdrop and the focus trap, and the
 * viewer is already showing the asset this is about.
 *
 * `AssetEditorForm` with the close button, a preview for narrow screens, and
 * Cancel / Save changes. Mount it keyed by `image.id`, so a different asset
 * never inherits the draft.
 */
export function DetailPanelBody({
  image,
  boards,
  allTags,
  onClose,
  onTrashed,
}: {
  image: ImageDetail;
  boards: Board[];
  allTags: Tag[];
  onClose: () => void;
  onTrashed: () => void;
}) {
  const editor = useAssetEditor(image);

  return (
    <AssetEditorForm
      editor={editor}
      boards={boards}
      allTags={allTags}
      onSubmit={editor.submit}
      onTrashed={onTrashed}
      header={
        <>
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-foreground text-base font-medium">Edit asset</h2>
            <Button size="icon-lg" variant="secondary" className="rounded-full" onClick={onClose}>
              <XIcon />
              <span className="sr-only">Close details</span>
            </Button>
          </div>

          {/* Only where the viewer is not already showing the Image beside this
              column: below `md` the panel covers it, so it brings its own preview. */}
          {image.kind === "video" ? (
            // Not autoplaying: the viewer underneath is already playing it.
            <video
              data-testid="asset-preview"
              src={`/img/${image.id}/original`}
              poster={`/img/${image.id}/medium`}
              muted
              loop
              playsInline
              controls
              preload="none"
              aria-label={image.displayTitle ?? "Video"}
              className="bg-muted max-h-48 w-full rounded-lg object-contain md:hidden"
            />
          ) : (
            <a
              href={`/img/${image.id}/original`}
              target="_blank"
              rel="noreferrer"
              className="block md:hidden"
            >
              <img
                data-testid="asset-preview"
                src={`/img/${image.id}/medium`}
                alt={image.displayTitle ?? ""}
                draggable={false}
                style={naturalFit(image, "100%", "12rem")}
                className="bg-muted mx-auto rounded-lg"
              />
            </a>
          )}
        </>
      }
      actions={
        <>
          {/* Closes the panel. With unsaved changes that is a navigation the
              guard holds back to ask about, like any other way out. */}
          <Button data-testid="asset-cancel" type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button data-testid="asset-save" type="submit" disabled={!editor.dirty || editor.saving}>
            {editor.saving ? "Saving…" : "Save changes"}
          </Button>
        </>
      }
    />
  );
}
