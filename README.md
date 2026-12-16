# @muloka/figma-console-mcp

> An independently maintained, local-only fork of [southleft/figma-console-mcp](https://github.com/southleft/figma-console-mcp).

[![npm](https://img.shields.io/npm/v/@muloka/figma-console-mcp)](https://www.npmjs.com/package/@muloka/figma-console-mcp)
[![MCP](https://img.shields.io/badge/MCP-Compatible-blue)](https://modelcontextprotocol.io/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

Connect AI agents directly to **Figma Desktop**: read and write variables and design tokens, components, slots, nodes, styles, comments, FigJam boards and Slides decks; diff file versions; audit accessibility; and run Plugin API code — 112 tools in all.

```
AI app (stdio or HTTP) ⇄ @muloka/figma-console-mcp ⇄ localhost WebSocket ⇄ Toko Relay plugin ⇄ Figma Desktop
```

**Install with `npx @muloka/figma-console-mcp`.** Unscoped `npx figma-console-mcp` installs *upstream* instead. This fork is versioned independently on a `0.x` line.

## Why this fork

- **Local-only, zero cloud.** Upstream's Cloud Mode (Cloudflare Workers, remote SSE, OAuth, hosted relay) is gone. Everything runs on your machine. The plugin's manifest allows network access to `localhost` only, and the server contacts only Figma, and only for the tools that use your optional token ([network connections](https://github.com/muloka/figma-console-mcp/blob/main/docs/security.md#network-connections)).
- **Built for agentic reliability.** Live per-file variable reads, per-file cache invalidation on writes, rollbacks on partial failure, overwrite tools marked `destructiveHint: true` (so clients like Codex ask before mutating), and schemas accepted by both Claude and Gemini.
- **Multi-client & multi-file.** Share one server across local clients over Streamable HTTP (`MCP_HTTP_PORT`), target specific open files with `fileKey`, and pin the active file with `figma_navigate`.
- **Toko Relay plugin.** Renamed from Figma Desktop Bridge in `0.6.6` with its own plugin ID, a quiet window, one-row minimize, real Pause, an Activity log, and automatic update notices.

Full comparison with upstream v1.36.0: [docs/fork-changes.md](https://github.com/muloka/figma-console-mcp/blob/main/docs/fork-changes.md) · [Release notes](https://github.com/muloka/figma-console-mcp/releases).

---

## Quick start

You need **Node.js 22+**, **Figma Desktop** (not the web app), and an MCP client (Claude Code, Claude Desktop, Cursor, Windsurf, VS Code, Codex, …).

### 1. Add the server to your MCP client

**Claude Code:**

```bash
claude mcp add figma-console -s user -- npx -y @muloka/figma-console-mcp@latest
```

**Claude Desktop, Cursor, Windsurf** (JSON config):

```json
{
  "mcpServers": {
    "figma-console": {
      "command": "npx",
      "args": ["-y", "@muloka/figma-console-mcp@latest"]
    }
  }
}
```

| App | macOS | Windows |
|-----|-------|---------|
| Claude Desktop | `~/Library/Application Support/Claude/claude_desktop_config.json` | `%APPDATA%\Claude\claude_desktop_config.json` |
| Cursor | `~/.cursor/mcp.json` | `%USERPROFILE%\.cursor\mcp.json` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` | `%USERPROFILE%\.codeium\windsurf\mcp_config.json` |

Restart your client afterwards. For VS Code (GitHub Copilot), OpenAI Codex, or running from Git, see the [Setup guide](https://github.com/muloka/figma-console-mcp/blob/main/docs/setup.md).

### 2. Import and run the Toko Relay plugin

The server keeps the plugin files in `~/.figma-console-mcp/toko-relay/` and updates them when they change, for example after an upgrade. Print the exact path to its `manifest.json`:

```bash
npx @muloka/figma-console-mcp --print-path
```

1. In Figma Desktop, open a file and choose **Plugins → Development → Import plugin from manifest…**
2. Select that `manifest.json` (on macOS the folder is hidden — press **Cmd+Shift+G** in the file dialog and paste the path).
3. Run **Plugins → Development → Toko Relay** in each file you want the agent to reach. It scans ports `9223–9232` and connects on its own.
4. Ask your agent to *"check Figma status"* (`figma_get_status`) to confirm the connection.

> **Upgrading from Figma Desktop Bridge?** `0.6.6` gave the plugin its own name and ID — see [Moving from Figma Desktop Bridge](https://github.com/muloka/figma-console-mcp/blob/main/docs/setup.md#moving-from-figma-desktop-bridge). When a future release updates the plugin, the window shows **Plugin update available**; re-import the same `manifest.json` to pick it up.

### 3. Optional: add a Figma personal access token

Variables, component search and details, writes, screenshots, FigJam, Slides, and `figma_execute` work through Toko Relay with **no REST token** and on **any Figma plan**.

Add `FIGMA_ACCESS_TOKEN` to the server's `env` for the tools that read through Figma's REST API: version history, comments, styles, full file data, component images and development specs, the design-system kit, design parity, component docs, library components, and PDF screenshots.

- [Create a token in Figma](https://help.figma.com/hc/en-us/articles/8085703771159-Manage-personal-access-tokens) with **File content** (read), **File versions** (read), **Comments** (read & write), and optionally **Variables** (read, Enterprise only).
- Pass `-e FIGMA_ACCESS_TOKEN=figd_YOUR_TOKEN` (Claude Code) or `"env": { "FIGMA_ACCESS_TOKEN": "figd_YOUR_TOKEN" }` (JSON config). Details: [Step 1 of the Setup guide](https://github.com/muloka/figma-console-mcp/blob/main/docs/setup.md#step-1-get-your-figma-token).

---

## What it can do

| Area | What it covers | Key tools |
|---|---|---|
| **Variables & tokens** | Live variable reads (any plan), batch CRUD, alias objects, DTCG import, export to DTCG, CSS, Tailwind, SCSS and more | `figma_get_variables`, `figma_setup_design_tokens`, `figma_batch_update_variables`, `figma_export_tokens`, `figma_import_tokens` |
| **Components & slots** | Search, visual specs, instantiation, variant sets, auto-arrange, Slots | `figma_get_design_system_kit`, `figma_create_component_set`, `figma_arrange_component_set`, `figma_instantiate_component`, `figma_append_to_slot` |
| **Canvas & layout** | Create, clone, move, resize, rename, fills/strokes/images, text, annotations | `figma_create_child`, `figma_set_fills`, `figma_set_text`, `figma_set_annotations`, `figma_take_screenshot` |
| **Plugin API code** | Run arbitrary Figma Plugin API scripts with live console capture | `figma_execute`, `figma_get_console_logs`, `figma_watch_console` |
| **Audits & parity** | Design linting, component accessibility scorecards, HTML a11y scan, code parity | `figma_lint_design`, `figma_audit_component_accessibility`, `figma_scan_code_accessibility`, `figma_check_design_parity` |
| **Versions & comments** | Version history, structural diffs, node blame, changelogs, comments *(REST token)* | `figma_diff_versions`, `figma_blame_node`, `figma_generate_changelog`, `figma_post_comment` |
| **FigJam & Slides** | Stickies, connectors, shapes, sections, tables, slide decks and transitions | `figjam_create_stickies`, `figjam_create_connector`, `figma_create_slide`, `figma_add_text_to_slide` |
| **Status & files** | Connection diagnostics, open files, selection, target locking | `figma_get_status`, `figma_diagnose`, `figma_list_open_files`, `figma_navigate` |

Try asking:
- *"Export all color variables as CSS custom properties."*
- *"Get the Button component specs and implement it in React using our tokens."*
- *"Create a card component with an image, title, and action button, then screenshot it to check spacing."*

Every tool's input schema is Claude- and Gemini-clean (plain object roots, no `propertyNames`, tuples, or `z.any()`), JSON replies carry `_mcp: "figma-console-mcp"`, and tool errors are prefixed `[figma-console-mcp]`. Full 112-tool reference: [docs/tools.md](https://github.com/muloka/figma-console-mcp/blob/main/docs/tools.md).

With `ENABLE_MCP_APPS=true`, hosts that support [MCP Apps](https://github.com/modelcontextprotocol/ext-apps) also get a Token Browser (`figma_browse_tokens`) and Design System Dashboard (`figma_audit_design_system`).

---

## Multi-client & multi-file

### Sharing one server between clients (`MCP_HTTP_PORT`)

stdio serves only the client that launched the server. Set `MCP_HTTP_PORT` and the same process also serves Streamable HTTP so several local clients share one plugin connection:

```bash
MCP_HTTP_PORT=3333 npx -y @muloka/figma-console-mcp@latest
```

In a terminal it shows a short start screen instead of its log, in the terminal theme's colors: the import steps the first time and after a Toko Relay update, the address AI apps connect to, a line each time Toko Relay connects or disconnects in a file, an alert when an out-of-date Toko Relay connects, and a reminder if nothing connects within 20 seconds. It remembers the Toko Relay version that last connected in `~/.figma-console-mcp/toko-relay-seen.json`. `NO_COLOR` turns the colors off, and `LOG_LEVEL=info` shows the full log.

```bash
claude mcp add --transport http figma-console http://localhost:3333/mcp
```

- Serves both 2025-era (`initialize` + stateless POST) and `2026-07-28` (`_meta` envelope) MCP clients on `/mcp` and on stdio.
- Binds `127.0.0.1` only and returns `403` unless `Host` is an exact loopback address on the right port and `Origin` is absent or loopback (blocks DNS rebinding).
- Advertises `mcpHttpPort` in the server's port-discovery file and on `GET /`, and stays running after its spawning stdio client closes stdin.

### Working in several files at once

- **`fileKey` targeting:** 35 bridge tools (`figma_execute`, variable/collection/mode tools, node editing, component creation/instantiation, `figma_lint_design`, `figma_audit_component_accessibility`, `figma_take_screenshot`, `figma_capture_screenshot`, `figma_import_tokens`, `figma_export_tokens`) take an optional `fileKey` and run only in that file — refusing rather than falling back to another file if it isn't connected (`figma_take_screenshot` may still render that same file through the REST API when a token is set). Other write tools (FigJam, Slides, Slots, `figma_set_instance_properties`, `figma_set_annotations`) target the active file. See [docs/tools.md](https://github.com/muloka/figma-console-mcp/blob/main/docs/tools.md#targeting-a-file-filekey).
- **Verifiable targeting & pins:** `figma_execute` returns `fileContext` (`{ fileName, fileKey }`) and `resultAnalysis`. `figma_navigate` with `lock: true` pins the active file so untargeted commands never drift if another file connects or disconnects.

---

## Configuration

| Variable | Default | What it does |
|---|---|---|
| `FIGMA_ACCESS_TOKEN` | — | Optional. Figma personal access token for REST tools (version history, comments, file data, REST image fallback). |
| `MCP_HTTP_PORT` | off | Also serve MCP over Streamable HTTP at `http://localhost:<port>/mcp`. |
| `FIGMA_WS_PORT` | `9223` | Preferred plugin WebSocket port (falls back across `9223–9232`). |
| `FIGMA_WS_HOST` | `localhost` | Interface the WebSocket server binds. The plugin WebSocket has no auth — keep it on loopback. See [security](https://github.com/muloka/figma-console-mcp/blob/main/docs/security.md#the-plugin-and-its-websocket). |
| `ENABLE_MCP_APPS` | off | Set to `true` to register the two optional MCP App views. |
| `LOG_LEVEL` | `info` (`warn` when started in a terminal) | Server log level (`trace`–`fatal`; logs go to stderr). |

---

## Documentation

- [Setup guide](https://github.com/muloka/figma-console-mcp/blob/main/docs/setup.md) — Claude, Cursor, Windsurf, VS Code (Copilot), OpenAI Codex, Local Git, and migrating from Figma Desktop Bridge
- [Toko Relay plugin README](https://github.com/muloka/figma-console-mcp/blob/main/figma-desktop-bridge/README.md) — plugin window states, Pause, Activity log, and plugin development
- [Tool reference](https://github.com/muloka/figma-console-mcp/blob/main/docs/tools.md) — all 112 tools and `fileKey` targeting
- [Troubleshooting](https://github.com/muloka/figma-console-mcp/blob/main/docs/troubleshooting.md) — connection recovery, stale servers, Docker, and logs
- [Use cases](https://github.com/muloka/figma-console-mcp/blob/main/docs/use-cases.md) — end-to-end prompt workflows
- [Security and privacy](https://github.com/muloka/figma-console-mcp/blob/main/docs/security.md) & [Security policy](https://github.com/muloka/figma-console-mcp/blob/main/SECURITY.md) — network connections, data flow, `figma_execute`, and vulnerability reporting
- [What this fork changes](https://github.com/muloka/figma-console-mcp/blob/main/docs/fork-changes.md) — full delta from upstream v1.36.0 and cherry-pick log

---

## Upstream, development & license

This fork is frozen at upstream **v1.36.0** with selective cherry-picks and does not track upstream's Cloud Mode or 2.x line (for those, see [southleft/figma-console-mcp](https://github.com/southleft/figma-console-mcp)). File bugs and requests for this fork in [this repo's issue tracker](https://github.com/muloka/figma-console-mcp/issues), not upstream. Credit for the original server and plugin goes to [Southleft](https://github.com/southleft) and contributors ([sponsor upstream](https://github.com/sponsors/southleft)).

```bash
npm ci
npm test               # Jest
npx tsc --noEmit       # typecheck
npm run build          # build:local (server) && build:apps (MCP App bundles)
npm run dev:local      # run from source with tsx
```

MIT — see [LICENSE](https://github.com/muloka/figma-console-mcp/blob/main/LICENSE).
