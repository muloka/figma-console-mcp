import { streamHasColors, terminalStyle } from "../src/core/terminal-style";

describe("terminalStyle", () => {
	it("wraps text in the terminal's named colors, bold and dim", () => {
		const s = terminalStyle(true);
		expect(s.bold("x")).toBe("\x1b[1mx\x1b[22m");
		expect(s.dim("x")).toBe("\x1b[2mx\x1b[22m");
		expect(s.green("x")).toBe("\x1b[32mx\x1b[39m");
		expect(s.yellow("x")).toBe("\x1b[33mx\x1b[39m");
		expect(s.cyan("x")).toBe("\x1b[36mx\x1b[39m");
	});
	it("leaves text untouched without colors", () => {
		const s = terminalStyle(false);
		for (const f of [s.bold, s.dim, s.green, s.yellow, s.cyan]) expect(f("x")).toBe("x");
	});
});

describe("streamHasColors", () => {
	it("is true only for a terminal that says it shows colors", () => {
		expect(streamHasColors({ isTTY: true, hasColors: () => true })).toBe(true);
		expect(streamHasColors({ isTTY: true, hasColors: () => false })).toBe(false); // NO_COLOR, TERM=dumb
		expect(streamHasColors({ isTTY: undefined })).toBe(false); // stderr sent to a file or pipe
		expect(streamHasColors({ isTTY: true })).toBe(false);
	});
});
