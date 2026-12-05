# Releasing (fork)

**Reconstructed 2026-07-20 from `scripts/release.sh`.** The original was lost — it lived
in `.notes/`, which `.gitignore` excludes except for named exceptions, so it never
survived in the repo. This file is now tracked via a `.gitignore` exception so that
cannot happen again.

`CLAUDE.md` points here before any release.

---

## Do not run `scripts/release.sh`

**Verified by dry-run on 2026-07-20 for `--version 0.2.0`.** The script is byte-identical
to upstream's, written for `southleft/figma-console-mcp` publishing `figma-console-mcp`
on a `1.x` line. For this fork it is actively harmful.

It reported **28 file changes, 33 replacements**. The fork's entire delta against its
v1.35.0 base is **20 files**. Of the ~15 files the script touches, only three already
carry fork delta (`package.json`, `README.md`, `package-lock.json`). The rest have
**zero delta today** and would gain some:

```
docs/mint.json    docs/tools.md       docs/architecture.md    docs/setup.md
docs/index.mdx    docs/introduction.md    docs/mode-comparison.md
docs/figma-mcp-vs-figma-console-mcp.md    src/index.ts
src/core/tokens-tools.ts    figma-desktop-bridge/code.js    CHANGELOG.md
```

*(Since 2026-12-03 the list is partly out of date. `docs/mint.json`, `docs/index.mdx` and `docs/figma-mcp-vs-figma-console-mcp.md` were deleted, along with the rest of upstream's docs-site files. The remaining user-facing docs now carry fork delta of their own. The script is still not to be run.)*

That roughly doubles the fork's footprint, and the new entries are upstream's
most-churned docs. `UPSTREAM.md` (then `UPSTREAM-SYNC.md`) stated the fork's identity
was a small legible delta; this was the second-most expensive thing that could be done to it, after the
repo-wide biome reformat the CI spec already rejected.

**What a publish actually needs is one line: the `version` field in `package.json`.**
Everything else in the script serves upstream's docs site and release cadence.

Use the **Minimal release** procedure below. The landmine details are kept afterward
because they explain *why*, and because anyone tempted to run the script with flags
should know what each step does.

---

## Minimal release

```sh
# 0. preflight — token expiry is the most common failure, check it first
command npm whoami                       # 401 => see Known issues, stop here

# 1. version
#    breaking (engines narrowing, tool behavior change) => bump minor: 0.1.x -> 0.2.0
#    features / fixes                                   => bump patch: 0.2.0 -> 0.2.1
$EDITOR package.json                     # "version" field only
command npm install --package-lock-only

# 2. confirm nothing else moved
jj diff --stat                           # expect exactly: package.json, package-lock.json
#    The check is the FILE LIST, not the line count — a different npm version
#    may normalize lockfile metadata (peer flags etc.) beyond the version
#    pair. That churn is benign; commit it. (Seen on the 0.4.0 release.)
grep -o "var PLUGIN_VERSION = '[0-9.]*'" figma-desktop-bridge/code.js
#    ^ must never EXCEED forkedFrom.version (vendored from upstream), and is
#    NEVER the fork's 0.x version. It may legitimately LAG the base when the
#    base was a server-only upstream release — e.g. base v1.36.0 with
#    PLUGIN_VERSION 1.35.0 is correct. tests/plugin-version-sync.test.ts
#    enforces the <= invariant.

# 3. clean build + verify — dist/ is packed WHOLE (files: ["dist"]), so build it
#    from empty with exactly the two targets the package needs
rm -rf dist && command npm run build:local && command npm run build:apps
command npm test
command npm pack --dry-run 2>&1 | grep -cE 'dist/apps/.*/mcp-app\.html'   # must print 2

# 4. push, wait for CI green
jj bookmark set main -r @
jj git push --remote origin --bookmark main

# 5. publish to `next` — REQUIRES a 2FA code, see below. Never to `latest`:
#    see "Two channels" below.
command npm publish --ignore-scripts --tag next --otp=<6-digit code>
command npm view @muloka/figma-console-mcp dist-tags --prefer-online   # next = the new version, latest unchanged; can 404 for ~5 min, see below

# 6. release notes — on the fork's own repo, written by hand. See "Writing release
#    notes" below. --prerelease keeps GitHub's "Latest" badge on the version npm
#    calls latest.
gh release create v0.2.0 --repo muloka/figma-console-mcp --prerelease --notes "..."
```

## Writing release notes

**Start with what changes for the person using it, then give the technical detail.** Most people who read the notes aren't developers. They want to know two things: do I have to do anything, and what's better now. Up to 0.6.7, the notes answered the first question well ("re-import once", with steps), but they explained the changes through tool names, Plugin API properties and `PLUGIN_VERSION`, which leaves the second question unanswered.

Use this order:

1. **One line: what they have to do.**
   - "Nothing to do." when only the server changed.
   - "Re-import Toko Relay once (steps below)." when the plugin changed.
   - On a `next` release, also say that it's on `@next` and that most people get it later, in a batched update.
2. **What you get.** Three to six bullets, written from the user's side of the screen: what they or their AI app can do now, or what stops going wrong.
   - Say what it was like before, then what's different now.
   - No tool names, API names, file paths or issue numbers in this section. If a tool name helps someone search, put it in parentheses at the end.
   - Each bullet has to pass this test: could someone who has never seen the code tell whether it matters to them?
3. **Steps**, if any, numbered and in plain words, as the re-import steps in 0.6.6 and 0.6.7 already are.
4. **Details,** under a heading. This is the place for tool names, causes, upstream status, issue links and invariants like `PLUGIN_VERSION`, for developers and future maintainers.

An example, rewriting the lead of 0.6.7's notes:

- **Before:** "`figma_get_component_for_development_deep` promises a `mainComponent` reference … The plugin runs with `documentAccess: "dynamic-page"`, where Figma makes an instance's `mainComponent` property write-only, so reading it threw…"
- **After:** "When your AI app looks at a component in depth, it now sees which component each nested instance comes from. Before, that information was silently missing, so the app could misread how the component was built." The `dynamic-page` explanation moves to Details.

**When promoting to `latest`,** people jump from the old `latest` straight to the new one, so they never read the `next` releases in between. Write one note that covers the whole batch, in the same order: what to do, then what you get since the previous `latest`. Put it on the promoted version's GitHub release, and keep a short version that can be sent to people directly.

## Two channels: `next` and `latest`

**Since 2026-12-05, every release is published to the `next` dist-tag. `latest` moves only by hand, rarely.** The README's install commands use `@latest`, so every setup installed from it picks up whatever `latest` points at on its next session. Before this, ten releases in five days (0.5.6–0.6.7) reached those setups, and three of them (0.6.1, 0.6.6, 0.6.7) asked people to re-import the plugin. Frequent updates distract people who aren't developers, and they shouldn't have to learn version pinning to avoid them.

- **`next`:** where every release goes. Run it with `npx -y @muloka/figma-console-mcp@next`, or from a checkout with `node <checkout>/dist/local.js`.
- **`latest`:** the stable channel. It stays on a version until you choose to promote a newer one.
- **The safeguard:** `package.json` has `"publishConfig": { "tag": "next" }`, so a publish without `--tag` still lands on `next`.
  - **npm 11 prints the wrong tag here.** It says "Publishing to … with tag latest" whenever the tag comes only from `publishConfig`. Checked in npm 11.20.0's `lib/commands/publish.js`: the notice prints the tag from npm's config, read before `publishConfig` is applied, but the publish itself sends the `publishConfig` tag.
  - Step 5 passes `--tag next` explicitly anyway, so the notice is right. Check the actual result with `npm view … dist-tags`.
  - Don't move the tag into a project `.npmrc` (`tag=next`). That setting also changes what a plain `npm install <pkg>` installs in this repo.

### Promote to `latest`

Do it when a version on `next` has run on your own machine for a while, and the batch it completes is worth one update for everyone. The bar is higher when the batch changes the plugin (a `FORK_PLUGIN_REVISION` bump): that's what asks people to re-import, so collect plugin changes into as few promotions as possible, and announce one before it goes out. Write the batch's release note first, following "Writing release notes".

```sh
command npm dist-tag add @muloka/figma-console-mcp@<version> latest --otp=<6-digit code>
command npm view @muloka/figma-console-mcp dist-tags --prefer-online
gh release edit v<version> --repo muloka/figma-console-mcp --prerelease=false --latest
```

To undo a promotion, point `latest` back at the previous version the same way. No republish is needed.

Notes on the non-obvious bits:

- **`command npm`, not `npm`** — a `~/.zshrc` wrapper on this machine has masked npm
  exit codes. Fixed 2026-07-20, but `command npm` is immune regardless.
- **`build:local` + `build:apps`** — since 0.6.0 (Cloud Mode removed) this is exactly
  what `npm run build` runs. Before 0.6.0, `build` also chained `build:cloudflare`,
  which exited 2 on a known upstream type defect, so `&&` short-circuited and tests
  never ran.
- **`rm -rf dist`, then `build:local` + `build:apps`** — the package ships whatever
  sits in `dist/`, and until 0.5.4 nothing checked it. Before 0.6.0,
  `build:cloudflare` emitted the Worker's tsc output to `dist/cloudflare/`, and
  0.1.0–0.5.0 and 0.5.4 shipped a stale copy, including code later fixed for
  security; `rm -rf dist` keeps any leftover from an old checkout out of the
  tarball. `build:local` does not produce the two MCP App bundles
  (`dist/apps/*/mcp-app.html`, vite via `build:apps`): 0.1.x–0.3.0, 0.5.1 and 0.5.2
  shipped without them, so reading those app resources failed with ENOENT. The
  `npm pack --dry-run` count catches that.
- **`--ignore-scripts`** — `prepublishOnly` runs `npm run build`, which would rebuild
  `dist/` after step 3 verified it. Skipping it publishes exactly what was verified.
- **A fresh publish 404s for about 5 minutes.** npm now says "Your package is being
  processed and may take a few minutes to become available". For 0.6.2 (2026-12-02) the
  registry itself, not just npm's local cache, kept the old `latest` and answered E404
  for the new version for about 5 minutes. That is not a failed publish. Compare the
  publish output's `shasum` with step 3's `npm pack --dry-run` right away, then poll
  `command npm view @muloka/figma-console-mcp dist-tags.next --prefer-online` every
  15 s for up to ~10 minutes before calling it published. While a new version is processing, `latest` must still read as the version it was.
- **Do not add a `CHANGELOG.md` entry.** Both this fork and upstream *prepend* to the
  same location, so any fork entry conflicts on every sync. Put release notes in a
  GitHub Release on `muloka/figma-console-mcp` instead.
- **`gh release create vX.Y.Z` DOES create a `v0.x` tag** — v0.2.0, v0.3.0, and
  v0.4.0 all exist. (An earlier revision of this doc claimed no `v*` tags are
  created; that was wrong the moment step 6 first ran.) Consequence for landmine 1:
  `release.sh`'s tag lookup now *succeeds*, which makes the script MORE dangerous,
  not less — see the updated landmine text.

---

## Fork landmines (why the script is unusable)

`scripts/release.sh` carries **zero fork delta**. It was written for
`southleft/figma-console-mcp` publishing as `figma-console-mcp` on a `1.x` line. This
fork publishes `@muloka/figma-console-mcp` on a `0.x` line. Four consequences:

### 1. It will corrupt `PLUGIN_VERSION` on every fork release

Step 3b decides whether plugin files changed by diffing against the tag
`v$CURRENT_VERSION`:

```sh
if git rev-parse -q --verify "v$CURRENT_VERSION"; then
  if git diff --quiet -I '^var PLUGIN_VERSION' -I '^//' "v$CURRENT_VERSION" -- figma-desktop-bridge/; then
    PLUGIN_FILES_CHANGED=false
  fi
fi
```

**Originally no `v0.*` tags existed in this repo**, so the lookup failed,
`PLUGIN_FILES_CHANGED` stayed `true`, and the script stamped
`PLUGIN_VERSION = '<fork version>'` into `figma-desktop-bridge/code.js` — e.g. `0.2.0`.
**Since v0.2.0+, fork tags DO exist** (GitHub Releases create them), so the lookup now
*succeeds* and the script diffs `figma-desktop-bridge/` against the last fork release
instead: any fork-side plugin edit since then (there are some — e.g. the build-version
surfacing in ui.html) flips `PLUGIN_FILES_CHANGED` and the script still stamps the fork
version. Either era, same corruption; the tag's existence only changes when it fires.

That is wrong twice over:

- It decouples the plugin from upstream's lineage. The plugin files are *vendored* from
  upstream; `PLUGIN_VERSION` should track the upstream base
  (`package.json` → `forkedFrom.version`), not the fork's own version.
- The server's `FILE_INFO` handshake compares a connected plugin's reported version
  against this constant. Bumping it falsely marks every connected plugin stale and
  pushes users to re-import for nothing (upstream issue #62 — the exact failure the
  step's own comment warns about).

**Mitigation:** after running the script, verify `PLUGIN_VERSION` is unchanged unless
you genuinely edited `figma-desktop-bridge/`:

```sh
grep -o "var PLUGIN_VERSION = '[0-9.]*'" figma-desktop-bridge/code.js
```

It must never exceed `forkedFrom.version` and is never the fork's `0.x` version — it
may lag the base when the base was a server-only upstream release (currently: base
`1.36.0`, `PLUGIN_VERSION` `1.35.0`, valid). Revert it if the script moved it.
`tests/plugin-version-sync.test.ts` asserts `PLUGIN_VERSION <= forkedFrom.version`, so
a wrong-direction bump to `0.x` still passes that test — the test cannot catch this.
Check by hand.

### 2. It writes upstream URLs into fork artifacts

Step 8 builds the CHANGELOG comparison link from a hardcoded string:

```
https://github.com/southleft/figma-console-mcp/compare/v${CURRENT}...v${VERSION}
```

Those tags do not exist upstream, so the link 404s. Step 9's GitHub Release notes
likewise link to southleft's CHANGELOG. Fix both by hand, or skip step 9 with
`--no-release` and create the release manually.

### 3. It auto-creates a GitHub Release for any `x.Y.0`

`CREATE_RELEASE` defaults to true when the patch part is `0`. So `0.2.0` triggers it,
`0.2.1` does not. Pass `--no-release` to suppress, `--release` to force.

### 4. It rewrites tool counts across upstream's docs

Steps 4–6 rewrite `N+ tools` patterns throughout `README.md`, `docs/`, and
`src/index.ts`. Those files are upstream's, and the fork carries delta only in
`README.md`. Rewriting counts there creates delta in files that currently rebase
cleanly. Prefer `--dry-run` first and review the file list; the tool counts do not
change unless tools were added, which for a fork sync-and-release is rare.

---

## Appendix — the retired script-based procedure

**Superseded by the Minimal release above — kept only so the landmine references
resolve and so anyone reading old commit messages that cite "phases" can follow
them. Do not run `scripts/release.sh` (Phase 1); everything a fork release needs
is in the Minimal procedure.**

### Phase 0 — preflight

```sh
command npm whoami            # must resolve; see Known issues if 401
jj status                     # working copy should be the change you intend to release
```

Note `command npm`, not `npm` — a shell wrapper on this machine masks npm exit codes.

Decide the version:

- **Breaking** (narrowing `engines`, changing tool behavior users rely on) → bump the
  **minor**: `0.1.x → 0.2.0`. Under `0.x` semver the minor position acts as major, and
  npm resolves `^0.1.2` as `>=0.1.2 <0.2.0`, so this correctly withholds the release
  from anyone on a caret range.
- **Features / fixes** → bump the **patch**: `0.2.0 → 0.2.1`.

### Phase 1 — automated mechanical edits (DO NOT RUN — reference only)

What the script would do (steps numbered as in the script):

| Step | Action |
|---|---|
| 1 | `package.json` version bump (`npm version --no-git-tag-version`) |
| 2 | `docs/mint.json` version sync — the file was deleted on 2026-12-03 |
| 3 | `src/index.ts` version strings (3 occurrences) — the file is gone since 0.6.0, so this step now fails outright |
| 3c | `MCP_VERSION` in `src/core/tokens-tools.ts` — stamped into DTCG `$extensions.mcpVersion` on every token export |
| 3b | `PLUGIN_VERSION` in `figma-desktop-bridge/code.js` — **see landmine 1** |
| 4–6 | Tool-count rewrites across docs — **see landmine 4** |
| 7 | `npm install --package-lock-only` |
| 8 | `CHANGELOG.md` scaffold (`### Added/Changed/Fixed`) + comparison link — **see landmine 2** |
| 9 | GitHub Release via `gh` — **see landmines 2 and 3** |

Tool counts are auto-detected from source; override with `--local-tools` /
`--remote-tools` / `--cloud-tools`.

### Phase 2 — verify the script's output

```sh
grep -o "var PLUGIN_VERSION = '[0-9.]*'" figma-desktop-bridge/code.js   # landmine 1
jj diff --stat                                                          # review every touched file
```

Revert anything the script changed that it should not have.

### Phase 3 — manual content

The script prints these; they are its own list, adapted:

1. `CHANGELOG.md` — fill in Added/Changed/Fixed. Fix the comparison link to point at
   `muloka/figma-console-mcp`.
2. `README.md` — banner text, feature descriptions, if the release warrants it.
3. `docs/` — only if tools were added. Prefer leaving upstream's docs alone.
4. `.notes/UPSTREAM.md` — the delta table, if this release added or dropped patches.

### Phase 4 — build and test

```sh
command npm test && command npm run build:local
```

Before 0.6.0 this could not be `npm run build`, which chained `build:cloudflare` and
exited 2 on a known upstream type defect. CI runs the same pair plus a typecheck
(`npx tsc --noEmit`, must be clean).

### Phase 5 — publish

```sh
jj bookmark set main -r @
jj git push --remote origin --bookmark main
# wait for CI green
command npm publish --ignore-scripts
```

`--ignore-scripts` keeps `prepublishOnly` from rebuilding `dist/` after it was
verified (before 0.6.0 that rebuild also failed on `build:cloudflare`).

Verify:

```sh
command npm view @muloka/figma-console-mcp version dist-tags
```

`npx` always resolves `latest`, so a published version reaches users immediately.

---

## Known issues

### Publishing requires a 2FA one-time password

The npm account has 2FA enforced for publishes, so `npm publish` fails with `EOTP`
unless given `--otp=<6-digit code>` from an authenticator app.

**This makes publishing inherently interactive.** An agent can stage a release —
version bump, lockfile, tests, build, push, CI — but cannot complete one. The final
command has to be run by a human with the authenticator to hand. Codes expire in ~30s,
so pasting one to an agent usually loses the race; run it yourself:

```sh
command npm publish --ignore-scripts --otp=123456
```

A failed OTP is harmless. The tarball is built and rejected at the auth step, leaving
nothing partially published. Just re-run with a fresh code.

### npm auth: fresh machine vs expired token

`npm whoami` failing is the release's most common blocker, with two distinct causes:

- **`ENEEDAUTH` — this machine has never logged in.** Hit on 2026-08-25 during the
  0.4.0 release: the dev environment had migrated to a new machine and npm credentials
  do not travel with the repo. Fix: `npm login` (interactive browser + 2FA flow — an
  agent cannot do it; run it yourself).
- **401 — the token expired.** Granular access tokens expire after 90 days. When the
  token in `~/.npmrc` expires, `npm whoami` returns 401.

**Hit on 2026-07-20 during the 0.2.0 release** — which is why step 0 of the minimal
procedure checks it before anything else. `release.sh` has the same precheck for the
same reason: without it the failure surfaces at publish time, after version bumps,
CHANGELOG scaffolding, and a GitHub Release have already happened and need manual
cleanup.

Fix: mint a new granular token at npmjs.com with **read and write** on
`@muloka/figma-console-mcp`, then `npm login` or update `~/.npmrc`. It is an
interactive login — an agent cannot do it for you.

Recovering a half-done release: if the version bump is already committed and pushed but
the publish failed, nothing is broken. The repo simply claims a version npm does not
have yet. Rotate the token and run step 5 alone; no need to redo or revert anything.

### `npm` exit codes are masked on this machine

`~/.zshrc` previously defined an `npm()` wrapper whose trailing `if` swallowed the real
exit code, so every `npm` command reported success. Fixed 2026-07-20 with a
`local ec=$?` / `return $ec` pair. If release verification ever looks impossibly clean,
re-check that the wrapper still restores the status, or use `command npm`.

### `build:cloudflare` always failed (gone in 0.6.0)

Pre-existing upstream type defect in `src/index.ts` (`Cloudflare.Env` cast, 3 errors).
Cloud Mode, `src/index.ts` and the `build:cloudflare` script were removed in 0.6.0, and
the typecheck ratchet's two `src/index.ts` entries with them.
