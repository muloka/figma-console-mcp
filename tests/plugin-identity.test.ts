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
import { childEnv, testRunMarker } from "./helpers/raw-stdio";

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
