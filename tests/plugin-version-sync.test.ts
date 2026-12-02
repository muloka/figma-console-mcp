/**
 * Plugin version handshake invariants.
 *
 * History:
 * - Issue #62: figma-desktop-bridge/code.js had PLUGIN_VERSION frozen at
 *   1.14.0 while the package moved on. Figma Desktop caches plugin files;
 *   a never-changing version meant users kept running stale code.js and new
 *   methods failed with "Unknown method". Fix: release.sh bumps
 *   PLUGIN_VERSION whenever plugin files change.
 * - v1.33.1 false positive: the FILE_INFO handshake compared the plugin's
 *   reported version against the SERVER package version with strict !==.
 *   Server-only releases (deps, docs) bump package.json without touching
 *   plugin files, so an up-to-date plugin (1.33.0) connected to server
 *   1.33.1 was falsely flagged stale and users were nagged to re-import a
 *   manifest that would install byte-identical files. Fix: the handshake
 *   compares against the version embedded in the BUNDLED code.js (what a
 *   re-import actually installs), and release.sh only bumps PLUGIN_VERSION
 *   when figma-desktop-bridge/ changed since the last release.
 *
 * Invariants enforced here:
 * 1. PLUGIN_VERSION in code.js is present and parseable.
 * 2. PLUGIN_VERSION never EXCEEDS the upstream base the plugin files were
 *    synced from (package.json `forkedFrom.version`). The plugin files are
 *    vendored from upstream, so the plugin lineage is upstream's, NOT this
 *    fork's independent package version (0.x). A PLUGIN_VERSION ahead of the
 *    synced upstream base means a manual edit bypassed a real sync. (Before
 *    this became a scoped fork, the anchor was package.json `version`; the
 *    fork decoupled package versioning from the upstream plugin lineage —
 *    see .notes/UPSTREAM-SYNC.md.)
 * 3. getBundledPluginVersion() returns exactly the constant from the shipped
 *    code.js — the handshake's comparison anchor.
 * 4. computePluginUpdateAvailable() ignores the server version entirely.
 */

import * as fs from "fs";
import * as path from "path";
import {
	parseBundledPluginVersion,
	getBundledPluginVersion,
	computePluginUpdateAvailable,
	compareSemver,
	parseBundledForkPluginRevision,
	normalizeForkPluginRevision,
} from "../src/core/websocket-server";
import { registerDiagnoseTool } from "../src/core/diagnose-tool";

const root = path.resolve(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
// The plugin files are vendored from upstream, so PLUGIN_VERSION belongs to the
// upstream lineage — anchor it to the synced upstream base (forkedFrom.version),
// falling back to package version if this ever stops being a fork.
const pluginLineageVersion: string = pkg.forkedFrom?.version ?? pkg.version;
const codeJs = fs.readFileSync(
	path.join(root, "figma-desktop-bridge", "code.js"),
	"utf8",
);

/** Numeric semver comparison: negative when a < b, 0 when equal, positive when a > b. */
describe("#62 plugin version drift", () => {
	it("figma-desktop-bridge/code.js has a parseable PLUGIN_VERSION", () => {
		expect(parseBundledPluginVersion(codeJs)).toMatch(/^\d+\.\d+\.\d+$/);
	});

	it("PLUGIN_VERSION never exceeds the synced upstream base (forkedFrom.version)", () => {
		const pluginVersion = parseBundledPluginVersion(codeJs)!;
		// May lag (server-only releases don't bump it) but must never lead the
		// upstream base the plugin files were vendored from.
		expect(
			compareSemver(pluginVersion, pluginLineageVersion),
		).toBeLessThanOrEqual(0);
	});

	it("getBundledPluginVersion() reads the constant from the shipped code.js", () => {
		expect(getBundledPluginVersion()).toBe(parseBundledPluginVersion(codeJs));
	});
});

describe("v1.33.1 regression — server-only releases must not flag the plugin stale", () => {
	it("plugin matching the bundled version is current, regardless of server version", () => {
		// The live false positive: plugin 1.33.0, server package 1.33.1,
		// bundled plugin files still 1.33.0. No re-import needed.
		expect(computePluginUpdateAvailable("1.33.0", "1.33.0")).toBe(false);
	});

	it("plugin older than the bundled version is stale", () => {
		expect(computePluginUpdateAvailable("1.32.0", "1.33.0")).toBe(true);
	});

	it("plugin that reports no version is stale (predates version reporting)", () => {
		expect(computePluginUpdateAvailable(null, "1.33.0")).toBe(true);
	});

	it("parseBundledPluginVersion returns null for sources without the constant", () => {
		expect(parseBundledPluginVersion("var x = 1;")).toBeNull();
		expect(parseBundledPluginVersion("var PLUGIN_VERSION = 'abc'")).toBeNull();
	});
});

describe("v1.39.0 regression — an older server must not nag a newer plugin", () => {
	/**
	 * The banner used to fire on any inequality, in both directions. Because the
	 * port range keeps several servers alive at once and each parses
	 * BUNDLED_PLUGIN_VERSION once at module load, every server left running from
	 * before an upgrade told a freshly re-imported plugin it was stale. The advice
	 * was unfollowable: re-importing only installs the same or a newer plugin.
	 * Observed live with four leftover v1.38.2 servers against a 1.39.0 plugin.
	 */
	it("plugin newer than the server's bundled copy is NOT flagged", () => {
		expect(computePluginUpdateAvailable("1.39.0", "1.35.0")).toBe(false);
	});

	it("plugin newer by a single patch is NOT flagged", () => {
		expect(computePluginUpdateAvailable("1.39.1", "1.39.0")).toBe(false);
	});

	it("plugin older than the bundled copy is still flagged", () => {
		expect(computePluginUpdateAvailable("1.35.0", "1.39.0")).toBe(true);
	});

	it("matching versions are not flagged", () => {
		expect(computePluginUpdateAvailable("1.39.0", "1.39.0")).toBe(false);
	});

	it("compares numerically, not lexicographically", () => {
		// "1.9.0" > "1.10.0" as strings; the plugin here is genuinely older.
		expect(computePluginUpdateAvailable("1.9.0", "1.10.0")).toBe(true);
		expect(computePluginUpdateAvailable("1.10.0", "1.9.0")).toBe(false);
	});

	it("falls back to inequality when a version is unparseable", () => {
		expect(computePluginUpdateAvailable("weird", "1.39.0")).toBe(true);
		expect(computePluginUpdateAvailable("1.39.0", "weird")).toBe(true);
		expect(computePluginUpdateAvailable("weird", "weird")).toBe(false);
	});

	it("a plugin reporting no version is still flagged", () => {
		expect(computePluginUpdateAvailable(null, "1.39.0")).toBe(true);
	});
});

describe("compareSemver", () => {
	it("orders versions numerically", () => {
		expect(compareSemver("1.39.0", "1.39.0")).toBe(0);
		expect(compareSemver("1.9.0", "1.10.0")).toBeLessThan(0);
		expect(compareSemver("2.0.0", "1.99.99")).toBeGreaterThan(0);
	});

	it("returns null for unparseable input", () => {
		expect(compareSemver("1.39", "1.39.0")).toBeNull();
		expect(compareSemver("abc", "1.0.0")).toBeNull();
		expect(compareSemver("1.-1.0", "1.0.0")).toBeNull();
	});
});

describe("#19 fork plugin revision", () => {
	it("parseBundledForkPluginRevision reads the constant, or 0 when absent", () => {
		expect(parseBundledForkPluginRevision("var FORK_PLUGIN_REVISION = 3;")).toBe(3);
		expect(parseBundledForkPluginRevision("var PLUGIN_VERSION = '1.35.0';")).toBe(0);
	});

	describe("version first, then revision (bundled 1.35.0, revision 1)", () => {
		const flagged = (v: string, rev: number | null) =>
			computePluginUpdateAvailable(v, "1.35.0", rev, 1);

		it("same version, older revision is flagged", () => {
			expect(flagged("1.35.0", 0)).toBe(true);
		});
		it("same version, no revision (pre-0.6.1 plugin) is flagged", () => {
			expect(flagged("1.35.0", null)).toBe(true);
		});
		it("same version, same revision is not flagged", () => {
			expect(flagged("1.35.0", 1)).toBe(false);
		});
		it("same version, newer revision is not flagged (older server stays quiet)", () => {
			expect(flagged("1.35.0", 2)).toBe(false);
		});
		it("newer version is never flagged, whatever its revision", () => {
			expect(flagged("1.36.0", null)).toBe(false);
		});
		it("older version is always flagged, whatever its revision", () => {
			expect(flagged("1.34.0", 5)).toBe(true);
		});
	});

	it("normalizeForkPluginRevision accepts only non-negative integers", () => {
		expect(normalizeForkPluginRevision(1)).toBe(1);
		expect(normalizeForkPluginRevision(0)).toBe(0);
		for (const bad of ["1", -1, 1.5, undefined, null, "abc"]) {
			expect(normalizeForkPluginRevision(bad)).toBeNull();
		}
		// A malformed revision counts as missing, so the plugin is flagged.
		expect(
			computePluginUpdateAvailable("1.35.0", "1.35.0", normalizeForkPluginRevision("abc"), 1),
		).toBe(true);
	});

	describe("figma_diagnose names the revision when versions match", () => {
		async function report(forkPluginRevision: number | null): Promise<string> {
			let handler: ((args: { verbose: boolean }) => Promise<any>) | undefined;
			const capture = (...args: any[]) => {
				handler = args[args.length - 1];
			};
			registerDiagnoseTool({ tool: capture, registerTool: capture } as any, {
				mode: "local",
				getServerVersion: () => "0.0.0-test",
				getBundledPluginVersion: () => "1.35.0",
				getBundledForkPluginRevision: () => 1,
				getPluginState: () => ({
					connected: true,
					pluginVersion: "1.35.0",
					pluginUpdateAvailable: true,
					forkPluginRevision,
				}),
			});
			const result = await handler!({ verbose: false });
			return JSON.parse(result.content[0].text).report;
		}

		it.each([0, null])("plugin revision %p", async (rev) => {
			const text = await report(rev);
			expect(text).toContain("v1.35.0, revision 0");
			expect(text).toContain("v1.35.0, revision 1");
			expect(text).not.toContain("differs from");
			expect(text).not.toContain("revision null");
		});
	});
});
