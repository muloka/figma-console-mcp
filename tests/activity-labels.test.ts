/**
 * Activity names the app behind each command once the window has seen more than
 * one (#56). An app is a name on a connection: one server can serve several.
 */
import { loadWholeWindow, windowMethods, type WholeWindow, type WholeWindowOptions } from "./helpers/whole-window";

const load = (options: Partial<WholeWindowOptions> = {}) =>
	loadWholeWindow({
		ports: [9223, 9224],
		plugin: (m) => (m.type === "RENAME_NODE" ? { type: "RENAME_NODE_RESULT", requestId: m.requestId, success: true } : undefined),
		...options,
	});
const rename = (window: WholeWindow, port: number, app?: unknown) =>
	window.command(port, "RENAME_NODE", { nodeId: "1:2", newName: "Card" }, app as string);
/** A command that makes no row, and that the fake plugin doesn't answer. */
const quietly = (window: WholeWindow, port: number, app?: string) => {
	void window.command(port, "GET_COMPONENT", { nodeId: "1:2" }, app);
};

const messageOf = (row: any): string => row.querySelector(".log-msg").textContent;
/** Activity's rows, without the window's own. */
const commandRows = (window: WholeWindow) => window.rows().filter((row) => messageOf(row) !== "Connected");
/** Each row's label, or null. */
const labels = (window: WholeWindow) => commandRows(window).map((row) => row.querySelector(".log-app")?.textContent ?? null);
const counts = (window: WholeWindow) => commandRows(window).map((row) => row.querySelector(".log-count")!.textContent);
/** The copied log's lines for commands, without their time. */
const copiedLines = (window: WholeWindow) =>
	window
		.copied()
		.split("\n")
		.map((line) => /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d {2}(.*Rename node)$/.exec(line)?.[1])
		.filter((line) => line !== undefined);

describe("with one app", () => {
	it("Activity looks as it did before labels", async () => {
		const window = await load();
		await rename(window, 9223, "Claude Code");
		await rename(window, 9223, "Claude Code");
		const rows = commandRows(window);
		expect(rows).toHaveLength(1);
		expect(rows[0].className).toBe("log-entry info");
		expect(rows[0].innerHTML.replace(/\d\d:\d\d:\d\d/, "TIME")).toBe(
			'<span class="log-ts">TIME</span><span class="log-msg" title="Rename node">Rename node</span><span class="log-count">×2</span>',
		);
		expect(copiedLines(window)).toEqual(["Rename node", "Rename node"]);
	});

	it("a restart on the same port is still one app", async () => {
		// The window dials again 1 s after a drop: run its clock 50 times as fast.
		const window = await load({
			setTimeout: (fn, ms) => {
				const timer = setTimeout(fn, ms / 50);
				timer.unref();
				return timer;
			},
		});
		await rename(window, 9223, "Claude Code");
		await window.reconnect(9223);
		await rename(window, 9223, "Claude Code");
		expect(labels(window).length).toBeGreaterThan(0);
		expect(labels(window).every((label) => label === null)).toBe(true);
	});
});

describe("with more than one", () => {
	it("two names on one connection both show, and the first row stays as it was", async () => {
		const window = await load();
		await rename(window, 9223, "Claude Code");
		await rename(window, 9223, "Codex");
		await rename(window, 9223, "Claude Code");
		expect(labels(window)).toEqual([null, "Codex", "Claude Code"]);
	});

	it("the same command from each makes two rows, and a repeat from one still folds", async () => {
		const window = await load();
		quietly(window, 9223, "Claude Code");
		await rename(window, 9223, "Codex");
		await rename(window, 9223, "Codex");
		await rename(window, 9223, "Claude Code");
		await rename(window, 9223, "Claude Code");
		expect(labels(window)).toEqual(["Codex", "Claude Code"]);
		expect(counts(window)).toEqual(["×2", "×2"]);
	});

	it("two with one name show their ports", async () => {
		const window = await load();
		await rename(window, 9223, "Claude Code");
		await rename(window, 9224, "Claude Code");
		await rename(window, 9223, "Claude Code");
		expect(labels(window)).toEqual([null, "Claude Code · 9224", "Claude Code · 9223"]);
	});

	it("one that makes no row still counts, and an old unlabelled row doesn't take the next repeat", async () => {
		const window = await load();
		await rename(window, 9223, "Claude Code");
		quietly(window, 9223, "Codex");
		await rename(window, 9223, "Claude Code");
		expect(labels(window)).toEqual([null, "Claude Code"]);
		// A second app of the same name arrives between two repeats: the label changes, so the row does.
		quietly(window, 9224, "Claude Code");
		await rename(window, 9223, "Claude Code");
		expect(labels(window)).toEqual([null, "Claude Code", "Claude Code · 9223"]);
		expect(copiedLines(window)).toEqual([
			"Rename node",
			"[Claude Code] Rename node",
			"[Claude Code · 9223] Rename node",
		]);
	});

	it.each([["no name", undefined], ["a name of spaces", "  \n "], ["a name that isn't a string", 7]])(
		"%s shows as its port",
		async (_what, app) => {
			const window = await load();
			await rename(window, 9223, "Claude Code");
			await rename(window, 9224, app);
			expect(labels(window)).toEqual([null, "port 9224"]);
		},
	);

	it("a command that fails keeps its label, and its row turns red", async () => {
		const window = await load({
			plugin: (m) =>
				m.type === "RENAME_NODE" ? { type: "RENAME_NODE_RESULT", requestId: m.requestId, success: false, error: "no" } : undefined,
		});
		quietly(window, 9223, "Claude Code");
		await rename(window, 9223, "Codex");
		expect(labels(window)).toEqual(["Codex"]);
		expect(commandRows(window)[0].className).toBe("log-entry error");
		expect(copiedLines(window)).toEqual(["[!]  [Codex] Rename node"]);
	});
});

describe("a name from outside", () => {
	/** The row of a rename from `app`, with another app already seen. */
	async function rowFor(app: string, port = 9224) {
		const window = await load();
		quietly(window, 9223, "Other");
		quietly(window, 9223, app);
		await rename(window, port, app);
		return commandRows(window)[0];
	}

	it("shows markup as text", async () => {
		const app = "<img src=x onerror=1>";
		const row = await rowFor(app);
		expect(row.innerHTML).toContain("&lt;img src=x onerror=1&gt;");
		expect(row.all().map((e) => e.tagName)).toEqual(row.all().map(() => "span"));
		expect(row.querySelector(".log-app-name")!.textContent).toBe(app);
	});

	it("is cut to 24 characters, with the port whole and beside it, and 200 characters in the tooltip", async () => {
		const label = (await rowFor("m".repeat(300))).querySelector(".log-app")!;
		expect(label.children.map((e) => e.textContent)).toEqual([`${"m".repeat(23)}…`, " · 9224"]);
		expect(label.children[0].className).toBe("log-app-name");
		expect(label.title).toBe(`${"m".repeat(200)} · 9224`);
	});

	it("is cut between characters, not inside one", async () => {
		const label = (await rowFor("🙂".repeat(30))).querySelector(".log-app-name")!;
		expect(label.textContent).toBe(`${"🙂".repeat(23)}…`);
	});

	it("loses line breaks and invisible direction marks", async () => {
		const label = (await rowFor(" Claude\r\n\u202e\u2066 Code\u0007 ")).querySelector(".log-app-name")!;
		expect(label.textContent).toBe("Claude Code");
	});
});

describe("every command knows its app", () => {
	// GET_COMPONENT has its own way to the plugin and never made a row; the other two are answered in the window.
	const NO_ROW = ["GET_COMPONENT", "CLEAR_CONSOLE", "GET_VARIABLES_DATA"];

	it.each(windowMethods())("%s", async (method) => {
		const window = await load({ plugin: undefined });
		quietly(window, 9223, "Claude Code");
		quietly(window, 9223, "Codex");
		void window.command(9223, method, { nodeId: "1:2", imageData: "" }, "Codex");
		expect(labels(window)).toEqual(NO_ROW.includes(method) ? [] : ["Codex"]);
	});
});
