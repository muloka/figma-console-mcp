/**
 * #19: the Desktop Bridge plugin reports FORK_PLUGIN_REVISION, and the server
 * flags an imported plugin whose revision is older than the bundled one.
 * That only works if the revision changes whenever the plugin files do, so
 * this test pins the files' hash to the current revision.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	getBundledForkPluginRevision,
	parseBundledForkPluginRevision,
} from "../src/core/websocket-server";

const PLUGIN_DIR = join(__dirname, "..", "figma-desktop-bridge");

/**
 * sha256 of the plugin files for each FORK_PLUGIN_REVISION. When this test
 * fails, bump FORK_PLUGIN_REVISION in code.js and add the new hash here.
 */
const REVISION_HASHES: Record<number, string> = {
	1: "48377a0eda2dcdfba89e44676d1fc2fab509ea3c58e269da875046a662bd34e7",
	2: "e4b16f6fbcdb44be0e9b46104dd61143144b33d1fac9a6e62c3b766703504e2e",
};

function pluginFilesHash(): string {
	const code = readFileSync(join(PLUGIN_DIR, "code.js"), "utf8")
		.split("\n")
		.filter((line) => !/var FORK_PLUGIN_REVISION\s*=/.test(line))
		.join("\n");
	const ui = readFileSync(join(PLUGIN_DIR, "ui.html"), "utf8");
	const manifest = readFileSync(join(PLUGIN_DIR, "manifest.json"), "utf8");
	return createHash("sha256").update(`${code}\0${ui}\0${manifest}`).digest("hex");
}

const codeJs = readFileSync(join(PLUGIN_DIR, "code.js"), "utf8");
const revision = parseBundledForkPluginRevision(codeJs);

describe("#19 plugin revision guard", () => {
	it("code.js declares FORK_PLUGIN_REVISION >= 1", () => {
		expect(revision).toBeGreaterThanOrEqual(1);
	});

	it("GET_FILE_INFO reports the revision", () => {
		const start = codeJs.indexOf("msg.type === 'GET_FILE_INFO'");
		expect(start).toBeGreaterThan(-1);
		const handler = codeJs.slice(start, codeJs.indexOf("else if (msg.type ===", start + 1));
		expect(handler).toContain("forkPluginRevision: FORK_PLUGIN_REVISION");
	});

	it("getBundledForkPluginRevision() reads the shipped code.js", () => {
		expect(getBundledForkPluginRevision()).toBe(revision);
	});

	it("plugin files match the hash recorded for the current revision", () => {
		const actual = pluginFilesHash();
		if (REVISION_HASHES[revision] !== actual) {
			throw new Error(
				`figma-desktop-bridge/ changed: bump FORK_PLUGIN_REVISION in code.js and record the new hash in REVISION_HASHES (revision ${revision}, hash ${actual})`,
			);
		}
	});
});
