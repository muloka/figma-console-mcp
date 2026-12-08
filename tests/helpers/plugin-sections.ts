/**
 * Named sections of the plugin sources (#31). A section is the lines between
 * a `// <name>:begin` line and a `// <name>:end` line. Tests slice by name
 * instead of by indentation or an end pattern, so reformatting ui.html can't
 * silently cut a slice short.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const NAME = /^[a-z][a-z0-9-]*$/;

/**
 * The lines strictly between `// <name>:begin` and `// <name>:end`, joined
 * with "\n" and ending in "\n". Marker lines match whole lines only (leading
 * and trailing whitespace allowed). Throws when the name is malformed, a
 * marker is missing or repeated, or the end comes before the begin.
 */
export function sliceSection(source: string, name: string, label = "source"): string {
	if (!NAME.test(name)) {
		throw new Error(`${label}: section name ${JSON.stringify(name)} must match ${NAME}`);
	}
	const lines = source.split("\n");
	const find = (edge: "begin" | "end"): number => {
		const marker = new RegExp(`^\\s*// ${name}:${edge}\\s*$`);
		const at = lines.flatMap((line, i) => (marker.test(line) ? [i] : []));
		if (at.length === 0) {
			throw new Error(`${label}: section ${JSON.stringify(name)} has no ${edge} marker`);
		}
		if (at.length > 1) {
			throw new Error(`${label}: section ${JSON.stringify(name)} has its ${edge} marker more than once`);
		}
		return at[0];
	};
	const begin = find("begin");
	const end = find("end");
	if (end < begin) {
		throw new Error(`${label}: section ${JSON.stringify(name)} has its end marker before its begin marker`);
	}
	return lines.slice(begin + 1, end).map((line) => `${line}\n`).join("");
}

const UI_HTML = join(__dirname, "..", "..", "figma-desktop-bridge", "ui.html");

/** A named section of figma-desktop-bridge/ui.html. */
export function uiSection(name: string): string {
	return sliceSection(readFileSync(UI_HTML, "utf8"), name, "ui.html");
}
