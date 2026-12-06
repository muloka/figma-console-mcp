/**
 * Every piece of text on the terminal start screen. Pure: nothing here
 * writes anywhere or reads the environment.
 */

import { PLUGIN_NAME } from "./plugin-name.js";
import type { StartState } from "./relay-record.js";
import type { Style } from "./terminal-style.js";

export interface ScreenText {
	manifestPath: string;
	platform: NodeJS.Platform;
	style: Style;
}

interface NamedFile {
	fileKey: string;
	fileName?: string;
}

const IMPORT_PATH = "Plugins → Development → Import plugin from manifest…";
const RUN_PATH = `Plugins → Development → ${PLUGIN_NAME}`;
const MAC_TIP = "(The folder is hidden: press Command+Shift+G and paste the path.)";

const label = (file: NamedFile): string => file.fileName || file.fileKey;

/** The manifest path in cyan, then the Mac-only hidden-folder tip in dim, each line indented. */
function pathLines(text: ScreenText, indent: string): string {
	let out = `${indent}${text.style.cyan(text.manifestPath)}\n`;
	if (text.platform === "darwin") out += `${indent}${text.style.dim(MAC_TIP)}\n`;
	return out;
}

export function startScreenText(
	input: ScreenText & { version: string; httpPort: number | null; state: StartState },
): string {
	const { style, state } = input;
	let out =
		`\n${style.green("●")} ${style.bold("Figma Console is running")}  ${style.dim(input.version)}\n` +
		`  Keep this window open while you work.\n\n`;

	if (state === "first") {
		out +=
			`  ${style.bold(`New to ${PLUGIN_NAME}? Set it up once, in Figma Desktop:`)}\n\n` +
			`  1. ${style.bold(IMPORT_PATH)}\n\n` +
			`  2. Pick this file:\n` +
			pathLines(input, "     ") +
			`\n` +
			`  3. In each file you want to use, choose\n` +
			`     ${style.bold(RUN_PATH)}\n\n`;
	} else if (state === "update") {
		out +=
			`  ${style.yellow("▲")} ${style.yellow(style.bold(`${PLUGIN_NAME} has an update. Import it again, once, in Figma Desktop:`))}\n\n` +
			`  1. ${style.bold(IMPORT_PATH)}\n\n` +
			`  2. Pick the same file as before:\n` +
			pathLines(input, "     ") +
			`\n` +
			`  3. Close ${PLUGIN_NAME} wherever it's open, then run it again:\n` +
			`     ${style.bold(RUN_PATH)}\n\n`;
	} else {
		out +=
			`  In each file you want to use, choose\n` +
			`  ${style.bold(RUN_PATH)}\n\n`;
	}

	if (input.httpPort !== null) {
		out += `  ${style.dim(`AI apps connect at http://localhost:${input.httpPort}/mcp`)}\n\n`;
	}
	out += `  ${style.dim(`Waiting for ${PLUGIN_NAME}…`)}\n\n`;
	return out;
}

export function connectedLine(file: NamedFile, style: Style): string {
	return `  ${style.green("●")} Connected: ${style.bold(label(file))}\n`;
}

export function disconnectedLine(file: NamedFile, style: Style): string {
	return `  ${style.dim(`○ Disconnected: ${label(file)}`)}\n`;
}

export function updateAlert(file: NamedFile, first: boolean, text: ScreenText): string {
	const { style } = text;
	const name = label(file);
	if (!first) {
		return `  ${style.yellow("▲")} ${style.yellow(`${PLUGIN_NAME} in “${name}” needs the same update.`)}\n`;
	}
	return (
		`\n` +
		`  ${style.yellow("▲")} ${style.yellow(style.bold(`${PLUGIN_NAME} in “${name}” needs an update. Import it again, once:`))}\n` +
		`\n` +
		`    1. ${style.bold(IMPORT_PATH)}\n` +
		`    2. Pick the same file as before:\n` +
		pathLines(text, "       ") +
		`    3. Close ${PLUGIN_NAME} in “${name}” and run it again.\n` +
		`\n`
	);
}

export function notConnectedReminder(state: StartState, text: ScreenText): string {
	const { style } = text;
	const heading = `${style.yellow("▲")} ${style.yellow(style.bold(`${PLUGIN_NAME} hasn't connected yet.`))}`;
	if (state !== "current") {
		return `\n  ${heading} Follow the steps above.\n\n`;
	}
	return (
		`\n` +
		`  ${heading}\n` +
		`\n` +
		`    In Figma Desktop, open a file and choose\n` +
		`    ${style.bold(RUN_PATH)}\n` +
		`\n` +
		`    Not in the menu, or still not connecting? Import it again:\n` +
		`    ${style.bold(IMPORT_PATH)}, then pick\n` +
		pathLines(text, "    ") +
		`\n`
	);
}
