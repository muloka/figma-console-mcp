<!-- jj-project-setup:start hash:80cc4886 -->
## VCS — jj (Jujutsu)

This project uses **jj (Jujutsu)** as its VCS. Never use raw git commands. Use jj equivalents instead (e.g. `jj log`, `jj status`, `jj diff`). The only exceptions are `jj git` subcommands (e.g. `jj git push`) and the `gh` CLI for GitHub operations.

In jj, the working copy IS a commit. There is no uncommitted state. Never ask "want to commit?" or "ready to commit?" — the work is already committed. Use `jj new` to start a new change, `jj describe` to set intent. The only meaningful checkpoint questions are "want to start a new change?", "want to describe this change?", or "want to push?"

### Gotchas that surprise git users

- **Hand revisions between steps as change IDs, not commit IDs.** A change ID (`kouorrnv`) survives `jj squash`, `jj describe` and every other rewrite; a commit ID (`92ef691b`) is replaced by each one, so a value captured before an edit is stale after it. Read one with `jj log -r <rev> --no-graph -T 'change_id.short()'`. Commit IDs are fine for a one-shot query or an immutable record — not for anything held across a step.
- **Abandoning re-parents `@` onto the abandoned change's parent — and `jj git fetch` does the abandoning itself when the remote branch is already gone.** A squash-merge rebuilds your work as a *new* commit, so once the branch is deleted (by hand, or by GitHub's auto-delete-head-branches) the original is unreachable and fetch drops it. Either way `@` lands on the *pre-merge* base and every merged file reads as reverted on disk. Fix with `jj new trunk()`. The work is safe; the working copy is looking at the wrong revision. Corollary: delete the remote branch **last** — while it exists the fetch is inert, and you can still verify the work landed before anything is dropped.
- **Abandoning `@` always leaves a fresh empty change.** You cannot end up with no working copy, so don't chase the new empty change you just created.
- **`--ignore-working-copy` skips the snapshot, so it hides edits you just made.** It is correct for background and concurrent tooling — the `jjctx`/`jjstack`/`jjconflicts` helpers bake it in — and wrong for reviewing your own work: `jj diff --from 'trunk()' --to @ --stat` with the flag can omit your most recent edits and still read as a complete answer. Drop it whenever the answer depends on the current working copy. Unlike the two above, this one fails quietly.

### Superpowers overrides

When superpowers skills reference git-based workflows, use these jj-native replacements:

| Superpowers skill | Use instead | Why |
|---|---|---|
| `finishing-a-development-branch` | `/finish` | jj-native: bookmarks, `jj git push`, workspace cleanup |
| `subagent-driven-development` | `workspace-jj:kaisen` — **for parallel plans** | jj-native: wave-based parallel execution across isolated workspaces with spec review gates |

**The kaisen row is a preference conditional on plan shape, not a blanket override.** Kaisen's value is wave-based *parallel* execution across isolated workspaces, so route to it when the plan's tasks are independent. For a **serial** plan — tasks strictly ordered, or repeatedly touching the same files — waves of one task each buy nothing but workspace setup and reunification overhead. Use `superpowers:subagent-driven-development` directly, in the default workspace.

Three things that serial path needs here.

**Its helper scripts shell out to `git`, which is blocked.** Resolve the jj-native replacements once per run (a local checkout of the plugins repo has them at `plugins/workspace-jj/scripts` instead):

```bash
SDD="$(jq -r '[.plugins | to_entries[] | select(.key | startswith("workspace-jj@")) | .value[0].installPath][0] // empty' ~/.claude/plugins/installed_plugins.json 2>/dev/null)/scripts"   # the ENABLED version, from Claude Code's own registry
[ -d "$SDD" ] || SDD=$(ls -d ~/.claude/plugins/cache/*/workspace-jj/*/scripts 2>/dev/null | sort -V | tail -1)   # fallback when there is no registry entry: highest cached version
```

| Superpowers script | Use instead |
|---|---|
| `scripts/sdd-workspace` | `"$SDD/sdd-artifacts" <plan>` — same argv, same stdout, same `.superpowers/sdd/<plan>/` layout |
| `scripts/review-package` | `"$SDD/sdd-review-package" [--evolution-diff] <plan> <BASE> <HEAD> [outfile]` — same sections, plus the guard below |
| `scripts/task-brief` | works as-is; it only shells out to derive its default path, so pass an explicit outfile: `task-brief <plan> <n> "$("$SDD/sdd-artifacts" <plan>)/task-<n>-brief.md"` |

**Record each task's BASE as a change ID.** This is the change-ID rule above, in the one place it bites hardest. A commit ID captured before a review round is stale after it — and a stale commit ID still *resolves*, merely hidden, so `jj diff` returns a plausible review package built against the code as it was **before** the fix and nothing anywhere errors. A reviewer reads it as current and reports clean. `sdd-review-package` rejects a hidden revision outright — except a fix round's own pre-fix copy, where it hands back a `--evolution-diff` rerun instead. Either way the change ID is what should have been recorded in the first place.

**Implementers share the default workspace.** Serial SDD deliberately uses no isolation, so an implementer subagent running `jj describe` or `jj new` moves `@` for the orchestrator too. Dispatch one implementer at a time: that constraint is what makes the shared working copy safe, not an incidental scheduling choice.

### In T3 Code: superpowers without workspace-jj

`workspace-jj` doesn't run in T3 Code (sessions there have `CLAUDE_CODE_ENTRYPOINT=t3-code`), so `kaisen`, `/finish` and the `$SDD` scripts above aren't available. Superpowers itself works: it's the user-scope plugin `superpowers@claude-plugins-official`. Run every plan through the serial path in the default workspace, including plans that could run in parallel, and do these steps by hand.

**Each step and what replaces it:**
- **`scripts/sdd-workspace <plan>`:** run this instead. The `.gitignore` also keeps the artifacts out of jj's snapshots.
  ```bash
  R="$(jj root)"; D="$R/.superpowers/sdd/<plan basename without .md>"; mkdir -p "$D"
  [ -e "$R/.superpowers/sdd/.gitignore" ] || printf '*\n' > "$R/.superpowers/sdd/.gitignore"
  ```
- **`scripts/task-brief`:** works as-is when given an explicit outfile: `task-brief <plan> <n> "$D/task-<n>-brief.md"`.
- **`scripts/review-package <plan> BASE HEAD`:** use the block below.
- **`git rev-parse HEAD` for BASE:** record `jj log -r @- --no-graph -T 'change_id.short()'` before dispatching. HEAD is `@-` again after the implementer's `jj describe … && jj new`. Both are change IDs.
- **Final review, `git merge-base main HEAD`:** use `trunk()` as BASE and `@-` as HEAD. Never add `--ignore-working-copy`.
- **`finishing-a-development-branch` / `/finish`:** ask the user what to push, then use `jj bookmark set main -r <change>` and `jj git push --remote origin --bookmark main`.
- **`using-git-worktrees`:** skip it. The default workspace is the plan's workspace.

```bash
{ echo "# Review package: $BASE..$HEAD"; echo
  echo "## Changes"; jj log --no-graph -r "$BASE..$HEAD" -T 'change_id.short() ++ "  " ++ description.first_line() ++ "\n"'; echo
  echo "## Files changed"; jj diff --from "$BASE" --to "$HEAD" --stat; echo
  echo "## Diff"; jj diff --from "$BASE" --to "$HEAD" --git --context 10
} > "$D/review-task-<n>-round-<k>.diff"
```

**Fix rounds:** the implementer makes each fix as a new change on top (`jj new`, then `jj describe`), so the re-review's FIX_BASE..HEAD is a plain range of change IDs. Name each package file by task and round, so a re-review never reads an older package.
<!-- jj-project-setup:end -->

# Figma Console MCP

A local-only MCP server that connects AI agents to Figma Desktop through its own plugin, Toko Relay (`figma-desktop-bridge/`): variables and tokens, components, nodes and FigJam. It is an independently maintained fork of southleft/figma-console-mcp, frozen at v1.36.0; upstream changes come in only as cherry-picks.

## Build & Test

```bash
npm run build          # The server (tsc -p tsconfig.local.json); same as build:local
npm test               # Jest test suite
npx tsc --noEmit       # Type-check (must be clean: 0 errors; CI enforces it)
```

Jest runs without `forceExit`. Tests that spawn a process mark it with `testRunMarker()` (`tests/helpers/raw-stdio.ts`; `rawStdioSession` does it for you) and await its exit; the global teardown (`tests/setup/remove-tmpdir.cjs`) fails the run if a marked process is still alive. A handle leaked inside a test file only makes Jest print "A worker process has failed to exit gracefully" and still exit 0, so CI's Test step fails on that line. Locally, treat the message as a failure.

## Release Process

Before any release, read `.notes/RELEASING.md` and follow its **Minimal release** procedure (version bump + lockfile only, verify, push, CI green, publish with `--tag next --otp`). **Releases go to the `next` dist-tag. Never move `latest` unless the user asks for that promotion**, because every README install follows `latest` (see "Two channels" in RELEASING.md). **Never run `scripts/release.sh`** — it is upstream's script and corrupts fork artifacts (PLUGIN_VERSION stamping, upstream URLs, doc-wide tool-count rewrites); see the landmines section in RELEASING.md.

## Known Issues

- **npm publish**: Use `npm publish --ignore-scripts` if prepublishOnly triggers a build failure.

## Architecture

- Entry point: `src/local.ts` (Local Mode: stdio, plus Streamable HTTP when `MCP_HTTP_PORT` is set). Upstream's Cloud Mode (`src/index.ts`, Cloudflare Workers) was removed in 0.6.0 — upstream commits touching it are drop-on-pick hunks
- Tool registration: `registerXxxTools(server, getFigmaAPI, ...)` pattern in `src/core/*-tools.ts`
- Desktop Bridge: WebSocket (`src/core/websocket-server.ts`)
- Plugin identity: the plugin's name and ID live only in `src/core/plugin-name.ts` and `figma-desktop-bridge/manifest.json` (`tests/plugin-identity.test.ts` keeps them equal); tests read them from `plugin-name.ts`. The server copies the plugin to its own import folder (`pluginImportDir()`, `src/core/plugin-import-dir.ts`) and never writes `~/.figma-console-mcp/plugin/`, the folder used before 0.6.6. Replies that send a person to open or run the plugin use `PLUGIN_NAME_WITH_OLD` or `PLUGIN_MENU_PATH`, which name the old plugin too
- Plugin files: Figma's loader rejects `code.js` or an inline `ui.html` script containing the word `import` followed by `(`, `//`, `/*`, `<!--` or `-->`, even in a comment (`tests/plugin-assets-parse.test.ts`). `ui.html`'s status model sits between `// window-model:begin` and `// window-model:end`, which tests slice out and run
- Plugin commands: in `code.js`, each command is a function between the `message-handlers` markers (`RENAME_NODE` is `handleRenameNode(msg)`), with a row in `COMMAND_HANDLERS` and one in `COMMAND_KINDS` (`write`, `read` or `window`). When a write settles, the dispatcher calls `figma.commitUndo()` and posts `WRITE_ENDED`, so a handler does neither itself. A handler never calls `figma.getNodeByIdAsync` itself: one that writes uses `getLiveNodeAsync`, and one that reads uses `lookUpNodeAsync`, which also finds a layer that a slot reset brought back (`tests/plugin-node-lookups.test.ts` lists the two exceptions). A script sees Figma's globals and none of the names in `code.js`, so one that the server builds for a layer the caller named looks it up with `lookUpNode` from `LOOK_UP_NODE_SOURCE` (`src/core/deleted-node-script.ts`). A script the server sends that only reads passes `{ readOnly: true }` to `executeCodeViaUI`, so it makes no undo step; never mark a script that came from a caller. Tests run one command through `tests/helpers/plugin-handlers.ts`, the whole of `code.js` through `tests/helpers/whole-plugin.ts`, or the whole window (`ui.html`), alone or joined to `code.js`, through `tests/helpers/whole-window.ts`
- Slots: what counts as a slot is decided by the `slot-nodes` section in `code.js` (`isSlotNode`, `slotsIn`, `ownSlotsIn`), never by `type`, which can be wrong both ways for the rest of a run: a frame bound to a `SLOT` property still reads `FRAME`, and a slot whose property was deleted still reads `SLOT`. New handlers use those helpers, and `liveChildren` for what's in a slot and `parentOf` for what a layer in one is in: after a reset, `children` can hold removed nodes where live layers are, and `.parent` throws on a layer inside one of those. `cameBack` keeps the live ones that a search gave, by the ID each had then. Before removing what `liveChildren` gives, ask `knowsAllChildren`: when the search and the list don't agree, it isn't all. Never empty a slot before `resetSlot()`: in a component that hugs, the instance then stops following its main component's size. In an instance, work on the object the search gives (`asSlot`), not on the one a look-up by ID gives, which can be out of date. An edit in a slot gives what's in it other IDs, so whether a slot is an instance's own goes by `isOwnSlot`, never by comparing IDs. `tests/helpers/fake-slots.ts` models Figma's slots, and `tests/helpers/joined-tools.ts` runs the real tools over both plugin files (`tests/plugin-slots.test.ts` uses both), reading each call through the tool's real input schema
- Variants: new code reads a variant's name through the `component-sets` section in `code.js` (`variantValues`, a `Map`, or `null` for a name Figma can't read), compares those values whole, and never searches the name's text: "S" is in `Size=Small`. `readState(property, value)` reads the states from one property: `Error=False` and `State=No error` show none, and `Enabled=False` is disabled. Two older reads still search names themselves: the lint's focus check, and the audit's guess whether a component is interactive. `set.defaultVariant` is Figma's own choice, the top-left variant, and not always the first layer. `neutralFinder(set)` gives the variant a state is compared with, or `null` when there's none, and `restingFinder(set)` does it for what a variant looks like at rest: with a `State` property, `Type=Danger, State=Default` is at rest. Compare colors with the first. `statesOf` and `saysNeutral` read states, `isDisabledVariant` says whether a control is disabled, and `unfocused(set, variant)` gives what a focus variant is compared with. `tests/plugin-components.test.ts` covers creating, deleting, copying and placing
- Text: new code that changes a text's font, size or content uses the `text-format` section in `code.js`. `loadTextFonts` finds and loads the fonts before the first write, or throws; `textParts` gives the parts that look the same throughout, by UTF-16 offset, and one part for an empty text, where Figma's own list is empty. `formatParts` writes only the parts that differ, because writing the same value again takes the text style off. After waiting for fonts, compare `textState` with the one from before: an edit that came in meanwhile stays. `loadFontsForNode` skips a font it can't load, so a write after it can still throw. `tests/helpers/fake-text.ts` models text layers, and says which of Figma's behaviour is assumed (`tests/plugin-text.test.ts` uses it)
- Lint rules: a rule needs its entries in the five lists at the top of `handleLintDesign` in `code.js`, and its name in `src/core/lint-rules.ts`, which the tool's schema takes its names from (`tests/lint-unbound.test.ts` compares them). A rule that a released plugin doesn't know needs a row in `PLUGIN_MINIMUMS`: an older plugin skips it, and the lint reads as clean
- Old plugins: a command that an older plugin would answer with success while it destroys something, leaves something behind or ignores an input needs a row in `PLUGIN_MINIMUMS` (`src/core/plugin-minimums.ts`), added with the change that needs it; `sendCommand` then refuses it before sending. A fake plugin in a test has to report a `forkPluginRevision` for such a command to be sent
- Plugin runtime gotchas: before changing `figma-desktop-bridge/` or writing a Plugin API script for `figma_execute`, load the `figma-plugin-field-notes` skill when it is installed (the plugin runs under `documentAccess: "dynamic-page"`, so the sync lookup, page and style APIs are off limits), and run its `scripts/lint_plugin.py figma-desktop-bridge`. The linter reports two `mixed-font-load` warnings in `code.js` (`CREATE_SHAPE_WITH_TEXT` and `CREATE_TABLE`), and neither fails: the shape and table-cell text was just created, so its `fontName` can't be `figma.mixed`. Before running a Plugin API script through `figma_execute`, check it with toko-atlas: call its `atlas_check` tool when the toko-atlas MCP server is connected, or else pipe the script through `npx toko-atlas check`. Either one checks a script as if it ran under `dynamic-page`. Fix every finding before running the script, except `[deprecated-api]`, which is worth fixing, and `[mixed-font-load]`, which is must-fix unless the text node was just created and isn't a connector's. Every other finding means the script throws or quietly does the wrong thing; the usual ones are `[syntax-error]`, `[unknown-api]`, `[dynamic-page-sync-api]`, `[throws-under-dynamic-page]` and `[variable-method-string-id]` (a variable or collection passed as its ID). For `[needs-load-all-pages]` (a `figma.root.findAll`, `findOne`, `findAllWithCriteria` or `findWidgetNodesByWidgetId` call), `[dynamic-page-unloaded-walk]` (a walk from `figma.root.children` that reads a page's `children` before loading it) and `[documentchange-without-loadall]`, put `await figma.loadAllPagesAsync()` at the top of the script: that one call fixes and clears all three. The bridge loads every page when it starts, but don't count on that having finished. Use `atlas_lookup` (or `npx toko-atlas lookup <figma.a.b>`) to confirm a signature and `atlas_search` (or `npx toko-atlas search <question>`) to find an API or the field-notes entry on how Figma behaves. Search before planning a live check or calling something untested: its results include the live-probed entries, which may already answer it. Name the API in the question when you know it, as in `does setting TextNode.fontSize detach the text style`: a name that `atlas_lookup` resolves comes first among the API results. On `figma-desktop-bridge/` itself, its only known findings are those two `mixed-font-load` warnings. `tests/dynamic-page-guard.test.ts` scans `code.js` and every `src/**/*.ts`, including scripts the server builds as strings, for calls that throw under `dynamic-page`; a line that reads a REST object rather than the Plugin API can carry `// dynamic-page-guard: allow (<reason>)`, and a `code.js` line a server-only release can't change goes in the test's `KNOWN_FINDINGS` list
- Shutdown: without HTTP serving, `main()` exits through `gracefulExit(0)` when stdin closes (`src/core/stdin-lifecycle.ts`, installed after `start()` only if `!isHttpServing()`); with `MCP_HTTP_PORT` serving it keeps running. `registerPortCleanup` keeps one shared listener per signal and re-raises when it's the only one, so SIGTERM ends even a server started without `main()`
- Tools register with `server.registerTool(name, { description, inputSchema: z.object({...}) }, handler)` on MCP SDK v2 (`@modelcontextprotocol/server`); servers are built from `withToolIdentity(McpServer, options)`, which tags replies with `_mcp`, prefixes errors and strips Zod 4's `propertyNames`. Stdio servers are `StdioMcpServer`, which also caps tool results at 8 MB; HTTP servers are the uncapped `IdentifiedMcpServer`. `createRequestServer("stdio" | "http")` picks the class
- Tool annotations: `registerTools` applies `src/core/tool-annotations.ts` to every server. A new tool needs an entry there, or `tests/tool-annotations.test.ts` fails. `update` tools are `destructiveHint: true` (a fork divergence); per-tool exceptions, such as tools a repeat changes again, go in `HINT_OVERRIDES`
- Editor guards: `registerTools` also calls `attachEditorGuards` (`src/core/editor-guards.ts`) after `attachWriteInvalidation`; it refuses the tools in `VARIABLE_TOOLS` when the target file is a FigJam board, which has no `figma.variables`. A new tool that touches `figma.variables` must be added to `VARIABLE_TOOLS`
- Variables and manifest caches: both count invalidations per file (`FileGenerations`, `src/core/file-generations.ts`). A live variable read takes `startedAt = cacheGeneration(cache, key)` before reading and stores through `setCacheIfCurrent` (`src/core/variables-cache.ts`). The design-system manifest is built only by `ensureManifest` (`src/core/manifest-build.ts`) and stored only through `DesignSystemManifestCache.setIfCurrent`, one cache per server. So a read an edit or write overtook is never cached, and a refused store evicts nothing. Edits, connects (`fileConnected`), disconnects and writes invalidate only their file (`invalidateFile` / `invalidate`), wired in `src/core/cache-invalidation.ts`; `writeEnded`, from the plugin's `WRITE_ENDED`, does it on every connected server when a command that can write settles, late ones included; each invalidation ends that file's shared reads. Each tool call carries a record of the files it sent commands to (`src/core/call-context.ts`; `sendCommand` adds the target after a successful send). `registerTools` calls `attachWriteInvalidation`, which wraps every registered tool: when a `create`, `update` or `destructive` tool in `TOOL_KINDS` (`src/core/tool-annotations.ts`), or an unclassified one, settles in any way, both caches are cleared for each recorded file; `read`, `session` and `file` tools clear nothing. Concurrent `REFRESH_VARIABLES` and `GET_LOCAL_COMPONENTS` reads of one file share a bridge call. A tool that writes variables must still call its `onVariableWrite` hook (`figma_execute` calls it after every run, whatever the outcome): inside a tool call it clears the call's files, outside one every file. Every variables-cache entry under a plain file key holds `variables` and `variableCollections` arrays; plugin data goes in only through `desktopVariablesCacheData` and REST data only through `restVariablesCacheData` (both in `src/core/figma-api.ts`), and readers narrow with `isVariablesCacheData` (`src/core/variables-cache.ts`)
- Schema compatibility: No `z.any()` or `z.tuple()` — Gemini requires strictly typed Zod schemas. Zod 4: `z.record` takes two arguments (`z.record(z.string(), valueType)`)
- `tests/snapshots/tools-list.baseline.json` pins the full `tools/list` output and `tests/tools-list-snapshot.test.ts` enforces the Claude/Gemini/consumer schema invariants. After an intended schema change, refresh with `UPDATE_TOOLS_SNAPSHOT=1 npx jest tests/tools-list-snapshot.test.ts` and review the snapshot diff
