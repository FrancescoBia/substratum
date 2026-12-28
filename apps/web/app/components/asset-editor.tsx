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
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@repo/ui/components/field";
import { Input } from "@repo/ui/components/input";
import { Kbd, KbdGroup } from "@repo/ui/components/kbd";
import { Textarea } from "@repo/ui/components/textarea";
import { ExternalLinkIcon, GlobeIcon, RotateCcwIcon, Trash2Icon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useBlocker, useFetcher } from "react-router";
import type { ImageDetail } from "~/lib/library.server";
import type { action as imageAction } from "~/routes/image.$id";
import { formatBytes, formatDuration } from "~/lib/media";
import { TAGS_ENABLED } from "~/lib/features";
import { normalizeSourceUrl } from "~/lib/source-url";

/**
 * The search param holding the asset being edited: the detail panel beside the
 * full-size viewer, or the current item in triage. The library layout loads its
 * `ImageDetail` whichever view sets it.
 */
export const DETAIL_PARAM = "image";

type Board = { id: string; name: string; published: boolean };
type Tag = { name: string };

export type AssetEditor = ReturnType<typeof useAssetEditor>;

/**
 * The draft behind `AssetEditorForm`. Edits collect locally and reach the
 * server in one "save" request. Use it in a component keyed by `asset.id`, so a
 * different asset never inherits the draft.
 *
 * While a save is pending the draft is frozen: every edit is ignored, so what
 * lands is exactly what was sent. `onSaved` runs once it has landed.
 */
export function useAssetEditor(asset: ImageDetail, { onSaved }: { onSaved?: () => void } = {}) {
  const edit = useFetcher();
  const save = useFetcher<typeof imageAction>();
  const saving = save.state !== "idle";
  const [draft, setDraft] = useState(() => draftOf(asset));
  const dirty = !sameDraft(draft, draftOf(asset));
  // Checked here as well as in the action, so a typo is reported next to the
  // field instead of only once Save is pressed.
  const [urlError, setUrlError] = useState<string | null>(null);
  const saveError = save.state === "idle" && save.data?.ok === false ? save.data.error : null;

  // The draft as it was sent, then `inFlight` once the fetcher has left "idle".
  // Until then an "idle" means the save has not started yet, and reading it as
  // landed would end the save before it began.
  const submitted = useRef<{ draft: Draft; inFlight: boolean } | null>(null);
  const onSavedRef = useRef(onSaved);
  useEffect(() => {
    onSavedRef.current = onSaved;
  });
  // Once the save has landed and the loader has brought back what was stored,
  // the draft starts again from that, so the server's tidying (a trimmed name,
  // a normalised tag) does not read as an unsaved change.
  useEffect(() => {
    const pending = submitted.current;
    if (!pending) return;
    if (save.state !== "idle") {
      pending.inFlight = true;
      return;
    }
    if (!pending.inFlight) return;
    submitted.current = null;
    if (save.data?.ok) {
      setDraft((current) => (sameDraft(current, pending.draft) ? draftOf(asset) : current));
      onSavedRef.current?.();
    }
  }, [save.state, save.data, asset]);

  const { blocker, leaveWithoutAsking } = useUnsavedChangesGuard(asset.id, dirty);

  function update(fields: Partial<Draft>) {
    if (saving) return;
    setDraft((current) => ({ ...current, ...fields }));
  }

  function toggleBoard(boardId: string) {
    if (saving) return;
    setDraft((current) => ({
      ...current,
      boardIds: current.boardIds.includes(boardId)
        ? current.boardIds.filter((id) => id !== boardId)
        : [...current.boardIds, boardId],
    }));
  }

  function send(fields: Record<string, string>) {
    edit.submit(fields, { method: "post", action: `/image/${asset.id}` });
  }

  function submit() {
    if (!dirty || saving) return;
    const url = normalizeSourceUrl(draft.sourcePageUrl);
    if (url === null) {
      setUrlError(URL_ERROR);
      return;
    }
    submitted.current = { draft, inFlight: false };
    const form = new FormData();
    form.set("intent", "save");
    form.set("title", draft.title);
    form.set("sourcePageUrl", url);
    form.set("note", draft.note);
    for (const boardId of draft.boardIds) form.append("boardId", boardId);
    for (const tag of draft.tags) form.append("tag", tag);
    save.submit(form, { method: "post", action: `/image/${asset.id}` });
  }

  return {
    asset,
    draft,
    dirty,
    saving,
    saveError,
    urlError,
    setUrlError,
    update,
    toggleBoard,
    send,
    submit,
    blocker,
    leaveWithoutAsking,
  };
}

/**
 * The edit form for one asset. The `header` and the `actions` beside Delete
 * are left to the caller; everything else is the same wherever it is used.
 */
export function AssetEditorForm({
  editor,
  boards,
  allTags,
  header,
  actions,
  onSubmit,
  onTrashed,
}: {
  editor: AssetEditor;
  boards: Board[];
  allTags: Tag[];
  header?: React.ReactNode;
  /** The buttons right of Delete. Include a `type="submit"` one. */
  actions: React.ReactNode;
  onSubmit: () => void;
  onTrashed: () => void;
}) {
  const { asset, draft, update, urlError, setUrlError, saveError, blocker, saving } = editor;
  const ids = useId();
  const typing = useTextEntryFocus();

  // 1–9 tick the first nine boards; with Option/Alt they work from inside a
  // text field too. Capture, like the lightbox's arrow keys, so the dialog the
  // detail panel sits in cannot swallow them first.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey) return;
      if (blocker.state === "blocked") return;
      if (!event.altKey && isTextEntry(document.activeElement)) return;
      const digit = boardDigit(event);
      if (digit === null || digit > Math.min(boards.length, 9)) return;
      event.preventDefault();
      editor.toggleBoard(boards[digit - 1].id);
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const [tagInput, setTagInput] = useState("");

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
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
      className="flex min-h-full flex-col gap-5 px-4 pt-6 text-sm sm:px-6"
    >
      {header}

      <div className="flex flex-col gap-4">
        <div className="text-muted-foreground flex flex-wrap gap-2 font-mono text-xs">
          {[
            `${asset.width}×${asset.height}`,
            asset.format.toUpperCase(),
            asset.durationMs !== null && formatDuration(asset.durationMs),
            formatBytes(asset.byteSize),
          ]
            .filter((v): v is string => typeof v === "string")
            .map((val) => (
              <div className="bg-muted rounded-md px-2 py-1" key={val}>
                {val}
              </div>
            ))}
        </div>

        <Field>
          <FieldLabel htmlFor={`${ids}-name`}>Name</FieldLabel>
          <Input
            disabled={saving}
            id={`${ids}-name`}
            data-testid="asset-name"
            placeholder={asset.sourcePageTitle || "Untitled"}
            value={draft.title}
            maxLength={200}
            onChange={(event) => update({ title: event.target.value })}
          />
          {/* Says why the field looks empty but the asset still has a name. */}
          {!asset.title && asset.sourcePageTitle && (
            <FieldDescription data-testid="asset-name-fallback">
              Falling back to the source page title.
            </FieldDescription>
          )}
        </Field>

        <Field data-invalid={urlError !== null}>
          <FieldLabel htmlFor={`${ids}-source`}>Source page</FieldLabel>
          <div className="flex items-center gap-1.5">
            <Input
              disabled={saving}
              id={`${ids}-source`}
              data-testid="asset-source"
              type="text"
              inputMode="url"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="example.com/page"
              value={draft.sourcePageUrl}
              aria-invalid={urlError !== null}
              onChange={(event) => {
                update({ sourcePageUrl: event.target.value });
                setUrlError(null);
              }}
              onBlur={() => {
                if (normalizeSourceUrl(draft.sourcePageUrl) === null) setUrlError(URL_ERROR);
              }}
            />
            {/* A plain anchor, not `Button`: Base UI forces role="button" onto a
                rendered link. */}
            {asset.sourcePageUrl && (
              <a
                data-testid="asset-source-link"
                href={asset.sourcePageUrl}
                target="_blank"
                rel="noreferrer"
                title={`Open ${hostOf(asset.sourcePageUrl)}`}
                className={buttonVariants({ variant: "ghost", size: "icon" })}
              >
                <ExternalLinkIcon className="size-icon" />
                <span className="sr-only">Open source page</span>
              </a>
            )}
          </div>
          {urlError && <FieldError data-testid="asset-source-error">{urlError}</FieldError>}
        </Field>
      </div>

      <Field>
        <FieldLabel htmlFor={`${ids}-note`}>Note</FieldLabel>
        <Textarea
          disabled={saving}
          id={`${ids}-note`}
          data-testid="asset-note"
          placeholder="Add a note here…"
          value={draft.note}
          onChange={(event) => update({ note: event.target.value })}
        />
      </Field>

      <FieldSet>
        <FieldLegend variant="label">Boards</FieldLegend>
        {boards.length === 0 && (
          <FieldDescription>No boards yet — create one from the sidebar.</FieldDescription>
        )}
        <FieldGroup data-slot="checkbox-group">
          {boards.map((board, index) => (
            <label
              key={board.id}
              className="flex cursor-pointer items-center gap-2 pointer-coarse:min-h-8"
            >
              <Checkbox
                data-testid="board-checkbox"
                disabled={saving}
                checked={draft.boardIds.includes(board.id)}
                onCheckedChange={() => editor.toggleBoard(board.id)}
              />
              <span>{board.name}</span>
              <span className="ml-auto flex items-center gap-2">
                {board.published && <GlobeIcon className="size-icon" />}
                {index < 9 && (
                  <KbdGroup data-testid="board-shortcut" className="pointer-coarse:hidden">
                    {typing && <Kbd>{altKeyLabel()}</Kbd>}
                    <Kbd>{index + 1}</Kbd>
                  </KbdGroup>
                )}
              </span>
            </label>
          ))}
        </FieldGroup>
      </FieldSet>

      {TAGS_ENABLED && (
        <Field>
          <FieldLabel htmlFor={`${ids}-tag`}>Tags</FieldLabel>
          {draft.tags.length > 0 && (
            <div className="flex flex-wrap gap-1">
              {draft.tags.map((tag) => (
                <Badge
                  key={tag}
                  data-testid="asset-tag"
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
            disabled={saving}
            id={`${ids}-tag`}
            data-testid="asset-tag-input"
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
        </Field>
      )}

      {/* Pinned to the bottom of the column however far it has scrolled, so
          the way to keep an edit is never out of sight. */}
      <div className="bg-popover sticky bottom-0 -mx-4 mt-auto flex flex-col gap-2 px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] sm:-mx-6 sm:px-6">
        {saveError && <FieldError>{saveError}</FieldError>}
        <div className="flex justify-end gap-2">
          {asset.deletedAt ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => editor.send({ intent: "restore" })}
            >
              <RotateCcwIcon /> Restore
            </Button>
          ) : (
            <Button
              data-testid="asset-trash"
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => {
                editor.send({ intent: "trash" });
                editor.leaveWithoutAsking();
                onTrashed();
              }}
            >
              <Trash2Icon /> Move to Trash
            </Button>
          )}
          <div className="grow" />
          {actions}
        </div>
      </div>

      <AlertDialog
        open={blocker.state === "blocked"}
        onOpenChange={(open) => {
          if (!open) blocker.reset?.();
        }}
      >
        <AlertDialogContent data-testid="discard-dialog" size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>
              Your edits to this asset haven't been saved.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="discard-cancel">Keep editing</AlertDialogCancel>
            <AlertDialogAction
              data-testid="discard-confirm"
              variant="destructive"
              onClick={() => blocker.proceed?.()}
            >
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
}

const URL_ERROR = "Enter a web address, like example.com/page.";

/** Everything the form edits, as the fields currently hold it. */
type Draft = {
  title: string;
  sourcePageUrl: string;
  note: string;
  boardIds: string[];
  tags: string[];
};

function draftOf(asset: ImageDetail): Draft {
  return {
    title: asset.title ?? "",
    sourcePageUrl: asset.sourcePageUrl ?? "",
    note: asset.note,
    boardIds: asset.boardIds,
    tags: asset.tags,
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
 * Holds back any navigation that would take this asset's form off screen while
 * it has unsaved changes, so the form can ask first: closing the panel or the
 * viewer, skipping in triage, the sidebar and Back are all navigations. Closing
 * or reloading the tab gets the browser's own prompt instead.
 *
 * `leaveWithoutAsking` is for leaving on purpose, where the draft no longer
 * matters: trashing the asset, or moving on once it has saved.
 */
function useUnsavedChangesGuard(assetId: string, dirty: boolean) {
  const leaving = useRef(false);
  const blocker = useBlocker(
    ({ nextLocation }) =>
      dirty &&
      !leaving.current &&
      new URLSearchParams(nextLocation.search).get(DETAIL_PARAM) !== assetId,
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

/**
 * The 1–9 a key press means. With Option held a Mac types `¡`, `™`… instead,
 * so a modified press goes by the physical key rather than the character.
 */
function boardDigit(event: KeyboardEvent): number | null {
  const match = event.altKey ? /^Digit([1-9])$/.exec(event.code) : /^[1-9]$/.exec(event.key);
  return match ? Number(match[1] ?? match[0]) : null;
}

/**
 * Whether a text field has focus, which is when the board hints have to name
 * the modifier. False on the server and on hydration, so the hint can only
 * change once the page is interactive.
 */
function useTextEntryFocus() {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const sync = () => setTyping(isTextEntry(document.activeElement));
    sync();
    document.addEventListener("focusin", sync);
    document.addEventListener("focusout", sync);
    return () => {
      document.removeEventListener("focusin", sync);
      document.removeEventListener("focusout", sync);
    };
  }, []);
  return typing;
}

function altKeyLabel() {
  return /Mac|iPhone|iPad/.test(navigator.platform) ? "⌥" : "Alt";
}

function isTextEntry(element: Element | null): boolean {
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement ||
    element instanceof HTMLSelectElement ||
    (element instanceof HTMLElement && element.isContentEditable)
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}
