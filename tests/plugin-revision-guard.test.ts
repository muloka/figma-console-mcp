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
	2: "951236603fa66f6ae467fc2af1fa17dec766ccadca5e7b4c936319732816a543",
	3: "ac2658d00c28ffe52b1308b9de744a2142fa6f03003b2eac85d593a0f8b6f8d2",
	4: "290794cd4ba3f5811c8bb24149f09bbd22a5e85b4418bb8be5d019064f732a7c",
	5: "a6afbb46ab21faac33038ccb93c26dad8499d2be2790073cf6141cc11865ca78",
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
