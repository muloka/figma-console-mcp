# @muloka/figma-console-mcp

> An independently maintained fork of [southleft/figma-console-mcp](https://github.com/southleft/figma-console-mcp).

[![npm](https://img.shields.io/npm/v/@muloka/figma-console-mcp)](https://www.npmjs.com/package/@muloka/figma-console-mcp)
[![MCP](https://img.shields.io/badge/MCP-Compatible-blue)](https://modelcontextprotocol.io/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

An MCP server that connects AI agents to **Figma Desktop**: read and write variables and design tokens, components and their properties, nodes, styles, comments, annotations, FigJam boards and Slides decks; diff file versions; audit design-code parity and accessibility; and run Plugin API code — 112 tools in all.

It runs on your machine (**Local Mode**) and talks to Figma through the bundled **Toko Relay** plugin, called Figma Desktop Bridge before 0.6.6. Upstream's Cloud Mode (Cloudflare Workers, remote SSE, OAuth) is not part of this fork — see [Relationship to upstream](#relationship-to-upstream).

**Install with `npx @muloka/figma-console-mcp`.** `npx figma-console-mcp` installs *upstream* instead. This fork is versioned independently on a `0.x` line.

---

## Setup

You need **Node.js 22+**, **Figma Desktop** (not just the web app), and an MCP client (Claude Code, Claude Desktop, Cursor, Windsurf, …).

### 1. Create a Figma personal access token

In Figma, [create a personal access token](https://help.figma.com/hc/en-us/articles/8085703771159-Manage-personal-access-tokens) with these scopes: **File content** (read), **File versions** (read), **Variables** (read; Enterprise plans only, so skip it on other plans: the server reads variables through the plugin on every plan), **Comments** (read and write). Copy it — it starts with `figd_`.

### 2. Add the server to your MCP client

**Claude Code:**

```bash
claude mcp add figma-console -s user -e FIGMA_ACCESS_TOKEN=figd_YOUR_TOKEN -- npx -y @muloka/figma-console-mcp@latest
```

**Claude Desktop, Cursor, Windsurf** (JSON config):

```json
{
  "mcpServers": {
    "figma-console": {
      "command": "npx",
      "args": ["-y", "@muloka/figma-console-mcp@latest"],
      "env": { "FIGMA_ACCESS_TOKEN": "figd_YOUR_TOKEN" }
    }
  }
}
```

| App | macOS | Windows |
|-----|-------|---------|
| Claude Desktop | `~/Library/Application Support/Claude/claude_desktop_config.json` | `%APPDATA%\Claude\claude_desktop_config.json` |
| Cursor | `~/.cursor/mcp.json` | `%USERPROFILE%\.cursor\mcp.json` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` | `%USERPROFILE%\.codeium\windsurf\mcp_config.json` |

Restart the client afterwards.

### 3. Import the plugin

The plugin is called **Toko Relay** in Figma's menus. The server keeps it in its own folder, `~/.figma-console-mcp/toko-relay/`, and refreshes the files on every start. To print the exact path of its `manifest.json`:

```bash
npx @muloka/figma-console-mcp --print-path
```

In Figma Desktop, open a file, then **Plugins → Development → Import plugin from manifest…** and pick that `manifest.json`. On macOS the folder is hidden, so the file dialog won't show it: press **Cmd+Shift+G** in the dialog and paste the path.

Run it from **Plugins → Development → Toko Relay** in each file you want the agent to work in. It scans ports 9223–9232 and connects to your running server on its own. Ask your agent to *"check Figma status"* (`figma_get_status`) to confirm the connection.

**Already using Figma Desktop Bridge?** From 0.6.6 the plugin has its own name and plugin ID, so Figma treats it as a new plugin rather than an update. Import the new folder's `manifest.json` as above, not the old `~/.figma-console-mcp/plugin/` one, then remove the old entry: **Plugins → Development → Manage plugins in development**. Until you switch, the old plugin keeps working and shows an update notice.

### When to re-import the plugin

Figma caches plugin files (`code.js`, `ui.html`) and keeps using its cached copy until you re-import the manifest, even though the server refreshes the files on disk.

- **Re-import when a release says `figma-desktop-bridge/` changed.** Otherwise the new server stays compatible with the plugin you have.
- **The server tells you when a re-import is needed (from 0.6.1).**
  - The plugin's `PLUGIN_VERSION` tracks the upstream lineage it was vendored from (currently 1.35.0), so it never changes for this fork's own plugin edits.
  - The plugin therefore also reports a fork revision. When yours is older than the one the server ships, `figma_get_status` and `figma_diagnose` report `pluginUpdateAvailable`, and the plugin window shows **Plugin update available**.
  - Plugins imported before 0.6.1 don't report a revision, so they're flagged once; re-importing clears it.
- To re-import: **Plugins → Development → Import plugin from manifest…**, then choose the same `manifest.json` again.

---

## Configuration

| Variable | Default | What it does |
|---|---|---|
| `FIGMA_ACCESS_TOKEN` | — | Personal access token for Figma REST calls (file data, versions, comments, images). |
| `MCP_HTTP_PORT` | off | Also serve MCP over Streamable HTTP at `http://localhost:<port>/mcp` — see below. |
| `FIGMA_WS_PORT` | `9223` | Preferred WebSocket port for the plugin. If it's taken (another instance), the server tries the next ports in a 10-port range. |
| `FIGMA_WS_HOST` | `localhost` | Interface the WebSocket server binds. The plugin connection has no authentication, so anyone who can reach this address can drive Figma: keep it on loopback. See [security](https://github.com/muloka/figma-console-mcp/blob/main/docs/security.md#the-plugin-and-its-websocket). |
| `ENABLE_MCP_APPS` | off | `true` registers the two [MCP Apps](#mcp-apps-optional). |
| `LOG_LEVEL` | `info` | Server log level (logs go to stderr). |

### Sharing one server between clients (`MCP_HTTP_PORT`)

stdio only serves the client that started the server. Set `MCP_HTTP_PORT` and the same process also serves MCP over Streamable HTTP, so several local clients can share one plugin connection. Start the server with the variable set, either from a terminal or by adding `MCP_HTTP_PORT` to the `env` of the client that launches it:

```bash
MCP_HTTP_PORT=3333 FIGMA_ACCESS_TOKEN=figd_YOUR_TOKEN npx -y @muloka/figma-console-mcp@latest
```

Then point other clients at the URL:

```bash
claude mcp add --transport http figma-console http://localhost:3333/mcp
```

- **Both MCP protocol eras on one URL.** 2025-era clients (an `initialize` handshake, then one POST per request; the endpoint is stateless and issues no session id) and 2026-07-28 clients (no `initialize`, a per-request `_meta` envelope) both work at `/mcp`. stdio serves both eras too.
- **Loopback only.** It binds `127.0.0.1`. Every request must name an exact loopback `Host` (`localhost:<port>`, `127.0.0.1:<port>` or `[::1]:<port>`) and carry either no `Origin` (non-browser clients) or an `http:`/`https:` loopback one, so web pages can't reach it through DNS rebinding. Anything else gets a 403, whichever protocol era the request uses.
- **Discoverable.** The port is published as `mcpHttpPort` in the instance's port-discovery file and on `GET /`.
- **Outlives its stdio client.** When the client that spawned the server closes stdin, HTTP keeps serving. A server started without `MCP_HTTP_PORT` shuts down when stdin closes.

Upstream later added its own, separate HTTP endpoint under `FIGMA_MCP_HTTP_PORT` (advertised as `mcpHttpUrl`); this fork's `MCP_HTTP_PORT` / `mcpHttpPort` are unchanged.

---

## Working in several files at once

- **`fileKey` targeting.** 31 tools take an optional `fileKey`: `figma_execute`, the variable, collection and mode tools, node editing, component creation and instantiation, `figma_lint_design` and `figma_audit_component_accessibility`. With it, the call runs only in that file, whatever file is active, so several agents can work in different files at the same time. If that file isn't connected, the call is refused, naming the file and listing the connected ones, rather than landing in the active file. Without `fileKey`, a tool runs in the active file, and so do the other write tools, such as the FigJam, Slides and slot tools, `figma_set_instance_properties` and `figma_set_annotations`. Details: [`docs/tools.md`](https://github.com/muloka/figma-console-mcp/blob/main/docs/tools.md#targeting-a-file-filekey).
- **Verifiable targeting.** `figma_execute` results carry `fileContext` (`{ fileName, fileKey }` of the file the code ran in) and `resultAnalysis`. Plugins imported before 0.5.4 don't send them, so a missing `fileContext` means the targeting is unverified.
- **Target pins.** `figma_navigate` with `lock: true` pins the active file. A pinned file that disconnects keeps its pin, so untargeted commands are refused instead of silently going to another file, while explicit `fileKey` calls still reach the other connected files.

---

## Tools

| Area | Tools |
|---|---|
| Status, files & navigation | `figma_get_status`, `figma_diagnose`, `figma_list_open_files`, `figma_navigate`, `figma_reconnect`, `figma_get_selection`, `figma_get_design_changes` |
| Plugin console & screenshots | `figma_get_console_logs`, `figma_watch_console`, `figma_clear_console`, `figma_reload_plugin`, `figma_take_screenshot`, `figma_capture_screenshot` |
| Run Plugin API code | `figma_execute` |
| Variables & design tokens | `figma_get_variables`, `figma_get_token_values`, `figma_create_variable(_collection)`, `figma_update_variable`, `figma_rename_variable`, `figma_delete_variable(_collection)`, `figma_add_mode`, `figma_rename_mode`, `figma_batch_create_variables`, `figma_batch_update_variables`, `figma_setup_design_tokens`, `figma_export_tokens`, `figma_import_tokens` |
| Components | `figma_search_components`, `figma_get_component(_details/_image)`, `figma_get_component_for_development(_deep)`, `figma_analyze_component_set`, `figma_instantiate_component`, `figma_set_instance_properties`, `figma_add/edit/delete_component_property`, `figma_create_component_set`, `figma_arrange_component_set`, `figma_set_description` |
| Nodes | `figma_create_child`, `figma_clone_node`, `figma_delete_node`, `figma_rename_node`, `figma_move_node`, `figma_resize_node`, `figma_set_fills`, `figma_set_image_fill`, `figma_set_strokes`, `figma_set_text` |
| Slots | `figma_create_slot`, `figma_get_slots`, `figma_append_to_slot`, `figma_reset_slot`, `figma_add_slot_property` |
| Design system & libraries | `figma_get_design_system_summary`, `figma_get_design_system_kit`, `figma_get_styles`, `figma_get_file_data`, `figma_get_file_for_plugin`, `figma_get_library_components`, `figma_get_library_component_by_key`, `figma_get_library_variables`, `figma_import_library_variable` |
| Parity, docs & accessibility | `figma_check_design_parity`, `figma_generate_component_doc`, `figma_lint_design`, `figma_audit_component_accessibility`, `figma_scan_code_accessibility` |
| Version history | `figma_get_file_versions`, `figma_get_file_at_version`, `figma_diff_versions`, `figma_get_changes_since_version`, `figma_generate_changelog`, `figma_blame_node` |
| Comments & annotations | `figma_get_comments`, `figma_post_comment`, `figma_delete_comment`, `figma_get_annotations`, `figma_set_annotations`, `figma_get_annotation_categories` |
| FigJam | `figjam_create_sticky`, `figjam_create_stickies`, `figjam_create_connector`, `figjam_create_shape_with_text`, `figjam_create_section`, `figjam_create_table`, `figjam_create_code_block`, `figjam_auto_arrange`, `figjam_get_board_contents`, `figjam_get_connections` |
| Slides | `figma_list_slides`, `figma_get_slide_content`, `figma_get_slide_grid`, `figma_create_slide`, `figma_delete_slide`, `figma_duplicate_slide`, `figma_reorder_slides`, `figma_focus_slide`, `figma_get_focused_slide`, `figma_skip_slide`, `figma_add_text_to_slide`, `figma_add_shape_to_slide`, `figma_set_slide_background`, `figma_get/set_slide_transition`, `figma_get_text_styles`, `figma_set_slides_view_mode` |

Every tool's input schema is a plain `type: "object"` with no top-level `anyOf`/`oneOf`/`allOf`/`$ref`, and contains no `propertyNames`, tuples or untyped (`z.any()`) nodes, so it is accepted by Claude and by Gemini-based clients alike. JSON replies are tagged with `_mcp: "figma-console-mcp"` and errors a tool throws are prefixed `[figma-console-mcp]`, so an agent running several Figma MCP servers can tell which one answered. (Plain-text replies, and the SDK's own errors for invalid arguments or an unknown tool, carry no tag.)

Full reference: [`docs/tools.md`](https://github.com/muloka/figma-console-mcp/blob/main/docs/tools.md).

### MCP Apps (optional)

With `ENABLE_MCP_APPS=true`, hosts that support [MCP Apps](https://github.com/modelcontextprotocol/ext-apps) can render two interactive views: a **Token Browser** (`figma_browse_tokens`) and a **Design System Dashboard** (`figma_audit_design_system`).

---

## Documentation

- [Setup guide](https://github.com/muloka/figma-console-mcp/blob/main/docs/setup.md): every client, including VS Code (GitHub Copilot), OpenAI Codex and running from a Git checkout
- [Troubleshooting](https://github.com/muloka/figma-console-mcp/blob/main/docs/troubleshooting.md)
- [Tool reference](https://github.com/muloka/figma-console-mcp/blob/main/docs/tools.md)
- [The Toko Relay plugin](https://github.com/muloka/figma-console-mcp/blob/main/figma-desktop-bridge/README.md): its window, Pause and the activity log
- [Use cases](https://github.com/muloka/figma-console-mcp/blob/main/docs/use-cases.md)
- [Security and privacy](https://github.com/muloka/figma-console-mcp/blob/main/docs/security.md): what it connects to, your token and `figma_execute`. To report a vulnerability, see the [security policy](https://github.com/muloka/figma-console-mcp/blob/main/SECURITY.md).

---

## What this fork changes

How this fork differs from the upstream v1.36.0 it started from. Each release's own changes are in the [release notes](https://github.com/muloka/figma-console-mcp/releases).

**Clients and protocol**

- **MCP SDK v2 and Zod 4.** Serves both the 2025-era protocol and 2026-07-28, on stdio and on `MCP_HTTP_PORT`. Schemas stay Gemini-clean: the `propertyNames` keyword Zod 4 emits for string-keyed records, which Gemini rejects with a 400, is stripped.
- **A shared HTTP server and file targeting.** `MCP_HTTP_PORT` ([upstream #48](https://github.com/southleft/figma-console-mcp/issues/48)), `fileKey` and target pins, described above.
- **Hints clients can act on.** Every tool declares MCP's read-only, destructive, idempotent and open-world hints.
  - Deletes, `figma_execute`, tools that write local files, and the 22 tools that overwrite values (updates, renames, sets, moves, resizes) are `destructiveHint: true`. The overwrite tools are a deliberate difference from upstream: the MCP spec defines `destructiveHint: false` as "only additive updates", and Codex's default `auto` mode runs tools that are neither destructive nor open-world without asking.
  - `figma_set_annotations` (`mode: "append"`), `figma_arrange_component_set`, `figjam_auto_arrange` and `figma_get_design_changes` (`clear: true`) don't claim `idempotentHint`, because repeating them changes the file again or loses data. Clients won't retry them on their own.
- **Stdio result cap.** On stdio, a result over 8 MB comes back as an error saying it was withheld, that any changes in Figma still happened, and how to ask for less. Without the cap, clients such as Claude Code drop the whole connection. HTTP results aren't capped.

**Fresh data**

- **Live variable reads.** A variable read that the server's 5-minute cache doesn't answer reads the file live through the plugin. That covers `figma_get_variables`, token export and import, the design-system tools, component docs and the MCP Apps. Reads right after a write are current, keep `codeSyntax` and come from the file asked for. Aliased tokens report their resolved value and `aliasOf`.
- **Caches cleared per file.** A write clears the cached variables and design-system data of the files it sent commands to as soon as it finishes, whether it succeeded or not. An edit or a plugin disconnect in one file clears only that file. Edits made by hand wait for Figma's edit event, which can take about a minute, and Figma doesn't report every variable edit, so pass `refreshCache: true` when a read must be fresh.
- **Safe concurrent reads.** Concurrent variable reads of one file share one plugin read, and the design-system summary, component search, component details and token values share one build per file. A read that a write or edit overtakes is returned but never cached.
- **Library variables.** `figma_get_library_variables` lists the file's subscribed library collections, and `figma_import_library_variable` returns the imported variable's id or a real error.
- **Paging.** `figma_get_variables` honors `page` and `pageSize` with `format: "full"` ([upstream #98](https://github.com/southleft/figma-console-mcp/issues/98)).

**Writes that report and clean up**

- **Real errors.** Variable, collection and mode writes return the plugin's own error instead of a false success. `figma_get_variables` names each read method that failed, in `causes`. The design-system tools list a failed scan or read in `warnings` instead of answering "not found". Logged errors keep their message and stack trace.
- **No half-made changes.** A failed `figma_create_variable` removes the variable it made. `figma_setup_design_tokens` and `figma_create_variable_collection` roll the collection back on a mode-limit failure and report your file's real limit as `planModeLimit`. `figma_create_connector` checks its endpoints first, node, slide-text and table creation remove a half-made node, and batch creates report by id anything a failed row left behind.
- **Alias objects and checked values.** `figma_update_variable`, `figma_create_variable`, the two batch variable tools and `figma_setup_design_tokens` accept Figma's alias form, `{ "type": "VARIABLE_ALIAS", "id": "VariableID:…" }`. It's the only form `figma_create_variable` takes. In the other tools a `VariableID:` string still aliases; from 0.7.0, one on a STRING variable will be stored as literal text. Colors must be valid `#RGB`, `#RGBA`, `#RRGGBB` or `#RRGGBBAA`, and values are escaped so they can't break the script sent to the plugin ([upstream #52](https://github.com/southleft/figma-console-mcp/issues/52)).
- **Arranging touches only its own set.** `figma_arrange_component_set`, and `figma_create_component_set` with `autoArrange`, never remove other sets' containers. A re-run replaces its previous container only if that holds nothing else, and builds the new one first. A set on another page is arranged there without moving your view. A failure before the set moves removes the layers that run created.
- **Real time budgets.** Long plugin commands, such as variable refreshes and component scans (300 s) or lint and audit (120 s), are no longer cut off at 30 s ([upstream #94](https://github.com/southleft/figma-console-mcp/issues/94) lineage).

**The plugin**

- **Its own name.** The plugin is **Toko Relay**, with its own plugin ID and its own folder, `~/.figma-console-mcp/toko-relay/`. While people switch, messages that send you to the plugin give both names.
- **Localhost only.** No cloud pairing, and its manifest allows network access to localhost only.
- **A quiet window.** Status and the last action, Pause and Resume, an Activity log headed by the plugin and server versions, and Minimize. See the [plugin README](https://github.com/muloka/figma-console-mcp/blob/main/figma-desktop-bridge/README.md).
- **Update notice.** The plugin reports a fork revision, so the server flags an older one (see [When to re-import the plugin](#when-to-re-import-the-plugin)).
- **Steadier connections.** Synchronous-throw handling, socket-identity tracking, a 10 s connect timeout and guarded heartbeats.

**Server and security**

- **Cleans up after itself.** The server exits when its client closes stdin, unless it serves `MCP_HTTP_PORT`, and forces the exit if a clean shutdown hangs. It clears stale servers with three-way PID checks, so it never stops an unrelated process. It falls back from `::1` to `127.0.0.1` when `localhost` isn't accepting connections.
- **Less exposed.** Upstream's Cloud Mode is removed. The HTTP endpoint refuses requests without a loopback `Host` or with a non-loopback `Origin`. The accessibility scan never runs the scripts in the HTML it checks. See [security and privacy](https://github.com/muloka/figma-console-mcp/blob/main/docs/security.md).
- **Guards.** CI runs Node 22 and 24, a clean typecheck, a pinned `tools/list` snapshot with schema checks, and Figma's own import-expression scanner on `code.js` and `ui.html`'s inline scripts, so a comment can't break the plugin loader again.

## Relationship to upstream

- Frozen at the upstream **v1.36.0** base — this fork does **not** track upstream releases.
- Upstream fixes are cherry-picked when they matter to this fork's use cases, with original authorship preserved. So far:
  - v1.38.2: orphan-reaper fix
  - v1.39.0: relay fix that lets `figma_execute`'s `fileContext`/`resultAnalysis` reach the server
  - v1.39.1: plugin-update-banner direction fix
  - v1.41.0: accessibility-scan script isolation (the Local Mode part)
  - v1.41.0: exit on stdin EOF and synchronous stdio logging, guarded so an `MCP_HTTP_PORT` daemon keeps serving
  - v2.3.3: held-pin fix
  - v2.5.1: IPv6 loopback fallback
  - v2.x: MCP Apps theming fix
- **Not in this fork:** upstream's Cloud Mode (Cloudflare Workers deployment, remote SSE, OAuth) and its 2.x feature line. For those, use [southleft/figma-console-mcp](https://github.com/southleft/figma-console-mcp) and its [documentation](https://docs.figma-console-mcp.southleft.com). Since 0.6.6 the plugin no longer carries upstream's cloud pairing option, and its manifest allows network access to localhost only.
- Bugs and requests for this fork go to [this repo's issue tracker](https://github.com/muloka/figma-console-mcp/issues) — please don't file them upstream.
- All credit for the original server and plugin goes to [Southleft](https://github.com/southleft) and the figma-console-mcp contributors. If it's useful to you, consider [sponsoring them](https://github.com/sponsors/southleft).

## Development

```bash
npm ci
npm test               # Jest
npx tsc --noEmit       # typecheck (must be clean)
npm run build          # build:local (server) && build:apps (MCP App bundles)
npm run dev:local      # run the server from source with tsx
```

## License

MIT — see [LICENSE](https://github.com/muloka/figma-console-mcp/blob/main/LICENSE).
