import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NODE_LOOKUP_TIMEOUT_MS } from "../src/core/figma-timeout-error";

// Every command has two budgets: the plugin's (a timer in ui.html) and the
// server's (a Node timer in websocket-connector.ts). The server's must outlast
// the plugin's, so the plugin's own answer, or Figma's error, arrives first.

const ROOT = join(__dirname, "..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

type Budget = number | "computed";
type Call = { command: string; budget: Budget };

/** The text between the "(" at `open` and its matching ")", with the end index. */
function callArguments(src: string, open: number): { args: string[]; end: number } {
	const args: string[] = [];
	let depth = 0;
	let start = open + 1;
	let quote = "";
	for (let i = open; i < src.length; i++) {
		const c = src[i];
		if (quote) {
			if (c === "\\") i++;
			else if (c === quote) quote = "";
			continue;
		}
		if (c === "'" || c === '"' || c === "`") quote = c;
		else if (c === "(" || c === "{" || c === "[") depth++;
		else if (c === ")" || c === "}" || c === "]") {
			depth--;
			if (depth === 0) {
				args.push(src.slice(start, i));
				return { args, end: i };
			}
		} else if (c === "," && depth === 1) {
			args.push(src.slice(start, i));
			start = i + 1;
		}
	}
	throw new Error(`unbalanced call at ${open}`);
}

function collectCalls(src: string, pattern: RegExp, defaultBudget: number): Call[] {
	const calls: Call[] = [];
	for (const m of src.matchAll(pattern)) {
		const open = m.index! + m[0].indexOf("(");
		const { args } = callArguments(src, open);
		const budgetArg = args[2]?.trim();
		let budget: Budget;
		if (budgetArg === undefined || budgetArg === "") budget = defaultBudget;
		else if (/^\d+$/.test(budgetArg)) budget = Number(budgetArg);
		else budget = "computed";
		calls.push({ command: m[1], budget });
	}
	return calls;
}

function fold(calls: Call[]): Map<string, Budget> {
	const byCommand = new Map<string, Budget[]>();
	for (const { command, budget } of calls) byCommand.set(command, [...(byCommand.get(command) ?? []), budget]);
	const out = new Map<string, Budget>();
	for (const [command, budgets] of byCommand) {
		if (budgets.includes("computed")) {
			out.set(command, "computed");
			continue;
		}
		const distinct = [...new Set(budgets)];
		if (distinct.length > 1) throw new Error(`${command} is sent with different budgets: ${distinct.join(", ")}`);
		out.set(command, distinct[0]);
	}
	return out;
}

function pluginBudgets(): Map<string, Budget> {
	const ui = read("figma-desktop-bridge/ui.html");
	const def = /timeoutMs = timeoutMs \|\| (\d+)/.exec(ui);
	if (!def) throw new Error("ui.html's default budget not found");
	const calls = collectCalls(ui, /(?<![\w.])window\.sendPluginCommand\(\s*'([A-Z_]+)'/g, Number(def[1]));
	const component = /var COMPONENT_REQUEST_TIMEOUT_MS = (\d+);/.exec(ui);
	if (component) calls.push({ command: "GET_COMPONENT", budget: Number(component[1]) });
	return fold(calls);
}

function serverBudgets(): Map<string, Budget> {
	const server = read("src/core/websocket-server.ts");
	const def = /sendCommand\([^)]*timeoutMs = (\d+)/.exec(server);
	if (!def) throw new Error("websocket-server.ts's default budget not found");
	return fold(collectCalls(read("src/core/websocket-connector.ts"), /sendCommand\(\s*'([A-Z_]+)'/g, Number(def[1])));
}

describe("command time-out tables", () => {
	const plugin = pluginBudgets();
	const server = serverBudgets();

	it("parses every command", () => {
		expect(plugin.size).toBeGreaterThanOrEqual(50);
		expect(server.size).toBeGreaterThanOrEqual(50);
		const missing = [...server.keys()].filter((c) => !plugin.has(c));
		expect(missing).toEqual([]);
		expect(plugin.get("GET_ANNOTATIONS")).toEqual(expect.any(Number));
		expect(plugin.get("SET_IMAGE_FILL")).toEqual(expect.any(Number));
		expect(plugin.get("CREATE_COMPONENT_SET")).toBe("computed");
		expect(server.get("CREATE_COMPONENT_SET")).toBe("computed");
	});

	it("computed budgets are the known two", () => {
		const computed = [...server].filter(([, b]) => b === "computed").map(([c]) => c);
		expect(computed.sort()).toEqual(["CREATE_COMPONENT_SET", "EXECUTE_CODE"]);
	});

	it("the server waits at least 2 s longer than the plugin", () => {
		const failures: Array<{ command: string; plugin: Budget | undefined; server: Budget }> = [];
		for (const [command, s] of server) {
			if (s === "computed") continue;
			const p = plugin.get(command);
			if (typeof p !== "number" || s - p < 2000) failures.push({ command, plugin: p, server: s });
		}
		expect(failures).toEqual([]);
	});

	it("code.js stops deleting at least 2 s before the window gives up", () => {
		const cutoff = /Date\.now\(\) - started > (\d+)/.exec(read("figma-desktop-bridge/code.js"));
		expect((plugin.get("DELETE_NODE") as number) - Number(cutoff?.[1])).toBeGreaterThanOrEqual(2000);
	});

	const NODE_LOOKUPS = [
		"GET_ANNOTATIONS", "SET_ANNOTATIONS", "GET_COMPONENT", "INSTANTIATE_COMPONENT", "RESIZE_NODE", "MOVE_NODE",
		"CLONE_NODE", "DELETE_NODE", "RENAME_NODE", "SET_TEXT_CONTENT", "CREATE_CHILD_NODE", "SET_NODE_DESCRIPTION",
		"SET_INSTANCE_PROPERTIES", "ADD_COMPONENT_PROPERTY", "EDIT_COMPONENT_PROPERTY", "DELETE_COMPONENT_PROPERTY",
		"CREATE_SLOT", "APPEND_TO_SLOT", "RESET_SLOT", "SET_NODE_OPACITY", "SET_NODE_CORNER_RADIUS",
		"CREATE_CONNECTOR", "SET_IMAGE_FILL", "GET_SLOTS", "GET_CONNECTIONS", "CAPTURE_SCREENSHOT",
		"ANALYZE_COMPONENT_SET", "DEEP_GET_COMPONENT", "LINT_DESIGN", "AUDIT_COMPONENT_ACCESSIBILITY",
	];

	it("node lookups get at least 15 s in the plugin", () => {
		const short = NODE_LOOKUPS.filter((c) => {
			const p = plugin.get(c);
			return typeof p !== "number" || p < NODE_LOOKUP_TIMEOUT_MS;
		}).map((c) => ({ command: c, plugin: plugin.get(c) }));
		expect(short).toEqual([]);
	});

	it("INSTANTIATE_COMPONENT covers two imports and a lookup", () => {
		const p = plugin.get("INSTANTIATE_COMPONENT");
		expect(typeof p).toBe("number");
		expect(p as number).toBeGreaterThanOrEqual(2 * 15000 + 11000);
	});

	it("server-built node scripts use the shared budget", () => {
		for (const file of ["src/core/slot-tools.ts", "src/core/figjam-tools.ts", "src/local.ts"]) {
			const src = read(file);
			const hit = [...src.matchAll(/executeCodeViaUI\(/g)].some((m) => {
				const { args } = callArguments(src, m.index! + m[0].length - 1);
				return args[1]?.trim() === "NODE_LOOKUP_TIMEOUT_MS";
			});
			expect({ file, hit }).toEqual({ file, hit: true });
		}
		expect(read("src/core/write-tools.ts")).not.toContain("PAINT_SCRIPT_TIMEOUT_MS");
	});
});
