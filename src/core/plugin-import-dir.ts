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

/**
 * Copies manifest.json, code.js and ui.html into pluginImportDir(home), writes
 * a .version marker, and returns the manifest path, or null if the copy
 * failed. Never touches ~/.figma-console-mcp/plugin/, which the previous
 * plugin was imported from.
 */
export function setupStablePluginDir(sourcePluginDir: string, home?: string): string | null {
	try {
		const stableDir = pluginImportDir(home);
		mkdirSync(stableDir, { recursive: true });

		for (const file of ["manifest.json", "code.js", "ui.html"]) {
			const src = join(sourcePluginDir, file);
			if (existsSync(src)) {
				copyFileSync(src, join(stableDir, file));
			}
		}

		// Write a version marker so we can detect stale copies
		try {
			const pkg = JSON.parse(readFileSync(join(sourcePluginDir, "..", "package.json"), "utf-8"));
			writeFileSync(join(stableDir, ".version"), pkg.version, "utf-8");
		} catch {
			// Non-critical — version marker is for diagnostics only
		}

		logger.info({ stableDir }, "Plugin files copied to the import directory");
		return join(stableDir, "manifest.json");
	} catch (error) {
		logger.warn({ error }, "Could not set up the plugin import directory (non-critical)");
		return null;
	}
}
