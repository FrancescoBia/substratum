# Substratum

Collect visual inspiration while you browse. Right-click any image or video, and it lands in your own self-hosted library — organized into boards and tags later, on your own time. Short videos — motion references, screen recordings — come in by upload too.

Substratum is two pieces: a **web app** you host yourself, and a **Chrome extension** that saves images and videos into it. One person per instance; boards you choose to publish become public pages.

> [!WARNING]
> **Not production ready.** Substratum is in active development and not yet ready for production use.

> **Status: v1 feature-complete.** Every surface in the design is built —
> capture, upload, boards, tags, triage, trash, export, published boards, and
> image storage on either local disk or an S3-compatible bucket. The container
> image is published to GHCR, but the extension isn't on the Chrome Web Store,
> so it has to be loaded unpacked — each GitHub Release has a zip of it.

## How it works

A few behaviours that aren't obvious from the outside:

- **Nothing is deduplicated.** Saving the same image twice gives you two copies — Substratum never decides that two saves are "the same".
- **Boards are views, not folders.** An image can sit on any number of boards, or none, and deleting a board never deletes the images on it.
- **Published board URLs are frozen.** A board's public slug is generated the first time you publish it and never changes, so renaming the board won't break links people already have. You can edit a slug by hand, but that will.
- **Published boards show images and source links only** — never your tags or notes.
- **Videos are kept exactly as uploaded.** MP4, MOV or WebM, with H.264, VP8 or VP9 inside, up to 95 MB. Nothing is transcoded, so the list is what every browser plays — HEVC, the iPhone camera's default, is refused with a note to export it as H.264, because most visitors to a published board couldn't play it. The extension saves a video the same way, as long as the page serves it as a file — most large sites stream video in pieces instead, and there's no file to save.
- **Deleted images sit in the Trash for 30 days** — out of the stream, off every board, and off any public page — until they're purged automatically or you empty it by hand.

## Quickstart (self-hosting)

```yaml
# docker-compose.yml
services:
  app:
    image: ghcr.io/francescobia/substratum:latest
    ports:
      # Change the left-hand number to publish it somewhere else
      - "4677:3000"
    volumes:
      - data:/data
    environment:
      SUBSTRATUM_URL: http://localhost:4677
    restart: unless-stopped

volumes:
  data:
```

```bash
docker compose up -d
```

Open <http://localhost:4677> and the first screen asks you to create your account.

`SUBSTRATUM_URL` must match the address you actually reach the instance on — a domain,
or `http://localhost:<published port>`. The app can't see the host side of a port
mapping, and published board links are built from it. Left unset, the app falls back
to the origin each request arrives on (honouring `X-Forwarded-Proto` and
`X-Forwarded-Host`), which is fine locally but a guess anywhere public — set it. Then
install the Chrome extension, open its options, and point it at your instance URL.

By default, everything — the SQLite database and your stored images — lives in the single `data` volume. Back that up and you've backed up your whole library.

### Storing images in a bucket

Optional. Left alone, images sit on local disk in the `data` volume and there is
nothing to configure. To keep them in an S3-compatible bucket instead —
Cloudflare R2, Backblaze B2, MinIO — set these alongside `SUBSTRATUM_URL`:

| Variable               | Default     |                                                                                                                   |
| ---------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------- |
| `S3_BUCKET`            | —           | Setting this is what moves storage to the bucket.                                                                 |
| `S3_ENDPOINT`          | —           | API origin, e.g. `https://<account>.r2.cloudflarestorage.com`                                                     |
| `S3_ACCESS_KEY_ID`     | —           |                                                                                                                   |
| `S3_SECRET_ACCESS_KEY` | —           |                                                                                                                   |
| `S3_REGION`            | `us-east-1` | R2 wants `auto`.                                                                                                  |
| `S3_FORCE_PATH_STYLE`  | `true`      | Path-style addressing, which R2, B2 and MinIO all accept. Set it `false` for an AWS S3 bucket created after 2020. |
| `S3_PREFIX`            | —           | Key prefix, so one bucket can hold more than one instance.                                                        |

The first four go together: set the bucket and leave one of the others out and
the app stops at startup naming what's missing, rather than quietly carrying on
against local disk and splitting your library across two places.

Image bytes are still served by the app rather than from the bucket directly.
`/img/:id/:variant` is where the published-board check happens, and handing out
bucket URLs would route around it — so a bucket is storage here, not a CDN.
Operators wanting CDN offload put a proxy in front.

> [!IMPORTANT]
> **A bucket splits your backups in two.** The `data` volume then holds only the
> database, so snapshotting it no longer captures your images — the bucket is a
> second thing to back up, with its own schedule and its own retention.

#### Where the values go

The simplest place is the `environment:` block in `docker-compose.yml`, next to
`SUBSTRATUM_URL`. If that file is committed anywhere, keep the secret out of it:
put the values in a `.env` file beside it, which Compose reads on its own, and
refer to them by name instead:

```yaml
environment:
  S3_BUCKET: ${S3_BUCKET:-}
  S3_ENDPOINT: ${S3_ENDPOINT:-}
  S3_ACCESS_KEY_ID: ${S3_ACCESS_KEY_ID:-}
  S3_SECRET_ACCESS_KEY: ${S3_SECRET_ACCESS_KEY:-}
  S3_REGION: ${S3_REGION:-}
```

The `:-` makes each one empty when `.env` doesn't set it, and an empty
`S3_BUCKET` means local disk — so these lines can go in before any values do.
Either way, a variable the compose file doesn't mention never reaches the app,
whatever `.env` says.

#### Check the bucket first

Before moving anything, check the credentials actually work. The app only
checks at startup that the variables are present; a wrong key, region or bucket
name shows up at the first upload. This round-trips a few test objects with the
app's own client and cleans up after itself:

```bash
docker compose exec -e S3_BUCKET=… -e S3_ENDPOINT=… -e S3_ACCESS_KEY_ID=… -e S3_SECRET_ACCESS_KEY=… -e S3_REGION=… app node ./scripts/check-bucket.mjs
```

Outside Docker, `pnpm check:bucket` with the variables set (or in
`apps/web/.env`). Six `ok` lines means the app will get the same answers.

### Moving an existing library into a bucket

Setting the variables doesn't move anything by itself — the app simply starts
looking in the bucket, so every image saved before the switch shows as broken
while sitting untouched on disk. Copy them across first, in two passes, so
nothing saved during the copy is left behind either.

In the commands below, `app` is the service name from the quickstart's compose
file — use yours if it differs. `S3_REGION` is optional for most providers but
not for R2, which needs `auto`.

**1. Copy while the app keeps running.** This is the long pass, and nothing is
down while it runs. Pass the bucket settings to this one command only, so the
app keeps serving from disk:

```bash
docker compose exec -e S3_BUCKET=… -e S3_ENDPOINT=… -e S3_ACCESS_KEY_ID=… -e S3_SECRET_ACCESS_KEY=… -e S3_REGION=… app node ./scripts/migrate-storage.mjs
```

**2. Stop the app and copy again.** Only what is missing from the bucket is
copied, so this pass takes about as long as whatever was saved during the
first. `run` starts a one-off container on the same volume while the app is
stopped:

```bash
docker compose stop app
docker compose run --rm -e S3_BUCKET=… -e S3_ENDPOINT=… -e S3_ACCESS_KEY_ID=… -e S3_SECRET_ACCESS_KEY=… -e S3_REGION=… app node ./scripts/migrate-storage.mjs
```

On a small library you can skip step 1: a single pass with the app stopped
copies everything, and the downtime is just however long that takes.

**3. Switch over.** The `-e` flags above only reached the copy, never the app.
Now give the app the same values, wherever it reads them — see "Where the
values go" — and start it:

```bash
docker compose up -d
```

**4. Check it really switched.** "An old image still loads" proves nothing yet:
your images are still on disk, so the site looks the same whether or not the
switch happened. These do prove it:

```bash
docker compose exec app printenv S3_BUCKET
```

should print your bucket. If it prints nothing, the value never reached the
app — check the compose file names the variable. Then upload an image and count
the image folders on disk before and after:

```bash
docker compose exec app sh -c 'ls /data/images | wc -l'
```

The count should not change, and the bucket should gain a folder holding
`original`, `thumb.webp` and `medium.webp`.

Outside Docker it's the same: `pnpm migrate:storage` with the variables set for
that command, stop the app, run it again, then set them for the app too.

It copies rather than moves: the source is left exactly as it was, so the images
on disk stay as your fallback. An interrupted copy is finished by running it
again. Anything already at the target is skipped rather than compared — safe
because stored images never change once saved — and anything you purge between
the two passes stays in the bucket until you clear it by hand.

#### Clearing the old copies

Once you're confident, run the migration once more. If it reports nothing to
copy, every file on disk is already in the bucket:

```bash
docker compose exec app node ./scripts/migrate-storage.mjs
```

Then remove the images directory. The database and `secret.key` sit in the same
volume and are untouched — they're the half of your library the bucket doesn't
hold:

```bash
docker compose exec app rm -rf /data/images
```

#### Moving back to disk

`--to-disk` goes the other way, pulling everything out of the bucket and back
into the data volume, which is what makes the switch reversible once the bucket
holds images the disk has never seen. The same two passes apply:

```bash
pnpm migrate:storage --to-disk
```

### Troubleshooting a bucket

`pnpm check:bucket` (or `check-bucket.mjs` in the container) is the quickest way
to see these. What each error usually means:

- **`AccessDenied`** — the access key can't touch this bucket: its permission
  is read-only, or it's limited to other buckets. On R2 a **misspelled bucket
  name** also comes back as `AccessDenied` rather than "no such bucket", so
  check the name first.
- **`SignatureDoesNotMatch`** — a wrong secret key, or a wrong region. It reads
  like a bad secret, but on R2 a missing `S3_REGION=auto` gives the same error.
- **`NoSuchBucket`** — the bucket name is wrong.
- **`fetch failed` or a timeout** — the endpoint is wrong or unreachable. It
  needs the scheme: `https://…`, not just the host.
- **The app refuses to start** naming a missing variable — one of the first
  four isn't set. Setting the bucket alone is not enough.
- **Images show as broken after switching** — they were saved after the last
  copy. Run the migration again; it copies only what's missing.

### Behind a reverse proxy

Uploads go up as one request per file, and proxies cap request bodies — check
yours allows the largest file you'll upload: 50 MB for an image, 95 MB for a
video.

- **nginx** allows 1 MB by default. Raise it with `client_max_body_size 100m;`.
- **Cloudflare** (proxied DNS or a Tunnel) refuses bodies over 100 MB on the Free
  and Pro plans, and that can't be raised. The 95 MB video cap sits under it on
  purpose, with room for the multipart envelope around the file.

When a proxy refuses an upload, the app says so rather than reporting a bare 413.

### Upgrading

Check the [release notes](https://github.com/FrancescoBia/substratum/releases) first, then
[back up](#backups) the `data` volume and run:

```bash
docker compose pull && docker compose up -d
```

Database migrations run automatically on startup. They only run forwards: once a
newer version has migrated the database, an older image may refuse to start on it.
Release notes flag every release that includes a migration.

#### Choosing a version

`:latest` moves to each new release. If you'd rather choose when to upgrade, set
the `image:` line in your compose file to one of these instead:

- A minor version, such as `ghcr.io/francescobia/substratum:v0.5`, follows the
  newest v0.5.x. You get fixes, but not the next minor version. These tags start
  with v0.5.
- An exact release, such as `ghcr.io/francescobia/substratum:v0.4.1`, only
  changes when you change it.

#### Rolling back

Stop the app, restore the `data` volume from the backup you took before upgrading,
then set the `image:` line to the previous version and run `docker compose up -d`.
If the release you're leaving didn't include a migration, you can skip restoring
the backup.

If you build the image yourself from this repo rather than pulling it, use:

```bash
docker compose up -d --build
```

Plain `docker compose up -d` reuses the existing image even when the Dockerfile
has changed, which produces confusing failures — a container whose internals
don't match the compose file it was started from.

### Forgotten password

```bash
docker compose exec app node ./scripts/reset-password.ts
```

It asks for a new password and signs out every existing session.

### Backups

The whole instance is one volume, unless you've moved images to a bucket — see
the caveat above, which makes that two things to back up rather than one. Either
snapshot the volume, or copy the database out with SQLite's backup command and
archive the images directory alongside it.

With a bucket, **back up the database first, then the bucket.** The two copies
are never taken at the same instant, and the app always stores an image's bytes
before it records the image in the database. In that order, every image in the
database backup is guaranteed to be in the bucket backup, and the worst case is
a few stray files in the bucket backup that nothing points at, which do no harm.
The other way round, an image saved between the two copies ends up in the
database backup without its bytes, and shows as broken after a restore.

**Export all** in the sidebar downloads a zip of your original images plus a
`manifest.json` describing where each came from and how you'd organized it —
boards, tags, notes. That's your escape hatch: everything is plain files and JSON,
so nothing here holds your collection hostage. It's for portability rather than
backups, since it excludes the Trash and won't restore an instance on its own.

## Development

Requires Node 22+, pnpm, and ffmpeg — video uploads read and poster their files
with `ffprobe` and `ffmpeg`, and the app won't start without both. The container
image ships its own; anywhere else, install them (`brew install ffmpeg`, or your
distro's package), or point `FFMPEG_PATH` and `FFPROBE_PATH` at the binaries if
they aren't on your `PATH`.

```bash
pnpm install
pnpm dev
```

The web app runs on http://localhost:5173. Any other port works too — `pnpm dev --port
4000` — and published board links follow the port you're actually on.

Nothing needs configuring to run it. To try something that does — a bucket, say —
copy the sample and fill in what you need:

```bash
cp apps/web/.env.example apps/web/.env
```

`.env` is gitignored and is a development convenience only; a real environment
variable always wins over it, and self-hosting sets these in `docker-compose.yml`
instead. The Playwright suite pins itself to local disk, so a `.env` pointing at a
bucket can't drag `pnpm test:e2e` into it.

| Command            | Does                                                                                                        |
| ------------------ | ----------------------------------------------------------------------------------------------------------- |
| `pnpm dev`         | Run the web app in dev mode                                                                                 |
| `pnpm dev:sandbox` | Run a disposable, seeded instance on :5174 with known credentials (see below)                               |
| `pnpm seed`        | Fill a running instance with sample images, videos and boards (`--url http://localhost:<port>` if not 5173) |
| `pnpm test:unit`   | Run the Vitest suite: colocated `*.test.ts` in Node, `*.browser.test.tsx` in headless Chromium              |
| `pnpm test:e2e`    | Run every Playwright spec against a throwaway instance                                                      |
| `pnpm shots`       | Regenerate just the screenshots in `apps/web/screenshots/`                                                  |
| `pnpm build`       | Build every workspace package                                                                               |
| `pnpm typecheck`   | Typecheck every workspace package                                                                           |
| `pnpm lint`        | Lint every workspace with oxlint                                                                            |
| `pnpm format`      | Format the repo with oxfmt (`format:check` to only report)                                                  |
| `pnpm db:generate` | Generate a Drizzle migration from schema changes                                                            |

### Seeing the app without clicking through setup

The app is behind a login, which makes casual review awkward. Three ways round it,
none of which adds a bypass to the app itself:

- **`pnpm dev:sandbox`** runs the dev server on http://localhost:5174 against its
  own data directory (`apps/web/.sandbox-data`, never `apps/web/data`), wipes it,
  and seeds it through the real `/setup` endpoint. Sign in as
  `sandbox@substratum.test` / `sandbox-password`. You get three boards of images and
  videos (one of them published) plus some unsorted media. `--keep` restarts it
  without wiping. It ignores `.env`, so it never touches a bucket.
- **`pnpm seed`** against a fresh instance creates an owner, prints the generated
  password, and uploads sample images and videos into boards. On an instance that already has an owner it
  needs `SUBSTRATUM_SEED_EMAIL` and `SUBSTRATUM_SEED_PASSWORD` — it will never guess.
- **`pnpm shots`** spins up a throwaway instance, authenticates over HTTP, and
  writes a PNG of every view. Reviewing the UI is then a folder of images.

The Playwright suite authenticates the same way: a setup project posts to the real
`/setup` endpoint and saves the session, so no test types into the login form and
the app needs no dev-only login route.

Layout:

```
apps/web          the server: database, storage, ingest, public pages, UI
apps/extension    the Chrome extension (MV3, built with WXT)
packages/ui       the design system: theme, shadcn primitives, cn
packages/shared   types shared by the capture API
```

## License

[AGPL-3.0](LICENSE). You may use, modify, and host Substratum freely, including commercially — but if you modify it and offer it to others over a network, you must publish your modified source. No fork of Substratum can be made closed-source.

Pull requests are turned off, but issues are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).
