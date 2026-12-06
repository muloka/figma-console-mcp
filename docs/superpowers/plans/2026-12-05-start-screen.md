# A Friendlier Start Screen Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Figma designer who starts the server in a terminal gets a start screen in their terminal theme's colors. It shows import steps only the first time and after a Toko Relay update, alerts when an out-of-date Toko Relay connects, and reminds them when nothing connects.

**Architecture:** Three small modules:
- `relay-record.ts` remembers the Toko Relay version that last connected, in `~/.figma-console-mcp/toko-relay-seen.json`, and turns it into a start state.
- `start-screen-text.ts` builds every piece of text, styled by `terminal-style.ts`.
- `start-screen.ts` is a small class that writes them at the right moments, including the 20 s reminder.

`local.ts` creates a `StartScreen` in a terminal only, writes the record in any mode, and replaces today's `startup-banner.ts`.

**Tech Stack:** TypeScript (ESM, Node ≥22), Jest with `ts-jest`, Node's `fs`/`os`/`path`, and ANSI escape codes. No new npm package.

**Spec:** `docs/superpowers/specs/2026-12-05-start-screen-design.md`

## Global Constraints

- **Terminal only:** the start screen and the colors appear only when `isTerminal()` (`src/core/logger.ts`) is true. When an AI app starts the server, its stderr gets nothing new.
- **The record:**
  - It's written in any mode, at `~/.figma-console-mcp/toko-relay-seen.json`, with exactly the fields `pluginVersion` and `forkPluginRevision`.
  - It's written only for a connection that reports a non-empty string `pluginVersion`.
  - A write that fails is ignored. A record that's missing or malformed reads as `null`, which means "never connected".
- **Nothing goes to stdout:** it carries the MCP protocol. All screen text goes to `process.stderr`.
- **Colors:**
  - only the terminal's named colors, plus bold and dim: bold `\x1b[1m`…`\x1b[22m`, dim `\x1b[2m`…`\x1b[22m`, green `\x1b[32m`…`\x1b[39m`, yellow `\x1b[33m`…`\x1b[39m`, cyan `\x1b[36m`…`\x1b[39m`
  - only when stderr is a TTY whose `hasColors()` returns true, which follows `NO_COLOR`, `FORCE_COLOR` and `TERM=dumb`
  - without colors, the text and layout are the same
- **No new dependency** in `package.json`.
- **Copy:**
  - The wording, spacing and color placement are exactly those in the tests below, which copy the spec line for line.
  - "Toko Relay" is `PLUGIN_NAME` from `src/core/plugin-name.ts`, in source and in tests.
  - The menu path is `Plugins → Development → ${PLUGIN_NAME}`, as today's banner has it, not `PLUGIN_MENU_PATH`.
- **The Mac tip:** the hidden-folder line `(The folder is hidden: press Command+Shift+G and paste the path.)` appears only when `platform === "darwin"`.
- **The reminder:**
  - It comes `20_000` ms after start, once per run.
  - Only when the plugin bridge started, and never once any file has connected.
  - Its timer is `unref()`'d and cleared by `shutdown()`.
- **Files that stay unchanged:** `figma-desktop-bridge/` and every tool. `tests/snapshots/tools-list.baseline.json` is not touched.
- **VCS:**
  - Use jj only, never git.
  - Each task ends with `jj describe -m "<message>" && jj new`. The message's last line is `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`, after a blank line.
  - No issue references.
- **Checks:** `npx tsc --noEmit` stays at 0 errors. `npm test` passes with no "A worker process has failed to exit gracefully" line.

## Review Focus

1. **A test or tool run writing the record into the person's real home folder.** Only the `fileConnected` handler writes it, and only for a connection that carries a plugin version. Tests that start a real server and emit such a connection must set `HOME` to a temp folder. Pinned in Task 1 (a connection without a version writes nothing) and Task 4 (the helper runs with a temp `HOME`).
2. **Two servers writing the record at once, or a half-written file.** The write goes to a temp file and is renamed into place, and a malformed file reads as "never connected". Pinned in Task 1.
3. **A file with no name.** The connected line, the disconnected line and the update alert show the file key instead. Pinned in Task 2.
4. **`NO_COLOR` set, or stderr sent to a file while stdout is a terminal.** No escape codes. Pinned in Task 2 (`streamHasColors`) and Task 4 (a piped stderr has no `\x1b[`).
5. **Toko Relay connecting before the start screen is written.** A plugin can connect in the gap between the bridge starting and the end of `start()`. Its line follows the start screen, and no reminder comes. Pinned in Task 3.

---

### Task 1: Remember the Toko Relay version that last connected

**Files:**
- Create: `src/core/relay-record.ts`
- Test: `tests/relay-record.test.ts`

**Interfaces:**
- Consumes: `computePluginUpdateAvailable(pluginVersion: string | null, bundledPluginVersion: string, pluginRevision?: number | null, bundledRevision?: number): boolean` from `src/core/websocket-server.ts`.
- Produces:
  - `interface RelayRecord { pluginVersion: string; forkPluginRevision: number | null }`
  - `type StartState = "first" | "update" | "current"`
  - `relayRecordPath(home?: string): string`
  - `readRelayRecord(home?: string): RelayRecord | null`
  - `rememberConnectedRelay(info: { pluginVersion?: string | null; forkPluginRevision?: number | null }, home?: string): void`
  - `startState(record: RelayRecord | null, bundledVersion: string, bundledRevision: number): StartState`

- [ ] **Step 1: Write the failing tests**

```ts
import { mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readRelayRecord, relayRecordPath, rememberConnectedRelay, startState } from "../src/core/relay-record";

const home = () => mkdtempSync(join(tmpdir(), "fcm-relay-"));

describe("the Toko Relay record", () => {
	it("lives in ~/.figma-console-mcp/toko-relay-seen.json", () => {
		expect(relayRecordPath("/h")).toBe(join("/h", ".figma-console-mcp", "toko-relay-seen.json"));
	});

	it("is null when nothing has connected yet", () => {
		expect(readRelayRecord(home())).toBeNull();
	});

	it("keeps both numbers a connection reports, under the names it sends them", () => {
		const h = home();
		rememberConnectedRelay({ pluginVersion: "1.36.0", forkPluginRevision: 3 }, h);
		expect(JSON.parse(readFileSync(relayRecordPath(h), "utf8"))).toEqual({ pluginVersion: "1.36.0", forkPluginRevision: 3 });
		expect(readRelayRecord(h)).toEqual({ pluginVersion: "1.36.0", forkPluginRevision: 3 });
	});

	it("writes nothing for a connection without a version", () => {
		for (const pluginVersion of [undefined, null, ""]) {
			const h = home();
			rememberConnectedRelay({ pluginVersion, forkPluginRevision: 3 }, h);
			expect(existsSync(relayRecordPath(h))).toBe(false);
		}
	});

	it("stores a missing or malformed revision as null", () => {
		for (const forkPluginRevision of [undefined, null, -1, 2.5]) {
			const h = home();
			rememberConnectedRelay({ pluginVersion: "1.36.0", forkPluginRevision }, h);
			expect(readRelayRecord(h)).toEqual({ pluginVersion: "1.36.0", forkPluginRevision: null });
		}
	});

	it("leaves the file alone when the numbers haven't changed", () => {
		const h = home();
		rememberConnectedRelay({ pluginVersion: "1.36.0", forkPluginRevision: 3 }, h);
		utimesSync(relayRecordPath(h), 0, 0);
		rememberConnectedRelay({ pluginVersion: "1.36.0", forkPluginRevision: 3 }, h);
		expect(statSync(relayRecordPath(h)).mtimeMs).toBe(0);
		rememberConnectedRelay({ pluginVersion: "1.36.0", forkPluginRevision: 4 }, h);
		expect(readRelayRecord(h)).toEqual({ pluginVersion: "1.36.0", forkPluginRevision: 4 });
	});

	it("reads a malformed or half-written file as null", () => {
		for (const body of ["{", "[]", "null", '{"pluginVersion":5,"forkPluginRevision":3}', '{"pluginVersion":"1.36.0","forkPluginRevision":"3"}', '{"pluginVersion":"","forkPluginRevision":3}']) {
			const h = home();
			mkdirSync(dirname(relayRecordPath(h)), { recursive: true });
			writeFileSync(relayRecordPath(h), body);
			expect(readRelayRecord(h)).toBeNull();
		}
	});

	it("ignores a home folder it can't write to", () => {
		const notADir = join(home(), "file");
		writeFileSync(notADir, "");
		expect(() => rememberConnectedRelay({ pluginVersion: "1.36.0", forkPluginRevision: 3 }, notADir)).not.toThrow();
	});
});

describe("startState", () => {
	it("is first with no record", () => {
		expect(startState(null, "1.36.0", 3)).toBe("first");
	});
	it("is update when the recorded revision or version is older", () => {
		expect(startState({ pluginVersion: "1.36.0", forkPluginRevision: 2 }, "1.36.0", 3)).toBe("update");
		expect(startState({ pluginVersion: "1.35.0", forkPluginRevision: 9 }, "1.36.0", 3)).toBe("update");
		expect(startState({ pluginVersion: "1.36.0", forkPluginRevision: null }, "1.36.0", 3)).toBe("update");
	});
	it("is current when the record matches or is newer", () => {
		expect(startState({ pluginVersion: "1.36.0", forkPluginRevision: 3 }, "1.36.0", 3)).toBe("current");
		expect(startState({ pluginVersion: "1.36.0", forkPluginRevision: 4 }, "1.36.0", 3)).toBe("current");
	});
});
```

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `npx jest tests/relay-record.test.ts`
Expected: FAIL with "Cannot find module '../src/core/relay-record'".

- [ ] **Step 3: Implement `src/core/relay-record.ts` with the signatures in Interfaces**

- **Defaults:** `home` defaults to `homedir()`, as `pluginImportDir(home)` in `src/core/plugin-import-dir.ts` does.
- **`readRelayRecord`:** returns a record only when the JSON is an object with a non-empty string `pluginVersion` and a `forkPluginRevision` that is `null` or a non-negative integer. Anything else, including a read error, gives `null`.
- **`rememberConnectedRelay`:**
  - Returns at once unless `pluginVersion` is a non-empty string.
  - A revision that isn't a non-negative integer is stored as `null`.
  - Returns without writing when `readRelayRecord` already gives an equal record.
  - Otherwise it runs `mkdirSync(dirname(path), { recursive: true })`, writes `JSON.stringify(record)` to `${path}.${process.pid}.tmp` and `renameSync`s it into place.
  - The whole function sits in one `try` whose `catch` ignores the error.
- **`startState`:** `null` gives `"first"`. Otherwise it's `"update"` when `computePluginUpdateAvailable(record.pluginVersion, bundledVersion, record.forkPluginRevision, bundledRevision)` is true, else `"current"`.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `npx jest tests/relay-record.test.ts && npx tsc --noEmit`
Expected: all pass, and 0 type errors.

- [ ] **Step 5: Commit**

```bash
jj describe -m "feat: remember the Toko Relay version that last connected

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" && jj new
```

---

### Task 2: The start screen's text, in the terminal theme's colors

**Files:**
- Create: `src/core/terminal-style.ts`, `src/core/start-screen-text.ts`
- Test: `tests/terminal-style.test.ts`, `tests/start-screen-text.test.ts`

**Interfaces:**
- Consumes: `StartState` from Task 1, and `PLUGIN_NAME` from `src/core/plugin-name.ts`.
- Produces:
  - `interface Style { bold(text: string): string; dim(text: string): string; green(text: string): string; yellow(text: string): string; cyan(text: string): string }`
  - `terminalStyle(colors: boolean): Style`, which leaves text untouched when `colors` is false
  - `streamHasColors(stream: { isTTY?: boolean; hasColors?: () => boolean }): boolean`
  - `interface ScreenText { manifestPath: string; platform: NodeJS.Platform; style: Style }`
  - `startScreenText(input: ScreenText & { version: string; httpPort: number | null; state: StartState }): string`
  - `connectedLine(file: { fileKey: string; fileName?: string }, style: Style): string`
  - `disconnectedLine(file: { fileKey: string; fileName?: string }, style: Style): string`
  - `updateAlert(file: { fileKey: string; fileName?: string }, first: boolean, text: ScreenText): string`
  - `notConnectedReminder(state: StartState, text: ScreenText): string`

- [ ] **Step 1: Write the failing tests**

`tests/terminal-style.test.ts`:

```ts
import { streamHasColors, terminalStyle } from "../src/core/terminal-style";

describe("terminalStyle", () => {
	it("wraps text in the terminal's named colors, bold and dim", () => {
		const s = terminalStyle(true);
		expect(s.bold("x")).toBe("\x1b[1mx\x1b[22m");
		expect(s.dim("x")).toBe("\x1b[2mx\x1b[22m");
		expect(s.green("x")).toBe("\x1b[32mx\x1b[39m");
		expect(s.yellow("x")).toBe("\x1b[33mx\x1b[39m");
		expect(s.cyan("x")).toBe("\x1b[36mx\x1b[39m");
	});
	it("leaves text untouched without colors", () => {
		const s = terminalStyle(false);
		for (const f of [s.bold, s.dim, s.green, s.yellow, s.cyan]) expect(f("x")).toBe("x");
	});
});

describe("streamHasColors", () => {
	it("is true only for a terminal that says it shows colors", () => {
		expect(streamHasColors({ isTTY: true, hasColors: () => true })).toBe(true);
		expect(streamHasColors({ isTTY: true, hasColors: () => false })).toBe(false); // NO_COLOR, TERM=dumb
		expect(streamHasColors({ isTTY: undefined })).toBe(false); // stderr sent to a file or pipe
		expect(streamHasColors({ isTTY: true })).toBe(false);
	});
});
```

`tests/start-screen-text.test.ts`. `tagged` marks where each style applies, so one exact string checks both the text and the colors:

```ts
import { PLUGIN_NAME as N } from "../src/core/plugin-name";
import {
	connectedLine, disconnectedLine, notConnectedReminder, startScreenText, updateAlert, type ScreenText,
} from "../src/core/start-screen-text";
import { terminalStyle, type Style } from "../src/core/terminal-style";

const PATH = "/Users/you/.figma-console-mcp/toko-relay/manifest.json";
const TIP = "(The folder is hidden: press Command+Shift+G and paste the path.)";
const plain = terminalStyle(false);
const tagged: Style = {
	bold: (s) => `<b>${s}</b>`, dim: (s) => `<d>${s}</d>`, green: (s) => `<g>${s}</g>`,
	yellow: (s) => `<y>${s}</y>`, cyan: (s) => `<c>${s}</c>`,
};
const mac = (style: Style = plain): ScreenText => ({ manifestPath: PATH, platform: "darwin", style });
const HEAD = `\n● Figma Console is running  0.6.8\n  Keep this window open while you work.\n\n`;
const IMPORT = "Plugins → Development → Import plugin from manifest…";
const RUN = `Plugins → Development → ${N}`;

describe("startScreenText", () => {
	it("first start, on a Mac, sharing on: the setup steps", () => {
		expect(startScreenText({ ...mac(), version: "0.6.8", httpPort: 3333, state: "first" })).toBe(
			HEAD +
			`  New to ${N}? Set it up once, in Figma Desktop:\n` +
			`\n` +
			`  1. ${IMPORT}\n` +
			`\n` +
			`  2. Pick this file:\n` +
			`     ${PATH}\n` +
			`     ${TIP}\n` +
			`\n` +
			`  3. In each file you want to use, choose\n` +
			`     ${RUN}\n` +
			`\n` +
			`  AI apps connect at http://localhost:3333/mcp\n` +
			`\n` +
			`  Waiting for ${N}…\n` +
			`\n`,
		);
	});

	it("after an update, sharing off: the update steps", () => {
		expect(startScreenText({ ...mac(), version: "0.6.8", httpPort: null, state: "update" })).toBe(
			HEAD +
			`  ▲ ${N} has an update. Import it again, once, in Figma Desktop:\n` +
			`\n` +
			`  1. ${IMPORT}\n` +
			`\n` +
			`  2. Pick the same file as before:\n` +
			`     ${PATH}\n` +
			`     ${TIP}\n` +
			`\n` +
			`  3. Close ${N} wherever it's open, then run it again:\n` +
			`     ${RUN}\n` +
			`\n` +
			`  Waiting for ${N}…\n` +
			`\n`,
		);
	});

	it("every other start: one instruction", () => {
		expect(startScreenText({ ...mac(), version: "0.6.8", httpPort: 3334, state: "current" })).toBe(
			HEAD +
			`  In each file you want to use, choose\n` +
			`  ${RUN}\n` +
			`\n` +
			`  AI apps connect at http://localhost:3334/mcp\n` +
			`\n` +
			`  Waiting for ${N}…\n` +
			`\n`,
		);
	});

	it("colors: green dot, bold title and menu paths, dim version and footer, cyan path, dim tip", () => {
		const first = startScreenText({ ...mac(tagged), version: "0.6.8", httpPort: 3333, state: "first" });
		expect(first).toContain(`<g>●</g> <b>Figma Console is running</b>  <d>0.6.8</d>\n`);
		expect(first).toContain(`  <b>New to ${N}? Set it up once, in Figma Desktop:</b>\n`);
		expect(first).toContain(`  1. <b>${IMPORT}</b>\n`);
		expect(first).toContain(`     <c>${PATH}</c>\n     <d>${TIP}</d>\n`);
		expect(first).toContain(`     <b>${RUN}</b>\n`);
		expect(first).toContain(`  <d>AI apps connect at http://localhost:3333/mcp</d>\n`);
		expect(first).toContain(`  <d>Waiting for ${N}…</d>\n`);
		const update = startScreenText({ ...mac(tagged), version: "0.6.8", httpPort: null, state: "update" });
		expect(update).toContain(`  <y>▲</y> <y><b>${N} has an update. Import it again, once, in Figma Desktop:</b></y>\n`);
		const current = startScreenText({ ...mac(tagged), version: "0.6.8", httpPort: null, state: "current" });
		expect(current).toContain(`  <b>${RUN}</b>\n`);
	});

	it("not on a Mac: no hidden-folder line", () => {
		for (const state of ["first", "update", "current"] as const)
			expect(startScreenText({ manifestPath: PATH, platform: "linux", style: plain, version: "0.6.8", httpPort: null, state })).not.toContain("Command+Shift+G");
	});
});

describe("connection lines", () => {
	it("connected: green dot, bold file name", () => {
		expect(connectedLine({ fileKey: "K1", fileName: "Brand Library" }, plain)).toBe("  ● Connected: Brand Library\n");
		expect(connectedLine({ fileKey: "K1", fileName: "Brand Library" }, tagged)).toBe("  <g>●</g> Connected: <b>Brand Library</b>\n");
	});
	it("disconnected: all dim, no ✗", () => {
		expect(disconnectedLine({ fileKey: "K1", fileName: "Brand Library" }, plain)).toBe("  ○ Disconnected: Brand Library\n");
		expect(disconnectedLine({ fileKey: "K1", fileName: "Brand Library" }, tagged)).toBe("  <d>○ Disconnected: Brand Library</d>\n");
	});
	it("a file with no name shows its key", () => {
		for (const fileName of ["", undefined]) {
			expect(connectedLine({ fileKey: "K1", fileName }, plain)).toBe("  ● Connected: K1\n");
			expect(disconnectedLine({ fileKey: "K1", fileName }, plain)).toBe("  ○ Disconnected: K1\n");
			expect(updateAlert({ fileKey: "K1", fileName }, false, mac())).toBe(`  ▲ ${N} in “K1” needs the same update.\n`);
		}
	});
});

describe("updateAlert", () => {
	const file = { fileKey: "K1", fileName: "Untitled" };
	it("the first in a run: the steps, with a blank line before and after", () => {
		expect(updateAlert(file, true, mac())).toBe(
			`\n` +
			`  ▲ ${N} in “Untitled” needs an update. Import it again, once:\n` +
			`\n` +
			`    1. ${IMPORT}\n` +
			`    2. Pick the same file as before:\n` +
			`       ${PATH}\n` +
			`       ${TIP}\n` +
			`    3. Close ${N} in “Untitled” and run it again.\n` +
			`\n`,
		);
	});
	it("later ones: one line", () => {
		expect(updateAlert(file, false, mac())).toBe(`  ▲ ${N} in “Untitled” needs the same update.\n`);
	});
	it("colors: yellow mark and heading, bold menu path, cyan path, dim tip", () => {
		const first = updateAlert(file, true, mac(tagged));
		expect(first).toContain(`  <y>▲</y> <y><b>${N} in “Untitled” needs an update. Import it again, once:</b></y>\n`);
		expect(first).toContain(`    1. <b>${IMPORT}</b>\n`);
		expect(first).toContain(`       <c>${PATH}</c>\n       <d>${TIP}</d>\n`);
		expect(updateAlert(file, false, mac(tagged))).toBe(`  <y>▲</y> <y>${N} in “Untitled” needs the same update.</y>\n`);
	});
	it("not on a Mac: no hidden-folder line", () => {
		expect(updateAlert(file, true, { manifestPath: PATH, platform: "win32", style: plain })).not.toContain("Command+Shift+G");
	});
});

describe("notConnectedReminder", () => {
	it("up to date: how to run Toko Relay, and how to import it again", () => {
		expect(notConnectedReminder("current", mac())).toBe(
			`\n` +
			`  ▲ ${N} hasn't connected yet.\n` +
			`\n` +
			`    In Figma Desktop, open a file and choose\n` +
			`    ${RUN}\n` +
			`\n` +
			`    Not in the menu, or still not connecting? Import it again:\n` +
			`    ${IMPORT}, then pick\n` +
			`    ${PATH}\n` +
			`    ${TIP}\n` +
			`\n`,
		);
	});
	it("first start or update: points to the steps above", () => {
		for (const state of ["first", "update"] as const)
			expect(notConnectedReminder(state, mac())).toBe(`\n  ▲ ${N} hasn't connected yet. Follow the steps above.\n\n`);
	});
	it("colors", () => {
		const current = notConnectedReminder("current", mac(tagged));
		expect(current).toContain(`  <y>▲</y> <y><b>${N} hasn't connected yet.</b></y>\n`);
		expect(current).toContain(`    <b>${RUN}</b>\n`);
		expect(current).toContain(`    <b>${IMPORT}</b>, then pick\n    <c>${PATH}</c>\n    <d>${TIP}</d>\n`);
		expect(notConnectedReminder("first", mac(tagged))).toBe(`\n  <y>▲</y> <y><b>${N} hasn't connected yet.</b></y> Follow the steps above.\n\n`);
	});
	it("not on a Mac: no hidden-folder line", () => {
		expect(notConnectedReminder("current", { manifestPath: PATH, platform: "linux", style: plain })).not.toContain("Command+Shift+G");
	});
});
```

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `npx jest tests/terminal-style.test.ts tests/start-screen-text.test.ts`
Expected: FAIL with "Cannot find module".

- [ ] **Step 3: Implement `src/core/terminal-style.ts` and `src/core/start-screen-text.ts` with the signatures in Interfaces**

- **The codes:** the ones in Global Constraints.
- **`streamHasColors`:** returns `stream.isTTY === true && typeof stream.hasColors === "function" && stream.hasColors()`.
- **The file name:** `fileName || fileKey`.
- **Where styles go:** exactly as the `tagged` expectations show. The rest of each line is unstyled.
- **No Toko Relay literals:** every "Toko Relay" comes from `PLUGIN_NAME`.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `npx jest tests/terminal-style.test.ts tests/start-screen-text.test.ts && npx tsc --noEmit`
Expected: all pass, and 0 type errors.

- [ ] **Step 5: Commit**

```bash
jj describe -m "feat: the start screen's text, in the terminal theme's colors

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" && jj new
```

---

### Task 3: The start screen writes alerts and the reminder at the right moments

**Files:**
- Create: `src/core/start-screen.ts`
- Test: `tests/start-screen.test.ts`

**Interfaces:**
- Consumes: Task 2's `startScreenText`, `connectedLine`, `disconnectedLine`, `updateAlert`, `notConnectedReminder`, `ScreenText` and `Style`, and Task 1's `StartState`.
- Produces:
  - `const REMINDER_DELAY_MS = 20_000`
  - `interface StartScreenOptions extends ScreenText { write: (text: string) => void; state: StartState; reminderDelayMs?: number }`
  - `class StartScreen`, with:
    - `constructor(options: StartScreenOptions)`
    - `start(info: { version: string; httpPort: number | null; bridgeStarted: boolean }): void`
    - `fileConnected(file: { fileKey: string; fileName?: string; pluginUpdateAvailable?: boolean }): void`
    - `fileDisconnected(file: { fileKey: string; fileName?: string }): void`
    - `stop(): void`

- [ ] **Step 1: Write the failing tests**

```ts
import { REMINDER_DELAY_MS, StartScreen } from "../src/core/start-screen";
import type { StartState } from "../src/core/relay-record";
import { connectedLine, disconnectedLine, notConnectedReminder, startScreenText, updateAlert } from "../src/core/start-screen-text";
import { terminalStyle } from "../src/core/terminal-style";

const text = { manifestPath: "/m/manifest.json", platform: "darwin" as const, style: terminalStyle(false) };
const info = { version: "0.6.8", httpPort: null, bridgeStarted: true };
const A = { fileKey: "A", fileName: "Untitled" };
const B = { fileKey: "B", fileName: "Deck" };

function make(state: StartState = "current") {
	const out: string[] = [];
	const screen = new StartScreen({ ...text, state, write: (t) => out.push(t) });
	const banner = startScreenText({ ...text, ...info, state });
	return { screen, out, all: () => out.join(""), banner };
}

describe("StartScreen", () => {
	beforeEach(() => jest.useFakeTimers());
	afterEach(() => jest.useRealTimers());

	it("waits 20 s", () => {
		expect(REMINDER_DELAY_MS).toBe(20_000);
	});

	it("start writes the start screen for its state", () => {
		const { screen, all, banner } = make("first");
		screen.start(info);
		expect(all()).toBe(banner);
		screen.stop();
	});

	it("reminds once, 20 s after start, when nothing has connected", () => {
		const { screen, all, banner } = make("current");
		screen.start(info);
		jest.advanceTimersByTime(19_999);
		expect(all()).toBe(banner);
		jest.advanceTimersByTime(1);
		expect(all()).toBe(banner + notConnectedReminder("current", text));
		jest.advanceTimersByTime(120_000);
		expect(all()).toBe(banner + notConnectedReminder("current", text));
	});

	it("a first start gets the short reminder", () => {
		const { screen, all, banner } = make("first");
		screen.start(info);
		jest.advanceTimersByTime(20_000);
		expect(all()).toBe(banner + notConnectedReminder("first", text));
	});

	it("no reminder once a file has connected, even after it disconnects", () => {
		const { screen, all, banner } = make();
		screen.start(info);
		jest.advanceTimersByTime(5_000);
		screen.fileConnected(A);
		screen.fileDisconnected(A);
		jest.advanceTimersByTime(120_000);
		expect(all()).toBe(banner + connectedLine(A, text.style) + disconnectedLine(A, text.style));
	});

	it("no reminder when the plugin bridge didn't start", () => {
		const { screen, all, banner } = make();
		screen.start({ ...info, bridgeStarted: false });
		jest.advanceTimersByTime(120_000);
		expect(all()).toBe(banner);
	});

	it("a connection before the start screen follows it, and there's no reminder", () => {
		const { screen, all, banner } = make();
		screen.fileConnected(A);
		expect(all()).toBe("");
		screen.start(info);
		jest.advanceTimersByTime(120_000);
		expect(all()).toBe(banner + connectedLine(A, text.style));
	});

	it("the first out-of-date connection gets the steps, later ones one line", () => {
		const { screen, all, banner } = make();
		screen.start(info);
		screen.fileConnected({ ...A, pluginUpdateAvailable: true });
		screen.fileConnected({ ...B, pluginUpdateAvailable: true });
		screen.fileConnected({ fileKey: "C", fileName: "Up to date", pluginUpdateAvailable: false });
		expect(all()).toBe(
			banner +
			connectedLine(A, text.style) + updateAlert(A, true, text) +
			connectedLine(B, text.style) + updateAlert(B, false, text) +
			connectedLine({ fileKey: "C", fileName: "Up to date" }, text.style),
		);
		screen.stop();
	});

	it("stop cancels the reminder", () => {
		const { screen, all, banner } = make();
		screen.start(info);
		screen.stop();
		jest.advanceTimersByTime(120_000);
		expect(all()).toBe(banner);
	});
});

describe("the reminder timer", () => {
	it("doesn't keep the process alive", () => {
		const spy = jest.spyOn(global, "setTimeout");
		try {
			const { screen } = make();
			screen.start(info);
			const handle = spy.mock.results[spy.mock.results.length - 1].value as NodeJS.Timeout;
			expect(handle.hasRef()).toBe(false);
			screen.stop();
		} finally {
			spy.mockRestore();
		}
	});
});
```

- [ ] **Step 2: Run the tests and confirm they fail**

Run: `npx jest tests/start-screen.test.ts`
Expected: FAIL with "Cannot find module '../src/core/start-screen'".

- [ ] **Step 3: Implement `StartScreen` in `src/core/start-screen.ts`**

- **Before `start()`:** text for `fileConnected` and `fileDisconnected` is held in order. `start()` writes the start screen, then that held text.
- **The timer:** armed in `start()` only when `bridgeStarted` is true and no file has connected yet, with `setTimeout(…, reminderDelayMs ?? REMINDER_DELAY_MS).unref()`.
- **The first `fileConnected`:** clears the timer.
- **Update alerts:** whether the first one has been written is tracked across the run.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `npx jest tests/start-screen.test.ts && npx tsc --noEmit`
Expected: all pass, and 0 type errors.

- [ ] **Step 5: Commit**

```bash
jj describe -m "feat: the start screen alerts on updates and reminds when Toko Relay doesn't connect

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" && jj new
```

---

### Task 4: A terminal start shows the new start screen

**Files:**
- Modify:
  - `src/core/websocket-server.ts:868` (the `fileConnected` payload)
  - `src/local.ts` (imports at :28; the plugin-dir setup at ~:3536; the handlers at ~:3677–3688; the banner at ~:3715–3726; `shutdown()` at ~:3770)
- Delete: `src/core/startup-banner.ts`
- Modify (tests): `tests/helpers/startup-banner-run.ts`, `tests/startup-banner.test.ts`
- Modify (docs): `README.md:121`, `.notes/UPSTREAM.md` (a new row after the `rsyyztwq` row)

**Interfaces:**
- Consumes:
  - Task 1: `readRelayRecord`, `rememberConnectedRelay` and `startState`
  - Task 2: `terminalStyle` and `streamHasColors`
  - Task 3: `StartScreen`
  - existing: `getBundledPluginVersion()`, `getBundledForkPluginRevision()`, `pluginImportDir()`, `isTerminal()`
- Produces: the `fileConnected` event payload becomes `{ fileKey: string; fileName: string; pluginVersion: string | null; forkPluginRevision: number | null; pluginUpdateAvailable: boolean }`.

- [ ] **Step 1: Update the helper and the integration tests so they fail**

**In `tests/helpers/startup-banner-run.ts`:** it emits the connection with the numbers this server ships. Import `getBundledPluginVersion` and `getBundledForkPluginRevision` from `../../src/core/websocket-server.js` after the `isTTY` line.

```ts
const file = { fileKey: "K1", fileName: "Brand Library" };
ws.emit("fileConnected", { ...file, pluginVersion: getBundledPluginVersion(), forkPluginRevision: getBundledForkPluginRevision(), pluginUpdateAvailable: false });
ws.emit("fileDisconnected", file);
```

**In `tests/startup-banner.test.ts`:**
- Delete the `describe("startupBanner", …)` block and its import. Its cases now live in `tests/start-screen-text.test.ts`.
- `runHelper(mode, home?)` takes an optional home folder (default: a new `mkdtempSync` folder) and uses it for `HOME`, `USERPROFILE` and `TMPDIR`.
- Replace the `describe("a started server", …)` tests with these. `N` is `PLUGIN_NAME`. The new imports are:
  - `mkdirSync` and `writeFileSync` from `node:fs`
  - `PLUGIN_NAME as N` from `../src/core/plugin-name`
  - `readRelayRecord` and `relayRecordPath` from `../src/core/relay-record`
  - `getBundledPluginVersion` and `getBundledForkPluginRevision` from `../src/core/websocket-server`

```ts
const bundled = () => ({ pluginVersion: getBundledPluginVersion(), forkPluginRevision: getBundledForkPluginRevision() });

it("in a terminal, the first start: the setup steps, connection lines, no colors on a pipe, and the record", async () => {
	const { dir, httpPort, stdout, stderr, code } = await runHelper("--tty");
	expect(code).toBe(0);
	expect(stderr).toContain(`Figma Console is running  ${version}`);
	expect(stderr).toContain(`New to ${N}? Set it up once, in Figma Desktop:`);
	expect(stderr).toContain(join(dir, ".figma-console-mcp", "toko-relay", "manifest.json"));
	expect(stderr).toContain(`AI apps connect at http://localhost:${httpPort}/mcp`);
	expect(stderr.includes("Command+Shift+G")).toBe(process.platform === "darwin");
	expect(stderr).toContain("● Connected: Brand Library");
	expect(stderr).toContain("○ Disconnected: Brand Library");
	expect(stderr).not.toContain("\x1b["); // stderr is a pipe here
	expect(stderr).not.toContain("Starting Figma Console MCP");
	expect(stderr).not.toContain("WebSocket transport not available yet");
	expect(stdout).not.toContain("is running");
	expect(readRelayRecord(dir)).toEqual(bundled());
});

it("in a terminal, the next start: the everyday screen", async () => {
	const { dir } = await runHelper("--tty");
	const { stderr, code } = await runHelper("--tty", dir);
	expect(code).toBe(0);
	expect(stderr).not.toContain(`New to ${N}?`);
	expect(stderr).toContain(`In each file you want to use, choose`);
});

it("in a terminal, after a Toko Relay update: the update steps", async () => {
	const dir = mkdtempSync(join(tmpdir(), "fcm-banner-"));
	mkdirSync(join(dir, ".figma-console-mcp"), { recursive: true });
	writeFileSync(relayRecordPath(dir), JSON.stringify({ ...bundled(), forkPluginRevision: getBundledForkPluginRevision() - 1 }));
	const { stderr, code } = await runHelper("--tty", dir);
	expect(code).toBe(0);
	expect(stderr).toContain(`▲ ${N} has an update. Import it again, once, in Figma Desktop:`);
});

it("not in a terminal: no start screen, the log as before, and the record is still written", async () => {
	const { dir, stderr, code } = await runHelper("--no-tty");
	expect(code).toBe(0);
	expect(stderr).not.toContain("Figma Console is running");
	expect(stderr).not.toContain("Connected: Brand Library");
	expect(stderr).toContain("Starting Figma Console MCP");
	expect(stderr).toContain("WebSocket transport not available yet");
	expect(readRelayRecord(dir)).toEqual(bundled());
});
```

Run: `npx jest tests/startup-banner.test.ts`
Expected: FAIL. The old banner text doesn't match, and no record is written.

- [ ] **Step 2: Wire the start screen in**

- **`websocket-server.ts:868`:** emit `{ fileKey, fileName: data.fileName, pluginVersion, forkPluginRevision, pluginUpdateAvailable }`. Those are the locals computed above it.
- **`local.ts`:**
  - Add a field `private startScreen: StartScreen | null = null`.
  - Right after the `setupStablePluginDir` try/catch in `start()`, when `isTerminal()` is true, create it with:
    - `write: (t) => process.stderr.write(t)`
    - `style: terminalStyle(streamHasColors(process.stderr))`
    - `platform: process.platform`
    - `manifestPath: this.getPluginPath() ?? join(pluginImportDir(), "manifest.json")`
    - `state: startState(readRelayRecord(), getBundledPluginVersion(), getBundledForkPluginRevision())`
  - In the `fileConnected` handler, keep the `logger.info` and replace the `connectionLine` write with `rememberConnectedRelay(data); this.startScreen?.fileConnected(data);`. Widen the handler's `data` type to the new payload.
  - In the `fileDisconnected` handler, replace the write with `this.startScreen?.fileDisconnected(data)`.
  - Replace the `if (isTerminal()) { process.stderr.write(startupBanner(…)) }` block with `this.startScreen?.start({ version: SERVER_VERSION, httpPort: this.mcpHttpPort ?? null, bridgeStarted: this.wsServer !== null })`. Keep its comment, reworded for the start screen.
  - Call `this.startScreen?.stop()` first thing inside `shutdown()`'s `try`.
  - Remove the `startup-banner.js` import.
- **Delete** `src/core/startup-banner.ts`.

- [ ] **Step 3: Run the tests and confirm they pass**

Run: `npx jest tests/startup-banner.test.ts tests/websocket-bridge.test.ts && npx tsc --noEmit`
Expected: all pass, and 0 type errors.

- [ ] **Step 4: Update the docs**

- **`README.md:121`:** replace the line with: "In a terminal it shows a short start screen instead of its log, in the terminal theme's colors: the import steps the first time and after a Toko Relay update, the address AI apps connect to, a line each time Toko Relay connects or disconnects in a file, and a reminder if nothing connects within 20 seconds. It remembers the Toko Relay version that last connected in `~/.figma-console-mcp/toko-relay-seen.json`. `NO_COLOR` turns the colors off, and `LOG_LEVEL=info` shows the full log."
- **`.notes/UPSTREAM.md`:** add a row after the `rsyyztwq` row, with this task's change ID (`jj log -r @ --no-graph -T 'change_id.short(8)'`), in the same format as the `oyollruz` row:
  - Title: "feat: a friendlier start screen, in the terminal theme's colors (0.6.8)"
  - Body: "Fork-authored. New `relay-record.ts` (the Toko Relay version that last connected, in `~/.figma-console-mcp/toko-relay-seen.json`), `terminal-style.ts`, `start-screen-text.ts` and `start-screen.ts`; `startup-banner.ts` is gone. The `fileConnected` event carries `pluginVersion`, `forkPluginRevision` and `pluginUpdateAvailable`. **An upstream change to the `fileConnected` payload or the startup logging needs hand-merging**"

- [ ] **Step 5: Run the full checks**

Run: `npm run build && npx tsc --noEmit && npm test`
Expected:
- a clean build
- 0 type errors
- every suite passing, with no "A worker process has failed to exit gracefully" line

- [ ] **Step 6: Commit**

```bash
jj describe -m "feat: a terminal start shows the new start screen

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" && jj new
```
