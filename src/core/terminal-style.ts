/**
 * Terminal styling for the start screen: bold, dim and the terminal's own
 * named colors, so the screen follows the person's terminal theme.
 */

export interface Style {
	bold(text: string): string;
	dim(text: string): string;
	green(text: string): string;
	yellow(text: string): string;
	cyan(text: string): string;
}

const wrap = (open: number, close: number) => (text: string) => `\x1b[${open}m${text}\x1b[${close}m`;
const same = (text: string) => text;

export function terminalStyle(colors: boolean): Style {
	if (!colors) return { bold: same, dim: same, green: same, yellow: same, cyan: same };
	return {
		bold: wrap(1, 22),
		dim: wrap(2, 22),
		green: wrap(32, 39),
		yellow: wrap(33, 39),
		cyan: wrap(36, 39),
	};
}

/** True only for a terminal that says it shows colors (follows NO_COLOR, FORCE_COLOR, TERM=dumb). */
export function streamHasColors(stream: { isTTY?: boolean; hasColors?: () => boolean }): boolean {
	return stream.isTTY === true && typeof stream.hasColors === "function" && stream.hasColors();
}
