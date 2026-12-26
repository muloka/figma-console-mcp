/**
 * The slots in a main component's analysis: extractSlots() in
 * figma-desktop-bridge/code.js, run through the three commands that use it, on
 * a model of Figma's slots (./helpers/fake-slots).
 */
import { fakeSlots } from "./helpers/fake-slots";
import { joinedTools } from "./helpers/joined-tools";
import { loadWholePlugin } from "./helpers/whole-plugin";

type Slots = Array<Record<string, unknown>>;

/** The plugin over a fresh file, and the slots each command gives for a node. */
async function start() {
	const file = fakeSlots();
	const plugin = await loadWholePlugin({ figma: file.figma });
	const run = async (type: string, msg: Record<string, unknown> = {}) => {
		plugin.posted.length = 0;
		await plugin.send({ type, requestId: "r1", ...msg });
		const reply = plugin.posted[0];
		if (reply.success === false) throw new Error(reply.error);
		return reply.data;
	};
	return {
		...file,
		run,
		analyzed: async (set: any): Promise<Slots> => (await run("ANALYZE_COMPONENT_SET", { nodeId: set.id })).slots,
		deep: async (node: any): Promise<Slots | undefined> => (await run("DEEP_GET_COMPONENT", { nodeId: node.id, depth: 3 })).slots,
		listed: async (node: any): Promise<Slots | undefined> => {
			const { components, componentSets } = await run("GET_LOCAL_COMPONENTS");
			return [...components, ...componentSets].find((c: any) => c.nodeId === node.id).slots;
		},
	};
}

describe("a main component's slots in analysis", () => {
	it("a component's slot, with its description and the components it prefers", async () => {
		const { component, deep, listed } = await start();
		const card = component("Card");
		const slot = card.createSlot();
		slot.name = "Body";
		const key = slot.componentPropertyReferences.slotContentId;
		const preferredValues = [{ type: "COMPONENT", key: "abc" }];
		Object.assign(card.definitions[key], { description: "Card body content", preferredValues });
		const expected = [{ name: "Body", propertyName: key, description: "Card body content", preferredValues, slotSettings: null, slotLayerCount: 1 }];
		expect(await deep(card)).toEqual(expected);
		expect(await listed(card)).toEqual(expected);
	});

	it("a component without slot properties has none", async () => {
		const { component, set, deep, listed, analyzed } = await start();
		const card = component("Card");
		card.addComponentProperty("Label", "TEXT", "Click");
		card.addComponentProperty("Disabled", "BOOLEAN", false);
		expect(await deep(card)).toBeUndefined();
		expect(await listed(card)).toBeUndefined();
		expect(await analyzed(set("Button", ["State=rest"]))).toEqual([]);
	});

	it("a search that throws costs the slots, not the component", async () => {
		const { component, frame, set, run } = await start();
		const [card, button] = [component("Card"), set("Button", ["State=rest"])];
		const slot = card.createSlot();
		slot.name = "Body";
		frame("Area", card);
		button.children[0].createSlot();
		for (const node of [card, button]) {
			node.findAllWithCriteria = () => {
				throw new Error("Figma said no");
			};
		}
		const { components, componentSets } = await run("GET_LOCAL_COMPONENTS");
		expect([components, componentSets].map(([c]: any) => [c?.name, c?.slots])).toEqual([["Card", undefined], ["Button", undefined]]);
		// Which children are slots isn't known, so each has the type Figma gives it.
		const { component: read } = await run("GET_COMPONENT", { nodeId: card.id }).then((data: any) => data);
		expect(read.children).toEqual([{ id: slot.id, name: "Body", type: "SLOT" }, { id: expect.any(String), name: "Area", type: "FRAME" }]);
	});

	it("a variant's own read has none: Figma keeps them on the set", async () => {
		const { set, deep } = await start();
		const [rest] = set("Button", ["State=rest"]).children;
		rest.createSlot();
		expect(await deep(rest)).toBeUndefined();
	});

	it("three variants that share a property are one slot with three layers", async () => {
		const { set, analyzed, deep, listed } = await start();
		const button = set("Button", ["State=rest", "State=hover", "State=pressed"]);
		const [first, ...others] = button.children.map((v: any) => v.createSlot());
		const key = first.componentPropertyReferences.slotContentId;
		for (const slot of others) {
			const own = slot.componentPropertyReferences.slotContentId;
			slot.componentPropertyReferences = { slotContentId: key };
			button.deleteComponentProperty(own);
		}
		const expected = [{ name: "Slot", propertyName: key, description: null, preferredValues: [], slotSettings: null, slotLayerCount: 3 }];
		expect(await analyzed(button)).toEqual(expected);
		expect(await deep(button)).toEqual(expected);
		expect(await listed(button)).toEqual(expected);
	});

	it("the slot's settings are there as set, false and null included", async () => {
		const { set, analyzed } = await start();
		const button = set("Button", ["State=rest"]);
		const key = button.children[0].createSlot().componentPropertyReferences.slotContentId;
		const slotSettings = { minChildren: 1, maxChildren: null, stretchChildOnInsert: false, displayEmptyByDefault: false, allowPreferredValuesOnly: true };
		button.definitions[key].slotSettings = slotSettings;
		expect((await analyzed(button))[0]).toMatchObject({ slotSettings, description: null });
	});

	it("a property no slot uses is listed with no layers, under its own name", async () => {
		const { set, analyzed } = await start();
		const button = set("Button", ["State=rest"]);
		const key = button.addComponentProperty("Tag #1", "SLOT", "");
		expect(await analyzed(button)).toEqual([expect.objectContaining({ name: "Tag #1", propertyName: key, slotLayerCount: 0 })]);
	});

	it("a nested instance's slot isn't the component's", async () => {
		const { component, set, analyzed } = await start();
		const badge = component("Badge");
		badge.createSlot();
		const button = set("Button", ["State=rest"]);
		const own = button.children[0].createSlot();
		badge.createInstance().put(button.children[0]);
		expect(await analyzed(button)).toEqual([expect.objectContaining({ propertyName: own.componentPropertyReferences.slotContentId, slotLayerCount: 1 })]);
	});

	it("a frame bound in this run is one of the slot's layers", async () => {
		const { set, frame, analyzed } = await start();
		const button = set("Button", ["State=rest"]);
		const key = button.addComponentProperty("Area", "SLOT", "");
		frame("Area", button.children[0]).componentPropertyReferences = { slotContentId: key };
		expect(await analyzed(button)).toEqual([expect.objectContaining({ name: "Area", slotLayerCount: 1 })]);
	});

	it("nothing promises limits a main component doesn't have", async () => {
		const { set, run } = await start();
		const button = set("Button", ["State=rest"]);
		const key = button.children[0].createSlot().componentPropertyReferences.slotContentId;
		button.definitions[key].slotSettings = { minChildren: 1, maxChildren: null };
		const analysis = await run("ANALYZE_COMPONENT_SET", { nodeId: button.id });
		expect(JSON.stringify(analysis)).not.toMatch(/limitViolations|instanceCount/);
		expect(analysis.ai_instruction).toContain(
			"preferredValues lists the components a slot prefers (Figma takes others too), and slotSettings holds its limits (null when none are set). Whether an instance's content breaks them is in figma_get_slots on that instance.",
		);
	});
});

describe("the tools that carry a component's slots out", () => {
	async function sharedSlot() {
		const file = fakeSlots();
		const tools = await joinedTools(file.figma);
		const button = file.set("Button", ["State=rest"]);
		const key = button.children[0].createSlot().componentPropertyReferences.slotContentId;
		button.definitions[key].slotSettings = { minChildren: 1, maxChildren: 2 };
		const slots = [{ name: "Slot", propertyName: key, description: null, preferredValues: [], slotSettings: { minChildren: 1, maxChildren: 2 }, slotLayerCount: 1 }];
		return { ...tools, button, slots };
	}

	it("figma_analyze_component_set", async () => {
		const { call, button, slots } = await sharedSlot();
		expect((await call("figma_analyze_component_set", { nodeId: button.id })).analysis.slots).toEqual(slots);
	});

	it("figma_get_component_for_development_deep", async () => {
		const { call, button, slots } = await sharedSlot();
		expect((await call("figma_get_component_for_development_deep", { nodeId: button.id })).component.slots).toEqual(slots);
	});

	it.each(["figma_analyze_component_set", "figma_get_component_for_development_deep"])("%s passes the plugin's error on", async (tool) => {
		const { call } = await sharedSlot();
		expect(await call(tool, { nodeId: "9:9" })).toMatchObject({ isError: true, message: expect.stringMatching(/not found/i) });
	});
});
