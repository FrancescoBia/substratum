# AGENTS.md

pnpm monorepo: `apps/web` (React Router 8 server + UI, SQLite/Drizzle), `apps/extension` (Chrome MV3, WXT), `apps/storybook`, `packages/ui` (design system), `packages/shared` (capture API types). The README covers product behaviour and commands; `docs/self-hosting.md` covers running an instance (`scripts/restore-test.mjs` runs its backup and restore commands, so CI fails if those headings or commands break). Read the README's "How it works" section before you change behaviour, because several omissions are deliberate.

## Don't touch user data

- `apps/web/data/` is the local dev instance (SQLite, images, `secret.key`) that `pnpm dev` runs against. It's gitignored and has no backup, so don't delete or reset it unless asked. Tests and scripts use their own data directories.
- Any script or one-off command that imports app modules (`config.server.ts`) must set `SUBSTRATUM_DATA_DIR` to a scratch path. Otherwise it defaults to `./data`.
- Only `rm` paths you created yourself in this session.
- `apps/web/.env` may point at a real S3 bucket. Don't run `migrate:storage` or `check:bucket`, and don't upload against the dev server with a bucket configured, unless you were asked to.

## Before calling a change done

CI (`.github/workflows/ci.yml`) blocks on all of these, so run the relevant ones:

```bash
pnpm format:check   # blocking — run `pnpm format` to fix
pnpm lint           # blocking on errors; warnings pass
pnpm typecheck
pnpm test:unit      # Vitest: Node unit tests + browser component tests (headless Chromium); needs ffmpeg/ffprobe
pnpm test:e2e       # Playwright; needs ffmpeg/ffprobe on PATH; uses its own throwaway instance on :3100
pnpm build
pnpm release:check  # versions in sync across every package.json
```

Correctness rules in `.oxlintrc.json` are errors, so they fail CI. Warnings don't, but don't add new ones.

## Conventions that aren't obvious

- **Migrations:** change the Drizzle schema and run `pnpm db:generate`. Never hand-write or edit files in `apps/web/drizzle/`. Migrations run automatically on startup.
- **Unit tests** are colocated with the module they cover (`foo.ts` → `foo.test.ts`, same folder) and run on Vitest. Use `*.browser.test.tsx` for component tests that need real layout; those run in headless Chromium. Playwright is only for `e2e/`.
- **Tests find elements by `data-testid`** (`getByTestId`), not by role, label, copy, class or tag. Add the id to the component in kebab-case, named for what the thing is (`tile-link`, `asset-save`), and assert on text or accessible name separately when it matters. Test ids also match hidden elements, so scope to a container when something renders twice. Exceptions are things with no element of their own to mark (`<meta>`, `<html>`) and checks that something appears nowhere on the page.
- **Server-only code** uses the `*.server.ts` suffix. Config comes only from env vars with working defaults (see `apps/web/app/lib/config.server.ts`). Never add a required config file.
- **`@repo/ui`** has no build step and resolves through its `exports` map, not tsconfig paths. After `shadcn add`, keep its `import { cn } from "cn"` (shadcn's `cn` package; there is no local `lib/utils`) and remove `"use client"` (see `packages/ui/README.md`).
- **Tags are hidden** behind `TAGS_ENABLED` in `apps/web/app/lib/features.ts`. Keep tag code working, but don't surface it in the UI.
- **Trying the UI yourself:** run `pnpm dev:sandbox` (the `sandbox` entry in `.claude/launch.json`, port 5174) and sign in as `sandbox@substratum.test` / `sandbox-password`. It's a wiped and reseeded instance with boards, images and videos, kept apart from `apps/web/data`.
- **e2e auth** goes through the real `/setup` endpoint (`e2e/auth.setup.ts`). Don't add dev-only login routes or auth bypasses.
- **Video** is never transcoded. ffmpeg/ffprobe are required at startup.
- **Versions** are the same in every `package.json` that has one. Change them only with `pnpm release:version <x.y.z>`. CI fails if they drift (`pnpm release:check`).
- **Commits** follow Conventional Commits with an optional scope: `feat(web): …`, `fix: …`, `chore: …` (also for PR titles).
- **Comments** default to **no comments**. Add one only if the code requires additional context to be understood.

## Git & releases

- Pushing directly to `main` is allowed. Please check with the developer before committing anything though.
- Pushing a `v*` tag publishes the GHCR image that self-hosters pull as `:latest`. Never create or push tags unless explicitly asked.
- The Chrome Web Store submission is a manual `workflow_dispatch` (`publish-extension.yml`). It sends a user-facing update to every store user, so never run it unless asked; the release skill offers it when the extension changed.
- To cut a release, follow `.claude/skills/release/SKILL.md` (`/release` in Claude Code). The publish workflow handles everything after the tag: it checks the tag, runs CI, pushes the image and creates the GitHub Release.

## Other rules

- **Always install Shadcn components using the official CLI commands**, with the version pinned in `packages/ui`: `cd packages/ui && pnpm exec shadcn add tooltip`. (I.e. never manually create the code of the component.)
- **Import Lucide icons with the `...Icon` prefix** e.g. `GlobeIcon`, not `Globe`.
- **Use sentence case for UI copy** (buttons, headings, labels, aria labels, toasts), e.g. "Save changes", not "Save Changes". Named places in the app (Stream, Triage, Trash) and the product name keep their capital.
- **Use `cn()` when you need to concatenate classes** e.g. `<div className={cn("bg-foreground", isActive ? "text-primary" : "text-foreground" )}>`.
