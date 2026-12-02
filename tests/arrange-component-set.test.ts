/**
 * figma_arrange_component_set's script, run for real against a fake `figma`
 * (tests/helpers/fake-figma-nodes.ts) the way the plugin runs it, with
 * assertions on the node tree it leaves behind.
 *
 * The script removes only the container a previous run built around this
 * set, and only when nothing else in it is a component or an instance. It
 * works on the set's own page and touches nothing else.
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
const connector = {
	executeCodeViaUI: async (code: string) => {
		sentScript = code;
		return { success: true, result: { success: true } };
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

/** Runs the tool's script against the fake, as the plugin would. */
async function arrange(fake: FakeFigma, args: Record<string, unknown>): Promise<any> {
	const script = await arrangeScript(args);
	return new Function("figma", "return (async () => {\n" + script + "\n})();")(fake.figma);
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

function componentSet(fake: FakeFigma, parent: FakeNode, name: string, at = { x: 0, y: 0 }): FakeNode {
	const set = fake.add(parent, "COMPONENT_SET", { name, ...at, width: 300, height: 200 });
	VARIANTS.forEach((variant, i) => {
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

	it.each(["COMPONENT", "INSTANCE"])(
		"a container that also holds another component or an instance is kept (%s)",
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
