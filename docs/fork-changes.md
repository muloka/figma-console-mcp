# What this fork changes

How `@muloka/figma-console-mcp` differs from the upstream `southleft/figma-console-mcp` **v1.36.0** base it started from. For per-release history, see the [GitHub releases](https://github.com/muloka/figma-console-mcp/releases).

## Clients and protocol

- **MCP SDK v2 and Zod 4.** Serves both the 2025-era protocol and `2026-07-28`, on stdio and on `MCP_HTTP_PORT`. Schemas stay Gemini-clean: the `propertyNames` keyword Zod 4 emits for string-keyed records (which Gemini rejects with a 400) is stripped.
- **Shared HTTP server and file targeting.** Streamable HTTP under `MCP_HTTP_PORT` ([upstream #48](https://github.com/southleft/figma-console-mcp/issues/48)), per-call `fileKey` or `fileUrl` on every tool that works on a Design file, with its plugin calls sent only to that file (both screenshot tools name the file when a node isn't in it), verifiable `fileContext`/`resultAnalysis` from `figma_execute`, and held target pins on `figma_navigate`.
- **Hints clients can act on.** Every tool declares MCP `readOnlyHint`, `destructiveHint`, `idempotentHint` and `openWorldHint`.
  - Deletes, `figma_execute`, tools that write local files, and the 18 tools that overwrite values (updates, renames, sets, moves, resizes) are `destructiveHint: true`. Marking overwrite tools destructive is a deliberate difference from upstream: the MCP spec defines `destructiveHint: false` as "only additive updates", and Codex's default `auto` mode runs tools that are neither destructive nor open-world without asking.
  - `figma_set_annotations` (`mode: "append"`), `figma_arrange_component_set`, `figjam_auto_arrange` and `figma_get_design_changes` (`clear: true`) don't claim `idempotentHint`, because repeating them changes the file again or loses data. Clients won't retry them on their own.
- **Stdio result cap.** On stdio, a result over 8 MB comes back as an error saying it was withheld, that any changes in Figma still happened, and how to ask for less. Without the cap, clients such as Claude Code drop the whole connection. HTTP results aren't capped.

## Fresh data

- **Live variable reads.** A variable read that the server's 5-minute cache doesn't answer reads the file live through the plugin. That covers `figma_get_variables`, token export and import, the design-system tools and component docs. Reads right after a write are current, keep `codeSyntax` and come from the file asked for. Aliased tokens report their resolved value and `aliasOf`.
- **Caches cleared per file.** A write clears the cached variables and design-system data of the files it sent commands to as soon as it finishes, whether it succeeded or not. An edit or a plugin disconnect in one file clears only that file. Layer edits made by hand wait for Figma's edit event, which can take about a minute. Figma doesn't report variable edits at all, so pass `refreshCache: true` when a read must be fresh.
- **Safe concurrent reads.** Concurrent variable reads of one file share one plugin read, and the design-system summary, component search, component details and token values share one build per file. A read that a write or edit overtakes is returned but never cached.
- **Library variables.** `figma_get_library_variables` lists the file's subscribed library collections, and `figma_import_library_variable` returns the imported variable's id or a real error.
- **Paging.** `figma_get_variables` honors `page` and `pageSize` with `format: "full"` ([upstream #98](https://github.com/southleft/figma-console-mcp/issues/98)).
- **Slides and FigJam.** Slides decks report their variables like design files. FigJam boards have none: the variable reads answer empty, and the variable write tools refuse with a clear error before anything reaches the plugin.

## Writes that report and clean up

- **Real errors.** Variable, collection and mode writes return the plugin's own error instead of a false success. `figma_get_variables` names each read method that failed, in `causes`. The design-system tools list a failed scan or read in `warnings` instead of answering "not found". Logged errors keep their message and stack trace.
- **Results that say what they lost.** `figma_execute` flags values that came back as `{ id }` only, in `resultAnalysis.strippedValues` and a warning, because Figma nodes, variables and styles can't be sent whole. It adds a note when a Map, Set or Date arrives as `{}`. When a script ran but its return value couldn't be sent, because it held `figma.mixed` or a function, the reply says `scriptRan: true` and not to run it again. The plugin marks which values were Figma's, so an `{ id: node.id }` the script returned on purpose gets no warning. Its description lists the plugin's scripting rules.
- **No half-made changes.** A failed `figma_create_variable` removes the variable it made. `figma_setup_design_tokens` and `figma_create_variable_collection` roll the collection back on a mode-limit failure and report your file's real limit as `planModeLimit`. Setup also rolls back a failed rename of the first mode, and if removing the collection fails, it says so with `rolledBack: false` and the collection's id. The token import does the same for each new collection, in `applyResult.rollbackFailed`. `figjam_create_connector` checks its endpoints first, node and table creation remove a half-made node, and batch creates report by id anything a failed row left behind.
- **Alias objects and checked values.** `figma_update_variable`, `figma_create_variable`, the two batch variable tools and `figma_setup_design_tokens` accept Figma's alias form, `{ "type": "VARIABLE_ALIAS", "id": "VariableID:…" }`. It's the only form `figma_create_variable` takes. In the other tools a `VariableID:` string still aliases; from 0.7.0, one on a `STRING` variable will be stored as literal text. Colors must be valid `#RGB`, `#RGBA`, `#RRGGBB` or `#RRGGBBAA`, and values are escaped so they can't break the script sent to the plugin ([upstream #52](https://github.com/southleft/figma-console-mcp/issues/52)).
- **Arranging touches only its own set.** `figma_arrange_component_set`, and `figma_create_component_set` with `autoArrange`, never remove other sets' containers. A re-run replaces its previous container only if that holds nothing else, and builds the new one first. A set on another page is arranged there without moving your view. A failure before the set moves removes the layers that run created. The set's default variant stays the default.
- **Component sets that fail cleanly.** `figma_create_component_set` checks everything before it changes anything, names Figma can't read included. A set that can't be made leaves the components with their names and no copies. One that was made with errors comes back as an error with its ID.
- **Deletes that keep instances.** `figma_delete_node` doesn't delete a frame, group, section or page with main components in it, because that turns their instances into plain frames on every page. It names the components. `deleteComponents: true` deletes them first, which keeps the instances.
- **Copies of variants.** `figma_clone_node` with `variantName` makes a new variant in the same set, with its property links and slots. A plain copy of a variant comes with a warning that it isn't in the set and lost its links.
- **The variant you asked for.** `figma_instantiate_component` compares variant values whole, so asking for `Size=S` no longer places `Size=Small`. When the set has no such variant, it places the default one and says so. The default variant is the one Figma uses, not the first layer, here and in the parity check and the component docs.
- **Text that changes as asked, or not at all.** `figma_set_text` finds the font before it changes anything, whatever the case and spaces in its name. A style the family doesn't have is refused, with the ones it has, and is no longer replaced by Regular. It writes only what differs, keeps each part's style when only the family is given, and names a text style that the change took off.
- **Sizes that say what they changed.** `figma_resize_node` works without a `height`: a layer keeps its own, and text goes on growing with its content. The reply has the size the layer ended up with, and what the resize did to Fill and Hug. A text child made with only a width grows with its text, and isn't a fixed box.
- **Image and description limits.** An image over 4096 px gets an error that names the limit. `figma_set_description` returns the markdown as Figma kept it, and warns when that differs from what was sent.
- **Annotations that go back in.** `figma_set_annotations` takes what `figma_get_annotations` returned. Figma returns both `label` and `labelMarkdown` but refuses both in a write, so the tool leaves out the plain one.
- **Real time budgets.** Long plugin commands, such as variable refreshes and component scans (300 s) or lint and audit (120 s), are no longer cut off at 30 s ([upstream #94](https://github.com/southleft/figma-console-mcp/issues/94) lineage).

## The plugin (Toko Relay)

- **Its own name and folder.** The plugin is **Toko Relay**, with its own plugin ID (`toko-relay`) and its own folder, `~/.figma-console-mcp/toko-relay/`. While people switch from Figma Desktop Bridge, messages that send you to the plugin give both names.
- **No restart on server start.** The server rewrites the plugin files in its folder only when they changed, for example after an upgrade. Starting a new AI session no longer restarts Toko Relay in every open file.
- **Setup at a glance.** Started in a terminal, the server shows where the plugin's `manifest.json` is and how to import it (with the Command+Shift+G tip on a Mac), then a line each time Toko Relay connects or disconnects in a file. Routine log lines are hidden there; `LOG_LEVEL=info` shows them. AI apps' logs don't change.
- **Localhost only.** No cloud pairing, and its manifest allows network access to `localhost` only.
- **A quiet window.** Two status lines and the last action, real Pause and Resume, an Activity log headed by the plugin and server versions, and one-row Minimize remembered across files and restarts. See the [plugin README](../figma-desktop-bridge/README.md).
- **Update notice.** The plugin reports a fork revision (`FORK_PLUGIN_REVISION`) alongside its vendored `PLUGIN_VERSION` (1.35.0), so the server flags an older plugin even when `PLUGIN_VERSION` hasn't changed.
- **Instance references in deep reads.** `figma_get_component_for_development_deep` reports each instance's main component. Upstream's plugin reads it in a way Figma refuses for plugins that load pages on demand, so every instance came back without one.
- **Lookups that work under `dynamic-page`.** `figma_get_selection` with `verbose: true` returns its details again, with `"MIXED"` for text with mixed styles, and `figma_check_design_parity`'s fix suggestions run. Both used a lookup Figma refuses for plugins that load pages on demand. CI now fails on any such call in the plugin or in a script the server sends or suggests.
- **Blank screenshots that say why.** Figma exports a layer that isn't drawn as a blank image, without an error. `figma_take_screenshot` and `figma_capture_screenshot` add a warning that names what hides it.
- **Scripts that leave no setting behind.** `figma.skipInvisibleInstanceChildren` goes back to its starting value when a script ends, so one script can't hide layers from later commands.
- **Bold text in the contrast check.** The lint compared the weight with a name such as `Bold`, but Figma gives a number, so bold text never counted as large. From weight 700 and 18.66 px, it now needs 3:1.
- **State checks that say what they compared.** The lint's color-only check and the component audit compare a variant that shows a state with the closest neutral one, such as the one of the same size, and name it in `comparedWith`. With no neutral variant they list what they couldn't check, and the audit gives no color score instead of 100. States are read from the words in the variants' values, so `Error=False` isn't an error variant and `Enabled=False` is a disabled one. The audit also finds a focus ring that's a layer of its own, as the lint does.
- **Variant diffs that say what they compared.** `figma_analyze_component_set` compares each variant with the closest resting one, of the same type where there is one, whatever that state is called, and names it in `comparedWith`. Before, it found one only when a state was called `Default`. A hardcoded color that changes is in the diff, under `fillHex`, and so is a color on the variant itself, as most buttons have. A layer that only one of the two variants has, such as a focus ring, is under `addedLayers` or `removedLayers`.
- **Lint rules for borders and spacing.** `hardcoded-stroke-color` and `unbound-dimension` find border colors, padding, spacing, radii and border widths without a variable, and in an instance only what was changed there. They run only when asked for. A misspelled rule name is refused, where it used to give a clean lint.
- **Layers found again after a reset.** After some slot resets, Figma's look-up gives a removed copy of a layer that's still on the canvas. The tools then find the live one through its instance, so such a layer is still listed, read and drawn, and can be painted, renamed, moved or deleted by its ID, also after the slot was edited again. Selected in Figma, it's in `figma_get_selection` too.
- **Steadier connections.** Synchronous-throw handling, socket-identity tracking, a 10 s connect timeout and guarded heartbeats.

## Server and security

- **Cleans up after itself.** The server exits when its client closes stdin, unless it serves `MCP_HTTP_PORT`, and forces the exit after 5 s if a clean shutdown hangs. It clears stale servers with three-way PID checks, so it never stops an unrelated process. It falls back from `::1` to `127.0.0.1` when `localhost` isn't accepting connections.
- **Less exposed.** Upstream's Cloud Mode is removed. The HTTP endpoint refuses requests without an exact loopback `Host` or with a non-loopback `Origin`. See [Security and privacy](security.md).
- **Guards.** CI runs Node 22 and 24, a clean typecheck, a pinned `tools/list` snapshot with schema checks, and Figma's own import-expression scanner on `code.js` and `ui.html`'s inline scripts, so a comment can't break the plugin loader again.

## Relationship to upstream

- **Frozen at upstream v1.36.0.** This fork does not track upstream releases.
- **Selective cherry-picks** (original authorship preserved):
  - v1.38.2: orphan-reaper fix
  - v1.39.0: relay fix that lets `figma_execute`'s `fileContext`/`resultAnalysis` reach the server
  - v1.39.1: plugin-update-banner direction fix
  - v1.41.0: accessibility-scan script isolation (Local Mode), until 0.6.12 removed the scan
  - v1.41.0: exit on stdin EOF and synchronous stdio logging, guarded so an `MCP_HTTP_PORT` daemon keeps serving
  - v2.3.3: held-pin fix
  - v2.5.1: IPv6 loopback fallback
  - v2.x: MCP Apps theming fix, until 0.6.12 removed the MCP Apps
- **Not in this fork:**
  - upstream's Cloud Mode (Cloudflare Workers deployment, remote SSE, OAuth), removed in 0.6.0, and its 2.x feature line;
  - since 0.6.12, the 16 Slides tools (`figma_create_slide`, `figma_list_slides` and the rest). Toko Relay still runs in a Slides deck, where `figma_execute`, `figma_get_text_styles` and the variable tools work;
  - since 0.6.12, the MCP Apps, the Token Browser and the Design System Dashboard, with `ENABLE_MCP_APPS`;
  - since 0.6.12, the HTML accessibility scan (`figma_scan_code_accessibility`). [Security and privacy](security.md#not-in-this-fork) names other ways to run those checks.

  For those, use [southleft/figma-console-mcp](https://github.com/southleft/figma-console-mcp) and its [documentation](https://docs.figma-console-mcp.southleft.com).
