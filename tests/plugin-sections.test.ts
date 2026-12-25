/**
 * #31: tests slice ui.html by named marker comments (`// <name>:begin` /
 * `// <name>:end`) instead of exact indentation or end patterns, so a
 * reformat can't silently cut a slice short.
 */
import { sliceSection, uiSection } from "./helpers/plugin-sections";

/** Every ui.html section the tests read. */
const UI_SECTIONS = [
	"connection",
	"initialize-connection",
	"get-file-info-entry",
	"action-buttons",
	"count-live",
	"pause-resume",
	"set-minimized",
	"dismiss-update-banner",
	"copy-log",
	"send-resize",
	"activity-apps",
	"activity-log",
	"command-labels",
	"send-plugin-command",
	"send-plugin-command-wrapper",
	"scrollbar-kind",
	"update-variable",
	"handle-result",
	"window-model",
	"method-table",
	"lint-design",
];

describe("sliceSection", () => {
	it("returns the lines between the markers", () => {
		const src = "a\n  // one:begin\n  x = 1;\n  y = 2;\n  // one:end\nb\n";
		expect(sliceSection(src, "one")).toBe("  x = 1;\n  y = 2;\n");
	});

	it("matches whole marker lines only", () => {
		const src = [
			"// one-two:begin",
			"X",
			"// one-two:end",
			'var s = "// one:begin";',
			"  // one:begin",
			"Y",
			"  // one:end",
		].join("\n");
		expect(sliceSection(src, "one")).toBe("Y\n");
	});

	it("allows trailing spaces after a marker", () => {
		expect(sliceSection("// one:begin   \nZ\n// one:end\t\n", "one")).toBe("Z\n");
	});

	it("throws on a missing marker", () => {
		expect(() => sliceSection("// one:begin\nZ\n", "one")).toThrow(/source.*"one".*end marker/);
	});

	it("throws on a duplicate marker", () => {
		expect(() => sliceSection("// one:begin\n// one:begin\nZ\n// one:end\n", "one")).toThrow(
			/"one".*more than once/,
		);
	});

	it("throws when the end comes first", () => {
		expect(() => sliceSection("// one:end\nZ\n// one:begin\n", "one")).toThrow(/"one".*before/);
	});

	it("rejects a bad name", () => {
		expect(() => sliceSection("// One:begin\nZ\n// One:end\n", "One")).toThrow(/name/);
	});

	it("names the source it was given", () => {
		expect(() => sliceSection("", "one", "ui.html")).toThrow(/ui\.html/);
	});
});

describe("ui.html sections", () => {
	it.each(UI_SECTIONS)("%s exists and isn't empty", (name) => {
		expect(uiSection(name).trim().length).toBeGreaterThan(0);
	});
});
