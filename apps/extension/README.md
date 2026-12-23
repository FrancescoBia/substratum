# Substratum — Chrome extension

Right-click any image or video on the web and choose **Save to Substratum**. It
lands in your own self-hosted instance.

This is the accelerator, not the only door — the web app takes manual uploads and
is fully usable without ever installing this. See the [root README](../../README.md)
for hosting.

## Installing

Install it from the
[Chrome Web Store](https://chromewebstore.google.com/detail/substratum/ddccplpcigefckbilighclpnaacpaodn).
Open the extension's options, enter your instance URL, click **Pair instance**,
and accept the permission prompt. Chrome keeps it up to date from there.

To customize it, [load your own build](#loading-it-unpacked) instead.

## How it works

The whole extension is a background service worker plus an options page. There
is no popup and no injected UI, and out of the box nothing of Substratum's runs
inside a page you're browsing. The one exception is opt-in, per site — see
[Hidden images and videos](#hidden-images-and-videos).

**The extension never touches the bytes.** It sends your instance three
strings — the image or video URL, the page URL, the page title — and the
instance downloads the file itself. That's the reason the permissions are as small as
they are: no host permission for third-party sites, and so no "read your data on
all websites" warning at install.

| Permission                           | Why                                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------- |
| `contextMenus`                       | The right-click item                                                                  |
| `notifications`                      | Reporting failures                                                                    |
| `activeTab`                          | Reading which site the toolbar icon was clicked on; no install warning                |
| `scripting`                          | Registering the opt-in [overlay fixes](#hidden-images-and-videos); no install warning |
| `storage`                            | Remembering your instance URL, and the sites you add from the toolbar                 |
| `optional_host_permissions: *://*/*` | Requested at runtime for **your instance's origin**, and any site fixes you switch on |

That last one looks alarming and isn't what it appears to be. One listed
extension has to serve every self-hosted instance, so the instance origin can't
be a fixed host permission in the manifest — it isn't known until you type it in.
The extension asks for exactly the origin you paired, plus the sites you
explicitly switch on, and nothing else. Chrome requires a user gesture for that
prompt, which is why pairing lives behind a button rather than happening as you
type.

### Hidden images and videos

Some sites cover their images and videos with a layer that shows nothing —
Instagram lays an empty element over every photo and clip, and many sites (such
as overlay.studio) stretch a transparent play button over each video.
Right-click lands on that layer instead, so Chrome shows no image or video menu
at all: neither **Save to Substratum** nor its own **Save image as…**.

There are two ways to switch on a fix for a site:

- **The options page** has a switch for each site known to need it (currently
  just Instagram). Switching one on requests that site's host permission, and
  that permission is the whole of its state.
- **Clicking the toolbar icon** on any other site switches the fix on or off
  there. Chrome asks for permission for that one site, the fix is injected into
  the open tab straight away, and the badge flashes _on_ or _off_. The options
  page lists sites added this way, each with a **Remove** button.

  Added sites are also remembered in `storage.local`, because the permission
  alone can't tell them apart from an instance origin you paired once. A site
  counts as on only while it's in that list **and** its permission is still
  granted, so revoking it from `chrome://extensions` switches it off and drops it
  from the list. A click on your own instance's tab changes nothing, so it can't
  take away the permission that pairing rests on.

The background worker keeps a single registration of a small content script
([`unshield.content.ts`](entrypoints/unshield.content.ts)) matching every site
that's on. Already-open tabs pick up a site switched on from the options page
when they're reloaded; a tab on a site switched off keeps the fix until then.

The script is deliberately narrow, so the site keeps behaving as it did:

- It acts only on a **right-button** press. Left clicks, hovers, taps and
  keyboard input never reach it.
- It acts only when an `<img>` or `<video>` is under the cursor and
  **everything** stacked above it shows nothing: no text, and nothing inside but,
  at most, a vector icon — an empty box, or a play button that is only a
  triangle. A layer with anything to read or see (a caption, a labelled button, a
  like count, a thumbnail, a form field) makes it stand aside.
- It makes those layers click-through (`pointer-events: none`) just
  long enough for Chrome to hit-test the context menu, then restores their
  original inline style on the next task — or after 1s if no menu follows.
- It doesn't rely on the site's class names, adds nothing to the page's DOM, and
  never reads or sends anything: the capture itself still goes through the
  ordinary image or video menu.

Seeing through to a video doesn't make it saveable. Instagram, like most large
sites, streams its videos, so there the menu comes back but leads to the
[streaming notice](#what-it-wont-save) rather than a save.

### Pairing and auth

You enter your instance URL on the options page; it's normalized to a bare origin
and stored. Captures then go out with `credentials: "include"`, so Chrome attaches
the instance's own session cookie — you're authenticated because you're signed in
to Substratum in the same browser. There's no separate token, no second login.

This rests on Chrome sending a `SameSite=Lax` cookie on an extension-originated
request. **Verified 2026-09-04** in a real Chrome; the options page's _Check
connection_ button exists to confirm it against your own instance, and reports the
signed-in email when it works.

Requests are deliberately kept "simple" — form-encoded body, no custom headers —
so the browser sends no CORS preflight. React Router doesn't route `OPTIONS`, so
avoiding preflight avoids needing a server to answer it. The instance echoes CORS
headers only to this extension's own origin, so no other extension in the same
browser can read its responses. That alone wouldn't stop a simple request from
running, so `/api/capture` also refuses any other extension's origin with a 403
before it reads the session.

### One ID everywhere

The instance accepts one extension ID: the Chrome Web Store listing's,
`ddccplpcigefckbilighclpnaacpaodn`. An unpacked extension would normally get an ID
derived from the folder it was loaded from, so the manifest carries the listing's
public key as `key` ([`wxt.config.ts`](wxt.config.ts)). That gives every build
the store's ID, whether it comes from the store, a GitHub Release zip or
`pnpm dev`. Chrome can't have two extensions with the same ID, so loading the
unpacked build replaces the store version in that browser.

A fork built with a different key gets a different ID. Its instance needs
`SUBSTRATUM_EXTENSION_ID` set to that ID; see
[`config.server.ts`](../web/app/lib/config.server.ts).

### What it won't save

Two cases are rejected in the extension, before any request goes out, because the
instance would have nothing to download:

- **`blob:`** — something the page built in memory. For an image, opening it in
  its own tab often yields a real URL. For a video it almost always means
  streaming: YouTube, Instagram, X, Vimeo and most large sites fetch a video in
  small pieces and feed them to the player themselves, so there's no single file
  anywhere to save. Nothing in the extension can change that.
- **`data:`** — something embedded straight into the markup. Without the early
  check, the round trip would upload the whole file as a form field only to be
  told no.

Anything not `http`/`https` is refused for the same reason. Beyond that, the
instance decides, from the downloaded bytes, by the same rules as a manual
upload: raster images (`jpeg`, `png`, `gif`, `webp`, `avif` — SVG is out of scope
for v1) up to 50 MB, and MP4, MOV or WebM videos with H.264, VP8 or VP9 inside up
to 95 MB. The limits live in [`packages/shared`](../../packages/shared/src/index.ts)
so the extension and the server can't drift on them.

Videos that save are the ones a page links to as a plain file — portfolio sites,
blogs, CMS-hosted clips, a `.mp4` opened in its own tab.

The [overlay fix](#hidden-images-and-videos) can bring back the menu on a
covered video, but not a file that isn't there: on a site that streams, it leads
to the notice above.

### Feedback

Success is quiet, failure is loud. A save flashes a green ✓ badge for 2.5s and
shows no popup. A failure raises a system notification with copy specific to the
reason — not signed in, format unsupported, too large, couldn't download,
instance unreachable — so a lost save is never silent and you learn something
actionable.

Captures are synchronous by design: `/api/capture` responds only once the file is
actually stored, so the ✓ is truthful. There's no retry queue — you retry by
right-clicking again. While a capture is working, the badge shows a grey …

A video can take the instance longer than Chrome lets an extension's worker wait.
Chrome stops the worker when a `fetch()` response takes more than 30s to arrive,
or when it goes 30s without an extension event or API call, and the ✓ or the
failure notice goes with it. So:

- A capture that hasn't finished within 10s sends its `200` and headers anyway,
  then a space every 10s, then the real JSON verdict. JSON allows leading
  whitespace, so the body parses exactly as before; the verdict is in `ok`, not
  in the status. The response carries `Cache-Control: no-transform` and
  `X-Accel-Buffering: no`, so compression and nginx don't hold the spaces back.
- The worker makes a no-op API call every 20s while a capture is under way.

The instance gives the download itself 15s of silence and 3 minutes in total.

## Development

From the repo root, after `pnpm install`:

| Command                               | Does                                                                             |
| ------------------------------------- | -------------------------------------------------------------------------------- |
| `pnpm --dir apps/extension dev`       | WXT dev mode — opens a Chrome profile with the extension loaded, with hot reload |
| `pnpm --dir apps/extension build`     | Production build into `.output/chrome-mv3`                                       |
| `pnpm --dir apps/extension zip`       | Package for the Chrome Web Store                                                 |
| `pnpm --dir apps/extension typecheck` | `tsc --noEmit`                                                                   |

You'll want a web app to point at — `pnpm dev` from the root runs one on
http://localhost:5173.

```
entrypoints/background.ts     context menu (images and videos), toolbar click, capture, badge, notifications
entrypoints/options/          the pairing page (React)
entrypoints/unshield.content.ts  opt-in overlay fix, registered at runtime
lib/instance.ts               stored instance URL + permission helpers
lib/sites.ts                  overlay-fix sites, toolbar toggle, script registration
wxt.config.ts                 the MV3 manifest
```

### Loading it unpacked

For working on the extension or running a customized build. Otherwise, use the
[store version](#installing): an unpacked extension doesn't update itself.

```bash
pnpm --dir apps/extension build
```

Then `chrome://extensions` → enable **Developer mode** → **Load unpacked** →
select `apps/extension/.output/chrome-mv3`. Without a checkout, download
`substratum-extension-X.Y.Z.zip` from a [GitHub Release](https://github.com/francescobia/substratum/releases),
unzip it, and load that folder instead. Open the extension's options, enter
your instance URL, click **Pair instance**, and accept the permission prompt.

The options page opens as an embedded dialog rather than a tab. If the permission
prompt doesn't appear there, open the options page in its own tab and retry.

## Releasing

The extension shares the repo's version and ships with every release (see the
`/release` skill). There are two channels:

- **GitHub Releases, automatically.** `publish.yml` attaches
  `substratum-extension-X.Y.Z.zip` to every release, so an unpacked install can
  load a released build without a checkout.
- **Chrome Web Store, by hand.** Most releases don't change the extension, and
  the store refuses a new upload while the previous one is in review. When a
  release does change it, submit that release's zip. The workflow removes the
  manifest's `key` first, because the store assigns the ID itself:

  ```bash
  gh workflow run publish-extension.yml -f tag=vX.Y.Z
  ```

  Add `-f dry_run=true` to check the credentials without uploading. A
  successful run means the build is submitted for review, not that it's live.

Pre-releases never go to the store. A store version is digits and dots only, so
WXT ships `1.2.0-rc.1` as `1.2.0` (keeping the full string as `version_name`),
which would use up `1.2.0` before the real release.

The store updates everyone within hours, while self-hosters upgrade their
instances whenever they like. A store release has to keep working against older
instances.

### One-time setup

1. **The first upload is manual.** Register as a Chrome Web Store developer,
   upload a release zip in the dashboard, and fill in the listing: screenshots,
   privacy disclosure, permission justifications (the table above covers them).
2. **Key and ID.** Copy the public key from the item's **Package** page into
   `key` in [`wxt.config.ts`](wxt.config.ts), and its ID into the default in
   [`config.server.ts`](../web/app/lib/config.server.ts). See
   [One ID everywhere](#one-id-everywhere). Already done for the current listing.
3. **API access.** Create a Google Cloud service account, enable the Chrome Web
   Store API for its project, and add the service account's email to the
   publisher in the dashboard's account settings. Then create a `chrome-web-store`
   environment in the repo's GitHub settings with:

   | Name                                  | Kind     | Value                               |
   | ------------------------------------- | -------- | ----------------------------------- |
   | `CHROME_EXTENSION_ID`                 | variable | the item ID                         |
   | `CHROME_PUBLISHER_ID`                 | variable | the publisher ID from the dashboard |
   | `CHROME_SERVICE_ACCOUNT_CLIENT_EMAIL` | variable | the service account's email         |
   | `CHROME_SERVICE_ACCOUNT_PRIVATE_KEY`  | secret   | the private key from its JSON key   |

   `pnpm --dir apps/extension exec wxt submit init` walks through the same
   values interactively. Run the workflow with `dry_run` to confirm them.

## License

[AGPL-3.0](../../LICENSE), same as the rest of Substratum.
