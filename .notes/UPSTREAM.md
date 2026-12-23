# Upstream: frozen base, cherry-picks only

How this fork (origin) relates to upstream. The fork sits on upstream
**v1.36.0**, frozen there, and takes upstream changes only as cherry-picks.
There is no full sync, ever (decided 2026-11-29; see the v2.3.3 audit). The
rest of this file records the fork's delta from that base and each upstream
audit and intake since.

## The two remotes

| Remote | Repo | Role |
|---|---|---|
| `origin` | muloka/figma-console-mcp | the fork — friendlier for agentic use |
| `upstream` | southleft/figma-console-mcp | generic Figma use case; source of cherry-picks |

Never open PRs against upstream. Origin is a deliberately divergent fork,
not a contribution staging area.

## The model: frozen base + cherry-picks

- **Hold the v1.36.0 base.** Never rebase onto a newer upstream release. The
  fork's delta is `jj log -r 'v1.36.0..main'`.
- **Cherry-pick when an upstream commit clears the used-10 bar** (see *Is an
  upstream commit worth taking?* below), following the *Intake procedure*.
- **A cherry-pick is permanent fork code.** No sync will ever replace it with
  upstream's copy, so fix it like any other fork code; keeping it
  byte-identical to upstream buys nothing.
- **origin `main` only moves forward.** Nothing rebases it any more, so
  pushes are fast-forward.

### How the model got here

- **Until 2026-08-25: rebased patch-stack.** origin `main` was upstream `main`
  plus a small stack of fork commits, rebased forward on every sync and
  force-pushed. The last full sync put the fork on v1.36.0 on 2026-07-20.
- **2026-08-25: frozen base + cherry-picks became the default.** The fork
  delta (31 commits) was about one month of upstream output (30 commits,
  v1.37→v1.40), and almost all of that upstream work was feature surface the
  fork's consumer never calls. A full sync was still allowed on a trigger.
  First cherry-picks: `ntsuwqqv` (v1.38.2 reaper) and `rnvmysps` (v1.39.1
  handshake direction) — see the table.
- **2026-11-29: no full sync, ever.** Upstream 2.0.0's SDK v2 rewrite had
  turned a full sync into a re-port. The full-sync procedure was then kept for
  reference until 2026-12-03, when this file (until then
  `.notes/UPSTREAM-SYNC.md`) dropped it; commit `2a6bc29a` has the last copy.
  Every "abandon on next full sync" note in this file now just records that an
  upstream equivalent exists.

## Intake procedure

1. **Fetch:** `jj git fetch --remote upstream`. A checkout may not have the
   remote (the default workspace didn't on 2026-12-08). Either add it,
   `jj git remote add upstream https://github.com/southleft/figma-console-mcp.git`,
   or read upstream through `gh`: `gh release list -R southleft/figma-console-mcp`,
   `gh api repos/southleft/figma-console-mcp/compare/<a>...<b>`, and
   `gh api -H "Accept: application/vnd.github.raw" "repos/southleft/figma-console-mcp/contents/<path>?ref=<tag>"`.

2. **List what upstream shipped since the last intake.** Each intake section
   below names the upstream release it checked:

   ```
   jj log -r '<last-checked-tag>..main@upstream'
   ```

3. **Triage each commit** for value (see *Is an upstream commit worth taking?*)
   and for cost: does it touch fork code, or anything under *Watch when
   cherry-picking*? Upstream 1.x hunks also need the SDK v2 / Zod 4 rewrites
   listed in the 0.6.0 section.

4. **Take a commit:** `jj duplicate -r <upstream-commit> -o <stack-tip>` keeps
   its author. Resolve conflicts with `jj new <conflicted-change>`, fix,
   `jj squash`. A commit that needs heavy rewriting can be ported by hand
   instead; say so in its delta-table row.

5. **Verify:** `command npm test && npx tsc --noEmit && command npm run build`.
   A shell wrapper around `npm` can mask exit codes; `command npm` bypasses it.

6. **Push:** `jj bookmark set main -r <stack-tip>`, then
   `jj git push --remote origin --bookmark main`. It's a fast-forward, and CI
   runs on every push to `main`.

7. **Record it:** a delta-table row for each change taken, and a dated intake
   section listing what was taken, not taken and deferred, with reasons.

## Is an upstream commit worth taking?

Cost (conflicts against fork code) and value are independent: a commit can be
cheap and worthless, or expensive and necessary. Value is usually low.

**The fork has one real consumer, and its usage exercises ~10 of upstream's
~111 tools.** Full map: `docs/superpowers/specs/2026-07-22-consumer-usage-footprint.md`.
The used set (confirmed at the consumer's call sites):

```
figma_execute  figma_get_status  figma_get_variables  figma_get_styles
figma_rename_node  figma_rename_variable  figma_delete_variable
figma_batch_create_variables  figma_batch_update_variables
figma_setup_design_tokens
```

Since the v2.5.1 intake the bar also counts agents that use the shared daemon
directly, and macOS hosts, not only the consumer's call sites.

**Since 2026-12-08 it also counts the areas the fork works on itself**, whether
or not a consumer call site uses them: token import/export, `figma_lint_design`
and the other plugin handlers, component loading and search, and variable
reads. Those are what 0.6.9–0.6.11 change, and a Figma designer runs the
`latest` release. A **fix** there is high value. A new feature or tool there
still has to earn its place, the same as anywhere else. See the 2026-12-08
re-audit below.

So classify each commit upstream shipped since the last intake (step 2 above),
and diff the files it touched. It is **high value** if it touches any of:

- **the used-10 tools or their handlers** — `src/core/write-tools.ts`
  (variable ops), `src/core/figma-tools.ts` (`get_variables`/`get_styles`),
  `get_status` in `src/local.ts`;
- **the transport spine** the used tools ride — `figma-connector.ts`,
  `websocket-connector.ts`, `websocket-server.ts`, the HTTP transport;
- **`figma-desktop-bridge/`** — the plugin commands `execute` + the writes
  depend on (also the plugin-version invariant, see Package identity);
- **shared security / dependency** fixes;
- **a bug fix in an area the fork works on** — `src/core/tokens-tools.ts` and
  `src/core/tokens/`, the plugin's lint and component handlers in `code.js`,
  component search, `figma_get_variables`;
- **a fix for something a fork patch also fixes** (e.g. #98 pagination,
  carried as `tkywkxyq`; #95 serverInfo.version, carried as `ouvpoytt`). Keep
  one of the two, not both.

**Drop these hunks when cherry-picking,** as with Cloud Mode: upstream changes to the
Slides tools, the MCP Apps (`src/apps/`, `vite.config.ts`) and the HTML accessibility
scan (`accessibility-tools.ts`). The fork removed all three in 0.6.12 (#134).
`figma_get_text_styles` is the one survivor of `slides-tools.ts`. It lives in
`src/core/text-style-tools.ts`, so port an upstream change to it by hand.

It is **near-zero value** if upstream's changes are confined to surface nobody
here uses or works on — new tools, or features on FigJam / slots /
annotations / diff-version / enrichment / design-system audits and docs. `figma_execute` already covers anything the
consumer might want from those, so taking them adds only merge work. **Skip**
such commits. (Until 2026-12-08 this list also named token export-import, so
the v1.46.0 and v2.3.3 audits skipped token, lint and component-loading fixes;
the 2026-12-08 re-audit went back for them.) (The v1.36.0
target-lock feature was one: orthogonal to every used tool, and pulled in only
because the v1.36.0 sync made it cheap.)

Record the verdict in the intake section either way: "nothing taken, upstream
vX.Y touched only unused surface" is as useful as a list of picks.

## Current fork delta

On upstream **v1.36.0** (last full sync 2026-07-20; frozen since):

| Change | What | Notes |
|---|---|---|
| `mnklvnvw` | feat: Streamable HTTP MCP transport in local mode | Re-ported onto upstream's refactored local.ts (registerTools takes optional target; per-request HTTP servers also get identity wrapping — since 0.6.0 by construction, from `IdentifiedMcpServer = withToolIdentity(McpServer)`). **This patch owns `MCP_SERVER_INSTRUCTIONS`** — the fork hoisted the handshake instructions into that constant so the stdio and HTTP `McpServer` constructions could share one string. Upstream has no such symbol; it keeps the same content inline at `src/local.ts:156`. Don't assume upstream owns it when reconciling |
| `yvxwpsul` | fix(bridge): close handler timeout + log dropped responses | ui.html hunks auto-merged; ui-full.html hunks dropped (upstream deleted that file). Completed by `kxmwyluz`. Refined 2026-08-25: the dispatch race now honors a per-command `timeoutMs` carried in the WS frame (+5s margin, 310s cap, 30s default when absent) — see the dispatch-timeout-budget plan |
| `nnqvstvy` | fix(write-tools): VariableID: alias values | Complements upstream v1.34's {brace.reference} aliases — direct-by-id aliasing in batch create + setup_design_tokens value pass, documented in tool schema |
| `kxmwyluz` | fix(bridge): clear handler-timeout timer + tests | Finishes `yvxwpsul`: clears the leaked setTimeout on settle. Adds tests/bridge-handler-dispatch.test.ts (7 tests incl. timeout firing + both dropped-response branches) and tests/plugin-assets-parse.test.ts (parses code.js/ui.html/manifest.json — they're outside the TS build, so a syntax error would otherwise reach Figma undetected). bridge-handler-dispatch.test.ts later extended with budget-honoring cases (10 tests) |
| `ouvpoytt` | fix(local): un-hardcode serverInfo.version | Both McpServer constructors reported a hardcoded "0.1.0" in the MCP handshake; wired to package.json via PACKAGE_ROOT so version detection (peer_info() / a client's status check) works. Upstream has the same bug at its one stdio constructor → #95 |
| `lkvvzxyv` | chore: publish as @muloka/figma-console-mcp (v0.1.0) | Fork identity — scoped package name, `forkedFrom` block, scoped `publishConfig`. Root cause of the recurring `package.json` conflict on every sync |
| `rynzsmvy` | docs: fork notice in README + npm badge fix (v0.1.1) | Fork identity — the install-this-fork banner at README:11. Touches a file upstream edits constantly; expect conflicts |
| `uowxnlqo` | docs(spec): plugin manifest discoverability design | Fork infrastructure — `docs/superpowers/specs/`. **Spec CLOSED**: §1 shipped as `zkvupptq` in v0.2.0, §2 cut, remainder delegated to upstream #100/#101 rather than patching README/setup.md locally (both filed, neither fixed) |
| `uxyxzrkw` | docs(spec): CI workflow design | Fork infrastructure — `docs/superpowers/specs/`. Implemented by `xozospno`/`kpotskxm`/`vlrkronl` |
| `xozospno` | ci: GitHub Actions workflow | **New file** `.github/workflows/ci.yml` — upstream has only `FUNDING.yml` there, so zero conflict surface. Node 22/24 test matrix + per-file typecheck ratchet. `push` on main is the post-sync trigger |
| `kpotskxm` | chore: engines.node >=22, lockfile identity | `package.json` + `package-lock.json`. Both already carry fork delta, so this adds hunks to existing conflicts rather than new ones. Also synced the lockfile's stale `name`/`version` (still said `figma-console-mcp@1.35.0` from before the v0.1.0 rename) |
| `tkywkxyq` | fix(variables): page/pageSize under format=full | **PROVISIONAL — first delta in `src/core/figma-tools.ts`.** Carried only to unblock the consumer's work that cannot be evaluated until paging functions. **Drop when** upstream fixes #98, or the consumer's use case concludes it is unnecessary. That file saw 11 upstream commits in the 3 months to 2026-07, so expect to re-resolve this on most syncs — weigh dropping it before re-resolving twice. Guarded by 4 tests in `tests/figma-tools.test.ts` |
| `zkvupptq` | feat(local): SETUP section in handshake instructions | Extends the fork-only `MCP_SERVER_INSTRUCTIONS` — see `mnklvnvw`, which owns that constant. ~6 lines telling an agent to read `pluginPath` from `figma_get_status` rather than guess it, and that Figma's import dialog hides the dot-directory on macOS (Cmd+Shift+G to reach it). Upstream's inline instructions at `src/local.ts:156` carry no setup content at all → #101. Implements `uowxnlqo` §1; §2 of that spec was cut |
| `vlrkronl` | ci: fix ratchet under implicit errexit | GitHub's `shell: bash` is `bash --noprofile --norc -e -o pipefail`; `set -uo pipefail` does not undo the `-e`, so the step died at the first (expected) non-zero tsc. Needs explicit `set +e`. Also actions v4 → v5 |
| `lqomtprz` | chore: local dev setup (jj workflow, gitignore, notes) | Fork infrastructure |
| `zlkukozk` | docs: this file + gitignore exception | Fork infrastructure |
| `ntsuwqqv` | fix: stop the orphan reaper from killing healthy MCP servers | **Cherry-picked upstream commit** (`fbb1cb80`, v1.38.2, TJ's authorship preserved via `jj duplicate`) — not fork-authored. Applied clean; motivated by macOS dual-stack IPv6 but the atomic port-file writes + liveness-before-cleanup are platform-generic. **On next full sync this becomes an empty duplicate — abandon it, don't reconcile** |
| `rnvmysps` | fix: an older server must not tell a newer plugin to re-import | **Cherry-picked upstream commit** (`e5e2df87`, shipped in v1.39.1 — the v1.39.0 release is its ancestor; "v1.39.0" in its message is the version the bug was observed ON. Authorship preserved). Direction-aware `computePluginUpdateAvailable` + exported `compareSemver`. jj's 3-way merge auto-resolved `tests/plugin-version-sync.test.ts` correctly: fork's `pluginLineageVersion` anchor and renamed lineage test kept, upstream's direction/compareSemver test blocks adopted, and the test's local `compareSemver` helper replaced by the new export. **Abandon as empty on next full sync** |
| `ptsyuqzy` | feat(bridge): write tools take an optional fileKey (TECH-32, v0.5.1) | Fork-authored per-file targeting for `figma_execute` + the six token-sync write tools, by binding the connector's server to one file. **Upstream did its own `figma_execute` fileKey** (`0a675df4` + `885b07bf`, v1.39.0) by threading `fileKey` as a third `executeCodeViaUI` argument, later extended to slots and component reads. Two implementations of one feature: a full sync must pick one, not merge both — see the v1.46.0 audit |
| `rvksstkr` | fix(http): refuse non-loopback Host and Origin on the local HTTP endpoint | Fork-authored. New module `src/core/http-request-guard.ts` (zero conflict surface) + a 2-line hook in the fork-owned `startHttpServer`. Rules follow upstream's `rejectReason()` from its own v1.44.0 endpoint, minus the bearer token. Guarded by `tests/http-request-guard.test.ts` (real HTTP requests). If the fork ever adopts upstream's endpoint, drop this with `mnklvnvw` |
| `ppkxypkq` | security: no script execution in the a11y scan | **Partial cherry-pick** of upstream `fe3af0b6` (v1.41.0, TJ's authorship): `accessibility-tools.ts` + its test only. The commit's Cloud Mode OAuth / `/sse` work and token-browser escapes were restored away. **The scan is gone since 0.6.12 (#134): on a full sync, abandon this** |
| `mplnqyxt` | fix(deps): MCP SDK 1.26 → 1.32.2, staying on zod 3 | `package.json`/lockfile + a `@ts-expect-error` at `FigmaConsoleMCPv3.server` in `src/index.ts`, **copied verbatim from upstream `167799f0`** so the hunk is identical to upstream's and merges clean. `agents` 0.7 (Cloud only) keeps a nested SDK 1.26 that npm audit still reports. On a full sync onto ≥ v1.43.0, take upstream's lockfile (it also moves zod to 4) and abandon this |
| `uyywqvok` | fix: relay drops resultAnalysis and fileContext on EXECUTE_CODE | **Cherry-picked upstream commit** (`63745813`, shipped in v1.39.0, TJ's authorship). 7 lines in `ui.html`'s `handleResult` — a region the fork's dispatch-budget delta does not touch. Makes TECH-32 targeting verifiable from the response. **Abandon as empty on next full sync** |
| `ntksozps` | fix: harden local HTTP transport, port discovery, heartbeat, and write tools | Fork-authored server-only hardening: wraps `reqServer` for `_mcp` identity before `registerTools()` on `/mcp` and closes on `res.close`; tightens `http-request-guard.ts` to exact loopback `host:port` + `http(s):` Origin; replaces CJS `require('child_process')` in `port-discovery.ts` (making startup orphan reaping actually run under ESM), adds 3-way `isMcpProcess` check + eviction candidate loop + PID-checked `unadvertisePort`; guards `ws.ping()` in `startHeartbeat()`; adds `VariableID:` aliases to `figma_batch_update_variables` + `#RGB`/`#RGBA`/`#RRGGBB`/`#RRGGBBAA` validation across batch variable tools; wires `invalidateVariablesCache()` on variable writes |
| `mowvntys` | fix(bridge): preserve error fileContext/data, guard sync throws and socket races, escape log HTML | Fork-authored plugin-side hardening (`code.js` + `ui.html`): includes `fileContext` on both `EXECUTE_CODE` failure paths (syntax + runtime) and forwards `msg.fileContext`/`msg.data` in `handleResult`'s failure branch (preserving `CREATE_STICKIES` partial-failure orphan IDs); catches synchronous throws in `attachWsHandlers` via `new Promise(resolve => resolve(handler(...)))`; matches `removeConnection` by socket ref, tracks in-flight `CONNECTING` handshakes with a 10s cap; escapes quotes in `escHtml()`. Requires plugin re-import/re-run (`PLUGIN_VERSION` remains `1.35.0`) |
| `tzzzwtkk` | feat(bridge): extend optional fileKey targeting to all 31 write tools | Fork-authored. Extends `fileKey: fileKeyArg` + `getDesktopConnector(fileKey)` from the original 7 tools (`ptsyuqzy`) to all 31 tools in `src/core/write-tools.ts` (variables, collections, modes, node manipulation, components, lint/audit) so concurrent HTTP/agent clients can target a file safely instead of relying on the server-wide active-file pointer or lock. Guarded by an exhaustive coverage test in `tests/write-tools.test.ts` |
| `lmwoswpp` | fix(bridge): never send a pinned file's commands to another file | Cherry-picked held-pin hunks from upstream `2484d1c7` (v2.3.3), with `src/local.ts` hand-ported to SDK v1. Holds a disconnected or not-yet-open pin in `_heldPin` so untargeted commands are refused rather than routed to another file (preserving stored `fileName` when re-held for the same key); explicit `fileKey` calls still reach other connected files; `figma_navigate` returns `isError` (`FILE_NOT_CONNECTED`) and `figma_list_open_files` reports `pinnedFileNotConnected` |
| `vvyxvmmm` | fix(write-tools): escape batch/setup variable JSON with sandboxSafeJson | Fork-applied. Reuses upstream's `sandboxSafeJson` helper (`src/core/assets/plugin-scripts.ts`) on all six `JSON.stringify` interpolations in `figma_batch_create_variables`, `figma_batch_update_variables`, and `figma_setup_design_tokens` (upstream never applied it to those scripts). Prevents Figma's import-expression scanner and raw U+2028/U+2029 from failing batches on caller strings |
| `mnkqsmpz` | fix(bridge): fall back to 127.0.0.1 when the IPv6 loopback can't be reached | Cherry-picked from upstream `33b18b4d` (v2.5.1), dropping the `docs/troubleshooting.md` hunk (references upstream v2.5.1). Probes `::1` once after default `localhost` bind and re-binds on `127.0.0.1` if unreachable; surfaces `loopbackFallback` in `figma_get_status`. Not live-tested on `::1` locally (WSL resolves `localhost` to IPv4) |
| `szzlynuk` | fix(identity): cap stdio tool results at 8 MB; HTTP stays uncapped | Fork-applied partial port of upstream `capToolResponse` and `MAX_TOOL_RESPONSE_BYTES` (`src/core/identity.ts`, v2.5.1). Upstream caps every transport. Here the cap is a `withToolIdentity` option used only by `StdioMcpServer`, including the server built for a `server/discover` → `initialize` fallback, so `MCP_HTTP_PORT` results stay uncapped. `stampToolResult` and `onToolCall` not taken |
| `nmoupvyv` | feat: declare MCP tool annotations on every tool | Port of upstream `src/core/tool-annotations.ts` (`d1b831d0`, unchanged through v2.5.1), pruned from 161 entries to this fork's 116 with every kept classification unchanged. `registerTools(target)` applies it to every server. A new tool needs an entry or `tests/tool-annotations.test.ts` fails, so a cherry-picked upstream tool brings its entry along |
| `zltxtlxr` | fix(port-discovery): SIGTERM always ends the process; tests fail on leaked helpers | Fork-authored. `registerPortCleanup` keeps one module-level listener per signal over a map of per-port cleanups, re-raises the signal when it's the only listener left, and returns an unregister function `shutdown()` calls. Jest's `forceExit` is gone; `tests/setup/remove-tmpdir.cjs` fails the run on leftover processes carrying `--fcm-test-run=<run dir>`, and CI's Test step fails when Jest reports a worker that "failed to exit gracefully" (a handle leaked in-process). Upstream's `port-discovery.ts` still has the per-call listeners — keep this version on a sync |
| `pwkurtqq` | fix: exit on stdin EOF when no HTTP transport is serving | **Cherry-picks upstream `81d7e1a9` and `c8021719`** (v1.41.0, Roman Odokienko, credited in the commit). `stdin-lifecycle.ts` and its test are verbatim plus an already-ended check; `logger.ts` matches `c8021719`; upstream's new `tests/logger.test.ts` was merged into the fork's existing one. **Diverges in `main()`:** the hook goes in after `start()`, only when `isHttpServing()` is false. On a full sync, keep the fork's `main()` hunk |
| `ypyslxkp` | feat(variables): accept Figma's VARIABLE_ALIAS object wherever a variable value is set | Fork-authored. One `variableAliasValue` member (`z.enum`, not `z.literal`) added to the five variable-value unions in `write-tools.ts`; no script or plugin change. Groundwork for making a `VariableID:` string literal on STRING variables (planned 0.7.0) |
| `oqtvlmvw` | fix(annotations): mark update tools destructive; drop idempotentHint where a repeat changes the file | **Fork-local divergence** from upstream's `tool-annotations.ts`: `KIND_HINTS.update.destructiveHint` is `true` (upstream: `false`), and `HINT_OVERRIDES` drops `idempotentHint` for `figma_set_annotations`, `figma_arrange_component_set`, `figjam_auto_arrange` and `figma_get_design_changes`. Re-apply both when taking upstream's table again |
| `srmpslzr` | fix(variables): share concurrent bridge reads per file; never cache a read that a write overtook | Fork-authored. New `src/core/variables-cache.ts` (generation-guarded `VariablesCache`); every live-read store in `figma-tools.ts`, `design-system-tools.ts` and `local.ts` goes through `setCacheIfCurrent`; `FigmaWebSocketServer.shareRead`/`forgetSharedReads`; `figma_import_tokens` and `figma_import_library_variable` call `onVariableWrite`; `figma_execute` clears the variables cache after every run (via `onVariableWrite`). **`figma-tools.ts` is upstream-shared:** a cherry-pick touching its variable reads must keep the `startedAt` / `setCacheIfCurrent` pattern, and `tests/variables-cache.test.ts` scans for raw `variablesCache.set(` calls |
| `lzvxqnrs` | fix(library): read the plugin's reply envelope in the library variable tools | Fork-authored fix to **upstream code**. `library-tools.ts` treated `executeCodeViaUI`'s EXECUTE_CODE envelope (`{ success, result }`) as the script's return value, so `figma_get_library_variables` always listed no collections and `figma_import_library_variable` reported failures as successes. Upstream still has the bug at v2.5.1. On a sync, keep `unwrapExecuteEnvelope` and its tests |
| `vlpsxpzm` | fix(design-system): one guarded manifest build, pinned to its file | Fork-authored, building on `srmpslzr` and the per-file counters of `ywloppku`. Upstream's `DesignSystemManifestCache.getInstance()` singleton and its public `set()` are gone: the cache is one instance per server, stored only through `setIfCurrent`. `local.ts`'s two build paths (`ensureDesignSystemCache` and the summary's own copy) are merged into `ensureManifest` (`src/core/manifest-build.ts`), which binds its connector to the file key. **Upstream code touching the four manifest tools or `getInstance()` will not apply as-is:** route it through `ensureManifest` |
| `vqvmpwxu` + `zsnwyxpr` | fix(write): arrange removes only the set's own previous container and stays on the set's page | Fork-authored rewrite of STEP 1 and the placement/selection tail of `buildArrangeComponentSetCode` (`write-tools.ts`), replacing the v1.36.0 page-wide sweep. **Upstream fixed the same bug its own way** in v1.41.0 (`bcb5a8b8`, its #53), which the fork never took: it tags each container with pluginData `arrangedComponentSetId`, removes the set's previous containers unless they hold another component set, and still works on `figma.currentPage`. The fork's version is stricter: a container is replaced only when everything in it is the arranger's own structure (any other layer keeps it), the new container is built before the old one is removed, a set on another page is arranged on its own page, and `figma_create_component_set` passes `freshSet` so it never removes. Not taken from upstream: the pluginData tag, which finds a container the set was dragged out of. On a sync, keep the fork's script and `tests/arrange-component-set.test.ts` |
| `mpopztzo` | feat(bridge): record which file each sent command targeted | Fork-authored. New `src/core/call-context.ts` (an AsyncLocalStorage record of the files one tool call sent commands to) plus one `recordCommandTarget(fileKey)` call in `FigmaWebSocketServer.sendCommand` (`websocket-server.ts`), made after `ws.send` succeeds with the resolved file key. On a sync that touches `sendCommand`, keep that call after a successful send — without it no write clears its file's caches |
| `xpwllpyq` + `qswwnwyu` | fix(cache): write tools clear their own files' caches when they settle; variable writes clear only the files they touched | Fork-authored, building on `srmpslzr` and `vlpsxpzm`. `attachWriteInvalidation` (fork-owned `cache-invalidation.ts`) wraps every registered tool through the SDK's `RegisteredTool.update({ callback })`; `registerTools` in `local.ts` calls it straight after `applyToolAnnotations`. `invalidateAfterVariableWrite` (`design-system-manifest.ts`) takes the call's files. A tool registered anywhere other than `registerTools` would escape the wrapper: `tests/local-write-invalidation.test.ts` fails on any unwrapped tool on the stdio and HTTP servers |
| `knukonyz` | fix(design-system): component details and token values report fetch failures | Fork-authored. `figma_get_component_details` and `figma_get_token_values` in `local.ts` add `warnings` from `ensureDesignSystemCache()` to their not-found and success replies, as `figma_search_components` does. Small hunks; re-apply by hand if upstream rewrites those replies |
| `srxoyqys` | fix(variables): REST fallbacks cache the same shape as every other store | Fork-authored. New `restVariablesCacheData` in `figma-api.ts`, next to `formatVariables`. All four REST stores go through it (two in `figma-tools.ts`, the MCP Apps token browser and dashboard in `local.ts`), and the two `local.ts` app readers drop their raw-REST fallback. `tests/local-cache-hooks.test.ts` counts the helper's calls in both files. **The two in `local.ts` went with the MCP Apps in 0.6.12 (#134)** |
| `knsyxknt` | fix: 0.6.5 review follow-ups | Fork-authored. Each cache clear in the write wrapper gets its own `try`, so one failing clear can't skip the other; comment and log fixes in `local.ts`'s variable hook |
| `figma-desktop-bridge/` cloud pairing | feat(plugin): remove cloud pairing; the manifest allows localhost only (0.6.6) | Fork-authored removal of the plugin's cloud pairing UI (cloud icon, pairing row, `cloudDial` and friends, the `cloudConfig` restore and `STORE_CLOUD_CONFIG` in `code.js`) and of the `southleft.com` entries in `manifest.json`. **Upstream changes to the plugin's cloud pairing code are drop-on-pick**, as are hunks in `manifest.json`'s `networkAccess` that add a relay host. `tests/plugin-no-cloud.test.ts` fails if any cloud text returns |
| `tvtsvlkz` + `zqutkqqq` + `rkurmoso` + `zovpppmo` + `vszvsyom` | feat(plugin): the plugin's own name, ID and import folder; server text names it (0.6.6) | Fork-authored. New `src/core/plugin-name.ts` (name, old name, menu path, import-folder name, `pluginUpdateHint`) and `src/core/plugin-import-dir.ts` (`pluginImportDir`, `setupStablePluginDir`, which never writes upstream's `~/.figma-console-mcp/plugin/`). `manifest.json` `name` and `id` changed; `FORK_PLUGIN_REVISION` 2. Every server string that points a person to the plugin interpolates the constants, so about 75 tool descriptions in the tools-list snapshot differ from upstream's "Desktop Bridge" wording. **Upstream text that mentions the plugin needs hand-merging**, and an upstream `manifest.json` change must keep the fork's name and ID |
| `sxmkqrky` + `vmozlqqx` + `poyxkokr` | feat(plugin): the window shows status at a glance and can be minimized (0.6.6) | Fork-authored restyle of `figma-desktop-bridge/ui.html` (design C4): markup, styles and status rendering replaced; the WebSocket client, port discovery, command table and command wrapper kept. `code.js` gains `GET_UI_PREFS` / `SET_UI_PREFS` (`figma.clientStorage` key `uiMinimized`). **Upstream `ui.html` changes no longer apply cleanly: hand-merge them**, keeping the `window-model` markers the tests slice |
| `qptwyuxn` | feat(plugin): UPDATE_VARIABLE can keep a VariableID: string as text on STRING variables (0.6.6) | Fork-authored `literalStrings` option in `code.js`'s `UPDATE_VARIABLE` handler and the `ui.html` relay. The 0.6.6 server never sends it; groundwork |
| `umxnrvok` + `wrxooolr` | fix(arrange): a failed arrange removes what it created and never the component set (0.6.6) | Fork-authored, in `buildArrangeComponentSetCode` (`write-tools.ts`), on top of `vqvmpwxu` + `zsnwyxpr` |
| `ktpvovys` + `uxpxvkro` + `lrzynwmo` + `tvuttowt` | fix(logger): errors logged under error keep their message and stack; local.ts cleanup (0.6.6) | Fork-authored `LOG_SERIALIZERS` in `logger.ts`; port-discovery comments; unreachable replies and leftover dynamic imports dropped from `local.ts`, with a test for the MCP Apps readers |
| `nlmuzzls` | fix(plugin): deep component reads report each instance's main component (0.6.7) | Fork-authored fix to **upstream code** (still present in upstream v2.5.1). `DEEP_GET_COMPONENT` in `code.js` read `n.mainComponent`, which is write-only under the manifest's `documentAccess: "dynamic-page"`. The throw was swallowed, so `figma_get_component_for_development_deep` returned no `mainComponent` for any instance. It now awaits `getMainComponentAsync()`, which makes `extractNodeProps` and `walkNode` async; `FORK_PLUGIN_REVISION` 3. An upstream change to this handler needs hand-merging |
| `llztuszw` | fix(execute): say when a result lost data, and when a failed script actually ran (0.6.8) | Fork-authored. New `src/core/execute-reply.ts` (`reviewExecuteReply`, a pure function); the `figma_execute` handler in `write-tools.ts` passes the plugin's reply through it. Adds `resultAnalysis.strippedValues`, `scriptRan` and `hint` only when they apply, so a clean reply is unchanged |
| `xowpvrrm` | docs(execute): the description says how scripts run under the plugin (0.6.8) | Fork-authored text in `figma_execute`'s description (a `RUNTIME` block) and `docs/tools.md`. **Upstream edits to that description need hand-merging**; the tools-list snapshot pins it |
| `vtxwlmsr` | fix(variables): Slides decks report their variables (0.6.8) | Fork-authored, in the fork's own `readVariables` (`websocket-connector.ts`): the empty short-circuit now covers FigJam only. `ConnectedFileInfo.editorType` and `getEditorType()` include `'slides'` |
| `skurxvnx` | fix(variables): variable tools refuse FigJam files with a clear error (0.6.8) | Fork-authored. New `src/core/editor-guards.ts` (`VARIABLE_TOOLS`, `attachEditorGuards`), one call in `registerTools` after `attachWriteInvalidation`. A new upstream tool that writes variables belongs in `VARIABLE_TOOLS` |
| `koslumon` | docs(cache): variable edits fire no documentchange; say what clears the cache (0.6.8) | Comment only, in the fork's `cache-invalidation.ts` |
| `lplvlqwu` | test: fail CI on calls that throw under dynamic-page (0.6.8) | Fork-authored `tests/dynamic-page-guard.test.ts`, a TypeScript port of the figma-plugin-field-notes linter's sync-API rules, over `code.js` and every `src/**/*.ts`. Adds a `dynamic-page-guard: allow` marker to the REST read in `figma-tools.ts`. **A cherry-pick that adds a sync lookup (`getNodeById`, a `mainComponent` read, …) to a script fails CI**: port it to the async form |
| `zlkzwvmo` | fix: verbose selection details and design-parity fix suggestions use async lookups (0.6.8) | Fork-authored fixes to **upstream code**: `figma_get_selection`'s verbose script (now `src/core/selection-details.ts`) and `generateActionItems` in `design-code-tools.ts` (now exported) both used `figma.getNodeById`, which throws under `documentAccess: "dynamic-page"`. An upstream change to either needs hand-merging |
| `ozzxrxrz` | fix: a server start rewrites the plugin files only when they changed, so Toko Relay isn't restarted (0.6.8) | Fork-authored, in the fork's own `setupStablePluginDir` (`plugin-import-dir.ts`): compares bytes before copying, and writes `.version` only when it differs. Docs that said "every start" reworded |
| `uuuruzyo` | fix(screenshots): capture from any connected file with fileKey, and say when a node isn't in the file (0.6.8) | Fork-authored changes to **upstream code**: `figma_capture_screenshot` (`figma-tools.ts`) and `figma_take_screenshot` (`local.ts`) take `fileKeyArg` (now exported from `write-tools.ts`); `registerFigmaAPITools`' `getDesktopConnector` takes a `fileKey`; new `src/core/screenshot-errors.ts` turns Figma's 10 s "check your internet connection" lookup error into a node-not-in-file message; `WebSocketConnector.getTargetFile()`. `figma_take_screenshot`'s REST fallback uses the given `fileKey` and is skipped for a node that isn't in the file. **An upstream change to either tool needs hand-merging** |
| `oyollruz` | feat: a terminal start shows where the plugin's manifest.json is (0.6.8) | Fork-authored. New `src/core/startup-banner.ts`; `logger.ts` gains `isTerminal` and `resolveLogLevel` (a terminal defaults to `warn`); `start()` in `local.ts` prints the banner and the `fileConnected`/`fileDisconnected` handlers print a line, in a terminal only. **An upstream change to the startup logging or the logger needs hand-merging** |
| `qpwmzxmmllkq` | test: the dynamic-page guard covers the sync variable lookups (0.6.8) | Fork-authored, in `tests/dynamic-page-guard.test.ts`: rules for `figma.variables.getVariableById(` and `getVariableCollectionById(`, which the field-notes linter doesn't cover, and a `KNOWN_FINDINGS` list for `code.js` lines a server-only release can't change, matched on file and line text. Its one entry is the `LINT_DESIGN` token-misuse lookup, to fix in the next plugin release. **A cherry-pick that adds a sync variable lookup fails CI** |
| `rsyyztwq` | fix: say when a missing node is the likely reason for a "connection" error or a time-out (0.6.8) | Fork-authored change to **upstream code**: `handleMessage` in `websocket-server.ts` passes a plugin reply's error (a `{ error }` reply, or a result with `success: false`) through `explainFigmaTimeoutError` (new `src/core/figma-timeout-error.ts`), which keeps Figma's text and adds what its 10 s "Unable to establish connection" error usually means and the target file. `explainShortTimeout` adds a note to a time-out under 12 s of a command that looks up a node (`nodeId`/`slideId`, or a `figma_execute` script calling `getNodeByIdAsync`), from the server's timer in `sendCommand` (pending requests gain `lookup`) or the plugin's. `nodeNotInFileMessage` (`screenshot-errors.ts`) takes `figmaTimedOut` and mentions that error only when Figma gave it. **An upstream change to `handleMessage`'s response branch conflicts here** |
| `swqlrnov` + `qpnrqmqp` + `yqxtkusy` + `zzzvporm` + `vsvqozsm` | feat: a friendlier start screen, in the terminal theme's colors (0.6.8) | Fork-authored. New `relay-record.ts` (the Toko Relay version that last connected, in `~/.figma-console-mcp/toko-relay-seen.json`), `terminal-style.ts`, `start-screen-text.ts` and `start-screen.ts`; `startup-banner.ts` is gone. The `fileConnected` event carries `pluginVersion`, `forkPluginRevision` and `pluginUpdateAvailable`. `websocket-server.ts` logs the outdated-plugin line at `info` (a terminal's default level hides it), and `logger.ts`'s pino-pretty colorizes only when stderr shows colors. **An upstream change to the `fileConnected` payload or the startup logging needs hand-merging** |
| `tqwlolxo` + `oozutmww` + `tvwwzppm` + `oolrpvtp` | fix(variables): `figma_get_variables` resolves aliases in each row's mode, with `resolveModes` and composed colours (0.6.9, #42, #44) | Fork-authored. New `src/core/variable-resolution.ts` replaces `resolveVariableAliases` in `figma-tools.ts`, which was byte-identical with v1.36.0 and is now deleted. All six call sites, including both REST paths, resolve from the file's full lists, and `formatVariables` keeps a REST collection's `defaultModeId`. Upstream main's composed-colour branch (v1.40.9 and later, the same alpha rule) was consulted, not cherry-picked. **An upstream change to `figma_get_variables`' alias resolution needs hand-merging** |
| `ovlooooy` | fix(manifest): composed and translucent colours show the colour Figma draws (0.6.9, #44) | Fork-authored change to **upstream code**: `addVariablesToManifest` (`design-system-manifest.ts`) resolves each variable through `variable-resolution.ts` instead of reading `valuesByMode` itself, and a translucent literal keeps its alpha as eight-digit hex. **An upstream change to the manifest's variable values needs hand-merging** |
| `ulwsltrl` + `otowxskl` | fix(tokens): export composed colours as their flat colour; import leaves them alone (0.6.9, #44) | Fork-authored changes to **upstream code**: `figma-converter.ts` exports a composed colour's flat colour as `$value`, with the composition in `$extensions["figma-console-mcp"].composed` and a warning; `tokens-tools.ts`' import skips a mode whose variable value is composed, with a warning, in the dry run and on apply. **An upstream change to the converter's colour export or to import's diff and apply needs hand-merging** |
| `tvsusxtq` | feat(variables): the variable write tools accept composed colours (0.6.9, #44) | Fork-authored changes to **upstream code** in `write-tools.ts`: the value schemas of `figma_create_variable`, `figma_update_variable`, `figma_batch_create_variables`, `figma_batch_update_variables` and `figma_setup_design_tokens` accept `{ color, opacity }`, checked by `checkComposedValues` before anything is sent, and the batch and setup scripts carry `COMPOSED_VALUE_HELPER`. **An upstream change to those five tools' schemas or scripts needs hand-merging** |
| `pxonoqqs` + `pzpqvpsl` + `yrwwkrxn` | fix(paints): binding a fill or stroke again keeps the variable's colour; opacity with a variable is ignored, and the reply says so (0.6.9, #43) | Fork-authored. `figma_set_fills` and `figma_set_strokes` send a script the server builds (new `src/core/paint-scripts.ts`, helpers in new `src/core/plugin-script-helpers.ts`) through `executeCodeViaUI`: clear, assign, bind the stroke weights again, restore on failure. **They no longer send `SET_NODE_FILLS` / `SET_NODE_STROKES`, so an upstream fix to those `code.js` handlers has no effect here**; port it to `paint-scripts.ts` |
| `tvoovmkt` | refactor(cache): type the variables cache's data (0.6.9, #31) | Fork-authored. `VariablesCacheData` and `isVariablesCacheData` (`variables-cache.ts`), `desktopVariablesCacheData` next to `restVariablesCacheData` (`figma-api.ts`); every plain-key writer and reader in `figma-tools.ts`, `local.ts` and the design-system tools goes through them. **An upstream cache write needs one of the two helpers** |
| `sqpmlwpx` | fix(diagnose): say Resume after a Pause, name the transports; the plugin's name instead of "the bridge" (0.6.9, #31) | Fork-authored changes to **upstream code**: `getLastClose()` on `FigmaWebSocketServer`, `getLastPluginClose` / `getTransports` passed to `diagnose-tool.ts`, and wording in its output. **An upstream change to `figma_diagnose`'s text needs hand-merging** |
| `xumtwsvm` | fix(tokens): exported files no longer point at upstream's schema URLs (0.6.9, #31) | Fork-authored. `$schema` removed from DTCG export (`figma-converter.ts`), from the document `parseDtcg` builds, and from both suggested `tokens.config.json` scaffolds; the type is `$schema?: string`, and a file that has one still loads. **Upstream hunks that write a `southleft.com/schemas` URL are drop-on-pick** |
| `wryrpmrw` | fix: explain per-item batch errors; annotation hint only when no plugin is connected (0.6.9, #35) | Fork-authored changes to **upstream code**: `handleMessage` (`websocket-server.ts`) runs `explain` over each string `result.data.errors[i].error`; the three annotation tools add their hint only when `isNoPluginError` (`annotation-tools.ts`) is true. **An upstream change to `handleMessage`'s response branch or the annotation catch blocks needs hand-merging** |
| `susryqnp` | test(guard): flag variable methods given an id under dynamic-page (0.6.9) | Fork-authored rules in `tests/dynamic-page-guard.test.ts` for `setBoundVariable`, `set`/`clearExplicitVariableModeForCollection` and `figma.variables.createVariable` given an ID. **A cherry-pick that passes a variable or collection ID to them fails CI** |
| `wvvynwvv` | fix(token-browser): show a composed colour as its parts instead of black (0.6.9, #46) | Ported by hand from upstream `7f0d8bfe63` (v1.40.9, credited to Isabella Minzly), its `src/apps/token-browser/ui/mcp-app.ts` hunk only. The rest of that commit was not taken: its export, import, `figma_get_variables` and manifest hunks conflict with the 0.6.9 rewrites, and its dashboard hunks are on unused surface. The cell helpers move to new `src/apps/token-browser/ui/cell-format.ts`, which uses `isComposedColor` from `variable-resolution.ts`, with an escaping `esc` that needs no DOM; the cell's title names both parts in full. **The Token Browser is gone since 0.6.12 (#134): drop upstream changes to it** |
| `tlqwmkxn` | fix: report a selection made before the plugin connected (0.6.10, #53) | Ported by hand from upstream `90236ed7` (v2.1.2). `code.js` sends `getSelectionSnapshot()` (between `selection-snapshot` markers) in `GET_FILE_INFO`, and registers the `selectionchange` listener at load. `websocket-server.ts` stores a `FILE_INFO` snapshot only when it is a selection. **Not taken:** the live-read fallback in `figma_get_selection` for a plugin that sends no snapshot, since mixed-version servers aren't supported |
| `ttkwtqsq` + `xosmwkwx` | fix(plugin): components load in one search with no timer pauses (0.6.10, #53) | Ported by hand from upstream `8d1504a7` (v1.41.1), its `GET_LOCAL_COMPONENTS` extraction only: one `figma.root.findAllWithCriteria` search replaces the page-batched walk and its `setTimeout` yields. `componentPropertyDefinitions` is read once per node and never on a variant, which throws (`xosmwkwx`, which also holds #38 fixes). **Not taken:** the same commit's `ANALYZE_COMPONENT_SET` changes. An upstream change to `GET_LOCAL_COMPONENTS` needs hand-merging |
| `xlzpvvko` | fix(plugin): deep reads survive mixed text; State=Default matches in any case (0.6.10, #53) | Ported by hand from upstream `7a012065` (`b7285bb5` merges it) into the fork's async `extractNodeProps`: mixed text adds `styledSegments` from `getStyledTextSegments`, a mixed corner radius or stroke weight comes as `"MIXED"` with `cornerRadiuses` / `strokeWeights`, and `DEEP_GET_COMPONENT` writes any symbol as `"MIXED"` before posting. `ANALYZE_COMPONENT_SET` matches `State=Default` and the size axis in any case, the only part of the component-set analysis rounds taken. **Diverges:** instances keep `getMainComponentAsync()` (`nlmuzzls`), not upstream's `n.mainComponent` |
| `msomvyrv` + `tvwvuuvp` + `rkstrrul` | feat: lint's `token-misuse` reads a variable's role from words anywhere in its name, from word lists the server sends (0.6.10, #34, #40) | Fork-authored rewrite of `LINT_DESIGN`'s `token-misuse` in **upstream code**. New `src/core/token-roles.ts` holds the lists; `figma_lint_design` sends them as `tokenRoles` on every call and takes overrides. `code.js`'s `tokenRoleOf` (between `token-roles` markers) reads the role; local names are judged during the walk and library variables after it, with `getVariableByIdAsync`, cached. That removed the sync lookup, so `tests/dynamic-page-guard.test.ts`'s `KNOWN_FINDINGS` is empty. **From upstream `e4d5605e` (v1.40.0), only the description's design-system sentence**, in the fork's words. **An upstream change to `token-misuse` needs hand-merging** |
| `qpqrwvox` + `xnkmvvyx` | fix(plugin): lint drops four kinds of false WCAG findings (0.6.10, #53) | Ported by hand from upstream `d1b831d0`, its `LINT_DESIGN` hunks and their `tests/lint-design-handler.test.ts` cases only (the tree helpers moved to new `tests/helpers/lint-tree.ts`). Taken: a paint under 10% opacity is skipped; a control passes non-text contrast on its fill or its border; a group container isn't a target-size target; the target-size spacing exception applies. **Not taken from that commit:** everything else. Its `tool-annotations.ts` came in earlier as `nmoupvyv`, and its opacity-scope export is planned for #51 |
| `xurkwonw` + `yyllmlrt` + `wqwkwlyv` + `yuqultxs` | fix(plugin): lint drops five more kinds of false WCAG findings (0.6.10, #53) | Ported by hand from upstream `48b7bdf8`, all of its `LINT_DESIGN` hunks and tests: control names match whole words (`lintNameWords`); disabled states are exempt from contrast (`lintIsDisabledState`); a focus ring on a child layer counts (`lintIndicatorSignature`); reading order reads content layers only; `wcag-disabled-no-context` is a best-practice `info` hint, once per set. **Diverges twice:** `lintIsDisabledState` reads an instance's `componentProperties` VARIANT entries, not upstream's deprecated `variantProperties`; and `lintIsFocusVariant` (`yuqultxs`) parses `key=value` names, so a `Focus=False` variant isn't a focus variant, where upstream's `/focus/i` gave each one a critical `no-visible-indicator`. Re-apply both when taking upstream's lint code again |

Changes whose only content is maintaining *this file* are not listed above —
they would add a row saying they added a row. `zlkukozk` is listed because it
created the file; subsequent table-keeping changes are not. Check
`jj log -r 'v1.36.0..main'` if you need the literal stack.

### Re-audit for the fork's own work (2026-12-08): v1.37.0–v2.5.1, nothing new upstream

Upstream has shipped nothing after v2.5.1 (checked 2026-12-08 through `gh`;
this checkout had no `upstream` remote). This pass went back over v1.37.0–v2.5.1
for **bug fixes** in the areas 0.6.10 and 0.6.11 work on, which the v1.46.0 and
v2.3.3 audits had skipped under the consumer-only bar (see *Is an upstream
commit worth taking?*). Two passes: one from upstream's `CHANGELOG.md` with
spot checks in the fork, then an independent one over the commits that also
tried to disprove the first. Every fix listed below was checked against the
fork's code; none was reproduced live.

**Planned picks, all ports by hand.** #53's landed in 0.6.10; the rest are
still to take. Each gets a delta-table row when it lands.

| Issue | Release | Upstream |
|---|---|---|
| #50 token import/export data loss | 0.6.11, first | `6fe53df1` (v1.41.0): `replace` deletes only inside the token files' collections; an import that parses no tokens is refused. `5da18bce` (v1.40.2): export overwrite guards |
| #51 token export output | 0.6.11 | `e4d5605e` (v1.40.0) CSS functions unquoted; `7f0d8bfe` + `d1b831d0` opacity numbers from scopes; `60cf96c6` (v1.45.0) the current EASING shape and 32-bit rounding, converter only; `50a117c9` + `b9803654` gradients; `c733378d` (v2.5.0) skips propagate along aliases, without the library reads; `e98c64ed` (v1.40.1) an `outputPath` that names a file; `14ac4cbc` + `b9ae39b8` set-name slug collisions |
| #52 small server fixes | 0.6.11 | `584b3871` (v1.40.6) `hasModeValue` only; `96298ccb` + `5c763b91` (v2.3.1) team-library deadlines; `d5074082` + `7eac2014` (v2.3.2) library tools in FigJam, `editorType`; `e98c64ed` + `c68faff4` a failed component load is an error; `3e99cb02` + `5cd0f7fa` `figma_get_component` targets `fileUrl`'s file, REST reconstruction; `b70fdfb5` alpha in visual specs |
| #53 plugin fixes | **Taken in 0.6.10** (revision 4) | `8d1504a7` (v1.41.1) component loading without timer pauses; `7a012065` / `b7285bb5` mixed text in deep reads; `90236ed7` (v2.1.2) selection on connect; `d1b831d0` + `48b7bdf8` lint WCAG false findings. See the delta rows from `tlqwmkxn` on |

**Already fine in the fork:**
- upstream #91: token import/export read variables live (`REFRESH_VARIABLES`);
- the v1.39.0 relay fix: `ui.html` relays `resultAnalysis` and `fileContext`;
- `4974bd6d` (v1.41.2): the manifest's token count comes from `ensureManifest`;
- `7f0d8bfe` (v1.40.9): composed colours, from the 0.6.9 rewrite. Its
  opacity-scope export is in #51.

**Not taken, or waiting:**
- **Component-set analysis rounds** (`4febed70`, `02823441`, `9e2374ab`): wait
  for #18. #53 took only the case-insensitive `State=Default` match
  (`xlzpvvko`).
- **The rest of three commits:** extended collections beyond `hasModeValue`
  (Enterprise only), the library reads in token export, and the motion tools.
- **`1c1ffbc2`'s empty-collection filter:** part of a commit rejected above. A
  ~10-line fork fix if empty collections ever matter.

**Figma behaviour for field-notes.** Upstream reports that Figma throttles
plugin timers while it's in the background, and that dev-resource lookups
don't answer while the file's window isn't focused. Both are filed for a probe
as muloka/figma-plugin-field-notes#7.

### v2.3.3 audit (2026-11-29) — nothing taken; full sync retired

Upstream shipped 66 commits from v1.46.0 to v2.3.3 (v2.0.0 on 2026-11-26
through v2.3.3 on 2026-11-29). Verdict: **take nothing.** No commit fixes a bug
the consumer can reach. Almost all of it is new surface: design-system
adherence, SVG/image/asset import-export, FigJam diagrams, Code Connect, HTML
import, lint accuracy.

**Decision: no full sync, ever.** The fork stays on the v1.36.0 base and takes
only cherry-picks (see The model). For scale: v2.0.0 is one squashed
commit, `d1b831d0`. It moved the local server to MCP SDK v2
(`@modelcontextprotocol/server` + `/node`) and zod 4, and it rewrote
`server.tool` → `registerTool` with ~2.5k-line diffs in each of `local.ts`,
`write-tools.ts` and `figma-tools.ts`. Every fork hunk there would conflict, and
the fork's HTTP transport, built on SDK v1's `StreamableHTTPServerTransport`,
would have to be rewritten.

Considered and not taken:

| Upstream | What | Why not |
|---|---|---|
| `1c1ffbc2` (v2.1.0) | `src/core/bridge-result.ts`: in the shared response path (`websocket-server.ts:520`), any `{success:false}` plugin reply rejects, except EXECUTE_CODE | Every used tool is already covered. `rename_node` was guarded upstream before v1.36; `rename_variable`/`delete_variable` by `olmpyolytzzy`; `get_status`/`get_variables` check their own payloads. `execute`, both batch tools and `setup_design_tokens` ride EXECUTE_CODE, which it exempts. If ever wanted, it's a small conflict: the response hunk's context includes `this.clearStall(...)` from `088228df`, which was not taken. Side effect: it makes `figma_update_variable`'s "value had already applied" note unreachable |
| `2484d1c7` (v2.3.3) | Held pin. A pinned file that disconnects keeps the pin, untargeted commands are refused, and `figma_navigate` to an unconnected file returns `isError` `FILE_NOT_CONNECTED` | **Taken (`lmwoswpp`, 2026-12-01).** Originally deferred because the consumer sends `fileKey` on writes and never uses `lock`; taken once agents also shared the daemon directly and used `figma_navigate({ lock: true })`. `websocket-server.ts` and `tests/websocket-bridge.test.ts` merged clean; `local.ts` hand-ported (~25 lines) |
| `1ad206a5` (v2.1.2, #155) | Explains "all bridge ports are taken" | Reads `PortFileData.lastToolCall` from upstream's LRU work, which the fork lacks. The consumer could never see it: with no WS port bound, `mcpHttpPort` is never advertised (fork `local.ts:3882`) |
| `79e604be` (v2.1.2) | hono 4.13.23, @hono/node-server 2.1.11, and an `overrides` entry so `agents` shares SDK 1.32 | Fork `npm audit --omit=dev`: 25 packages (1 critical, 17 high), none reachable from the local daemon. They are Cloud-only (the SDK 1.26 nested under `agents`, the `@cloudflare/puppeteer` tree) or SDK transitives (express, body-parser, qs, proxy-addr) that `node:http` serving never runs. Lockfile-only bumps within SDK 1.32.2's ranges plus the one `overrides` line would clear most of the count, `mplnqyxt`-style. That is hygiene only. The one reachable advisory, zod GHSA-mrhx-c7xc-m3w5 (oversized-collection validation; needs a hostile local client), is fixed only in zod ≥ 4.6.6. **Closed:** the fork has been on zod 4.6.7 since 0.6.0 |

**Untouched on the used surface.**
- No 2.x commit touches `ui.html`, `websocket-connector.ts`, `figma-connector.ts`
  or the cloud relay, so the dispatch-budget deltas are unaffected.
- No `code.js` handler the consumer uses changed (EXECUTE_CODE, the variable
  commands, RENAME_NODE). `figma_execute` changed only in its description.
- The plugin still handles the same 90 message types as at v1.36.0: 2.x
  features ship as server-built scripts through EXECUTE_CODE. Expect
  plugin-side cherry-picks to stay rare.
- The `import(` / `import //` / `import /*` escaping (`cf0d580a`, `cff57e94`,
  `sandboxSafeJson`) covers only upstream's new asset, diagram, HTML and Code
  Connect scripts, not `figma_execute` or the batch/setup scripts. **Fork-applied
  (`vvyxvmmm`, 2026-12-01):** the fork now wraps all six `JSON.stringify`
  interpolations in `figma_batch_create_variables`,
  `figma_batch_update_variables` and `figma_setup_design_tokens` with
  `sandboxSafeJson`.

### v2.5.1 intake (2026-12-01) — three cherry-picks taken

Widened intake beyond consumer-only call sites to cover direct agent use of
the shared daemon and macOS hosts (policy unchanged: frozen v1.36.0 base,
cherry-picks only).

- **Taken:** `lmwoswpp` (held pin from `2484d1c7` / v2.3.3), `vvyxvmmm`
  (fork-applied `sandboxSafeJson` on the three batch/setup variable scripts),
  `mnkqsmpz` (IPv6 loopback fallback from `33b18b4d` / v2.5.1).
- **Not taken:** `1c1ffbc2` (`bridgeCommandFailure`, v2.1.0) — strips `data`
  and `fileContext` on failure replies (regressing `CREATE_STICKIES`
  partial-failure orphan IDs and `figma_update_variable`'s "value had already
  applied" note).
- **Deferred:** `088228df` (stuck-plugin fail-fast) — conflicts with fork
  timeout/`fileKey` deltas and requires consumer coordination on "nothing was
  sent" semantics.

**Soft successes on the fork (upstream identical, no fix exists).**
- A `figma_execute` script that throws returns `{success:false}` without
  `isError`.
- `setup_design_tokens` value-pass failures stay `success:true` with
  `valueErrors`, and unresolvable brace references go only to `warnings`.
- Batch tools say `success:true` at top level even when every item failed.

The consumer reads all three at the payload level (verified in its adapter),
so no action.

**Protocol versions** (checked against the live daemon on 2026-11-29):
- The consumer's client (rmcp 1.2.0, `LATEST = V_2025_06_18`) asks for
  `2025-06-18`. The fork's SDK 1.32.2 accepts `2024-10-07` through
  `2025-11-25` and answers `2025-06-18`.
- An `initialize` asking for `2026-07-28`, upstream 2.x's protocol, is answered
  with `2025-11-25`. rmcp doesn't reject the server's choice, and it sends
  whatever the server answered as `mcp-protocol-version` on later requests
  (rmcp 1.2.0 `src/transport/streamable_http_client.rs:350-356`). So an rmcp
  that defaults to 2026-07-28 still works, as long as it sends `initialize`.
- What breaks is a request that skips `initialize` and sends
  `mcp-protocol-version: 2026-07-28`. That gets a 400 "Unsupported protocol
  version". Recheck whenever the consumer bumps rmcp.

**Running stock upstream instead of the fork** is blocked on more than the
contract changes (`FIGMA_MCP_HTTP_PORT`, port-file `mcpHttpUrl`, sessions for
2025-era clients):
- `fileKey` exists only on `figma_execute`. 2.x strips unknown arguments, so
  the six write tools would silently write to the active file.
- `setup_design_tokens` caps modes at `.max(4)` (`wtmsxxmtzuzs` allows 40),
  with no mode-limit rollback (`kmmtnwuwvmru`/`kntlltrklxvz`) and no
  created/id/valueSet failure rows (`tsvollnpsnpk`).
- The stdin-EOF exit is still unconditional (`local.ts:4658`,
  `onStdinClosed` → `gracefulExit(0)`).
- Toolsets hide the five variable writes (`variables`) and `get_styles`
  (`inspect`) unless `FIGMA_TOOLSETS` is set. The consumer checks `tools/list`
  for `fileKey` and refuses servers ≥ 1.0.0.

**Corrections to this file found by the audit:**
- **#95 was fixed upstream in v1.40.5** (`30f974f2`, `version:
  getServerVersion()`), before the v1.46.0 audit, which missed it. All eight
  tracked issues (#48 #52 #94 #95 #98 #99 #100 #101) are now closed upstream.
- **The used set is 9, not 10.** The consumer has dropped `figma_get_styles`
  from its allowlist. "Used-10" throughout this file now means those 9.
- **The delta table is incomplete.** `olmpyolytzzy` (result.success guards in
  the eight single-op variable tools, 0.4.0) and most 0.4–0.5 changes have no
  row; some appear only under "Watch when cherry-picking". Those changes are the
  mode-limit/rollback set, the dispatch budget, orphan cleanup, `lmprykvqsnmu`
  and `qnkwuzovqwyp`.
- **Four short IDs in the table are divergent.** `ouvpoytt`, `mnklvnvw`,
  `yvxwpsul` and `kxmwyluz` each also name a hidden stale copy, so
  `jj log -r <id>` errors at any prefix length. Use
  `change_id(<id>) & ::main`.

**Worth knowing, not code:**
- Figma's team-library calls can stay pending forever (`96298ccb`). Race any
  `figma.teamLibrary.*` await in a `figma_execute` script against a timer.
- Before deleting or renaming a variable, check what aliases it.
  `figma_find_usages` (`src/core/usage-tools.ts`) is Plugin-API-only and walks
  the alias closure, so a `figma_execute` script can replicate it.

### 0.6.3 (2026-12-02) — one upstream cherry-pick, fork-local hints

- **Taken:** `81d7e1a9` + `c8021719` as `pwkurtqq`, guarded on HTTP. See the delta
  table and "Watch when cherry-picking".
- **Diverged:** `update` tools are `destructiveHint: true`, plus `HINT_OVERRIDES`
  (`oqtvlmvw`). The reason is client behaviour: Codex's default `auto` approval
  runs tools that are neither destructive nor open-world without asking, and Claude Code retries idempotent
  calls after a dropped connection.
- **Fork-only:** the variables-cache generation guard and shared in-flight reads
  (`srmpslzr`). Upstream's variable reads have neither, so a cherry-pick touching
  `figma-tools.ts`, `design-system-tools.ts` or the variable reads in `local.ts`
  must keep `setCacheIfCurrent`.
- **Fixed in upstream code:** the library tools' reply-envelope bug (`lzvxqnrs`),
  still present upstream at v2.5.1.

### 0.6.2 intake (2026-12-01) — two upstream ports

A second pass over upstream, still at v2.5.1, for anything skipped only
because porting it to SDK v1 / Zod 3 was expensive. Policy unchanged: frozen
v1.36.0 base, cherry-picks only.

- **Taken:** `szzlynuk` (the stdio response-size cap) and `nmoupvyv` (tool
  annotations). See the delta table.
- **Not taken, even on SDK v2:**
  - Toolsets (`d1b831d0`). They hide the variable write tools unless
    `FIGMA_TOOLSETS` is set, so the fork would have to default to all tools,
    and MCP clients already load tools on demand.
  - Elicitation confirmations (`confirm.ts`). They cover only
    `figma_delete_variable_collection` and `figma_import_tokens`'s replace
    mode, and stateless HTTP can't ask.
  - MCP Tasks and Skills over MCP. They serve only the design-system tools.
  - The `onToolCall` hook. It exists for LRU eviction, and the fork runs one
    server.
  - MCP Apps `e777225b`. Nothing that uses this fork renders MCP Apps, and
    0.6.12 removed them (#134).
- `088228df`, `1c1ffbc2` and `1ad206a5` stay as decided above; their reasons
  have nothing to do with the SDK.

### 0.6.0 — MCP SDK v2 + Zod 4 (2026-12-01)

muloka/figma-console-mcp#13 moved Local Mode to MCP SDK v2 and Zod 4 without
moving the v1.36.0 base. What that means for cherry-picks from upstream 1.x
(upstream 2.x is already on SDK v2 + Zod 4 and ports more directly):

- **Registration:** 1.x hunks call `server.tool(name, description, shape, cb)`.
  Rewrite them as `server.registerTool(name, { description, inputSchema:
  z.object(shape) }, cb)`; SDK v2's McpServer has no `tool()`.
- **Zod 4:** single-argument `z.record(valueType)` is now
  `z.record(z.string(), valueType)`, and `.refine()` no longer wraps an object
  in ZodEffects (read `.shape` directly, not `._def.schema.shape`).
- **Imports:** `@modelcontextprotocol/sdk/server/mcp.js` →
  `@modelcontextprotocol/server`; stdio from `@modelcontextprotocol/server/stdio`;
  Node HTTP transport from `@modelcontextprotocol/node`.
- **Identity:** `wrapServerForIdentity` (instance patch) became
  `withToolIdentity` (class wrapper, ported from upstream 2.3.3 without its
  response-size cap and onToolCall hook). The cap followed in 0.6.2, on stdio
  only (see 0.6.2 intake); `onToolCall` is still not taken.
- **HTTP:** `MCP_HTTP_PORT` serves both protocol eras but keeps the fork's
  stateless 2025-era contract; upstream 2.x's `src/core/http-transport.ts`
  (`FIGMA_MCP_HTTP_PORT`, sessionful) is a different design — only its
  2026-07-28 leg (`createMcpHandler` + `toNodeHandler`) and era split
  (`isLegacyRequest`) were taken.
- **Schema drift:** `tests/snapshots/tools-list.baseline.json` pins
  `tools/list`. A cherry-pick that changes a tool schema must refresh it
  (`UPDATE_TOOLS_SNAPSHOT=1`) and the diff gets reviewed like code.

### Cloud Mode removed (0.6.0, 2026-12-01)

Part of the SDK v2 + Zod 4 migration (muloka/figma-console-mcp#13). Nobody
deployed Cloud Mode from this fork: `dist/cloudflare/` was never part of the
package, `wrangler.jsonc` carried upstream's account ID, and the plugin's cloud
pairing points at upstream's hosted relay. Removing it ended the two-SDK setup
(`agents` pinned its own MCP SDK v1) and most `npm audit` noise.

- **Deleted:** `src/index.ts`, `src/browser-manager.ts`,
  `src/core/cloud-websocket-relay.ts`, `src/core/cloud-websocket-connector.ts`,
  `tests/cloud-relay.test.ts`, `tests/__mocks__/cloudflare-workers.js`,
  `tsconfig.cloudflare.json`, `wrangler.jsonc`, `worker-configuration.d.ts`; the
  `deploy`/`dev`/`start`/`cf-typegen`/`build:cloudflare` scripts; and the
  `@cloudflare/puppeteer`, `agents` and `wrangler` dependencies.
- **Edited, not deleted:** `src/core/config.ts` (mode is always `local`; no
  Workers auto-detect), `src/core/console-monitor.ts` (no longer imports
  Puppeteer types; nothing in `src/` calls it now), comment-only edits in
  `tokens-tools.ts`, `version-tools.ts`, `write-tools.ts` and
  `websocket-connector.ts`.
- **Kept for parity:** the `isRemoteMode` option threaded through eight shared
  tool modules (`tokens-tools`, `figma-tools`, `design-system-tools`,
  `version-tools`, `comment-tools`, `design-code-tools`, …). `src/local.ts`
  never sets it, but upstream 1.x and 2.x both keep it, so leaving it avoids
  conflicts in those high-churn files.
- **Cherry-picks:** upstream hunks in the deleted files are drop-on-pick. A
  commit that only touches Cloud Mode is not worth taking.
- **Not changed:** `figma-desktop-bridge/` (`PLUGIN_VERSION` stays 1.35.0). The
  plugin's cloud pairing button still connects to upstream's hosted relay
  (`wss://figma-console-mcp.southleft.com`); it is not a fork feature.

### v1.46.0 audit (2026-11-07) — cherry-picks, no sync

Upstream shipped 102 commits from v1.37.0 to v1.46.0 (2026-07-22 → 2026-10-29).
Verdict: **stay on the v1.36.0 base**, take a security round as cherry-picks
(released as 0.5.4). A full sync would mean zod 3→4 across every schema, plugin
1.35.0→1.41.5, a 543-line `code.js` diff, reconciling two fileKey implementations
and defusing the stdin-EOF exit below — too much for a fork whose consumer is
building its replacement.

Taken (rows above): `rvksstkr` (fork-authored, prompted by upstream's endpoint
having the guard the fork's lacked), `ppkxypkq`, `mplnqyxt`, `uyywqvok`.

**Upstream now fixes several carried fork patches** — they matter only at the
next full sync, when each fork patch should be abandoned rather than reconciled:

| Upstream | Fork patch it supersedes | Caveat |
|---|---|---|
| `16b03a4c` #98/#99 pagination | `tkywkxyq` + its 4 tests (+ `mkzqlyuy` schema docs) | — |
| `bcb5a8b8` #52 VariableID aliases | `nnqvstvy` | verify the consumer's `VariableID:` values still alias. The same commit's #53 arrange fix is **not** a supersede: the fork's `vqvmpwxu` + `zsnwyxpr` is stricter — see the delta table |
| `63be1124` #100/#101 plugin path + hidden-folder tip | `zkvupptq` (partly) | upstream puts the tip in `--print-path`/`get_status`, not the handshake instructions |
| `6fe29e22` #48 Streamable HTTP | `mnklvnvw` + `rvksstkr` | **different contract**: `FIGMA_MCP_HTTP_PORT` (not `MCP_HTTP_PORT`), port-file `mcpHttpUrl` (not `mcpHttpPort`), stateful sessions. The consumer discovers by `mcpHttpPort` — adopting it needs consumer-side changes or a compat shim |
| `088228df` #94 stuck-plugin fail-fast, `figma_execute` cap 300s | partly `yvxwpsul`/`kxmwyluz` lineage | complementary (server-side fail-fast vs the fork's plugin-side dispatch budget) — keep both, reconcile to one timeout story |
| `0a675df4` + `885b07bf` `figma_execute` fileKey | `ptsyuqzy` (TECH-32) | see row above |

**Considered and left for later:** `088228df` fail-fast (useful to the consumer's 30s
calls but conflicts with fork deltas in `websocket-server.ts` and the
`figma_execute` fileKey lines); `2124b9f2` LRU eviction (fork runs one server);
`60cf96c6` TIMING/EASING variable types in the batch/setup tools and `584b3871`
extended collections in `get_variables` — consumer feature decisions, not fork
fixes (the consumer doesn't store durations as variables today).

Everything else touched only the unused surface: audit report, component
changelog, comments, motion/shader/`set_layout` tools, component-set analysis,
deep extraction, Cloud OAuth, docs.

### v1.36.0 sync (2026-07-20)

Upstream shipped one feature: **target lock for multi-file parallel work** —
`figma_navigate` gains a `lock` param pinning the active file so connections,
reconnects, and the user's own selection/page changes elsewhere cannot move it
(upstream #72). Relevant to agent-plus-human parallel work.

Nothing was dropped — the feature is orthogonal to every fork patch. Neither
#98 (pagination) nor #95 (serverInfo.version) was fixed, so `tkywkxyq` and
`ouvpoytt` both stay.

Conflicts were confined to **two files**, both expected:

- `package.json` at `lkvvzxyv` — upstream bumped 1.35.0 → 1.36.0 against the
  fork's scoped identity. Resolved by keeping fork identity and advancing
  `forkedFrom.version` to 1.36.0.
- `package-lock.json` at `kpotskxm` — resolved by taking upstream's tree
  wholesale (`jj file show -r main@upstream package-lock.json`) then re-running
  `npm install --package-lock-only` to re-apply name/version/engines. Do it this
  way rather than regenerating from scratch, which can drift transitive
  versions.

Resolving those two cleared conflict markers from all 18 affected commits.

Verified after: `npm ci` clean, 1367 tests (up from 1360 — upstream's new
`tests/websocket-bridge.test.ts` adds 7), `build:local` clean, and the
**typecheck ratchet baseline unchanged at 6/6/3**, so no baseline edit needed.

`PLUGIN_VERSION` stays at `1.35.0`: upstream's own v1.36.0 still ships that
value because `figma-desktop-bridge/` was untouched in the release. **No plugin
re-import required.**

Dropped in the v1.35.0 sync:
- `a36f23b` feat(bridge): two-state status UI — superseded by upstream
  v1.33's connection UX overhaul (honest status pill, connection count,
  proof-of-life, error recovery, activity log).

The old feature bookmarks (`feature/design-lint-tool`,
`feature/design-system-kit`, `feature/library-component-access`) were fully
merged into upstream and deleted from origin during this sync.

### Where fork-only documents live

Design specs go in **`docs/superpowers/specs/`** — a directory upstream does not have, so
no upstream commit ever conflicts with them.

Not `.notes/`: `.gitignore` has `.notes/*` with exceptions only for `UPSTREAM.md`
and `RELEASING.md`. That directory is deliberately untracked scratch space, so anything
filed there disappears from the repo. Verified the hard way on 2026-07-20 — moving a spec
into `.notes/specs/` silently emptied its change.

### Watch when cherry-picking

- **`81d7e1a9` (exit on stdin EOF, v1.41.0) is taken, guarded (`pwkurtqq`, 0.6.3).**
  Upstream calls `gracefulExit()` when stdin closes, unconditionally, and installs
  the hook before `start()`. The fork installs it after `start()` and only when
  HTTP isn't serving, so an `MCP_HTTP_PORT` daemon launched with stdin closed
  (`nohup`, `</dev/null`, a service manager) keeps running. A cherry-pick touching
  `main()` must keep the fork's version. Its companion `c8021719` (sync stdio logging) is taken
  too. Its trade-off: with stdout redirected, stderr writes are synchronous, so a
  daemon whose stderr is a pipe nobody reads blocks once the pipe fills. Send a
  daemon's stderr to a terminal, a file or `/dev/null`.
- **Cherry-picks that upstream ≥ v1.43.0 also contains**: `ppkxypkq`,
  `mplnqyxt`, `uyywqvok` (see the delta table and the v1.46.0 audit).
  `ppkxypkq` is partial: it carries only part of upstream's `fe3af0b6`.
- **Two upstream commits are cherry-picked, not synced** (`ntsuwqqv` = upstream
  `fbb1cb80` v1.38.2 reaper fix; `rnvmysps` = upstream `e5e2df87` v1.39.1
  handshake direction fix — see the delta table; NOT v1.39.0, whose release
  commit is the fix's ancestor).
  `tests/plugin-version-sync.test.ts` now blends fork identity (lineage anchor)
  with upstream's direction tests and imports `compareSemver` from
  `websocket-server`; if a cherry-pick conflicts there, that blend is the
  desired end state.
- **Each command in `code.js` is a function** since 0.6.12 (#133), where
  upstream has one long `if (msg.type === …)` chain. An upstream change inside a
  command's body still applies as a patch: the bodies and their indentation are
  upstream's. One that touches an `if (msg.type === …)` line, or adds a command,
  is ported by hand: the function, its row in `COMMAND_HANDLERS`, and the
  command count in the tests.
- **code.js now carries fork-only orphan-cleanup deltas** in four handlers:
  CREATE_CONNECTOR (validate-before-create), CREATE_CHILD_NODE,
  CREATE_TABLE (tracked-node removal in catch, with the
  `table`→`ctTable` rename), CREATE_STICKIES (id in failed rows, `sticky`→
  `batchSticky` in the loop). A fifth, ADD_TEXT_TO_SLIDE, went with the Slides
  tools in 0.6.12 (#134). The nine remaining orphan-capable handlers are
  deliberately NOT fixed (accepted tail, recorded in origin issue #11) to
  bound divergence. If upstream adds its own cleanup to any of these
  handlers, prefer upstream's version and drop ours. CREATE_VARIABLE_COLLECTION
  also carries the rollback delta (`collection`→`newCollection`) from the
  mode-limit work. Guarded by tests/orphan-node-guards.test.ts +
  tests/plugin-assets-parse.test.ts.
- **ui.html handler dispatch** carries a fork-only delta (per-command budget
  race — reads `timeoutMs` from the WS frame with a 5s margin and 310s cap,
  30s default when the field is absent or invalid; plus timer cleanup and
  dropped-response logging in the WS `onmessage` path). The `timeoutMs` frame
  field is fork protocol: `websocket-server.ts` sendCommand includes it (the
  cloud relay DO did too, until Cloud Mode was removed in 0.6.0). If upstream ever adds its
  own handler-timeout/robustness code there, expect a conflict — reconcile
  toward one timeout implementation, not two.
- **Fork-only test files** with no upstream counterpart:
  `tests/bridge-handler-dispatch.test.ts`, `tests/plugin-assets-parse.test.ts`,
  `tests/orphan-node-guards.test.ts`, `tests/websocket-server-timeout-field.test.ts`,
  `tests/write-tools-mode-limit.test.ts`, `tests/write-tools-result-guards.test.ts`.
  A cherry-pick never conflicts with them, but they fail if one renames or
  restructures `figma-desktop-bridge/` — the source guards assert specific
  strings in `ui.html` and specific `manifest.json` entry points.
- **`src/core/figma-tools.ts` is now a conflict surface** (`tkywkxyq`), where it
  previously had zero delta. Upstream changed that file 11 times in the 3 months
  to 2026-07 — the highest-churn file the fork touches. The patch is small and
  localized (two `if (page !== undefined || pageSize !== undefined)` blocks plus
  the zod schema losing its `.default()`s), but it is deliberately temporary:
  - `southleft/figma-console-mcp#98` is closed upstream (see the v2.5.1
    intake). Taking upstream's fix means **dropping `tkywkxyq`**, not running
    both.
  - If the consumer's use case that motivated it concludes paging is not needed,
    abandon it then too. It was carried to make that evaluation possible, not
    because the fork independently needs it.
  - Do NOT extend it to fix #99 (the divergent REST pagination field names).
    That path needs a Figma Enterprise plan, is unreachable from this fork, and
    the REST branch was deliberately left byte-identical.
  - `tests/figma-tools.test.ts` carries 4 fork-only tests guarding this. If the
    patch is dropped, drop them with it — otherwise they fail against upstream's
    (correct-for-upstream) behavior.
- **Typecheck is clean and CI requires it (since 0.6.0).** The per-file
  ratchet that baselined upstream defects is gone: `src/index.ts` left with
  Cloud Mode, and the two MCP App UIs' 6 + 6 errors (passing the whole host
  context to ext-apps' theming helpers) were fixed by porting upstream
  `e777225b`'s `applyHostContext`. Those UIs are gone too, since 0.6.12 (#134).
- **Upstream tickets** tracked the fork deltas: HTTP transport → #48,
  VariableID aliases → #52, close-handler robustness → #94, hardcoded
  serverInfo.version → #95. None were PR'd (the fork implements locally), and
  all are closed upstream (see the v2.5.1 intake). Upstream fixed #95 in
  v1.40.5 (`30f974f2`), in its one stdio constructor; a cherry-pick of that fix
  must keep the fork's version wiring, which also covers the fork-only HTTP
  constructor.

## Package identity

Origin publishes as **`@muloka/figma-console-mcp`** (scoped), versioned
**independently** of upstream starting at `0.1.0`. Upstream owns the unscoped
`figma-console-mcp` on npm, so the fork cannot publish under that name; a scoped
package also makes `npx @muloka/figma-console-mcp` resolve to the fork rather
than upstream.

Versioning is plain semver on its own cadence (`0.1.0 → 0.1.1 → …`), NOT tied to
upstream numbering — prerelease/build-metadata schemes were rejected because a
prerelease version doesn't move npm's `latest` dist-tag, which would break
`npx`. The upstream base is recorded out of band:

- **This doc** (the delta table header: "On upstream vX.Y.Z") is the
  canonical source of the upstream base.
- **`package.json` `forkedFrom`** carries a static machine-readable pointer.
  With the base frozen, `forkedFrom.version` stays `1.36.0`; it is also the
  anchor for the plugin-version invariant (see below).

Derived caveats:

- **`forkedFrom.version` is the plugin-lineage anchor.** `PLUGIN_VERSION` in
  `figma-desktop-bridge/code.js` is vendored from upstream, so
  `tests/plugin-version-sync.test.ts` asserts it never exceeds
  `forkedFrom.version` (not the fork's `version`). A cherry-pick that carries
  upstream's later `PLUGIN_VERSION` fails that test: keep the vendored value.
  The fork counts its own plugin changes in `FORK_PLUGIN_REVISION`.
- **`release.sh` stamps `PLUGIN_VERSION = --version`** when plugin files changed
  (line ~279). For a fork release that touches `figma-desktop-bridge/`, that
  would push the plugin version onto the fork's `0.x` scale and decouple it from
  upstream's plugin lineage. Moot while `RELEASING.md` rules the script out.

## Housekeeping

- `.notes/` is gitignored upstream; this file is tracked via an explicit
  `!.notes/UPSTREAM.md` exception so the strategy travels with the fork.
  Renaming it means changing that exception too, or the renamed file goes
  untracked.
- Keep the delta table above current — it makes each intake's triage quick.
- Four places name the upstream base and must agree: the delta table header,
  `package.json` `forkedFrom.version`, the README ("frozen at upstream
  v1.36.0") and `docs/fork-changes.md`.
- npm READMEs are frozen per published version. To get README/metadata changes
  onto the npm page, bump the version and republish (see Package identity).
