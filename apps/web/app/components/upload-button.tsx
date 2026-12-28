import { buttonVariants } from "@repo/ui/components/button";
import { UploadIcon } from "lucide-react";
import { UPLOAD_ACCEPT, useUpload, type UploadDestination } from "~/components/upload-queue";

/**
 * The explicit way in, for when dragging isn't convenient — and on a phone, the
 * only one. Uploads on selection so there's no second "now upload" click.
 *
 * With a `destination`, what is picked is filed there too. Unlike a drop, that
 * needs no question first: choosing Upload on a Board is already the answer.
 */
export function UploadButton({ destination }: { destination?: UploadDestination }) {
  const { start, state } = useUpload();
  const label = state.running ? "Uploading…" : "Upload";

  return (
    <label>
      <input
        data-testid="upload-input"
        type="file"
        accept={UPLOAD_ACCEPT}
        multiple
        className="sr-only"
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          if (files.length > 0) start(files, destination);
          // Picking the same file twice in a row fires no change event unless
          // the input is cleared first.
          event.target.value = "";
        }}
      />
      {/* Just the icon on a phone, where the header shares its row with the
          title; the label is still there for a screen reader. */}
      <span
        title={destination ? `Upload to ${destination.name}` : undefined}
        className={buttonVariants({
          size: "sm",
          className: "cursor-pointer max-sm:w-7 max-sm:px-0",
        })}
      >
        <UploadIcon className="sm:hidden" />
        <span className="max-sm:sr-only">{label}</span>
      </span>
    </label>
  );
}
