import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@repo/ui/components/alert-dialog";
import { Badge } from "@repo/ui/components/badge";
import { Button, buttonVariants } from "@repo/ui/components/button";
import { Checkbox } from "@repo/ui/components/checkbox";
import { Input } from "@repo/ui/components/input";
import { Separator } from "@repo/ui/components/separator";
import { Textarea } from "@repo/ui/components/textarea";
import { ExternalLinkIcon, RotateCcwIcon, Trash2Icon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useBlocker, useFetcher } from "react-router";
import type { ImageDetail } from "~/lib/library.server";
import type { action as imageAction } from "~/routes/image.$id";
import { formatBytes, formatDuration } from "~/lib/media";
import { TAGS_ENABLED } from "~/lib/features";

/**
 * The search param holding the Image whose details are open. Paired with
 * `LIGHTBOX_PARAM`: the panel now only ever opens beside the full-size viewer,
 * so this is never set without that one.
 */
export const DETAIL_PARAM = "image";

type Board = { id: string; name: string; published: boolean };
type Tag = { name: string };

/**
 * The editing surface for one Image, rendered as a column inside the full-size
 * viewer rather than as a sheet of its own — see `Lightbox`. Two overlapping
 * modal dialogs would fight over the backdrop and the focus trap, and the
 * viewer is already showing the Image this is about.
 *
 * Edits collect in a draft and only reach the server on "Save changes", in one
 * request. Mount it keyed by `image.id`, so a different Image never inherits
 * the draft.
 */
export function DetailPanelBody({
  image,
  boards,
  allTags,
  onClose,
}: {
  image: ImageDetail;
  boards: Board[];
  allTags: Tag[];
  onClose: () => void;
}) {
  const edit = useFetcher();
  const save = useFetcher<typeof imageAction>();
  const saving = save.state !== "idle";
  const [tagInput, setTagInput] = useState("");
  const [draft, setDraft] = useState(() => draftOf(image));
  const dirty = !sameDraft(draft, draftOf(image));
  // Checked here as well as in the action, so a typo is reported next to the
  // field instead of only once Save is pressed.
  const [urlError, setUrlError] = useState<string | null>(null);
  const saveError = save.state === "idle" && save.data?.ok === false ? save.data.error : null;

  function update(fields: Partial<Draft>) {
    setDraft((current) => ({ ...current, ...fields }));
  }

  function send(fields: Record<string, string>) {
    edit.submit(fields, { method: "post", action: `/image/${image.id}` });
  }

  // The draft as it was sent. Once the save has landed and the loader has
  // brought back what was stored, the draft starts again from that, so the
  // server's tidying (a trimmed name, a normalised tag) does not read as an
  // unsaved change. Unless the Owner kept typing while it was in flight.
  const submitted = useRef<Draft | null>(null);
  useEffect(() => {
    if (save.state !== "idle" || !submitted.current) return;
    const sent = submitted.current;
    submitted.current = null;
    if (save.data?.ok) setDraft((current) => (sameDraft(current, sent) ? draftOf(image) : current));
  }, [save.state, save.data, image]);

  function onSave(event: React.FormEvent) {
    event.preventDefault();
    if (!dirty || saving) return;
    const url = draft.sourcePageUrl.trim();
    if (url && !isHttpUrl(url)) {
      setUrlError(URL_ERROR);
      return;
    }
    submitted.current = draft;
    const form = new FormData();
    form.set("intent", "save");
    form.set("title", draft.title);
    form.set("sourcePageUrl", url);
    form.set("note", draft.note);
    for (const boardId of draft.boardIds) form.append("boardId", boardId);
    for (const tag of draft.tags) form.append("tag", tag);
    save.submit(form, { method: "post", action: `/image/${image.id}` });
  }

  const { blocker, leaveWithoutAsking } = useUnsavedChangesGuard(image.id, dirty);

  function addTag(name: string) {
    const tag = name.trim().toLowerCase();
    if (tag && !draft.tags.includes(tag)) update({ tags: [...draft.tags, tag] });
    setTagInput("");
  }

  const suggestions = allTags
    .map((tag) => tag.name)
    .filter((name) => !draft.tags.includes(name) && name.includes(tagInput.trim().toLowerCase()))
    .slice(0, 6);

  return (
    <form onSubmit={onSave} className="flex min-h-full flex-col gap-5 px-6 pt-6 text-sm">
      <div className="flex items-start justify-between gap-2">
        <h2 className="truncate font-medium">{image.displayTitle || "Untitled"}</h2>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="-mt-1 -mr-1"
          onClick={onClose}
        >
          <XIcon className="size-4" />
          <span className="sr-only">Close details</span>
        </Button>
      </div>

      {/* Only where the viewer is not already showing the Image beside this
          column: below `sm` the panel covers it, so it brings its own preview. */}
      {image.kind === "video" ? (
        // Not autoplaying: the viewer underneath is already playing it.
        <video
          src={`/img/${image.id}/original`}
          poster={`/img/${image.id}/medium`}
          muted
          loop
          playsInline
          controls
          preload="none"
          aria-label={image.displayTitle ?? "Video"}
          className="bg-muted max-h-48 w-full rounded-lg object-contain sm:hidden"
        />
      ) : (
        <a
          href={`/img/${image.id}/original`}
          target="_blank"
          rel="noreferrer"
          className="sm:hidden"
        >
          <img
            src={`/img/${image.id}/medium`}
            alt={image.displayTitle ?? ""}
            className="bg-muted max-h-48 w-full rounded-lg object-contain"
          />
        </a>
      )}

      {/* Both fields are editable and both can start empty: a captured title is
          often unhelpful, and an uploaded Image arrives with no source at all. */}
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <div className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
            Name
          </div>
          <Input
            placeholder={image.sourcePageTitle || "Untitled"}
            value={draft.title}
            maxLength={200}
            onChange={(event) => update({ title: event.target.value })}
          />
          {/* Says why the field looks empty but the Image still has a name. */}
          {!image.title && image.sourcePageTitle && (
            <p className="text-muted-foreground text-xs">Falling back to the source page title.</p>
          )}
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
            Source page
          </div>
          <div className="flex items-center gap-1.5">
            <Input
              type="url"
              inputMode="url"
              placeholder="https://…"
              value={draft.sourcePageUrl}
              aria-invalid={urlError !== null}
              onChange={(event) => {
                update({ sourcePageUrl: event.target.value });
                setUrlError(null);
              }}
              onBlur={() => {
                const next = draft.sourcePageUrl.trim();
                if (next && !isHttpUrl(next)) setUrlError(URL_ERROR);
              }}
            />
            {/* A plain anchor, not `Button`: Base UI forces role="button" onto a
                rendered link. */}
            {image.sourcePageUrl && (
              <a
                href={image.sourcePageUrl}
                target="_blank"
                rel="noreferrer"
                title={`Open ${hostOf(image.sourcePageUrl)}`}
                className={buttonVariants({ variant: "ghost", size: "icon" })}
              >
                <ExternalLinkIcon className="size-4" />
                <span className="sr-only">Open source page</span>
              </a>
            )}
          </div>
          {urlError ? (
            <p className="text-destructive text-xs">{urlError}</p>
          ) : (
            !image.sourcePageUrl && (
              <p className="text-muted-foreground text-xs">Uploaded — no source page</p>
            )
          )}
        </div>

        <div className="text-muted-foreground text-xs">
          {image.width}×{image.height} · {image.format.toUpperCase()} ·{" "}
          {image.durationMs !== null && `${formatDuration(image.durationMs)} · `}
          {formatBytes(image.byteSize)} · saved{" "}
          {new Date(image.savedAt).toLocaleDateString("en-GB", {
            day: "numeric",
            month: "short",
            year: "numeric",
          })}
        </div>
      </div>

      <Separator />

      <div className="flex flex-col gap-2">
        <div className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
          Boards
        </div>
        {boards.length === 0 && (
          <p className="text-muted-foreground text-xs">
            No boards yet — create one from the sidebar.
          </p>
        )}
        {boards.map((board) => (
          <label key={board.id} className="flex cursor-pointer items-center gap-2">
            <Checkbox
              checked={draft.boardIds.includes(board.id)}
              onCheckedChange={(checked) =>
                update({
                  boardIds: checked
                    ? [...draft.boardIds, board.id]
                    : draft.boardIds.filter((id) => id !== board.id),
                })
              }
            />
            <span>{board.name}</span>
            {board.published && (
              <Badge variant="outline" className="ml-auto text-xs">
                published
              </Badge>
            )}
          </label>
        ))}
      </div>

      {TAGS_ENABLED && (
        <div className="flex flex-col gap-2">
          <div className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
            Tags
          </div>
          {draft.tags.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {draft.tags.map((tag) => (
                <Badge
                  key={tag}
                  variant="secondary"
                  className="cursor-pointer"
                  title="Remove tag"
                  onClick={() => update({ tags: draft.tags.filter((t) => t !== tag) })}
                >
                  {tag} ×
                </Badge>
              ))}
            </div>
          )}
          <Input
            placeholder="Add a tag…"
            value={tagInput}
            onChange={(event) => setTagInput(event.target.value)}
            onKeyDown={(event) => {
              // Enter here adds the tag; it is not the Enter that saves.
              if (event.key === "Enter") {
                event.preventDefault();
                addTag(tagInput);
              }
            }}
          />
          {suggestions.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {suggestions.map((name) => (
                <Badge
                  key={name}
                  variant="outline"
                  className="cursor-pointer"
                  onClick={() => addTag(name)}
                >
                  + {name}
                </Badge>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="flex flex-col gap-2">
        <div className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
          Note
        </div>
        <Textarea
          placeholder="Private note…"
          value={draft.note}
          onChange={(event) => update({ note: event.target.value })}
        />
      </div>

      <Separator />

      {/* Not part of the draft: these act at once, like they always have. */}
      {image.deletedAt ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="w-fit"
          onClick={() => send({ intent: "restore" })}
        >
          <RotateCcwIcon className="size-4" /> Restore
        </Button>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-destructive w-fit"
          onClick={() => {
            send({ intent: "trash" });
            leaveWithoutAsking();
            onClose();
          }}
        >
          <Trash2Icon className="size-4" /> Move to Trash
        </Button>
      )}

      {/* Pinned to the bottom of the column however far it has scrolled, so
          the way to keep an edit is never out of sight. */}
      <div className="bg-popover sticky bottom-0 -mx-6 mt-auto flex flex-col gap-2 border-t px-6 py-4">
        {saveError && <p className="text-destructive text-xs">{saveError}</p>}
        <div className="flex justify-end gap-2">
          {/* Closes the panel. With unsaved changes that is a navigation the
              guard holds back to ask about, like any other way out. */}
          <Button type="button" variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!dirty || saving}>
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </div>

      <AlertDialog
        open={blocker.state === "blocked"}
        onOpenChange={(open) => {
          if (!open) blocker.reset?.();
        }}
      >
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>
              Your edits to this image haven't been saved.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={() => blocker.proceed?.()}>
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
}

const URL_ERROR = "Enter an http or https URL.";

/** Everything the panel edits, as the fields currently hold it. */
type Draft = {
  title: string;
  sourcePageUrl: string;
  note: string;
  boardIds: string[];
  tags: string[];
};

function draftOf(image: ImageDetail): Draft {
  return {
    title: image.title ?? "",
    sourcePageUrl: image.sourcePageUrl ?? "",
    note: image.note,
    boardIds: image.boardIds,
    tags: image.tags,
  };
}

function sameDraft(a: Draft, b: Draft): boolean {
  return (
    a.title === b.title &&
    a.sourcePageUrl === b.sourcePageUrl &&
    a.note === b.note &&
    sameMembers(a.boardIds, b.boardIds) &&
    sameMembers(a.tags, b.tags)
  );
}

function sameMembers(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((item) => b.includes(item));
}

/**
 * Holds back any navigation that would take this Image's panel off screen while
 * it has unsaved changes, so the panel can ask first: its own close button, the
 * Details toggle, closing the viewer and Back are all navigations. Closing or
 * reloading the tab gets the browser's own prompt instead.
 *
 * `leaveWithoutAsking` is for leaving on purpose, where the draft no longer
 * matters: trashing the Image.
 */
function useUnsavedChangesGuard(imageId: string, dirty: boolean) {
  const leaving = useRef(false);
  const blocker = useBlocker(
    ({ nextLocation }) =>
      dirty &&
      !leaving.current &&
      new URLSearchParams(nextLocation.search).get(DETAIL_PARAM) !== imageId,
  );

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  return {
    blocker,
    leaveWithoutAsking: () => {
      leaving.current = true;
    },
  };
}

/** Mirrors the action's gate: only http and https are ever stored. */
function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}
