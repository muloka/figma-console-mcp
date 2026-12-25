# Technical architecture

How `@muloka/figma-console-mcp` connects AI clients to Figma Desktop, routes commands across open files, manages caches and concurrent reads, and cleans up server processes.

The plugin is **Toko Relay**; its code lives in `figma-desktop-bridge/`. For data flow, threat model, and network boundaries, see [Security and privacy](security.md).

---

## System overview

```mermaid
flowchart TB
    AI["AI client(s)"]
    AI -->|"stdio, or HTTP :MCP_HTTP_PORT"| SERVER["Local MCP server (src/local.ts)"]

    SERVER -->|"HTTPS + FIGMA_ACCESS_TOKEN (optional)"| API["Figma REST API (api.figma.com)"]
    SERVER -->|"WebSocket + GET /health (localhost:9223–9232)"| UI["Plugin UI iframe (ui.html, Chromium)"]
    UI <-->|"postMessage"| CODE["Plugin worker (code.js, QuickJS)"]
    CODE -->|"figma.* Plugin API"| FILE["Open Figma file"]
```

One local Node.js process (`src/local.ts`) serves MCP clients over **stdio** (and optionally Streamable HTTP on `127.0.0.1:<MCP_HTTP_PORT>`), hosts a local WebSocket + `/health` server for the plugin, and lazily creates a Figma REST API client (`src/core/figma-api.ts`) only when a REST-backed tool runs.

---

## Two-thread plugin (`figma-desktop-bridge/`)

Figma splits every plugin into two isolated runtimes, which shapes the bridge design:

- **Plugin UI (`ui.html`, ~120 KB, Chromium iframe):** owns network access (`WebSocket` and `fetch` to `localhost:9223–9232`), the `/health` server discovery loop, the status/Pause/Activity/Minimize window, and browser-only APIs such as `atob()` for decoding base64 image fills before sending byte arrays to the worker.
- **Plugin worker (`code.js`, QuickJS sandbox):** runs all `figma.*` Plugin API calls, listens for `documentchange`, `selectionchange`, and `currentpagechange`, intercepts `console.*` to forward logs as `CONSOLE_CAPTURE`, and persists the window's minimized preference in `figma.clientStorage`.

### Wire protocol & timeout propagation

1. **Server → `ui.html` (WebSocket):** `{ id, method, params, timeoutMs, app }`. `app` is the name of the AI app that made the tool call (`src/core/client-app.ts`), left out when it gave none; the plugin's Activity log labels commands with it. Every command carries its real server-side budget (`timeoutMs`) so long operations — such as 300 s variable/component scans (302 s on the server), 120 s lint/audit runs, or variant-scaled component-set builds — aren't cut off at a fixed 30 s default. Each command's server budget is the plugin's own budget for it plus 2 s (default 17 s against the plugin's 15 s), so the plugin's reply, Figma's own error or the plugin's time-out arrives first; `tests/command-timeouts.test.ts` enforces it.
2. **`ui.html` → `code.js` (`postMessage`):** correlates requests by `requestId` and races the worker against `timeoutMs + 5 s` so method-specific worker timeouts fire first.
3. **`code.js` → `ui.html` → Server:** returns `{ id, result }` or `{ id, error }` (forwarding `resultAnalysis` and `fileContext` on `EXECUTE_CODE`).
4. **Unsolicited plugin events:** `FILE_INFO`, `VARIABLES_DATA`, `DOCUMENT_CHANGE`, `METADATA_CHANGE`, `CONSOLE_CAPTURE`, `SELECTION_CHANGE`, `PAGE_CHANGE`, and `WRITE_ENDED` broadcast to every connected MCP server. `WRITE_ENDED` says that a command that can change the file has settled, also when it settles after its time limit.

### Distribution & version handshake

- On startup (and on `--print-path`), `src/core/plugin-import-dir.ts` copies `manifest.json`, `code.js`, and `ui.html` into `~/.figma-console-mcp/toko-relay/` alongside a `.version` file so users have a stable path across npm updates. (It never touches `~/.figma-console-mcp/plugin/`, the pre-0.6.6 folder.)
- Because Figma caches plugin files at the application level, updating the plugin requires re-importing `manifest.json`.
- `code.js` reports both `PLUGIN_VERSION` (upstream lineage, `1.35.0`) and `FORK_PLUGIN_REVISION` in `FILE_INFO`. When a connected plugin's revision is older than the bundled `code.js`, the server pushes `PLUGIN_UPDATE_AVAILABLE` to the plugin window and flags `pluginUpdateAvailable` in `figma_get_status` and `figma_diagnose`.
- A command the running plugin is too old for is refused before it's sent. `sendCommand` checks it against `PLUGIN_MINIMUMS` (`src/core/plugin-minimums.ts`), using the revision of the file it goes to; a plugin that reports none counts as revision 0. A command earns a row when an older plugin would destroy something, leave something behind or ignore an input, and still answer with success.
- `code.js` calls `figma.commitUndo()` when a command that can change the file settles, so each is its own undo step. `COMMAND_KINDS` says which commands those are, and a script the server marks `readOnly` isn't one.

---

## MCP serving & tool pipeline

### Dual-era transports (`src/local.ts`, `src/core/http-request-guard.ts`)

- Both **stdio** and **`MCP_HTTP_PORT`** serve 2025-era MCP clients (`initialize` + stateless POST) and `2026-07-28` clients (no `initialize`, per-request `_meta` envelope) on the same endpoint (`/mcp`).
- `MCP_HTTP_PORT` binds `127.0.0.1` only. `src/core/http-request-guard.ts` rejects any request without an exact loopback `Host` (`localhost:<port>`, `127.0.0.1:<port>`, or `[::1]:<port>`) or with a non-loopback `Origin` (`403`), and `createRequestServer("http")` creates a fresh `McpServer` per request sharing the same bridge and caches.

### Registration wrappers

Every registered tool passes through three centralized layers at startup:

1. **Identity, schemas & stdio cap (`src/core/identity.ts`):**
   - `IdentifiedMcpServer` strips Zod 4's `propertyNames: { type: "string" }` keyword from string-keyed records (which Gemini rejects with HTTP 400), stamps JSON replies with `_mcp: "figma-console-mcp"`, and prefixes thrown tool errors with `[figma-console-mcp]`.
   - `StdioMcpServer` adds an 8 MB response cap (`MAX_TOOL_RESPONSE_BYTES`) on stdio so oversized payloads return an actionable error instead of breaking the stdio pipe. HTTP responses are uncapped.
2. **Annotations (`src/core/tool-annotations.ts`):**
   - One central table (`TOOL_KINDS`) assigns `readOnlyHint`, `destructiveHint`, `idempotentHint`, and `openWorldHint` to every tool (`tests/tool-annotations.test.ts` fails if any registered tool is unclassified).
   - Overwrite (`update`) tools are marked `destructiveHint: true` alongside deletes, file writers, and `figma_execute`, so clients such as Codex prompt before mutating data. Four non-idempotent tools override `idempotentHint: false` in `HINT_OVERRIDES`.
3. **Write invalidation (`src/core/cache-invalidation.ts`, `src/core/call-context.ts`):**
   - `attachWriteInvalidation` wraps every tool whose kind isn't `read`, `session`, or `file` inside an `AsyncLocalStorage` record (`runInToolCall`).
   - Whenever the WebSocket bridge sends a command, it calls `recordCommandTarget(fileKey)`. In `finally`, the wrapper invalidates caches only for the file(s) that call reached — whether the call succeeded, returned an error, or threw.

### Tool transport split

| Area | Primary path | Notes |
|---|---|---|
| Status, console, selection, design changes, `figma_execute` | Plugin WebSocket | No REST token needed |
| Variable reads & token export/import | Plugin WebSocket | `figma_get_variables` falls back to REST (Enterprise only) if disconnected |
| All write tools (variables, nodes, components, slots, FigJam) | Plugin WebSocket | No REST token needed |
| Screenshots (`figma_take_screenshot`, `figma_capture_screenshot`) | Plugin WebSocket | `figma_take_screenshot` uses REST for PDF, and when a REST token is set and the plugin can't capture from the target file (not connected there, or the capture fails for a reason other than a missing node) |
| Component search & details (design-system manifest) | Plugin WebSocket | Built from live plugin variable & component scans |
| Styles, file data, versions, comments, component images/dev specs, design-system kit, parity, component docs, library components | Figma REST API | Requires `FIGMA_ACCESS_TOKEN` (`src/core/figma-api.ts`) |

**REST endpoints used (`src/core/figma-api.ts`):**
`/v1/files/:key`, `/v1/files/:key/nodes`, `/v1/files/:key/styles`, `/v1/files/:key/components`, `/v1/files/:key/component_sets`, `/v1/components/:key`, `/v1/component_sets/:key`, `/v1/files/:key/variables/local`, `/v1/files/:key/variables/published`, `/v1/files/:key/versions`, `/v1/files/:key/comments` (`GET`/`POST`/`DELETE`), and `/v1/images/:key`.

---

## Multi-file routing & targeting

`FigmaWebSocketServer` (`src/core/websocket-server.ts`) tracks one WebSocket entry per open Figma file, keyed by `fileKey` from the plugin's `FILE_INFO` handshake. `WebSocketConnector` (`src/core/websocket-connector.ts`) adapts it to the `IFigmaConnector` interface (`src/core/figma-connector.ts`).

- **Active file & target pins:** Untargeted commands go to the active file (following the most recently connected or interacted file). Calling `figma_navigate` with `lock: true` pins that file; if a pinned file disconnects, the pin is held so untargeted commands are refused instead of silently routing to another open file.
- **Explicit `fileKey` targeting:** The 31 tools registered in `src/core/write-tools.ts` (including `figma_execute`, variable/collection/mode tools, node editing, component creation/instantiation, `figma_lint_design`, and `figma_audit_component_accessibility`), plus the two screenshot tools `figma_take_screenshot` and `figma_capture_screenshot`, accept an optional `fileKey` and bind a connector directly to that file — refusing with the list of connected files if it isn't open. The one exception: with a REST token, `figma_take_screenshot` renders that file through REST instead.
- **Verification:** `figma_execute` returns `fileContext` (`{ fileName, fileKey }`) alongside `resultAnalysis` so callers can confirm which file executed the code.

---

## Caching, concurrency & console buffer

All caches live in memory and clear when the server exits:

- **Per-file generational caches (`src/core/variables-cache.ts`, `src/core/design-system-manifest.ts`, `src/core/file-generations.ts`):**
  - Variables and design-system manifests are cached per `fileKey` with a 5-minute TTL.
  - Each file has a monotonic generation counter. A live read captures `cacheGeneration(cache, fileKey)` before querying the plugin and stores through `setCacheIfCurrent`. If a write, edit, or disconnect bumps that file's generation while the read is in flight, the read still returns to its caller without becoming the cached entry.
- **Coalesced reads (`sharedReads`, `src/core/manifest-build.ts`):**
  - Concurrent variable reads or component scans for the same file share one in-flight plugin command (`FigmaWebSocketServer.sharedReads`). Any invalidation calls `forgetSharedReads(fileKey)` so reads starting after a write never join a pre-write call.
  - Design-system manifest builds (`src/core/manifest-build.ts`) pin both their variable read and component scan to the `fileKey` active when the build started, preventing cross-file mixing if the user switches files mid-build.
- **Invalidation triggers (`src/core/cache-invalidation.ts`):**
  1. Every non-read tool call settling (`attachWriteInvalidation`), scoped to the file(s) it touched.
  2. `DOCUMENT_CHANGE` events from `code.js` on node or style edits. Figma has no event for variable changes as such; they reach the server only as node changes, so a hand edit to a variable may not clear the cache. `refreshCache: true` bypasses it.
  3. `writeEnded`, from the plugin's `WRITE_ENDED`: a command that can change the file has settled, whichever server sent it. This also catches a script that goes on writing after its time limit, and another app's writes to variables, which make no `DOCUMENT_CHANGE`.
  4. `fileDisconnected` when a plugin closes or drops, and `fileConnected` when one connects: the file may have changed while nothing was listening.
- **Console buffer:** `FigmaWebSocketServer` keeps the latest 1000 `CONSOLE_CAPTURE` entries per connected file (truncated to 1000 characters per message).

---

## Process lifecycle & port discovery

- **Multi-instance ports (`src/core/port-discovery.ts`):** Each server binds the first free port in `9223–9232` (starting from `FIGMA_WS_PORT`; `websocket-server.ts` falls back from `::1` to `127.0.0.1` when IPv6 loopback doesn't accept connections) and writes `figma-console-mcp-<port>.json` to `os.tmpdir()` with PID, start time, optional `mcpHttpPort`, and a 30-second `lastSeen` heartbeat.
- **Stale server cleanup:** On startup and every 5 minutes, servers reap dead or unresponsive siblings holding ports in `9223–9232` using three-way PID verification and a `localhost:<port>/health` probe (`SIGTERM`, then `SIGKILL` after 400 ms). Healthy servers aren't treated as stale; the lone exception is full-range eviction (when all 10 ports are taken, a new server stops the oldest instance running for at least 2 minutes).
- **Stdin EOF shutdown (`src/core/stdin-lifecycle.ts`):** Without `MCP_HTTP_PORT`, closing stdin triggers a clean shutdown (close bridge, remove port file, exit 0) with a 5-second force-exit timer. With `MCP_HTTP_PORT`, the server keeps serving HTTP after stdin closes.
- **Plugin discovery (`ui.html`):** On open, the plugin runs a fast WebSocket scan across `9223–9232`, then polls `GET http://localhost:<port>/health` every 3 s while disconnected (10 s while connected) and attaches to every running server at once.

---

## Project structure & development

```
figma-console-mcp/
├── src/
│   ├── local.ts                         # Entrypoint, stdio + HTTP MCP server, tool wiring
│   └── core/
│       ├── websocket-server.ts          # Multi-file WS server, /health, sharedReads, console buffer
│       ├── websocket-connector.ts       # IFigmaConnector implementation over WebSocket
│       ├── figma-connector.ts           # Connector interface
│       ├── figma-api.ts                 # Lazy Figma REST API client
│       ├── port-discovery.ts            # Port allocation, heartbeats, stale-process reaper
│       ├── http-request-guard.ts        # Loopback Host/Origin guard for MCP_HTTP_PORT
│       ├── stdin-lifecycle.ts           # Exit on stdin EOF (when HTTP isn't serving)
│       ├── identity.ts                  # _mcp tags, error prefix, Zod 4 schema fix, 8 MB stdio cap
│       ├── tool-annotations.ts          # Central MCP hint classification table
│       ├── call-context.ts              # AsyncLocalStorage per-call fileKey tracking
│       ├── cache-invalidation.ts        # Event- and write-driven cache invalidation
│       ├── variables-cache.ts           # Generational per-file variables cache
│       ├── design-system-manifest.ts    # Per-file design-system manifest cache
│       ├── manifest-build.ts            # Single-flight file-pinned manifest builder
│       ├── file-generations.ts          # Per-file monotonic generation counters
│       ├── plugin-import-dir.ts         # Syncs plugin assets to ~/.figma-console-mcp/toko-relay/
│       ├── plugin-name.ts               # Plugin display name and folder constants
│       └── *-tools.ts / tokens/ / diff/ # Tool registrations (95 tools)
├── figma-desktop-bridge/
│   ├── manifest.json                    # Toko Relay manifest (localhost-only networkAccess)
│   ├── code.js                          # Plugin worker (Figma Plugin API, QuickJS)
│   ├── ui.html                          # Plugin window + WebSocket client (Chromium)
│   └── README.md                        # Plugin-specific guide
├── docs/                                # Setup, troubleshooting, security, tools, fork changes
└── tests/                               # Jest suites (including plugin-asset & revision guards)
```

```bash
npm ci
npm test               # Jest test suite
npx tsc --noEmit       # TypeScript check
npm run build:local    # Compile server to dist/local.js
npm run dev:local      # Run server from source with tsx
```
