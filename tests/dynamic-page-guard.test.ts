/**
 * CI guard: calls that throw under `documentAccess: "dynamic-page"`.
 * Ported from the figma-plugin-field-notes linter (dynamic-page-sync-api rules),
 * plus the sync variable lookups, which that linter doesn't cover.
 * Scans figma-desktop-bridge/code.js and every src/**\/*.ts, including scripts
 * the server builds as strings. A line carrying `dynamic-page-guard: allow` is skipped.
 */
import * as fs from "fs";
import * as path from "path";

interface GuardFinding {
	file: string;
	line: number;
	text: string;
	fix: string;
}

interface Rule {
	re: RegExp;
	fix: string;
	mainComponent?: boolean;
}

// Variable methods take the object under dynamic-page; given an id they throw.
// The three rules below catch an id given as a quoted string, a template literal,
// or a `.id` read (`v.id`, `v?.id`, `a.b?.id`), on one line. They don't catch a
// plain variable that happens to hold an id (`variableId`), a call split across
// lines, or a first argument that is itself a call (`n.setBoundVariable(pick(a, "b"), v)`
// is skipped on purpose, so a comma inside a call can't pass for the argument
// separator). toko-atlas's `variable-method-string-id` check covers more.
const ID_ARG = "(?:['\"`]|(?:\\w+\\??\\.)+id\\b)";
const VARIABLE_OBJECT_FIX =
	"pass the Variable or VariableCollection object, not its id (look it up with await figma.variables.get…ByIdAsync(id))";

const RULES: Rule[] = [
	{ re: /\bfigma\.getNodeById\s*\(/, fix: "use await figma.getNodeByIdAsync()" },
	{ re: /\bfigma\.getStyleById\s*\(/, fix: "use await figma.getStyleByIdAsync()" },
	{
		re: /\bfigma\.variables\.getVariableById\s*\(/,
		fix: "use await figma.variables.getVariableByIdAsync()",
	},
	{
		re: /\bfigma\.variables\.getVariableCollectionById\s*\(/,
		fix: "use await figma.variables.getVariableCollectionByIdAsync()",
	},
	{ re: /\bfigma\.currentPage\s*=(?!=)/, fix: "use await figma.setCurrentPageAsync(page)" },
	{
		re: /\bfigma\.getLocal(Paint|Text|Effect|Grid)Styles\s*\(/,
		fix: "use the getLocal…StylesAsync() form",
	},
	{
		re: /\.\s*(fill|stroke|effect|text|grid)StyleId\s*=(?!=)/,
		fix: "use await node.set…StyleIdAsync(id)",
	},
	{
		re: /(?:\b([A-Za-z0-9_$]+))?\.\s*mainComponent\b(?!\s*Async|\s*=(?!=))/,
		fix: "use await instance.getMainComponentAsync()",
		mainComponent: true,
	},
	{ re: new RegExp("\\.setBoundVariable\\(\\s*[^,()]+,\\s*" + ID_ARG), fix: VARIABLE_OBJECT_FIX },
	{ re: new RegExp("\\.(set|clear)ExplicitVariableModeForCollection\\(\\s*" + ID_ARG), fix: VARIABLE_OBJECT_FIX },
	{ re: new RegExp("figma\\.variables\\.createVariable\\(\\s*[^,()]+,\\s*" + ID_ARG), fix: VARIABLE_OBJECT_FIX },
];

const ALLOW = "dynamic-page-guard: allow";

/**
 * Findings the scan tolerates for now, matched on file and trimmed line text
 * (not line numbers). Only for code.js lines a server-only release can't
 * change: any edit to code.js, even a comment, changes the plugin's hash.
 * Fix the line in a plugin release and remove its entry; the scan test
 * fails while an entry no longer matches a finding.
 */
const KNOWN_FINDINGS: { file: string; text: string }[] = [
	// LINT_DESIGN's token-misuse rule: the lookup throws under dynamic-page and
	// a try swallows it, so the rule never reports anything (#34).
	{ file: "figma-desktop-bridge/code.js", text: "var tmVar = figma.variables.getVariableById(tmVarId);" },
];
const DTO_WINDOW = 25;

function scanSource(file: string, source: string): GuardFinding[] {
	const lines = source.split(/\r?\n/);
	const findings: GuardFinding[] = [];
	lines.forEach((text, i) => {
		const trimmed = text.trim();
		if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return;
		if (text.includes(ALLOW)) return;
		for (const rule of RULES) {
			// Every match on the line, not just the first; one finding per line per rule.
			for (const m of text.matchAll(new RegExp(rule.re.source, "g"))) {
				if (rule.mainComponent && m[1]) {
					const recv = m[1].replace(/\$/g, "\\$");
					const assign = new RegExp(`\\b${recv}\\s*\\.\\s*mainComponent\\s*=\\s*\\{`);
					const before = text.slice(0, m.index);
					const window = [...lines.slice(Math.max(0, i - DTO_WINDOW), i), before];
					if (window.some((l) => assign.test(l))) continue;
				}
				findings.push({ file, line: i + 1, text: trimmed, fix: rule.fix });
				break;
			}
		}
	});
	return findings;
}

const fmt = (f: GuardFinding) => `${f.file}:${f.line}  ${f.text}  → ${f.fix}`;

describe("dynamic-page guard rules", () => {
	const flagged = (src: string) => scanSource("x.ts", src);

	it.each([
		['figma.getNodeById("1:2")'],
		["figma.getStyleById(id)"],
		["figma.variables.getVariableById(id)"],
		["figma.variables.getVariableCollectionById(id)"],
		["figma.currentPage = p"],
		["figma.getLocalPaintStyles()"],
		["node.fillStyleId = id"],
		['n.setBoundVariable("width", "VariableID:1:2")'],
		["n.setBoundVariable('width', v.id)"],
		["node.setBoundVariable(field, alias.id)"],
		["frame.setExplicitVariableModeForCollection(collection.id, modeId)"],
		['frame.clearExplicitVariableModeForCollection("VariableCollectionId:1:0")'],
		['figma.variables.createVariable("x", collection.id, "COLOR")'],
		['figma.variables.createVariable("x", "VariableCollectionId:1:0", "COLOR")'],
		// A template literal in the id position.
		["n.setBoundVariable('width', `VariableID:${n}`)"],
		["frame.setExplicitVariableModeForCollection(`VariableCollectionId:${n}`, modeId)"],
		["frame.clearExplicitVariableModeForCollection(`VariableCollectionId:1:0`)"],
		['figma.variables.createVariable("x", `VariableCollectionId:${n}`, "COLOR")'],
		// Optional chaining on the id.
		["n.setBoundVariable('width', v?.id)"],
		["node.setBoundVariable(field, a.b?.id)"],
		["frame.setExplicitVariableModeForCollection(collection?.id, modeId)"],
		["frame.clearExplicitVariableModeForCollection(this.collection?.id)"],
		['figma.variables.createVariable("x", collection?.id, "COLOR")'],
	])("flags %s", (src) => {
		expect(flagged(src)).toHaveLength(1);
	});

	it("suggests the async variable lookups", () => {
		expect(flagged("figma.variables.getVariableById(id)")[0].fix).toBe(
			"use await figma.variables.getVariableByIdAsync()",
		);
		expect(flagged("figma.variables.getVariableCollectionById(id)")[0].fix).toBe(
			"use await figma.variables.getVariableCollectionByIdAsync()",
		);
	});

	it("flags the 0.6.6 read, and only the n.mainComponent reads", () => {
		const src = "if (n.mainComponent) { props.mainComponent = { id: n.mainComponent.id } }";
		const f = flagged(src);
		expect(f).toHaveLength(1);
		expect(f[0].line).toBe(1);
		const multi = [
			"if (n.mainComponent) {",
			"  props.mainComponent = { id: n.mainComponent.id }",
			"}",
		].join("\n");
		expect(flagged(multi).map((x) => x.line)).toEqual([1, 2]);
	});

	it("examines every match on a line, not only the first", () => {
		const src = ["props.mainComponent = {", "  id: 1,", "};", "x = props.mainComponent.id + n.mainComponent.id"].join("\n");
		expect(flagged(src).map((x) => x.line)).toEqual([4]);
	});

	it("flags a read with no receiver name", () => {
		expect(flagged("const c = foo().mainComponent")).toHaveLength(1);
	});

	it.each([
		['await figma.getNodeByIdAsync("1:2")'],
		["await figma.getStyleByIdAsync(id)"],
		["await figma.variables.getVariableByIdAsync(id)"],
		["await figma.variables.getVariableCollectionByIdAsync(id)"],
		["await figma.setCurrentPageAsync(p)"],
		["await figma.getLocalPaintStylesAsync()"],
		["await node.setFillStyleIdAsync(id)"],
		["if (figma.currentPage === p) {}"],
		["instance.mainComponent = component"],
		["props.mainComponent = { id: 1 }; x = props.mainComponent.id"],
		["// reading n.mainComponent throws"],
		["  * n.mainComponent is async"],
		["/* n.mainComponent */"],
		["const c = await n.getMainComponentAsync()"],
		['n.setBoundVariable("width", null)'],
		['n.setBoundVariable("width", variable)'],
		["frame.setExplicitVariableModeForCollection(collection, modeId)"],
		// A first argument with a comma inside a call isn't mistaken for the separator.
		['n.setBoundVariable(pick(a, "b"), variable)'],
		["n.setBoundVariable(pick(a, 'b'), variable)"],
		['figma.variables.createVariable(pick(a, "b"), collection, "COLOR")'],
		// `.id` has to be the whole name, and optional chaining on another property isn't an id.
		['n.setBoundVariable("width", v?.identity)'],
		['n.setBoundVariable("width", v?.value)'],
		["figma.variables.createVariable(v.name, collection, v.resolvedType)"],
		["figma.variables.setBoundVariableForPaint(paint, 'color', v)"],
		["r.mainComponent = n.mainComponent; // dynamic-page-guard: allow (REST node, not the Plugin API)"],
	])("does not flag %s", (src) => {
		expect(flagged(src)).toEqual([]);
	});

	it("skips a receiver assigned a plain object within the previous 25 lines", () => {
		const src = ["props.mainComponent = {", "  id: 1,", "};", "x = props.mainComponent.id"].join("\n");
		expect(flagged(src)).toEqual([]);
		const far = [
			"props.mainComponent = { id: 1 };",
			...Array(26).fill("noop();"),
			"x = props.mainComponent.id",
		].join("\n");
		expect(flagged(far)).toHaveLength(1);
	});
});

describe("dynamic-page guard scan", () => {
	const root = path.resolve(__dirname, "..");

	function sourceFiles(): string[] {
		const srcDir = path.join(root, "src");
		const ts = (fs.readdirSync(srcDir, { recursive: true }) as string[])
			.filter((p) => p.endsWith(".ts"))
			.map((p) => path.join("src", p));
		return [path.join("figma-desktop-bridge", "code.js"), ...ts.sort()];
	}

	it("actually reads the files it scans", () => {
		const files = sourceFiles();
		expect(files.filter((f) => f.endsWith(".ts")).length).toBeGreaterThan(50);
		expect(fs.readFileSync(path.join(root, files[0]), "utf8").length).toBeGreaterThan(0);
	});

	function scanAll(): GuardFinding[] {
		const findings: GuardFinding[] = [];
		for (const rel of sourceFiles()) {
			const source = fs.readFileSync(path.join(root, rel), "utf8");
			findings.push(...scanSource(rel.split(path.sep).join("/"), source));
		}
		return findings;
	}

	const isKnown = (f: GuardFinding, k: { file: string; text: string }) => f.file === k.file && f.text === k.text;

	it("finds no call that throws under dynamic-page, apart from the known findings", () => {
		const findings = scanAll().filter((f) => !KNOWN_FINDINGS.some((k) => isKnown(f, k)));
		expect(findings.map(fmt)).toEqual([]);
	});

	it("every known finding still occurs (remove an entry once its line is fixed)", () => {
		const findings = scanAll();
		const stale = KNOWN_FINDINGS.filter((k) => !findings.some((f) => isKnown(f, k)));
		expect(stale).toEqual([]);
	});
});
