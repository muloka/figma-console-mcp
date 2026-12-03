/**
 * The plugin's own name, its import folder, and the hint that tells a person
 * how to switch to it.
 *
 * Pure strings and functions, with no Node imports: the browser app bundle
 * imports this file too. The values below must equal `name` and `id` in
 * figma-desktop-bridge/manifest.json (tests/plugin-identity.test.ts pins it).
 */

/** The plugin's name in Figma's menus. */
export const PLUGIN_NAME = "Toko Relay";

/** The name the plugin shipped under before it was renamed. */
export const OLD_PLUGIN_NAME = "Figma Desktop Bridge";

/** The plugin's name with the old one, for replies that send a person to open it mid-upgrade. */
export const PLUGIN_NAME_WITH_OLD = `${PLUGIN_NAME} (formerly ${OLD_PLUGIN_NAME})`;

/** Where a person finds the plugin in Figma, naming the old entry too. */
export const PLUGIN_MENU_PATH = `Plugins → Development → ${PLUGIN_NAME} (formerly ${OLD_PLUGIN_NAME})`;

/** The folder under ~/.figma-console-mcp/ people import from. */
export const PLUGIN_IMPORT_DIR_NAME = "toko-relay";

/** First fork plugin revision that carries the new name and ID. */
const FIRST_RENAMED_REVISION = 2;

/**
 * How to move to the current plugin. `manifestPath` is the file to import, or
 * null when this server can't name one. A plugin older than the renamed
 * revision is told to remove its old entry too, since the new import is a
 * separate plugin.
 */
export function pluginUpdateHint(
	forkPluginRevision: number | null | undefined,
	manifestPath: string | null,
): string {
	const path = manifestPath ?? "the manifest.json that `npx @muloka/figma-console-mcp --print-path` prints";
	let hint = `Re-import the plugin in Figma Desktop: Plugins → Development → Import plugin from manifest…, then choose ${path}. Run it from Plugins → Development → ${PLUGIN_NAME}.`;
	if ((forkPluginRevision ?? 0) < FIRST_RENAMED_REVISION) {
		hint += ` Then remove the old "${OLD_PLUGIN_NAME}" entry: Plugins → Development → Manage plugins in development.`;
	}
	return hint;
}
