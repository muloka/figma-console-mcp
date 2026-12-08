/**
 * The plugin's own name, ID and import folder, and the hint that tells a
 * person how to switch to it. Names come from src/core/plugin-name.ts and
 * manifest.json, never from literals here.
 */
import { execFileSync } from "node:child_process";
import {
	mkdtempSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	OLD_PLUGIN_NAME,
	PLUGIN_IMPORT_DIR_NAME,
	PLUGIN_MENU_PATH,
	PLUGIN_NAME,
	pluginUpdateHint,
} from "../src/core/plugin-name";
import { pluginImportDir, setupStablePluginDir } from "../src/core/plugin-import-dir";
import { registerDiagnoseTool } from "../src/core/diagnose-tool";
import { FigmaWebSocketServer } from "../src/core/websocket-server";
import { logger } from "../src/core/logger";
import { childEnv, testRunMarker } from "./helpers/raw-stdio";

// setupStablePluginDir logs a warning when it can't set up the folder. Keep it out of the test output.
jest.mock("../src/core/logger", () => {
	const quiet = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
	return { createChildLogger: () => quiet, logger: quiet };
});

const REPO_ROOT = join(__dirname, "..");
const PLUGIN_DIR = join(REPO_ROOT, "figma-desktop-bridge");
const manifest = JSON.parse(readFileSync(join(PLUGIN_DIR, "manifest.json"), "utf8"));

describe("plugin identity", () => {
	it("the name and import folder match manifest.json", () => {
		expect(PLUGIN_NAME).toBe(manifest.name);
		expect(PLUGIN_IMPORT_DIR_NAME).toBe(manifest.id);
		for (const old of ["Figma Desktop Bridge", "figma-desktop-bridge-mcp"]) {
			expect(PLUGIN_NAME).not.toBe(old);
			expect(PLUGIN_IMPORT_DIR_NAME).not.toBe(old);
		}
	});

	it("the menu path names the old plugin", () => {
		expect(OLD_PLUGIN_NAME).toBe("Figma Desktop Bridge");
		expect(PLUGIN_MENU_PATH).toBe(
			`Plugins → Development → ${PLUGIN_NAME} (formerly Figma Desktop Bridge)`,
		);
	});

	it("setupStablePluginDir copies into the new folder and leaves plugin/ alone", () => {
		const home = mkdtempSync(join(tmpdir(), "plugin-identity-"));
		try {
			const oldDir = join(home, ".figma-console-mcp", "plugin");
			mkdirSync(oldDir, { recursive: true });
			writeFileSync(join(oldDir, "manifest.json"), "old");

			const result = setupStablePluginDir(PLUGIN_DIR, home);
			const dir = join(home, ".figma-console-mcp", PLUGIN_IMPORT_DIR_NAME);
			expect(result).toBe(join(dir, "manifest.json"));
			expect(pluginImportDir(home)).toBe(dir);
			for (const f of ["manifest.json", "code.js", "ui.html"]) {
				expect(readFileSync(join(dir, f), "utf8")).toBe(readFileSync(join(PLUGIN_DIR, f), "utf8"));
			}
			const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
			expect(readFileSync(join(dir, ".version"), "utf8")).toBe(pkg.version);
			expect(readdirSync(oldDir)).toEqual(["manifest.json"]);
			expect(readFileSync(join(oldDir, "manifest.json"), "utf8")).toBe("old");
		} finally {
			rmSync(home, { recursive: true, force: true });
		}
	});

	it("setupStablePluginDir returns null, without throwing, when home is a file", () => {
		const tmp = mkdtempSync(join(tmpdir(), "plugin-identity-"));
		try {
			const homeFile = join(tmp, "home-file");
			writeFileSync(homeFile, "not a directory");
			expect(setupStablePluginDir(PLUGIN_DIR, homeFile)).toBeNull();
			expect(logger.warn).toHaveBeenCalledWith(
				expect.objectContaining({ error: expect.objectContaining({ code: "ENOTDIR" }) }),
				"Could not set up the plugin import directory (non-critical)",
			);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});

	describe("on a repeat start", () => {
		const FILES = ["manifest.json", "code.js", "ui.html"];
		const past = new Date("2020-01-01T00:00:00Z");
		const mtimes = (dir: string, names: string[]) =>
			Object.fromEntries(names.map((n) => [n, statSync(join(dir, n)).mtimeMs]));

		function withCopy(run: (dir: string, home: string) => void) {
			const home = mkdtempSync(join(tmpdir(), "plugin-identity-"));
			try {
				setupStablePluginDir(PLUGIN_DIR, home);
				const dir = pluginImportDir(home);
				for (const n of [...FILES, ".version"]) utimesSync(join(dir, n), past, past);
				run(dir, home);
			} finally {
				rmSync(home, { recursive: true, force: true });
			}
		}

		it("rewrites nothing when nothing changed", () => {
			withCopy((dir, home) => {
				const before = mtimes(dir, [...FILES, ".version"]);
				setupStablePluginDir(PLUGIN_DIR, home);
				expect(mtimes(dir, [...FILES, ".version"])).toEqual(before);
			});
		});

		it("rewrites only the file whose bytes changed", () => {
			withCopy((dir, home) => {
				writeFileSync(join(dir, "code.js"), "stale");
				utimesSync(join(dir, "code.js"), past, past);
				setupStablePluginDir(PLUGIN_DIR, home);
				expect(readFileSync(join(dir, "code.js"))).toEqual(readFileSync(join(PLUGIN_DIR, "code.js")));
				expect(statSync(join(dir, "code.js")).mtimeMs).not.toBe(past.getTime());
				const others = mtimes(dir, ["manifest.json", "ui.html", ".version"]);
				for (const t of Object.values(others)) expect(t).toBe(past.getTime());
			});
		});

		it("restores a missing file", () => {
			withCopy((dir, home) => {
				rmSync(join(dir, "ui.html"));
				setupStablePluginDir(PLUGIN_DIR, home);
				expect(readFileSync(join(dir, "ui.html"))).toEqual(readFileSync(join(PLUGIN_DIR, "ui.html")));
				expect(statSync(join(dir, "code.js")).mtimeMs).toBe(past.getTime());
			});
		});

		it("rewrites a stale .version marker", () => {
			withCopy((dir, home) => {
				writeFileSync(join(dir, ".version"), "0.0.0");
				setupStablePluginDir(PLUGIN_DIR, home);
				const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8"));
				expect(readFileSync(join(dir, ".version"), "utf8")).toBe(pkg.version);
			});
		});
	});
});

describe("pluginUpdateHint", () => {
	it.each([null, undefined, 0, 1])("revision %p is told to remove the old entry", (rev) => {
		expect(pluginUpdateHint(rev, "/x/manifest.json")).toContain(
			'Then remove the old "Figma Desktop Bridge" entry',
		);
	});

	it.each([2, 3])("revision %p is not", (rev) => {
		expect(pluginUpdateHint(rev, "/x/manifest.json")).not.toContain("remove");
	});

	it("names the path, or --print-path without one", () => {
		expect(pluginUpdateHint(1, "/x/manifest.json")).toContain("then choose /x/manifest.json.");
		expect(pluginUpdateHint(1, null)).toContain("--print-path");
		expect(pluginUpdateHint(2, "/x/manifest.json")).toContain(`Plugins → Development → ${PLUGIN_NAME}.`);
	});
});

describe("where the hint appears", () => {
	it("diagnose's update line carries the hint", async () => {
		let handler: ((args: { verbose: boolean }) => Promise<any>) | undefined;
		const capture = (...args: any[]) => {
			handler = args[args.length - 1];
		};
		registerDiagnoseTool({ tool: capture, registerTool: capture } as any, {
			mode: "local",
			getServerVersion: () => "0.0.0-test",
			getBundledPluginVersion: () => "1.35.0",
			getBundledForkPluginRevision: () => 2,
			getPluginPath: () => "/x/manifest.json",
			getPluginState: () => ({
				connected: true,
				pluginVersion: "1.35.0",
				pluginUpdateAvailable: true,
				forkPluginRevision: 1,
			}),
		});
		const result = await handler!({ verbose: false });
		const report: string = JSON.parse(result.content[0].text).report;
		expect(report).toContain(pluginUpdateHint(1, "/x/manifest.json"));
		expect(report).toContain("Until you re-import, recently added or fixed plugin features may silently misbehave. " + pluginUpdateHint(1, "/x/manifest.json"));
		expect(report).not.toContain("so re-import it");
	});

	it("figma_get_status hints only files that need an update", () => {
		const out = execFileSync(
			process.execPath,
			["--import", "tsx", "tests/helpers/status-hint.ts", testRunMarker()],
			{ cwd: REPO_ROOT, env: childEnv(), encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] },
		);
		const result = JSON.parse(out);
		expect(result.files.A).toContain("Then remove the old");
		expect(result.files.B).toBeNull();
		expect(result.connectedFile).toBeNull();
	});
});

describe("figma_diagnose: Pause, and the transports", () => {
	async function report(opts: Record<string, unknown>): Promise<string> {
		let handler: ((args: { verbose: boolean }) => Promise<any>) | undefined;
		const capture = (...args: any[]) => {
			handler = args[args.length - 1];
		};
		registerDiagnoseTool({ tool: capture, registerTool: capture } as any, {
			mode: "local",
			getServerVersion: () => "0.0.0-test",
			...opts,
		} as any);
		const result = await handler!({ verbose: false });
		return JSON.parse(result.content[0].text).report;
	}

	const notConnected = () => ({ connected: false, port: 9223 });

	it("after a Pause it says to press Resume, or to open the plugin again if it was closed, not to close and reopen it", async () => {
		const text = await report({
			getPluginState: notConnected,
			getLastPluginClose: () => ({ code: 1000, reason: "Manual disconnect" }),
		});
		expect(text).toContain(`The ${PLUGIN_NAME} plugin is paused: press Resume in its window, or open the plugin again if you closed it.`);
		expect(text).not.toContain("close and reopen");
	});

	it.each([
		["no recorded close", undefined],
		["a dropped connection", () => ({ code: 1006, reason: "" })],
		["code 1000 with another reason", () => ({ code: 1000, reason: "Going away" })],
		["no close at all", () => null],
	])("with %s it still says to close and reopen the plugin once", async (_label, getLastPluginClose) => {
		const text = await report({ getPluginState: notConnected, getLastPluginClose });
		expect(text).toContain("close and reopen it once");
		expect(text).not.toContain("press Resume");
	});

	it("names HTTP's port in the Mode line when HTTP is serving", async () => {
		const text = await report({ getTransports: () => ({ httpPort: 3333 }) });
		expect(text).toContain("Mode: Local (stdio + HTTP on port 3333)");
		expect(text).not.toContain("bridge");
	});

	it("names only stdio when HTTP is not serving", async () => {
		const text = await report({ getTransports: () => ({ httpPort: null }) });
		expect(text).toContain("Mode: Local (stdio)\n");
		expect(text).not.toContain("bridge");
	});

	it("is stdio when no transports are given", async () => {
		const text = await report({});
		expect(text).toContain("Mode: Local (stdio)\n");
	});

	it("never repeats the old import sentence", async () => {
		for (const opts of [
			{},
			{ getPluginState: () => null },
			{ getPluginState: notConnected },
			{ getPluginState: () => ({ connected: true, pluginUpdateAvailable: true, forkPluginRevision: 1, pluginVersion: "1.0.0" }) },
		]) {
			expect(await report(opts)).not.toContain("Import plugin from manifest → select manifest.json");
		}
	});
});

describe("FigmaWebSocketServer.getLastClose", () => {
	it("is null before any client closes", () => {
		expect(new FigmaWebSocketServer({} as any).getLastClose()).toBeNull();
	});

	it("records the code and reason of a close, and the file's key", () => {
		const server = new FigmaWebSocketServer({} as any);
		const ws = { readyState: 1, send: jest.fn() };
		const client = { ws, fileInfo: { fileName: "Deck" }, lastActivity: 0, gracePeriodTimer: null as any };
		(server as any).clients = new Map([["K", client]]);
		const before = Date.now();
		try {
			(server as any).handleClientDisconnect(ws, 1000, "Manual disconnect");
			expect(server.getLastClose()).toEqual({
				code: 1000,
				reason: "Manual disconnect",
				fileKey: "K",
				at: expect.any(Number),
			});
			expect(server.getLastClose()!.at).toBeGreaterThanOrEqual(before);
		} finally {
			clearTimeout(client.gracePeriodTimer);
		}
	});

	// A named client, as handleClientDisconnect finds it. Its grace timer is cleared by the caller.
	const named = (fileKey: string) => {
		const ws = { readyState: 1, send: jest.fn() };
		return { fileKey, ws, client: { ws, fileInfo: { fileName: "Deck" }, lastActivity: 0, gracePeriodTimer: null as any } };
	};

	it("returns a copy: changing it doesn't change the next call's", () => {
		const server = new FigmaWebSocketServer({} as any);
		const a = named("K");
		(server as any).clients = new Map([["K", a.client]]);
		try {
			(server as any).handleClientDisconnect(a.ws, 1006, "");
			const first = server.getLastClose()!;
			first.code = 1;
			first.reason = "changed";
			first.fileKey = "other";
			first.at = 0;
			expect(server.getLastClose()).toEqual({ code: 1006, reason: "", fileKey: "K", at: expect.any(Number) });
			expect(server.getLastClose()!.at).toBeGreaterThan(0);
			expect(server.getLastClose()).not.toBe(first);
			expect(server.getLastClose()).not.toBe(server.getLastClose());
		} finally {
			clearTimeout(a.client.gracePeriodTimer);
		}
	});

	it("after a Pause and then a crash of the reconnected socket, it holds the crash", () => {
		const server = new FigmaWebSocketServer({} as any);
		const first = named("K");
		const second = named("K");
		try {
			(server as any).clients = new Map([["K", first.client]]);
			(server as any).handleClientDisconnect(first.ws, 1000, "Manual disconnect"); // Pause
			expect(server.getLastClose()).toEqual({ code: 1000, reason: "Manual disconnect", fileKey: "K", at: expect.any(Number) });

			(server as any).clients = new Map([["K", second.client]]); // the plugin reconnected
			(server as any).handleClientDisconnect(second.ws, 1006, ""); // then the connection dropped
			// One record, the latest: the Pause is no longer what diagnose reports.
			expect(server.getLastClose()).toEqual({ code: 1006, reason: "", fileKey: "K", at: expect.any(Number) });
		} finally {
			clearTimeout(first.client.gracePeriodTimer);
			clearTimeout(second.client.gracePeriodTimer);
		}
	});

	it("an unknown socket's close leaves the record alone, before and after a recorded close", () => {
		const server = new FigmaWebSocketServer({} as any);
		const stranger = { readyState: 1, send: jest.fn() };
		(server as any).handleClientDisconnect(stranger, 1006, "");
		expect(server.getLastClose()).toBeNull();

		const a = named("K");
		(server as any).clients = new Map([["K", a.client]]);
		try {
			(server as any).handleClientDisconnect(a.ws, 1000, "Manual disconnect");
			const recorded = server.getLastClose();
			(server as any).handleClientDisconnect(stranger, 1006, "");
			expect(server.getLastClose()).toEqual(recorded);
		} finally {
			clearTimeout(a.client.gracePeriodTimer);
		}
	});

	it("a socket that closes before it names its file leaves the record alone", () => {
		const server = new FigmaWebSocketServer({} as any);
		const pending = { readyState: 1, send: jest.fn() };
		const timer = setTimeout(() => {}, 60_000); // the close clears it; the finally clears it if that breaks
		(server as any)._pendingClients.set(pending, timer);
		try {
			(server as any).handleClientDisconnect(pending, 1006, "");
			expect(server.getLastClose()).toBeNull();
		} finally {
			clearTimeout(timer);
		}
	});
});
