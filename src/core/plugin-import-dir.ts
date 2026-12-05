/**
 * The folder the plugin is imported from: ~/.figma-console-mcp/<plugin ID>/.
 * It gives people a permanent, predictable path instead of the volatile npx
 * cache path that changes between updates.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createChildLogger } from "./logger.js";
import { PLUGIN_IMPORT_DIR_NAME } from "./plugin-name.js";

const logger = createChildLogger({ component: "plugin-import-dir" });

export function pluginImportDir(home?: string): string {
	return join(home ?? homedir(), ".figma-console-mcp", PLUGIN_IMPORT_DIR_NAME);
}

/** True when `dest` exists and holds exactly the bytes of `src`. */
function sameBytes(src: string, dest: string): boolean {
	try {
		return readFileSync(src).equals(readFileSync(dest));
	} catch {
		return false;
	}
}

/**
 * Copies manifest.json, code.js and ui.html into pluginImportDir(home), writes
 * a .version marker, and returns the manifest path, or null if the copy
 * failed. A file is written only when its bytes differ from the copy already
 * there: Figma reloads a development plugin when its files change, so
 * rewriting identical bytes would restart Toko Relay on every server start.
 * Never touches ~/.figma-console-mcp/plugin/, which the previous plugin was
 * imported from.
 */
export function setupStablePluginDir(sourcePluginDir: string, home?: string): string | null {
	try {
		const stableDir = pluginImportDir(home);
		mkdirSync(stableDir, { recursive: true });

		const written: string[] = [];
		for (const file of ["manifest.json", "code.js", "ui.html"]) {
			const src = join(sourcePluginDir, file);
			const dest = join(stableDir, file);
			if (existsSync(src) && !sameBytes(src, dest)) {
				copyFileSync(src, dest);
				written.push(file);
			}
		}

		// Write a version marker so we can detect stale copies
		try {
			const pkg = JSON.parse(readFileSync(join(sourcePluginDir, "..", "package.json"), "utf-8"));
			const marker = join(stableDir, ".version");
			let current: string | null = null;
			try {
				current = readFileSync(marker, "utf-8");
			} catch {
				// Missing marker: write it
			}
			if (current !== pkg.version) {
				writeFileSync(marker, pkg.version, "utf-8");
				written.push(".version");
			}
		} catch {
			// Non-critical — version marker is for diagnostics only
		}

		logger.info(
			{ stableDir, written },
			written.length > 0
				? "Plugin files updated in the import directory"
				: "Plugin import directory is up to date",
		);
		return join(stableDir, "manifest.json");
	} catch (error) {
		logger.warn({ error }, "Could not set up the plugin import directory (non-critical)");
		return null;
	}
}
