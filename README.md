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

The [self-hosting guide](docs/self-hosting.md) covers the rest:

- [Settings](docs/self-hosting.md#settings), including [saving from your own network](docs/self-hosting.md#saving-from-your-own-network)
- [Running behind a reverse proxy](docs/self-hosting.md#behind-a-reverse-proxy)
- [Storing images in an S3-compatible bucket](docs/self-hosting.md#storing-images-in-a-bucket)
- [Upgrading](docs/self-hosting.md#upgrading) and [rolling back](docs/self-hosting.md#rolling-back)
- [Backing up and restoring](docs/self-hosting.md#backups)
- [Resetting a forgotten password](docs/self-hosting.md#forgotten-password)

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
