# Friendly Terminal Startup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When `npx @muloka/figma-console-mcp` is started in a terminal, show a short banner with Toko Relay's `manifest.json` path and how to import it, a line per plugin connect/disconnect, and hide routine log lines; AI apps' logs stay as they are.

**Architecture:** A pure text module (`src/core/startup-banner.ts`) builds the banner and the connection lines. `src/core/logger.ts` gains the terminal test and the level choice (`warn` in a terminal unless `LOG_LEVEL` is set). `src/local.ts` writes the banner to stderr at the end of `start()`'s binding, and a connection line from the existing `fileConnected`/`fileDisconnected` handlers, only in a terminal.

**Tech Stack:** TypeScript (Node ≥ 18), pino, Jest, `tsx` for spawned test helpers.

**Spec:** `docs/superpowers/specs/2026-12-05-friendly-startup-design.md`

## Global Constraints

- "Terminal" means `process.stdout.isTTY === true`, the same test `createLogger` uses today. Nothing changes when it's false (an AI app started the server).
- The banner and connection lines go to **stderr** (`process.stderr.write`). Nothing new is ever written to stdout: it carries MCP JSON-RPC.
- Log level: `LOG_LEVEL` when set (non-empty) wins everywhere. Otherwise `warn` in a terminal, and the existing default (`info`) elsewhere.
- Plugin and menu names come from `src/core/plugin-name.ts` (`PLUGIN_NAME`). The banner uses `PLUGIN_NAME`, not `PLUGIN_MENU_PATH`/`PLUGIN_NAME_WITH_OLD`: it's first-time setup, where the old name means nothing (CLAUDE.md's rule is for tool replies).
- `figma-desktop-bridge/` is untouched. `tests/snapshots/tools-list.baseline.json` is unchanged.
- Tests that start a server use free ports and `childEnv` (`tests/helpers/raw-stdio.ts`), a temporary `HOME`/`USERPROFILE`/`TMPDIR`, and `testRunMarker()`; they await the child's exit. Never bind 3333 or 9223–9232 on purpose.
- VCS is jj; never raw git. Use `command npm` / `command npx`.

## Review Focus

1. **The WebSocket bridge couldn't start** (every port taken): the banner still prints, and nothing throws because `wsServer` is null. Wiring order in `start()` is the guard; read it.
2. **`MCP_HTTP_PORT` invalid or unset:** the "AI apps can connect" line uses the port the HTTP server actually listens on (`this.mcpHttpPort`), never the env value, so an invalid value prints no URL.
3. **An AI app started the server:** stderr gains nothing (no banner, no connection lines) and the startup info line is still logged. Pinned by Task 12's non-terminal spawn test.
4. **stdout in a terminal:** carries nothing from the banner. Pinned by the terminal spawn test's stdout assertion.
5. **A file with no name in `FILE_INFO`:** the connection line falls back to the file key rather than printing an empty name. Pinned by a unit test.

---

### Task 12: Friendly terminal startup

**Files:**
- Create: `src/core/startup-banner.ts`
- Modify: `src/core/logger.ts` (`createLogger`, ~line 27)
- Modify: `src/local.ts` (`start()`: the banner after `setAdvertisedMcpHttpPort(...)` and before `serveStdio(...)`, ~3700; the `fileConnected`/`fileDisconnected` handlers, ~3668-3677)
- Create: `tests/startup-banner.test.ts`, `tests/helpers/startup-banner-run.ts`
- Modify: `tests/logger.test.ts`
- Docs: `README.md` (the "Sharing one server between clients" section and the `LOG_LEVEL` row in Configuration), `docs/troubleshooting.md` (`LOG_LEVEL` row, ~270), `docs/fork-changes.md` ("## The plugin (Toko Relay)" section), `.notes/UPSTREAM.md` (one row after the `uuuruzyo` row)

**Interfaces:**
- Produces, in `src/core/startup-banner.ts`:
  - `export interface StartupBannerInput { version: string; manifestPath: string | null; platform: NodeJS.Platform; httpPort: number | null }`
  - `export function startupBanner(input: StartupBannerInput): string`
  - `export function connectionLine(event: "connected" | "disconnected", file: { fileKey: string; fileName?: string }): string`
- Produces, in `src/core/logger.ts`:
  - `export function isTerminal(): boolean` (`process.stdout.isTTY === true`; `createLogger` uses it too)
  - `export function resolveLogLevel(envLevel: string | undefined, terminal: boolean, fallback: LogLevel): string` (`envLevel || (terminal ? "warn" : fallback)`)
- Consumes: `PLUGIN_NAME` (`src/core/plugin-name.ts`); `getPluginPath()`, `this.mcpHttpPort`, `SERVER_VERSION` in `src/local.ts`.

- [ ] **Step 1: Write the failing unit tests** in `tests/startup-banner.test.ts`

```ts
const PATH = "/Users/you/.figma-console-mcp/toko-relay/manifest.json";

it("macOS with HTTP: the full banner", () => {
	expect(startupBanner({ version: "0.6.8", manifestPath: PATH, platform: "darwin", httpPort: 3333 })).toBe(
		"\n" +
		"Figma Console MCP 0.6.8 is running.\n" +
		"\n" +
		"First time? In Figma Desktop, choose Plugins → Development → Import plugin from manifest…\n" +
		"and pick this file:\n" +
		`  ${PATH}\n` +
		"The folder is hidden on a Mac: in the file dialog, press Command+Shift+G and paste the path.\n" +
		"\n" +
		"Then run Toko Relay in each file you want to work on: Plugins → Development → Toko Relay.\n" +
		"AI apps can connect at http://localhost:3333/mcp. Leave this window open.\n" +
		"\n",
	);
});
it("not macOS: no Command+Shift+G line", () => {
	for (const platform of ["win32", "linux"] as const)
		expect(startupBanner({ version: "0.6.8", manifestPath: PATH, platform, httpPort: 3333 })).not.toContain("Command+Shift+G");
});
it("without HTTP: no AI-apps line and no 'Leave this window open'", () => {
	const text = startupBanner({ version: "0.6.8", manifestPath: PATH, platform: "darwin", httpPort: null });
	expect(text).not.toContain("AI apps can connect");
	expect(text).not.toContain("Leave this window open");
	expect(text).toContain("Then run Toko Relay in each file you want to work on: Plugins → Development → Toko Relay.\n\n");
});
it("no manifest path: no import block and no Mac line", () => {
	const text = startupBanner({ version: "0.6.8", manifestPath: null, platform: "darwin", httpPort: null });
	expect(text).not.toContain("First time?");
	expect(text).not.toContain("Command+Shift+G");
	expect(text).toContain("Then run Toko Relay");
});
it("connection lines name the file", () => {
	expect(connectionLine("connected", { fileKey: "K1", fileName: "Brand Library" })).toBe("✓ Toko Relay connected: Brand Library\n");
	expect(connectionLine("disconnected", { fileKey: "K1", fileName: "Brand Library" })).toBe("✗ Toko Relay disconnected: Brand Library\n");
});
it("a file with no name falls back to its key", () => {
	expect(connectionLine("connected", { fileKey: "K1", fileName: "" })).toBe("✓ Toko Relay connected: K1\n");
	expect(connectionLine("connected", { fileKey: "K1" })).toBe("✓ Toko Relay connected: K1\n");
});
```

In `tests/logger.test.ts`, add a `describe("resolveLogLevel")`:

```ts
expect(resolveLogLevel(undefined, true, "info")).toBe("warn");
expect(resolveLogLevel(undefined, false, "info")).toBe("info");
expect(resolveLogLevel("", true, "info")).toBe("warn");
expect(resolveLogLevel("info", true, "info")).toBe("info");
expect(resolveLogLevel("debug", false, "info")).toBe("debug");
```

and one wiring test in the existing `describe("createLogger wiring")`, using its `isolateModules` pattern: with `isTTY` true and `LOG_LEVEL` deleted from `process.env` (restore it after), `createLogger("info").level === "warn"`; with `LOG_LEVEL=info` set, `"info"`. Set `NODE_ENV=production` there, as the existing terminal-mode test does, so no pino-pretty worker starts.

- [ ] **Step 2: Run them and see them fail**

Run: `command npx jest tests/startup-banner.test.ts tests/logger.test.ts`
Expected: FAIL (module `../src/core/startup-banner` not found; `resolveLogLevel` not exported).

- [ ] **Step 3: Implement `startupBanner` and `connectionLine`** in `src/core/startup-banner.ts`, and `isTerminal` and `resolveLogLevel` in `src/core/logger.ts`

The banner's exact text is the test above, with `PLUGIN_NAME` interpolated where it says "Toko Relay". `createLogger` uses `isTerminal()` for its existing stdio/terminal branch and `resolveLogLevel(process.env.LOG_LEVEL, isTerminal(), level)` for `level` in both branches.

- [ ] **Step 4: Run the unit tests and see them pass**

Run: `command npx jest tests/startup-banner.test.ts tests/logger.test.ts`
Expected: PASS

- [ ] **Step 5: Write the failing wiring tests**

`tests/helpers/startup-banner-run.ts` (run with `node --import tsx`, like `tests/helpers/start-shutdown-twice.ts`):
1. If `process.argv` includes `--tty`, `Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true })`, **before** importing `../../src/local.js` (the logger reads it at import). Import it with `await import(...)`.
2. `const instance = new LocalFigmaConsoleMCP(); await instance.start();`
3. Emit on the instance's `wsServer`: `fileConnected` then `fileDisconnected`, both with `{ fileKey: "K1", fileName: "Brand Library" }`.
4. `await instance.shutdown();` then write `{"id":0,"done":true}` + newline to stdout and `process.exit(0)` in the write callback.

`tests/startup-banner.test.ts`, a `describe("a started server")` that spawns the helper with `[--import, tsx, HELPER, "--tty" | "--no-tty", testRunMarker()]`, `cwd` the repo root, stdio all piped, env = `childEnv({ HOME: dir, USERPROFILE: dir, TMPDIR: dir, FIGMA_WS_PORT: String(await freePort()), MCP_HTTP_PORT: String(httpPort) })` with `LOG_LEVEL` deleted from the result (`dir` from `mkdtempSync`; copy `freePort` from `tests/stdin-eof-exit.test.ts`). Collect stdout and stderr, await exit (20 s timeout, then SIGKILL and fail).

- **In a terminal:**
  - stderr contains `Figma Console MCP ${version} is running.` (version from `package.json`);
  - stderr contains `join(dir, ".figma-console-mcp", "toko-relay", "manifest.json")`;
  - stderr contains `AI apps can connect at http://localhost:${httpPort}/mcp.`;
  - stderr contains `Command+Shift+G` exactly when `process.platform === "darwin"`;
  - stderr contains `✓ Toko Relay connected: Brand Library` and `✗ Toko Relay disconnected: Brand Library`;
  - stderr does **not** contain `Starting Figma Console MCP` (the info line is hidden);
  - stdout does **not** contain `is running`.
- **Not in a terminal:**
  - stderr does not contain `is running.`, `✓ Toko Relay` or `✗ Toko Relay`;
  - stderr contains `Starting Figma Console MCP` (the info line is still logged as JSON).
- Both: exit code 0.

- [ ] **Step 6: Run them and see them fail**

Run: `command npx jest tests/startup-banner.test.ts -t "a started server"`
Expected: FAIL on the banner and connection-line assertions.

- [ ] **Step 7: Wire it into `src/local.ts`**

- In `start()`, after the `setAdvertisedMcpHttpPort` block and before `serveStdio(...)`: when `isTerminal()`, `process.stderr.write(startupBanner({ version: SERVER_VERSION, manifestPath: this.getPluginPath(), platform: process.platform, httpPort: this.mcpHttpPort ?? null }))`. It doesn't depend on `this.wsServer`.
- In the `fileConnected` / `fileDisconnected` handlers: keep the `logger.info` calls as they are, and when `isTerminal()`, also `process.stderr.write(connectionLine("connected" | "disconnected", data))`.

- [ ] **Step 8: Run the tests and see them pass**

Run: `command npx jest tests/startup-banner.test.ts tests/logger.test.ts`
Expected: PASS

- [ ] **Step 9: Docs**

- `README.md`, "Sharing one server between clients", after the first bash block: `In a terminal it shows a short summary instead of its log: where Toko Relay's \`manifest.json\` is, how to import it, and the address AI apps connect to. \`LOG_LEVEL=info\` shows the full log.`
- `README.md` and `docs/troubleshooting.md`, the `LOG_LEVEL` row's default: `` `info` (`warn` when started in a terminal) ``. Keep each row's existing description.
- `docs/fork-changes.md`, a bullet in "## The plugin (Toko Relay)": `**Setup at a glance.** Started in a terminal, the server shows where the plugin's \`manifest.json\` is and how to import it (with the Command+Shift+G tip on a Mac), then a line each time Toko Relay connects or disconnects in a file. Routine log lines are hidden there; \`LOG_LEVEL=info\` shows them. AI apps' logs don't change.`
- `.notes/UPSTREAM.md`, a row after `uuuruzyo`'s, in the table's format, with this change's ID (`jj log -r @ --no-graph -T 'change_id.short()'`): `feat: a terminal start shows where the plugin's manifest.json is (0.6.8)` | `Fork-authored. New \`src/core/startup-banner.ts\`; \`logger.ts\` gains \`isTerminal\` and \`resolveLogLevel\` (a terminal defaults to \`warn\`); \`start()\` in \`local.ts\` prints the banner and the \`fileConnected\`/\`fileDisconnected\` handlers print a line, in a terminal only. **An upstream change to the startup logging or the logger needs hand-merging**`

- [ ] **Step 10: Verify the whole suite**

Run: `npx tsc --noEmit && command npm run build && command npm test`
Expected: 0 type errors; build succeeds; every suite passes; no "A worker process has failed to exit gracefully" line.

- [ ] **Step 11: Describe the change**

The controller made this change in the stack (before `chore: release 0.6.8`), so run **only** `jj describe`, no `jj new`:

```bash
jj describe -m "feat: a terminal start shows where the plugin's manifest.json is

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```
