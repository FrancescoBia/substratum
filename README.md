# Substratum

Collect visual inspiration while you browse. Right-click any image or video, and it lands in your own self-hosted library — organized into boards later, on your own time. Short videos — motion references, screen recordings — come in by upload too.

Substratum is two pieces: a **web app** you host yourself, and a **Chrome extension** that saves images and videos into it. One person per instance; boards you choose to publish become public pages.

> [!WARNING]
> **Not production ready.** Substratum is in active development and not yet ready for production use.

> **Status: v1 feature-complete.** Every surface in the design is built —
> capture, upload, boards, triage, trash, export, published boards, and
> image storage on either local disk or an S3-compatible bucket. The container
> image is published to GHCR, and the extension is on the
> [Chrome Web Store](https://chromewebstore.google.com/detail/substratum/ddccplpcigefckbilighclpnaacpaodn).

## How it works

A few behaviours that aren't obvious from the outside:

- **Nothing is deduplicated.** Saving the same image twice gives you two copies — Substratum never decides that two saves are "the same".
- **Boards are views, not folders.** An image can sit on any number of boards, or none, and deleting a board never deletes the images on it.
- **Published board URLs are frozen.** A board's public slug is generated the first time you publish it and never changes, so renaming the board won't break links people already have. You can edit a slug by hand, but that will.
- **Published boards show images and source links only** — never your notes.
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
`X-Forwarded-Host`), which is fine locally but a guess anywhere public — set it.

Then install the extension from the
[Chrome Web Store](https://chromewebstore.google.com/detail/substratum/ddccplpcigefckbilighclpnaacpaodn),
open its options, and point it at your instance URL. You only need to
[build it yourself](apps/extension/README.md#loading-it-unpacked) if you want to change it.

By default, everything — the SQLite database and your stored images — lives in the single `data` volume. Back that up and you've backed up your whole library.

### Settings

Everything is set with environment variables, in the `environment:` block of
`docker-compose.yml`. Only `SUBSTRATUM_URL` matters to most instances:

| Variable                              | Default                  |                                                                                                                      |
| ------------------------------------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `SUBSTRATUM_URL`                      | the request's origin     | The address you reach the instance on. Published board links are built from it.                                      |
| `SUBSTRATUM_TRASH_RETENTION_DAYS`     | `30`                     | How many days a deleted image stays in the Trash before it's purged for good.                                        |
| `SUBSTRATUM_ALLOW_INTERNAL_ADDRESSES` | `false`                  | Lets the extension [save from your own network](#saving-from-your-own-network).                                      |
| `SUBSTRATUM_SECRET`                   | generated on first start | Signs the app's cookies. Left unset, it's kept in `secret.key` in the `data` volume. Changing it signs everyone out. |
| `SUBSTRATUM_EXTENSION_ID`             | the Chrome Web Store's   | Only for a [fork of the extension](apps/extension/README.md#one-id-everywhere) built with a different key.           |

The `S3_*` variables are covered in [Storing images in a bucket](#storing-images-in-a-bucket).

### Saving from your own network

When you save with the extension, your instance downloads the file itself, from an
address the page chose. So that a page can't point it at your router, another service on
the same machine or your cloud provider's metadata, it refuses any address that isn't on
the public internet, including one a public address redirects to.

To save from a server on your own network, add this next to `SUBSTRATUM_URL`:

```yaml
SUBSTRATUM_ALLOW_INTERNAL_ADDRESSES: "true"
```

It allows every internal address, not just the one you want, so leave it out unless you
need it. Addresses on Tailscale count as internal too.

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

The app records in its database where your library lives, and writes a small
marker object (`_substratum/library.json`) into the bucket naming the library
that owns it. At startup it refuses to run against anywhere else: a bucket set
on a library that's still on disk, a bucket removed from one that isn't, or a
different bucket or prefix. Changing the variables never moves the library;
only `migrate:storage` does. It also checks at startup that the access key can
list, write and delete. A bucket that's merely unreachable at that moment (a
network error, a provider outage) doesn't stop the app starting.

Two settings at the provider are worth the minute they take:

- **Scope the access key to this one bucket**, or to its prefix. R2, B2 and AWS
  all support that, and it means one instance's key can't write into another's
  bucket.
- **Turn on bucket versioning**, so an image overwritten or deleted by mistake
  can be recovered.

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

Before moving anything, check the credentials actually work. The app would
refuse to start on a wrong key, region or bucket name, but this tells you
without touching the running app, and says which check failed. It round-trips a
few test objects with the app's own client and cleans up after itself:

```bash
docker compose exec -e S3_BUCKET=… -e S3_ENDPOINT=… -e S3_ACCESS_KEY_ID=… -e S3_SECRET_ACCESS_KEY=… -e S3_REGION=… app node ./scripts/check-bucket.mjs
```

Outside Docker, `pnpm check:bucket` with the variables set (or in
`apps/web/.env`). Six `ok` lines means the app will get the same answers.

### Moving an existing library into a bucket

Setting the variables doesn't move anything by itself, and the app won't start
with a bucket configured while your library is on disk. `migrate:storage` moves
it, while the app keeps running:

1. It copies every image into the bucket. This is the long part, and the app
   keeps serving and saving as usual.
2. It asks to switch, then records the library as in the bucket and writes the
   bucket's marker. From that moment the running app still shows every image
   but refuses uploads and deletions, so nothing new lands on disk.
3. It copies whatever was saved during step 1.

Then you restart the app with the bucket settings. Uploads pause between the
switch and the restart; nothing is ever down.

In the commands below, `app` is the service name from the quickstart's compose
file — use yours if it differs. `S3_REGION` is optional for most providers but
not for R2, which needs `auto`.

**1. Run the migration.** Pass the bucket settings to this one command only, so
the app keeps serving from disk while it runs:

```bash
docker compose exec -e S3_BUCKET=… -e S3_ENDPOINT=… -e S3_ACCESS_KEY_ID=… -e S3_SECRET_ACCESS_KEY=… -e S3_REGION=… app node ./scripts/migrate-storage.mjs
```

Answer no at the switch prompt to copy without switching: run it again later,
and only what's missing is copied before it asks again.

**2. Switch the app over.** The `-e` flags above only reached the migration,
never the app. Now give the app the same values, wherever it reads them — see
"Where the values go" — and restart it:

```bash
docker compose up -d
```

It starts only if the bucket is the one the library was recorded in. If the
bucket can't be reached at that moment it starts anyway, logging
`[storage] Couldn't reach the bucket to check it`, so look at the log after
restarting: without that line, a running app is proof the switch happened.

Outside Docker it's the same: `pnpm migrate:storage` with the variables set for
that command, then set them for the app too and restart it.

It copies rather than moves: the source is left exactly as it was, so the images
on disk stay as your fallback. An interrupted copy is finished by running it
again. Anything already at the target is skipped rather than compared — safe
because stored images never change once saved. An image you delete permanently
while the first copy runs may already have been copied, and its files then stay
in the target until you clear them by hand. If one is deleted just as the switch
happens, the last copy can report it as missing; running the command again
finishes the job.

The first time this version starts, it works out where an existing library is
and records it: on disk if no bucket is configured, or in the bucket if your
images are there. If some images are in the bucket and others only on disk
(the variables were switched without migrating), it refuses to start until you
run `migrate:storage`, which copies the rest across and switches.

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
holds images the disk has never seen. It works the same way: run it with the
bucket settings while the app keeps running, then remove them from the app and
restart it.

```bash
pnpm migrate:storage --to-disk
```

#### Moving the files some other way

If you copied the images with another tool (`rclone`, or your provider's own
transfer), `--record-only` records the library as in its new place without
copying anything, so the app starts there. It's also how you claim a bucket
whose marker belongs to another library, such as one you restored into a fresh
instance. Add `--to-disk` when the files are now on disk.

```bash
pnpm migrate:storage --record-only
```

#### Moving to another bucket

`migrate:storage` only moves between disk and a bucket. To move to another
bucket, even on the same provider (one R2 bucket to another, say), copy it
yourself:

1. Stop the app, so nothing is uploaded mid-copy.
2. Copy everything under the prefix into the new bucket, `_substratum/`
   included, for example with `rclone sync old:bucket new:bucket`.
3. Point `S3_BUCKET` (and `S3_ENDPOINT`, the keys and `S3_PREFIX`, if they
   change) at the new bucket and start the app.

The marker comes across with the images, so the app recognises its library and
starts. The startup check reads only the marker, not every file, so an image
that didn't copy shows as broken. If you copied the images but not
`_substratum/`, the app refuses to start. Run `migrate:storage --record-only`
against the new bucket to write the marker.

The old bucket still holds a marker naming this library. Once the app is
running from the new one, delete the old bucket, or at least its
`_substratum/library.json`. Otherwise pointing the variables back at it by
mistake would start the app on a stale copy.

If you only change the variables without copying, the app refuses to start on
the new bucket, since it has no marker, and writes nothing there.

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
- **"Your library is on local disk, but a bucket is configured"** — the
  variables went in before the images moved. Run `migrate:storage`, or remove
  the variables.
- **"Your library is in a bucket, but no bucket is configured"** — the
  variables went missing from the app's settings. Put them back.
- **"This isn't the bucket your library is in"** or **"belongs to another
  Substratum library"** — `S3_BUCKET` or `S3_PREFIX` points somewhere other
  than where the library was recorded. Check both. If you're moving to a new
  bucket, see [Moving to another bucket](#moving-to-another-bucket).

### Behind a reverse proxy

The proxy can handle HTTPS and talk to the app over plain HTTP, but it has to pass
the `Host` header through, or sign-in is rejected as cross-site. Caddy does that by
default; nginx needs `proxy_set_header Host $http_host;`.

Uploads go up as one request per file, and proxies cap request bodies — check
yours allows the largest file you'll upload: 50 MB for an image, 95 MB for a
video.

- **nginx** allows 1 MB by default. Raise it with `client_max_body_size 100m;`.
- **Cloudflare** (proxied DNS or a Tunnel) refuses bodies over 100 MB on the Free
  and Pro plans, and that can't be raised. The 95 MB video cap sits under it on
  purpose, with room for the multipart envelope around the file.

When a proxy refuses an upload, the app says so rather than reporting a bare 413.

The app sends its own security headers, including a `Content-Security-Policy` that only
allows what the app itself serves. Two things follow from that:

- Other sites can't embed your instance in a frame, published boards included.
- Scripts a proxy adds to pages are blocked, such as Cloudflare's automatic Web Analytics.
  The app works without them.

It doesn't send `Strict-Transport-Security`, because it can't tell whether your address
always has HTTPS. If it does, set that at the proxy. Caddy and nginx both leave it off by
default.

The [limit on failed sign-ins](#failed-sign-ins) needs no proxy setup. It doesn't use IP
addresses, so it ignores `X-Forwarded-For`.

### Health check

`/healthz` answers `200` when the app is up and can read its database, and `503` when it
can't. It needs no sign-in and says nothing else about your instance, so you can point an
uptime monitor at it. An unreachable bucket doesn't make it fail, because the app keeps
running without one.

The image uses it for Docker's own health check, so `docker compose ps` shows the app as
`healthy` or `unhealthy`. Docker only reports this: `restart: unless-stopped` restarts an
app that has crashed, not one that is unhealthy.

### Upgrading

Check the [release notes](https://github.com/FrancescoBia/substratum/releases) first, then
[back up](#backups) the `data` volume and run:

```bash
docker compose pull && docker compose up -d
```

Database migrations run automatically on startup. They only run forwards: once a
newer version has migrated the database, an older image may refuse to start on it.
Release notes flag every release that includes a migration.

Before migrating, the app saves a copy of the database in `snapshots/` in the `data`
volume and logs where it is. If it can't, it stops without changing anything. The
newest three are kept. They hold the database only, not your images, and sit on the
same disk, so they're a way back from a bad upgrade rather than a backup.

If you build the image yourself from this repo rather than pulling it, use:

```bash
docker compose up -d --build
```

Plain `docker compose up -d` reuses the existing image even when the Dockerfile
has changed, which produces confusing failures — a container whose internals
don't match the compose file it was started from.

#### Choosing a version

`:latest` moves to each new release. If you'd rather choose when to upgrade, set
the `image:` line in your compose file to one of these instead:

- A minor version, such as `ghcr.io/francescobia/substratum:v0.5`, follows the
  newest v0.5.x. You get fixes, but not the next minor version. These tags start
  with v0.5.
- An exact release, such as `ghcr.io/francescobia/substratum:v0.4.1`, only
  changes when you change it.

#### Rolling back

If the release you're leaving didn't include a migration, set the `image:` line to the
previous version and run `docker compose up -d`. That's all.

If it did, the database has to go back too. With a backup from before the upgrade, set
the `image:` line to the previous version and follow [Restoring](#restoring).

Without one, use the snapshot the app took before migrating. It undoes everything
since the upgrade: boards and notes go back to how they were, and anything saved
since is missing from the library. First set the `image:` line to the previous version,
then stop the app and check the snapshot is there:

```bash
docker compose stop app
docker compose run --rm --no-deps app ls /data/snapshots
```

This puts the newest one in place, and moves the current database to `replaced/` rather
than deleting it:

```bash
docker compose run --rm --no-deps app sh -c 'cd /data && cp "$(ls snapshots/library-*.db | tail -1)" restored.db && mkdir replaced && mv library.db* replaced/ && mv restored.db library.db'
docker compose up -d
```

Once everything looks right, delete the replaced database. It has to be gone before you
can roll back this way again:

```bash
docker compose exec app rm -r /data/replaced
```

### Failed sign-ins

After five failed sign-ins, the next attempt has to wait 30 seconds. The wait doubles with
each failure, up to 15 minutes. Signing in clears the count, and so does an hour without an
attempt.

Each browser you've signed in with has its own count, so someone guessing your password
can't lock you out of it. All other browsers share one count. If a new browser says there
were too many failed sign-ins and they weren't yours, someone is guessing. You can:

- use a browser you've signed in with before
- restart the app, which clears the counts, and sign in right away:
  `docker compose restart app`
- block whoever it is at your proxy or firewall

### Forgotten password

```bash
docker compose exec app node ./scripts/reset-password.ts
```

It asks for a new password and signs out every existing session.

### Backups

The whole instance is one volume, unless you've moved images to a bucket, which makes
that [two things to back up](#with-a-bucket) rather than one.

Don't copy `library.db` on its own while the app is running: recent changes, sometimes
all of them, are still in the `library.db-wal` file next to it.

#### Backing up

Run this in the folder with your `docker-compose.yml`. It stops the app for as long as
the copy takes and writes the whole volume to one file:

```bash
docker compose stop app
docker compose run --rm --no-deps -T app tar -czf - -C /data . > substratum-backup.tar.gz
docker compose start app
```

Keep that file somewhere other than this machine, along with a copy of your
`docker-compose.yml` and any `.env` beside it. It holds your images, password hash and
session key, so treat it as private.

#### Restoring

Restore into an empty volume, using the version that made the backup or a newer one.

- **On a new machine**, put `docker-compose.yml` and the backup in a folder. Don't start
  the app yet: that would create a new, empty library in the volume.
- **To replace the library you have**, run `docker compose stop app`, then rename the
  volume in both places in `docker-compose.yml`, from `data` to `data-restored`, say. The
  old volume stays as it was, in case you need it.

Then:

```bash
docker compose run --rm --no-deps -T app tar -xzkf - -C /data < substratum-backup.tar.gz
docker compose up -d
```

Sign in with the same password as before. If `tar` says `File exists`, the volume wasn't
empty: give it a new name and run both commands again.

If you put the files in the volume some other way and the app stops with `EACCES` or
`permission denied`, they belong to the wrong user. The app runs as `node`:

```bash
docker compose run --rm --no-deps --user root app chown -R node:node /data
```

#### With a bucket

**Back up the database first, then the bucket.** Run the commands in
[Backing up](#backing-up), then copy the bucket, for example with
[rclone](https://rclone.org/s3/):

```bash
rclone copy my-remote:my-bucket substratum-bucket-backup
```

The two copies are never taken at the same instant, and the app always stores an image's
bytes before it records the image in the database. In that order, every image in the
database backup is also in the bucket backup, unless you deleted it permanently in
between, and the worst case is a few stray files that nothing points at, which do no
harm. The other way round, an image saved between the two copies ends up in the database
backup without its bytes, and shows as broken after a restore.

`rclone copy` never deletes from the backup, so one bucket backup works with older
database backups too. It also means images you delete permanently stay in it.

To restore:

- **If the bucket is still there**, follow [Restoring](#restoring) with the same bucket
  settings. That's all.
- **If the bucket is gone too**, create a new one and copy everything back, `_substratum/`
  included. Then point the bucket settings at it and follow [Restoring](#restoring).

  ```bash
  rclone copy substratum-bucket-backup my-remote:my-new-bucket
  ```

#### Export all

**Export all**, under **Settings** in the sidebar, downloads a zip of your original images plus a
`manifest.json` describing where each came from and how you'd organized it —
boards and notes. That's your escape hatch: everything is plain files and JSON,
so nothing here holds your collection hostage. It's for portability rather than
backups, since it excludes the Trash and won't restore an instance on its own.

## Development

Requires Node 22.22+, pnpm, and ffmpeg — video uploads read and poster their files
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
| `pnpm storybook`   | Run Storybook on :6006                                                                                      |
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
apps/storybook    Storybook for the design system and the web app
packages/ui       the design system: theme, shadcn primitives, cn
packages/shared   types shared by the capture API
```

## License

[AGPL-3.0](LICENSE). You may use, modify, and host Substratum freely, including commercially — but if you modify it and offer it to others over a network, you must publish your modified source. No fork of Substratum can be made closed-source.

Pull requests are turned off, but issues are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).
