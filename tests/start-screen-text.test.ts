import { PLUGIN_NAME as N } from "../src/core/plugin-name";
import {
	connectedLine, disconnectedLine, notConnectedReminder, startScreenText, updateAlert, type ScreenText,
} from "../src/core/start-screen-text";
import { terminalStyle, type Style } from "../src/core/terminal-style";

const PATH = "/Users/you/.figma-console-mcp/toko-relay/manifest.json";
const TIP = "(The folder is hidden: press Command+Shift+G and paste the path.)";
const plain = terminalStyle(false);
const tagged: Style = {
	bold: (s) => `<b>${s}</b>`, dim: (s) => `<d>${s}</d>`, green: (s) => `<g>${s}</g>`,
	yellow: (s) => `<y>${s}</y>`, cyan: (s) => `<c>${s}</c>`,
};
const mac = (style: Style = plain): ScreenText => ({ manifestPath: PATH, platform: "darwin", style });
const HEAD = `\n● Figma Console is running  0.6.8\n  Keep this window open while you work.\n\n`;
const IMPORT = "Plugins → Development → Import plugin from manifest…";
const RUN = `Plugins → Development → ${N}`;

describe("startScreenText", () => {
	it("first start, on a Mac, sharing on: the setup steps", () => {
		expect(startScreenText({ ...mac(), version: "0.6.8", httpPort: 3333, state: "first" })).toBe(
			HEAD +
			`  New to ${N}? Set it up once, in Figma Desktop:\n` +
			`\n` +
			`  1. ${IMPORT}\n` +
			`\n` +
			`  2. Pick this file:\n` +
			`     ${PATH}\n` +
			`     ${TIP}\n` +
			`\n` +
			`  3. In each file you want to use, choose\n` +
			`     ${RUN}\n` +
			`\n` +
			`  AI apps connect at http://localhost:3333/mcp\n` +
			`\n` +
			`  Waiting for ${N}…\n` +
			`\n`,
		);
	});

	it("after an update, sharing off: the update steps", () => {
		expect(startScreenText({ ...mac(), version: "0.6.8", httpPort: null, state: "update" })).toBe(
			HEAD +
			`  ▲ ${N} has an update. Import it again, once, in Figma Desktop:\n` +
			`\n` +
			`  1. ${IMPORT}\n` +
			`\n` +
			`  2. Pick the same file as before:\n` +
			`     ${PATH}\n` +
			`     ${TIP}\n` +
			`\n` +
			`  3. Close ${N} wherever it's open, then run it again:\n` +
			`     ${RUN}\n` +
			`\n` +
			`  Waiting for ${N}…\n` +
			`\n`,
		);
	});

	it("every other start: one instruction", () => {
		expect(startScreenText({ ...mac(), version: "0.6.8", httpPort: 3334, state: "current" })).toBe(
			HEAD +
			`  In each file you want to use, choose\n` +
			`  ${RUN}\n` +
			`\n` +
			`  AI apps connect at http://localhost:3334/mcp\n` +
			`\n` +
			`  Waiting for ${N}…\n` +
			`\n`,
		);
	});

	it("colors: green dot, bold title and menu paths, dim version and footer, cyan path, dim tip", () => {
		const first = startScreenText({ ...mac(tagged), version: "0.6.8", httpPort: 3333, state: "first" });
		expect(first).toContain(`<g>●</g> <b>Figma Console is running</b>  <d>0.6.8</d>\n`);
		expect(first).toContain(`  <b>New to ${N}? Set it up once, in Figma Desktop:</b>\n`);
		expect(first).toContain(`  1. <b>${IMPORT}</b>\n`);
		expect(first).toContain(`     <c>${PATH}</c>\n     <d>${TIP}</d>\n`);
		expect(first).toContain(`     <b>${RUN}</b>\n`);
		expect(first).toContain(`  <d>AI apps connect at http://localhost:3333/mcp</d>\n`);
		expect(first).toContain(`  <d>Waiting for ${N}…</d>\n`);
		const update = startScreenText({ ...mac(tagged), version: "0.6.8", httpPort: null, state: "update" });
		expect(update).toContain(`  <y>▲</y> <y><b>${N} has an update. Import it again, once, in Figma Desktop:</b></y>\n`);
		const current = startScreenText({ ...mac(tagged), version: "0.6.8", httpPort: null, state: "current" });
		expect(current).toContain(`  <b>${RUN}</b>\n`);
	});

	it("not on a Mac: no hidden-folder line", () => {
		for (const state of ["first", "update", "current"] as const)
			expect(startScreenText({ manifestPath: PATH, platform: "linux", style: plain, version: "0.6.8", httpPort: null, state })).not.toContain("Command+Shift+G");
	});
});

describe("connection lines", () => {
	it("connected: green dot, bold file name", () => {
		expect(connectedLine({ fileKey: "K1", fileName: "Brand Library" }, plain)).toBe("  ● Connected: Brand Library\n");
		expect(connectedLine({ fileKey: "K1", fileName: "Brand Library" }, tagged)).toBe("  <g>●</g> Connected: <b>Brand Library</b>\n");
	});
	it("disconnected: all dim, no ✗", () => {
		expect(disconnectedLine({ fileKey: "K1", fileName: "Brand Library" }, plain)).toBe("  ○ Disconnected: Brand Library\n");
		expect(disconnectedLine({ fileKey: "K1", fileName: "Brand Library" }, tagged)).toBe("  <d>○ Disconnected: Brand Library</d>\n");
	});
	it("a file with no name shows its key", () => {
		for (const fileName of ["", undefined]) {
			expect(connectedLine({ fileKey: "K1", fileName }, plain)).toBe("  ● Connected: K1\n");
			expect(disconnectedLine({ fileKey: "K1", fileName }, plain)).toBe("  ○ Disconnected: K1\n");
			expect(updateAlert({ fileKey: "K1", fileName }, false, mac())).toBe(`  ▲ ${N} in “K1” needs the same update.\n`);
		}
	});
});

describe("updateAlert", () => {
	const file = { fileKey: "K1", fileName: "Untitled" };
	it("the first in a run: the steps, with a blank line before and after", () => {
		expect(updateAlert(file, true, mac())).toBe(
			`\n` +
			`  ▲ ${N} in “Untitled” needs an update. Import it again, once:\n` +
			`\n` +
			`    1. ${IMPORT}\n` +
			`    2. Pick the same file as before:\n` +
			`       ${PATH}\n` +
			`       ${TIP}\n` +
			`    3. Close ${N} in “Untitled” and run it again.\n` +
			`\n`,
		);
	});
	it("later ones: one line", () => {
		expect(updateAlert(file, false, mac())).toBe(`  ▲ ${N} in “Untitled” needs the same update.\n`);
	});
	it("colors: yellow mark and heading, bold menu path, cyan path, dim tip", () => {
		const first = updateAlert(file, true, mac(tagged));
		expect(first).toContain(`  <y>▲</y> <y><b>${N} in “Untitled” needs an update. Import it again, once:</b></y>\n`);
		expect(first).toContain(`    1. <b>${IMPORT}</b>\n`);
		expect(first).toContain(`       <c>${PATH}</c>\n       <d>${TIP}</d>\n`);
		expect(updateAlert(file, false, mac(tagged))).toBe(`  <y>▲</y> <y>${N} in “Untitled” needs the same update.</y>\n`);
	});
	it("not on a Mac: no hidden-folder line", () => {
		expect(updateAlert(file, true, { manifestPath: PATH, platform: "win32", style: plain })).not.toContain("Command+Shift+G");
	});
});

describe("notConnectedReminder", () => {
	it("up to date: how to run Toko Relay, and how to import it again", () => {
		expect(notConnectedReminder("current", mac())).toBe(
			`\n` +
			`  ▲ ${N} hasn't connected yet.\n` +
			`\n` +
			`    In Figma Desktop, open a file and choose\n` +
			`    ${RUN}\n` +
			`\n` +
			`    Not in the menu, or still not connecting? Import it again:\n` +
			`    ${IMPORT}, then pick\n` +
			`    ${PATH}\n` +
			`    ${TIP}\n` +
			`\n`,
		);
	});
	it("first start or update: points to the steps above", () => {
		for (const state of ["first", "update"] as const)
			expect(notConnectedReminder(state, mac())).toBe(`\n  ▲ ${N} hasn't connected yet. Follow the steps above.\n\n`);
	});
	it("colors", () => {
		const current = notConnectedReminder("current", mac(tagged));
		expect(current).toContain(`  <y>▲</y> <y><b>${N} hasn't connected yet.</b></y>\n`);
		expect(current).toContain(`    <b>${RUN}</b>\n`);
		expect(current).toContain(`    <b>${IMPORT}</b>, then pick\n    <c>${PATH}</c>\n    <d>${TIP}</d>\n`);
		expect(notConnectedReminder("first", mac(tagged))).toBe(`\n  <y>▲</y> <y><b>${N} hasn't connected yet.</b></y> Follow the steps above.\n\n`);
	});
	it("not on a Mac: no hidden-folder line", () => {
		expect(notConnectedReminder("current", { manifestPath: PATH, platform: "linux", style: plain })).not.toContain("Command+Shift+G");
	});
});
