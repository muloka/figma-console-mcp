/**
 * figma_arrange_component_set's script, run for real against a fake `figma`
 * (tests/helpers/fake-figma-nodes.ts) the way the plugin runs it, with
 * assertions on the node tree it leaves behind.
 *
 * The script removes only the container a previous run built around this
 * set, and only when it holds nothing but that previous arrangement. It works
 * on the set's own page and touches nothing else.
 */

import { registerWriteTools } from "../src/core/write-tools";
import { asRegisterTool } from "./helpers/as-register-tool";
import {
	createFakeFigma,
	isDescendant,
	type FakeFigma,
	type FakeNode,
	type FakePage,
} from "./helpers/fake-figma-nodes";

// ============================================================================
// The tool, registered once; its connector keeps the script it was sent
// ============================================================================

const tools: Record<string, { description: string; handler: (args: any) => Promise<any> }> = {};
let sentScript: string | null = null;
/** While figma_create_component_set runs: the fake its script runs against, and the set the bridge "created". */
let creating: { fake: FakeFigma; set: FakeNode } | null = null;
/** While set: the fake the arrange script runs against, with a throw reported as the plugin does. */
let running: FakeFigma | null = null;
const connector = {
	executeCodeViaUI: async (code: string) => {
		sentScript = code;
		if (running) {
			try {
				return { success: true, result: await runScript(running, code) };
			} catch (e: any) {
				return { success: false, error: e.message };
			}
		}
		if (creating) return { success: true, result: await runScript(creating.fake, code) };
		return { success: true, result: { success: true } };
	},
	createComponentSet: async () => {
		if (!creating) throw new Error("createComponentSet called outside createArranged");
		const { set } = creating;
		return { success: true, data: { componentSet: { id: set.id, name: set.name }, variantCount: set.children.length } };
	},
};
registerWriteTools(
	{
		registerTool: asRegisterTool((name: string, description: string, _schema: any, handler: any) => {
			tools[name] = { description, handler };
		}),
	} as any,
	async () => connector as any,
);

async function arrangeScript(args: Record<string, unknown>): Promise<string> {
	sentScript = null;
	await tools.figma_arrange_component_set.handler(args);
	if (sentScript === null) throw new Error("figma_arrange_component_set sent no script");
	return sentScript;
}

/** Runs a generated script against the fake, as the plugin would. */
function runScript(fake: FakeFigma, script: string): Promise<any> {
	return new Function("figma", "return (async () => {\n" + script + "\n})();")(fake.figma);
}

/** Runs the tool's script against the fake. */
async function arrange(fake: FakeFigma, args: Record<string, unknown>): Promise<any> {
	return runScript(fake, await arrangeScript(args));
}

/**
 * Runs figma_create_component_set with autoArrange as if the bridge had just
 * combined `set`; its arrange script runs against the fake. Returns the reply.
 */
async function createArranged(fake: FakeFigma, set: FakeNode): Promise<any> {
	creating = { fake, set };
	try {
		const reply = await tools.figma_create_component_set.handler({
			componentIds: set.children.map((v) => v.id),
			autoArrange: true,
		});
		return JSON.parse(reply.content[0].text);
	} finally {
		creating = null;
	}
}

// ============================================================================
// Fixtures
// ============================================================================

const VARIANTS = [
	"Size=S, State=Default",
	"Size=S, State=Hover",
	"Size=L, State=Default",
	"Size=L, State=Hover",
];

function componentSet(
	fake: FakeFigma,
	parent: FakeNode,
	name: string,
	at = { x: 0, y: 0 },
	variants = VARIANTS,
): FakeNode {
	const set = fake.add(parent, "COMPONENT_SET", { name, ...at, width: 300, height: 200 });
	variants.forEach((variant, i) => {
		fake.add(set, "COMPONENT", { name: variant, x: i * 10, y: i * 5, width: 80, height: 40 });
	});
	return set;
}

function ancestors(node: FakeNode): FakeNode[] {
	const found: FakeNode[] = [];
	for (let n = node.parent; n; n = n.parent) found.push(n);
	return found;
}

/** Every `Component Container` frame around a node, nearest first. */
function containersAround(node: FakeNode): FakeNode[] {
	return ancestors(node).filter((n) => n.type === "FRAME" && n.name === "Component Container");
}

function containerOf(node: FakeNode): FakeNode {
	const [container] = containersAround(node);
	if (!container) throw new Error(`${node.name} is in no Component Container`);
	return container;
}

/** The layer at `path` (child names) inside `node`. */
function layerAt(node: FakeNode, path: string[]): FakeNode {
	let found = node;
	for (const name of path) {
		const next = found.children.find((c) => c.name === name);
		if (!next) throw new Error(`No "${name}" in "${found.name}"`);
		found = next;
	}
	return found;
}

function pageOf(node: FakeNode): FakeNode | undefined {
	return ancestors(node).find((n) => n.type === "PAGE");
}

const ids = (nodes: FakeNode[]) => nodes.map((n) => n.id);
const positions = (set: FakeNode) => set.children.map((v) => [v.x, v.y]);

function setOnAnotherPage() {
	const fake = createFakeFigma();
	const current = fake.figma.currentPage;
	const picked = fake.add(current, "FRAME", { name: "Picked" });
	current.selection = [picked];
	const other = fake.addPage("Other", { loaded: false });
	const neighbour = fake.add(other, "FRAME", { name: "Neighbour" });
	const a = componentSet(fake, other, "A", { x: 400, y: 300 });
	return { fake, current, picked, other, neighbour, a };
}

/** Records `state()` at the moment the page's `loadAsync` is called. */
function recordStateAtLoad(page: FakePage, state: () => unknown): { atLoad?: unknown } {
	const seen: { atLoad?: unknown } = {};
	const load = page.loadAsync;
	page.loadAsync = async () => {
		seen.atLoad = state();
		await load();
	};
	return seen;
}

// ============================================================================
// Tests
// ============================================================================

describe("figma_arrange_component_set script", () => {
	it("the script's first line names it for the plugin's activity log", async () => {
		const fake = createFakeFigma();
		const a = componentSet(fake, fake.figma.currentPage, "A");
		sentScript = null;
		await arrange(fake, { componentSetId: a.id });
		expect(sentScript?.trim().split("\n")[0]).toBe("// Arrange component set");
	});

	it("arranging A leaves B, B's container and B's variants", async () => {
		const fake = createFakeFigma();
		const page = fake.figma.currentPage;
		const a = componentSet(fake, page, "A");
		const b = componentSet(fake, page, "B", { x: 1000, y: 0 });

		await arrange(fake, { componentSetId: b.id });
		const bContainer = containerOf(b);
		const bWrapper = b.parent;
		const bPositions = positions(b);

		await arrange(fake, { componentSetId: a.id });

		expect(bContainer.removed).toBe(false);
		expect(bContainer.parent).toBe(page);
		expect(b.removed).toBe(false);
		expect(b.parent).toBe(bWrapper);
		expect(containersAround(b)).toEqual([bContainer]);
		expect(positions(b)).toEqual(bPositions);
		expect(b.children).toHaveLength(VARIANTS.length);
		expect(containerOf(a)).not.toBe(bContainer);
	});

	it("re-running A replaces A's container in place", async () => {
		const fake = createFakeFigma();
		const page = fake.figma.currentPage;
		const before = fake.add(page, "FRAME", { name: "Before" });
		const a = componentSet(fake, page, "A");
		const after = fake.add(page, "FRAME", { name: "After" });

		await arrange(fake, { componentSetId: a.id });
		const old = containerOf(a);
		page.insertChild(1, old);
		old.x = 321;
		old.y = -45;
		expect(ids(page.children)).toEqual([before.id, old.id, after.id]);

		const result = await arrange(fake, { componentSetId: a.id });

		expect(old.parent).toBeNull();
		expect(old.removed).toBe(true);
		const around = containersAround(a);
		expect(around).toHaveLength(1);
		const [container] = around;
		expect(container.parent).toBe(page);
		expect(ids(page.children)).toEqual([before.id, container.id, after.id]);
		expect([container.x, container.y]).toEqual([321, -45]);
		expect(result.containerId).toBe(container.id);
		expect(result.removedContainerId).toBe(old.id);
		expect(result.keptContainer).toBeNull();
	});

	it("unrelated page-level nodes named like arrangement parts survive", async () => {
		const fake = createFakeFigma();
		const page = fake.figma.currentPage;
		const lookalikes = [
			fake.add(page, "FRAME", { name: "Component Container" }),
			fake.add(page, "FRAME", { name: "Row Labels" }),
			fake.add(page, "FRAME", { name: "Column Headers" }),
			fake.add(page, "TEXT", { name: "Row: x" }),
		];
		const a = componentSet(fake, page, "A");

		await arrange(fake, { componentSetId: a.id });
		await arrange(fake, { componentSetId: a.id });

		for (const node of lookalikes) {
			expect({ name: node.name, removed: node.removed, onPage: node.parent === page }).toEqual({
				name: node.name,
				removed: false,
				onPage: true,
			});
		}
	});

	it.each([
		["one property", ["State=Default", "State=Hover"]],
		["three properties", [
			"Tone=Dark, Size=S, State=Default",
			"Tone=Dark, Size=L, State=Hover",
			"Tone=Light, Size=S, State=Default",
			"Tone=Light, Size=L, State=Hover",
		]],
	])("a re-run over a set with %s replaces the container the first run built", async (_shape, variants) => {
		const fake = createFakeFigma();
		const page = fake.figma.currentPage;
		const a = componentSet(fake, page, "A", { x: 0, y: 0 }, variants);

		await arrange(fake, { componentSetId: a.id });
		const old = containerOf(a);
		const result = await arrange(fake, { componentSetId: a.id });

		expect(result.keptContainer).toBeNull();
		expect(result.removedContainerId).toBe(old.id);
		expect(old.removed).toBe(true);
		expect(containersAround(a)).toHaveLength(1);
	});

	it.each(["COMPONENT", "INSTANCE", "COMPONENT_SET"])(
		"a container that also holds another component, component set or instance is kept (%s)",
		async (type) => {
			const fake = createFakeFigma();
			const page = fake.figma.currentPage;
			const a = componentSet(fake, page, "A");

			await arrange(fake, { componentSetId: a.id });
			const old = containerOf(a);
			const stray = fake.add(old, type, { name: "Stray" });
			old.x = 100;
			old.y = 50;
			old.width = 500;
			const oldIndex = page.children.indexOf(old);

			const result = await arrange(fake, { componentSetId: a.id });

			expect(old.removed).toBe(false);
			expect(old.parent).toBe(page);
			expect(page.children.indexOf(old)).toBe(oldIndex);
			expect(stray.parent).toBe(old);
			const container = containerOf(a);
			expect(container).not.toBe(old);
			expect(containersAround(a)).toHaveLength(1);
			expect(container.parent).toBe(page);
			expect(page.children.indexOf(container)).toBe(oldIndex + 1);
			expect(container.x).toBeGreaterThanOrEqual(100 + 500);
			expect(container.y).toBe(50);
			expect(result.keptContainer).toEqual({ id: old.id, reason: expect.any(String) });
			expect(result.keptContainer.reason).not.toBe("");
			expect(result.removedContainerId).toBeNull();
		},
	);

	it.each([
		["a text note in the container", [], "TEXT", "Note"],
		["a rectangle beside the set in its wrapper", ["Content Row", "Grid Column", "Component Set Wrapper"], "RECTANGLE", "Swatch"],
		["an instance inside Content Row", ["Content Row"], "INSTANCE", "Badge"],
		["an extra frame in Grid Column", ["Content Row", "Grid Column"], "FRAME", "Notes"],
		["a frame inside a row label", ["Content Row", "Row Labels", "Row: S"], "FRAME", "Marker"],
		["a layer inside a spacer", ["Content Row", "Row Labels", "Spacer"], "ELLIPSE", "Dot"],
	])("a container that also holds %s is kept, and the reason names it", async (_where, path, type, name) => {
		const fake = createFakeFigma();
		const page = fake.figma.currentPage;
		const a = componentSet(fake, page, "A");

		await arrange(fake, { componentSetId: a.id });
		const old = containerOf(a);
		const holder = layerAt(old, path as string[]);
		const stray = fake.add(holder, type as string, { name: name as string });

		const result = await arrange(fake, { componentSetId: a.id });

		expect(old.removed).toBe(false);
		expect(old.parent).toBe(page);
		expect(stray.parent).toBe(holder);
		expect(isDescendant(stray, old)).toBe(true);
		const container = containerOf(a);
		expect(container).not.toBe(old);
		expect(containersAround(a)).toHaveLength(1);
		expect(result.removedContainerId).toBeNull();
		expect(result.keptContainer).toEqual({
			id: old.id,
			reason: expect.stringContaining(`It also holds layers the arranger didn't make: "${name}" (${type})`),
		});
	});

	it("the kept reason names three foreign layers and counts the rest", async () => {
		const fake = createFakeFigma();
		const page = fake.figma.currentPage;
		const a = componentSet(fake, page, "A");
		await arrange(fake, { componentSetId: a.id });
		const old = containerOf(a);
		fake.add(old, "TEXT", { name: "Note 1" });
		fake.add(old, "RECTANGLE", { name: "Box" });
		fake.add(old, "INSTANCE", { name: "Badge" });
		fake.add(old, "TEXT", { name: "Note 2" });
		fake.add(old, "FRAME", { name: "Group" });

		const result = await arrange(fake, { componentSetId: a.id });

		expect(result.keptContainer.reason).toContain(
			'"Note 1" (TEXT), "Box" (RECTANGLE), "Badge" (INSTANCE) and 2 more',
		);
	});

	it("A's own variants don't make its container look shared", async () => {
		const fake = createFakeFigma();
		const page = fake.figma.currentPage;
		const a = componentSet(fake, page, "A");
		fake.add(a.children[0], "INSTANCE", { name: "Icon" });

		await arrange(fake, { componentSetId: a.id });
		const old = containerOf(a);
		const result = await arrange(fake, { componentSetId: a.id });

		expect(result.keptContainer).toBeNull();
		expect(result.removedContainerId).toBe(old.id);
		expect(old.removed).toBe(true);
		expect(containersAround(a)).toHaveLength(1);
	});

	it("an old container inside a SECTION is replaced inside that section at the same index", async () => {
		const fake = createFakeFigma();
		const page = fake.figma.currentPage;
		const section = fake.add(page, "SECTION", { name: "Buttons", x: 500, y: 500 });
		const note = fake.add(section, "FRAME", { name: "Note" });
		const a = componentSet(fake, page, "A");

		await arrange(fake, { componentSetId: a.id });
		const old = containerOf(a);
		section.appendChild(old);
		const other = fake.add(section, "FRAME", { name: "Other" });
		old.x = 40;
		old.y = 60;
		expect(ids(section.children)).toEqual([note.id, old.id, other.id]);

		const result = await arrange(fake, { componentSetId: a.id });

		expect(old.removed).toBe(true);
		const container = containerOf(a);
		expect(container.parent).toBe(section);
		expect(ids(section.children)).toEqual([note.id, container.id, other.id]);
		expect([container.x, container.y]).toEqual([40, 60]);
		expect(result.removedContainerId).toBe(old.id);
		expect(page.children.filter((n) => n.name === "Component Container")).toEqual([]);
	});

	it("a set on another page stays there", async () => {
		const { fake, current, picked, other, a } = setOnAnotherPage();
		const currentChildren = ids(current.children);
		const state = () => ({
			variants: positions(a),
			setParent: a.parent?.id,
			setSize: [a.width, a.height],
			currentPage: ids(current.children),
			otherPage: ids(other.children),
		});
		const before = state();
		const seen = recordStateAtLoad(other, state);

		const result = await arrange(fake, { componentSetId: a.id });

		expect(seen.atLoad).toEqual(before);
		expect(other.loaded).toBe(true);
		const container = containerOf(a);
		expect(container.parent).toBe(other);
		expect(pageOf(a)).toBe(other);
		expect(ids(other.selection)).toEqual([container.id]);
		expect(ids(current.selection)).toEqual([picked.id]);
		expect(ids(current.children)).toEqual(currentChildren);
		expect(fake.figma.viewport.scrollAndZoomIntoView).not.toHaveBeenCalled();
		expect(result.setPage).toEqual({ id: other.id, name: "Other" });
	});

	it("a re-run on another page replaces the container there without touching the view", async () => {
		const { fake, current, picked, other, neighbour, a } = setOnAnotherPage();
		await arrange(fake, { componentSetId: a.id });
		const old = containerOf(a);
		other.insertChild(0, old);
		old.x = 10;
		old.y = 20;
		expect(ids(other.children)).toEqual([old.id, neighbour.id]);
		other.loaded = false;
		other.selection = [neighbour];
		const seen = recordStateAtLoad(other, () => ({ oldRemoved: old.removed, setParent: a.parent?.id }));
		const setParent = a.parent?.id;

		const result = await arrange(fake, { componentSetId: a.id });

		expect(seen.atLoad).toEqual({ oldRemoved: false, setParent });
		expect(old.removed).toBe(true);
		const container = containerOf(a);
		expect(ids(other.children)).toEqual([container.id, neighbour.id]);
		expect([container.x, container.y]).toEqual([10, 20]);
		expect(ids(other.selection)).toEqual([container.id]);
		expect(ids(current.selection)).toEqual([picked.id]);
		expect(fake.figma.viewport.scrollAndZoomIntoView).not.toHaveBeenCalled();
		expect(result.removedContainerId).toBe(old.id);
		expect(result.setPage).toEqual({ id: other.id, name: "Other" });
	});

	it("a set on the current page is selected and zoomed", async () => {
		const fake = createFakeFigma();
		const page = fake.figma.currentPage;
		const a = componentSet(fake, page, "A");

		const result = await arrange(fake, { componentSetName: "A" });

		const container = containerOf(a);
		expect(container.parent).toBe(page);
		expect(ids(page.selection)).toEqual([container.id]);
		const zoom = fake.figma.viewport.scrollAndZoomIntoView;
		expect(zoom).toHaveBeenCalledTimes(1);
		expect(zoom.mock.calls[0][0]).toHaveLength(1);
		expect(zoom.mock.calls[0][0][0]).toBe(container);
		expect(result.removedContainerId).toBeNull();
		expect(result.keptContainer).toBeNull();
		expect(result).not.toHaveProperty("setPage");
	});

	it("a rejected loadFontAsync on a re-run changes nothing", async () => {
		const fake = createFakeFigma();
		const page = fake.figma.currentPage;
		const a = componentSet(fake, page, "A");
		await arrange(fake, { componentSetId: a.id });
		const old = containerOf(a);
		// Edits after the first run, so a re-run's grid would move them back
		a.children.forEach((v, i) => {
			v.x = 7 + i;
			v.y = 3 * i;
		});
		a.resize(999, 555);
		const state = () => ({
			page: ids(page.children),
			oldParent: old.parent?.id,
			oldRemoved: old.removed,
			setParent: a.parent?.id,
			setContainers: ids(containersAround(a)),
			variants: positions(a),
			setSize: [a.width, a.height],
		});
		const before = state();
		fake.figma.loadFontAsync.mockRejectedValue(new Error("Font Inter is unavailable"));

		await expect(arrange(fake, { componentSetId: a.id })).rejects.toThrow("Font Inter is unavailable");

		expect(state()).toEqual(before);
	});

	it("a kept auto-layout container is cleared by its pre-move width", async () => {
		const fake = createFakeFigma();
		const page = fake.figma.currentPage;
		const a = componentSet(fake, page, "A");
		await arrange(fake, { componentSetId: a.id });
		const old = containerOf(a);
		fake.add(old, "INSTANCE", { name: "Stray" });
		old.x = 100;
		old.y = 50;
		// The kept container hugs its contents: it is 600 wide around A, and
		// shrinks to 150 once A has moved out
		Object.defineProperty(old, "width", {
			configurable: true,
			get: () => (isDescendant(a, old) ? 600 : 150),
		});

		const result = await arrange(fake, { componentSetId: a.id });

		expect(result.keptContainer?.id).toBe(old.id);
		const container = containerOf(a);
		expect(container).not.toBe(old);
		expect(container.x).toBeGreaterThanOrEqual(100 + 600 + 80);
		expect(container.y).toBe(50);
	});

	it("the description no longer claims the tool is non-destructive", () => {
		const { description } = tools.figma_arrange_component_set;

		expect(description).not.toMatch(/non-destructive/i);
		expect(description).not.toMatch(/safe to re-run/i);
		expect(description).toMatch(/other component sets/i);
	});
});

describe("figma_arrange_component_set and the default variant", () => {
	/** A set whose top-left variant is `standard`, by default its last layer. */
	function setWith(names: string[], sizes: Record<string, [number, number]> = {}, standard = names.at(-1)!) {
		const fake = createFakeFigma();
		const set = componentSet(fake, fake.figma.currentPage, "Button", { x: 0, y: 0 }, names);
		for (const v of set.children) {
			[v.width, v.height] = sizes[v.name] ?? [80, 40];
			[v.x, v.y] = v.name === standard ? [0, 0] : [500, 500];
		}
		return { fake, set, standard: set.children.find((v) => v.name === standard)! };
	}

	it("its values come first, and it stays the default", async () => {
		const { fake, set, standard } = setWith(["Size=L, State=Hover", "Size=S, State=Hover", "Size=L, State=Rest", "Size=S, State=Rest"]);
		const reply = await arrange(fake, { componentSetId: set.id });
		expect(set.defaultVariant).toBe(standard);
		expect(reply.grid).toMatchObject({ columnValues: ["Rest", "Hover"], rowLabels: ["S", "L"] });
		expect(reply.defaultVariant).toEqual({ id: standard.id, name: standard.name });
		expect(reply).not.toHaveProperty("defaultVariantBefore");
	});

	// How Figma decides that two variants are level isn't measured. This is the strictest way: height alone.
	it("next to a taller variant that Figma would take, it moves to its cell's corner", async () => {
		const { fake, set, standard } = setWith(["State=Open", "State=Rest"], { "State=Open": [80, 400], "State=Rest": [80, 20] });
		Object.defineProperty(set, "defaultVariant", { get: () => set.children.reduce((a, b) => (b.y < a.y || (b.y === a.y && b.x < a.x) ? b : a)) });
		const reply = await arrange(fake, { componentSetId: set.id });
		expect([standard.x, standard.y]).toEqual([24, 24]);
		expect(reply.defaultVariant.id).toBe(standard.id);
	});

	it("when Figma still takes another one, the reply names both", async () => {
		const { fake, set, standard } = setWith(["State=Open", "State=Rest"]);
		const other = set.children[0];
		let reads = 0;
		Object.defineProperty(set, "defaultVariant", { get: () => (reads++ === 0 ? standard : other) });
		expect(await arrange(fake, { componentSetId: set.id })).toMatchObject({
			defaultVariant: { id: other.id },
			defaultVariantBefore: { id: standard.id },
		});
	});

	it.each<[string, string[], string | undefined, string]>([
		["a column property the set doesn't have", VARIANTS, "state", '"Button" has no property "state", so nothing was changed. Its properties: Size, State.'],
		["one that every object has", VARIANTS, "constructor", '"Button" has no property "constructor", so nothing was changed. Its properties: Size, State.'],
		["a variant without a value for one", ["State=Rest", "Hover"], "State", 'These variants of "Button" don\'t give each property a value: "Hover". The properties are State. Nothing was changed: rename them first.'],
		["one that lacks a property the others have", ["Size=S, State=Rest", "Size=S, State=Hover", "Size=L"], undefined, 'These variants of "Button" don\'t give each property a value: "Size=L". The properties are Size, State. Nothing was changed: rename them first.'],
		["names without properties", ["Blue", "Red"], undefined, 'The variants of "Button" have no names like "State=Hover", so there is nothing to arrange them by, and nothing was changed.'],
	])("%s: refused, with everything left as it was", async (_what, names, columnProperty, error) => {
		const { fake, set } = setWith(names);
		const before = [positions(set), set.width, set.height];
		expect(await arrange(fake, { componentSetId: set.id, options: { columnProperty } })).toEqual({ error });
		expect([positions(set), set.width, set.height]).toEqual(before);
		expect(containersAround(set)).toEqual([]);
	});

	it("names without a space after the comma are read too", async () => {
		const { fake, set } = setWith(["Size=S,State=Hover", "Size=S,State=Rest"]);
		expect((await arrange(fake, { componentSetId: set.id })).grid).toMatchObject({ rows: 1, columnValues: ["Rest", "Hover"], rowProperties: ["Size"] });
	});

	it("a layer put in the old container while the fonts load keeps the container", async () => {
		const { fake, set } = setWith(["State=Open", "State=Rest"]);
		await arrange(fake, { componentSetId: set.id });
		const old = containerOf(set);
		let note: FakeNode | undefined;
		fake.figma.loadFontAsync.mockImplementation(async () => {
			note ??= fake.add(old, "COMPONENT", { name: "Note" });
		});
		const reply = await arrange(fake, { componentSetId: set.id });
		expect(old.removed).toBe(false);
		expect(note!.parent).toBe(old);
		expect(reply.keptContainer).toMatchObject({ id: old.id });
	});

	it("the set that's selected at the start is arranged, whatever is selected once the fonts are there", async () => {
		const { fake, set } = setWith(["State=Open", "State=Rest"]);
		const page = fake.figma.currentPage;
		const other = componentSet(fake, page, "Other", { x: 900, y: 0 });
		page.selection = [set];
		fake.figma.loadFontAsync.mockImplementation(async () => void (page.selection = [other]));
		expect(await arrange(fake, {})).toMatchObject({ componentSetId: set.id });
		expect(containersAround(other)).toEqual([]);
	});

	it.each<[string, (fake: FakeFigma, set: FakeNode, other: FakePage) => void, RegExp]>([
		["deleted", (_fake, set) => set.remove(), /was deleted/],
		["moved to another page", (_fake, set, other) => other.appendChild(set), /moved to another page.*nothing was changed/],
	])("a set that's %s while its page loads is left alone", async (_name, meanwhile, error) => {
		const { fake, set } = setWith(["State=Open", "State=Rest"]);
		const page = fake.figma.currentPage;
		const other = fake.addPage("Other");
		const before = positions(set);
		page.loadAsync = async () => meanwhile(fake, set, other);
		expect(await arrange(fake, { componentSetId: set.id })).toEqual({ error: expect.stringMatching(error) });
		expect(positions(set)).toEqual(before);
		expect(containersAround(set)).toEqual([]);
		expect(page.children.filter((n) => n.name === "Component Container")).toEqual([]);
	});
});

describe("figma_arrange_component_set and a removed set", () => {
	it("a removed set is refused before anything else is read", async () => {
		const removed = new Proxy({}, {
			get(_t, prop) {
				if (prop === "removed") return true;
				if (prop === "then") return undefined;
				throw new Error("The node with id 9:9 does not exist");
			},
		});
		const fake = createFakeFigma();
		(fake.figma as any).getNodeByIdAsync = async () => removed;
		await expect(arrange(fake, { componentSetId: "9:9" })).resolves.toEqual({
			error: expect.stringMatching(/was deleted/),
		});
	});

	it("a set with no page is called deleted", async () => {
		const fake = createFakeFigma();
		const set = componentSet(fake, fake.figma.currentPage, "Button");
		(set as any).parent = null;
		await expect(arrange(fake, { componentSetId: set.id })).resolves.toEqual({
			error: expect.stringMatching(/was deleted.*figma_search_components/),
		});
	});

	it("a library set is refused as a library set", async () => {
		const fake = createFakeFigma();
		const set = componentSet(fake, fake.figma.currentPage, "Button");
		(set as any).parent = null;
		(set as any).remote = true;
		const reply = await arrange(fake, { componentSetId: set.id });
		expect(reply.error).toMatch(/from a library/);
		expect(reply.error).not.toMatch(/deleted/);
	});

	it("a set under a removed page is called deleted", async () => {
		const fake = createFakeFigma();
		const set = componentSet(fake, fake.figma.currentPage, "Button");
		fake.figma.currentPage.removed = true;
		await expect(arrange(fake, { componentSetId: set.id })).resolves.toEqual({
			error: expect.stringMatching(/was deleted/),
		});
	});
});

describe("figma_create_component_set with autoArrange", () => {
	it("never takes the frame a new set was created in for its container", async () => {
		const fake = createFakeFigma();
		const page = fake.figma.currentPage;
		const frame = fake.add(page, "FRAME", { name: "Component Container", x: 50, y: 60 });
		const a = componentSet(fake, frame, "A");

		const reply = await createArranged(fake, a);

		expect(frame.removed).toBe(false);
		expect(frame.parent).toBe(page);
		const container = containerOf(a);
		expect(container).not.toBe(frame);
		expect(containersAround(a)).toEqual([container]);
		expect(reply.arrange).toMatchObject({
			arranged: true,
			containerId: container.id,
			removedContainerId: null,
			keptContainer: null,
		});
		expect(reply.arrange).not.toHaveProperty("setPage");
	});

	it("relays the arrange result's container fields and the set's page", async () => {
		const { fake, other, a } = setOnAnotherPage();

		const reply = await createArranged(fake, a);

		expect(reply.success).toBe(true);
		expect(reply.arrange).toEqual({
			arranged: true,
			containerId: containerOf(a).id,
			grid: expect.objectContaining({ rows: 2, columns: 2 }),
			removedContainerId: null,
			keptContainer: null,
			defaultVariant: { id: a.children[0].id, name: a.children[0].name },
			setPage: { id: other.id, name: "Other" },
		});
	});
});

// ============================================================================
// A failed arrange cleans up
// ============================================================================

/** Wraps createFrame and createText; returns the array of nodes they make. */
function recordCreated(fake: FakeFigma): FakeNode[] {
	const created: FakeNode[] = [];
	const { createFrame, createText } = fake.figma;
	fake.figma.createFrame = () => {
		const node = createFrame();
		created.push(node);
		return node;
	};
	fake.figma.createText = () => {
		const node = createText();
		created.push(node);
		return node;
	};
	return created;
}

/** Makes the n-th (1-based) createText call throw. */
function failOnText(fake: FakeFigma, n: number, message: string): void {
	const { createText } = fake.figma;
	let calls = 0;
	fake.figma.createText = () => {
		if (++calls === n) throw new Error(message);
		return createText();
	};
}

describe("a failed arrange cleans up", () => {
	async function firstRun() {
		const fake = createFakeFigma();
		const page = fake.figma.currentPage;
		const a = componentSet(fake, page, "A", { x: 40, y: 60 });
		return { fake, page, a };
	}

	function expectCleanFailure(
		reason: unknown,
		created: FakeNode[],
		page: FakePage,
		a: FakeNode,
		before: { page: string[]; parent: FakeNode | null; x: number; y: number },
	) {
		expect(String(reason)).toContain("boom");
		expect(String(reason)).toContain("layers this run created");
		expect(created.length).toBeGreaterThan(0);
		expect(created.every((n) => n.removed)).toBe(true);
		expect(ids(page.children)).toEqual(before.page);
		expect(a.parent).toBe(before.parent);
		expect([a.x, a.y]).toEqual([before.x, before.y]);
	}

	const snapshot = (page: FakePage, a: FakeNode) => ({ page: ids(page.children), parent: a.parent, x: a.x, y: a.y });

	it("a failure in the row-label loop removes what the run created", async () => {
		const { fake, page, a } = await firstRun();
		const before = snapshot(page, a);
		const created = recordCreated(fake);
		failOnText(fake, 2, "boom");

		const reason = await arrange(fake, { componentSetId: a.id }).catch((e) => e);

		expectCleanFailure(reason, created, page, a, before);
	});

	it("a failure in the column-header loop removes what the run created", async () => {
		const { fake, page, a } = await firstRun();
		const before = snapshot(page, a);
		const created = recordCreated(fake);
		failOnText(fake, 4, "boom");

		const reason = await arrange(fake, { componentSetId: a.id }).catch((e) => e);

		expectCleanFailure(reason, created, page, a, before);
	});

	it("a failure placing the container removes what the run created", async () => {
		const { fake, page, a } = await firstRun();
		const before = snapshot(page, a);
		const created = recordCreated(fake);
		const append = page.appendChild;
		page.appendChild = (child: FakeNode) => {
			if (child.name === "Component Container") throw new Error("boom");
			append(child);
		};

		const reason = await arrange(fake, { componentSetId: a.id }).catch((e) => e);

		expectCleanFailure(reason, created, page, a, before);
	});

	it("a failure on a re-run keeps the old container and the set in it", async () => {
		const { fake, a } = await firstRun();
		await arrange(fake, { componentSetId: a.id });
		const old = containerOf(a);
		const wrapper = a.parent;
		const created = recordCreated(fake);
		failOnText(fake, 2, "boom");

		const reason = await arrange(fake, { componentSetId: a.id }).catch((e) => e);

		expect(String(reason)).toContain("boom");
		expect(containerOf(a)).toBe(old);
		expect(old.removed).toBe(false);
		expect(a.parent).toBe(wrapper);
		expect(isDescendant(a, fake.figma.currentPage)).toBe(true);
		expect(created.length).toBeGreaterThan(0);
		expect(created.every((n) => n.removed)).toBe(true);
	});

	it("a failure after the set has moved removes nothing", async () => {
		const { fake, page, a } = await firstRun();
		const created = recordCreated(fake);
		const createFrame = fake.figma.createFrame;
		fake.figma.createFrame = () => {
			const frame = createFrame();
			const append = frame.appendChild;
			frame.appendChild = (child: FakeNode) => {
				append(child);
				if (frame.name === "Component Set Wrapper" && child.type === "COMPONENT_SET") throw new Error("boom");
			};
			return frame;
		};

		const reason = await arrange(fake, { componentSetId: a.id }).catch((e) => e);

		expect(String(reason)).toContain("boom");
		expect(String(reason)).not.toContain("layers this run created");
		expect(isDescendant(a, page)).toBe(true);
		const wrapper = a.parent!;
		expect(wrapper.name).toBe("Component Set Wrapper");
		expect(wrapper.removed).toBe(false);
		expect(created.some((n) => n.removed)).toBe(false);
		expect(containerOf(a).removed).toBe(false);
	});

	describe("the failure's note counts the layers", () => {
		let warn: jest.SpyInstance;
		beforeEach(() => {
			warn = jest.spyOn(console, "warn").mockImplementation(() => {});
		});
		afterEach(() => warn.mockRestore());

		/** Makes the first createFrame's node refuse to be removed. */
		function firstFrameStuck(fake: FakeFigma): void {
			const { createFrame } = fake.figma;
			let calls = 0;
			fake.figma.createFrame = () => {
				const node = createFrame();
				if (++calls === 1) {
					node.remove = () => {
						throw new Error("locked");
					};
				}
				return node;
			};
		}

		it("one layer reads in the singular", async () => {
			const { fake, a } = await firstRun();
			failOnText(fake, 1, "boom"); // the title text: only the container exists yet

			const reason = await arrange(fake, { componentSetId: a.id }).catch((e) => e);

			expect(String(reason)).toBe("Error: boom (removed the 1 layer this run created)");
		});

		it("a failure before any layer exists adds no note", async () => {
			const { fake, a } = await firstRun();
			fake.figma.createFrame = () => {
				throw new Error("boom");
			};

			const reason = await arrange(fake, { componentSetId: a.id }).catch((e) => e);

			expect(String(reason)).toBe("Error: boom");
		});

		it("nothing removed, one stuck: says only what couldn't be removed", async () => {
			const { fake, a } = await firstRun();
			firstFrameStuck(fake);
			failOnText(fake, 1, "boom");

			const reason = await arrange(fake, { componentSetId: a.id }).catch((e) => e);

			expect(String(reason)).toBe("Error: boom (1 layer this run created could not be removed)");
		});

		it("some removed, one stuck: says both", async () => {
			const { fake, a } = await firstRun();
			firstFrameStuck(fake);
			failOnText(fake, 2, "boom");

			const reason = await arrange(fake, { componentSetId: a.id }).catch((e) => e);

			expect(String(reason)).toMatch(/^Error: boom \(removed the \d+ layers this run created; 1 could not be removed\)$/);
		});
	});

	it("the tool replies with an error after a cleaned-up failure", async () => {
		const { fake, a } = await firstRun();
		failOnText(fake, 2, "boom");
		running = fake;
		try {
			const reply = await tools.figma_arrange_component_set.handler({ componentSetId: a.id });
			expect(reply.isError).toBe(true);
			expect(reply.content[0].text).toContain("boom");
		} finally {
			running = null;
		}
	});

	it("a failing zoom still leaves a successful arrange", async () => {
		const { fake, a } = await firstRun();
		fake.figma.viewport.scrollAndZoomIntoView.mockImplementation(() => {
			throw new Error("no viewport");
		});

		const result = await arrange(fake, { componentSetId: a.id });

		expect(result.success).toBe(true);
		expect(containerOf(a).id).toBe(result.containerId);
		expect(isDescendant(a, fake.figma.currentPage)).toBe(true);
	});
});
