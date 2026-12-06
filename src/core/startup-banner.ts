/**
 * Text shown on stderr when a person starts the server in a terminal: where
 * the plugin's manifest.json is and how to import it, then a line each time
 * the plugin connects or disconnects in a file.
 */
import { PLUGIN_NAME } from "./plugin-name.js";

export interface StartupBannerInput {
	version: string;
	manifestPath: string | null;
	platform: NodeJS.Platform;
	httpPort: number | null;
}

export function startupBanner(input: StartupBannerInput): string {
	const { version, manifestPath, platform, httpPort } = input;
	let text = `\nFigma Console MCP ${version} is running.\n\n`;
	if (manifestPath) {
		text += "First time? In Figma Desktop, choose Plugins → Development → Import plugin from manifest…\n";
		text += "and pick this file:\n";
		text += `  ${manifestPath}\n`;
		if (platform === "darwin") {
			text += "The folder is hidden on a Mac: in the file dialog, press Command+Shift+G and paste the path.\n";
		}
		text += "\n";
	}
	text += `Then run ${PLUGIN_NAME} in each file you want to work on: Plugins → Development → ${PLUGIN_NAME}.\n`;
	if (httpPort !== null) {
		text += `AI apps can connect at http://localhost:${httpPort}/mcp. Leave this window open.\n`;
	}
	return `${text}\n`;
}

export function connectionLine(
	event: "connected" | "disconnected",
	file: { fileKey: string; fileName?: string },
): string {
	const mark = event === "connected" ? "✓" : "✗";
	return `${mark} ${PLUGIN_NAME} ${event}: ${file.fileName || file.fileKey}\n`;
}
