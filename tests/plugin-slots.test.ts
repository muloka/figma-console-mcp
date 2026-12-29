/**
 * The slot tools and code.js together, on a model of Figma's slots
 * (./helpers/fake-slots): a call goes through the tool, the connector, the
 * window and the plugin, and back.
 */
import { fakeSlots } from "./helpers/fake-slots";
import { joinedTools } from "./helpers/joined-tools";
import { PLUGIN_NAME } from "../src/core/plugin-name";
import { buildSelectionDetailsScript } from "../src/core/selection-details";
import { REOPEN_NOTE } from "../src/core/slot-tools";

async function start() {
	const file = fakeSlots();
	const tools = await joinedTools(file.figma);
	return {
		...file,
		...tools,
		/** What GET_COMPONENT says about one child. */
		childOf: async (component: any, child: any) => {
			const { result } = await tools.window.command(9223, "GET_COMPONENT", { nodeId: component.id });
			return result.component.children.find((c: any) => c.id === child.id);
		},
	};
}

/** Binds a frame to a new slot property, as figma_add_slot_property's script does. Returns the key. */
function bind(owner: any, frame: any, name: string): string {
	const key = owner.addComponentProperty(name, "SLOT", "");
	frame.componentPropertyReferences = { ...frame.componentPropertyReferences, slotContentId: key };
	return key;
}

const slotsOf = (node: any): any[] => node.findAllWithCriteria({ types: ["SLOT"] });
const names = (node: any): string[] => node.children.filter((c: any) => !c.removed).map((c: any) => c.name);
/** What's on the canvas in a slot, whatever `children` says. */
const canvas = (slot: any): string[] => slot.kids.map((c: any) => c.name);

/** Replaces an accessor of one fake node. `get` and `set` get the original to call. */
function intercept(node: any, name: string, hooks: { get?: (read: () => any) => any; set?: (value: any, write: (v: any) => void) => void }) {
	const own = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), name)!;
	const read = () => own.get!.call(node);
	const write = (value: any) => own.set!.call(node, value);
	Object.defineProperty(node, name, {
		configurable: true,
		get: () => (hooks.get ? hooks.get(read) : read()),
		set: (value) => (hooks.set ? hooks.set(value, write) : write(value)),
	});
}
const boom = (): never => {
	throw new Error("Figma said no");
};
const REFERENCES = "componentPropertyReferences";

describe("the model of Figma's slots", () => {
	it("a new slot has a property of its own, and renaming it changes the key", () => {
		const { set } = fakeSlots();
		const [rest, pressed] = set("Card", ["State=rest", "State=pressed"]).children;
		const [first, second] = [rest.createSlot(), pressed.createSlot()];
		expect([first.name, second.name]).toEqual(["Slot", "Slot 2"]);
		const before = second.componentPropertyReferences.slotContentId;
		second.name = "Slot";
		const after = second.componentPropertyReferences.slotContentId;
		expect(after).not.toBe(before);
		expect(after).not.toBe(first.componentPropertyReferences.slotContentId);
		expect(Object.keys(rest.parent.componentPropertyDefinitions)).toEqual(["State", first.componentPropertyReferences.slotContentId, after]);
	});

	it("a slot bound to another's property takes its name, and leaves its own behind", () => {
		const { set } = fakeSlots();
		const card = set("Card", ["State=rest", "State=pressed"]);
		const [first, second] = card.children.map((v: any) => v.createSlot());
		const shared = first.componentPropertyReferences.slotContentId;
		const own = second.componentPropertyReferences.slotContentId;
		second.componentPropertyReferences = { slotContentId: shared };
		expect(second.name).toBe("Slot");
		expect(Object.keys(card.componentPropertyDefinitions)).toContain(own);
		card.deleteComponentProperty(own);
		first.name = "Body";
		expect(second.name).toBe("Body");
		expect(second.componentPropertyReferences).toEqual(first.componentPropertyReferences);
	});

	it("type is wrong both ways until the next run, and the search isn't", () => {
		const { component, frame, nextRun } = fakeSlots();
		const card = component("Card");
		const [bound, unbound] = [frame("Area", card), card.createSlot()];
		bind(card, bound, "Area");
		card.deleteComponentProperty(unbound.componentPropertyReferences.slotContentId);
		expect([bound.type, unbound.type]).toEqual(["FRAME", "SLOT"]);
		expect([bound.resetSlot, bound.limitViolations]).toEqual([undefined, undefined]);
		expect(slotsOf(card)).toEqual([bound]);
		nextRun();
		expect([bound.type, unbound.type]).toEqual(["SLOT", "FRAME"]);
		expect(bound.limitViolations).toEqual([]);
	});

	/** An instance's slot over a main one with `First` and `Second`, and with `Own` in it too. */
	function edited() {
		const t = fakeSlots();
		const card = t.component("Card");
		const main = card.createSlot();
		for (const name of ["First", "Second"]) t.rect(name, main);
		const instance = card.createInstance();
		const [slot] = slotsOf(instance);
		const own = t.rect("Own", slot);
		return { ...t, main, instance, slot, own };
	}
	const LAYERS = { types: ["RECTANGLE", "FRAME"] };

	it("after a reset, children has dead entries for the layers it gave while the slot was edited", async () => {
		const { figma, rect, main, slot } = edited();
		expect(slot.children).toHaveLength(3);
		rect("Later", main);
		slot.resetSlot();
		expect(canvas(slot)).toEqual(["First", "Second", "Later"]);
		expect(slot.children.map((c: any) => c.removed)).toEqual([true, true, false]);
		expect(() => slot.children[0].name).toThrow(/does not exist/);
		const found = slot.findAllWithCriteria(LAYERS);
		expect(found.map((c: any) => [c.name, c.removed, c.parent.id])).toEqual(["First", "Second", "Later"].map((name) => [name, false, slot.id]));
		expect((await figma.getNodeByIdAsync(found[0].id) as any).removed).toBe(true);
	});

	it.each<[string, (t: ReturnType<typeof edited>) => void]>([
		["weren't read while it was edited", () => {}],
		["were removed first", ({ slot }) => slot.children.forEach((layer: any) => layer.remove())],
	])("when they %s, a reset leaves none", (_, before) => {
		const t = edited();
		before(t);
		t.slot.resetSlot();
		expect(names(t.slot)).toEqual(["First", "Second"]);
	});

	it("neither when they were read before the edit, and then they keep their IDs", async () => {
		const { figma, main, rect } = edited();
		const [slot] = slotsOf(main.parent.createInstance());
		const ids = slot.children.map((layer: any) => layer.id);
		rect("Own", slot);
		expect(slot.children.map((layer: any) => layer.id).slice(0, 2)).toEqual(ids);
		expect(slot.findAllWithCriteria(LAYERS)[0].id).not.toBe(ids[0]);
		slot.resetSlot();
		expect(names(slot)).toEqual(["First", "Second"]);
		expect((await figma.getNodeByIdAsync(ids[0]))!.name).toBe("First");
	});

	it("a layer in a dead one can't say what it's in, and what a search gave stays live through later edits", async () => {
		const { figma, main, frame, rect } = edited();
		rect("Deep", frame("Box", main));
		const [slot] = slotsOf(main.parent.createInstance());
		rect("Own", slot);
		slot.children[2].children;
		slot.resetSlot();
		const found = slot.findAllWithCriteria(LAYERS);
		expect(found.map((layer: any) => layer.name)).toEqual(["First", "Second", "Box", "Deep"]);
		expect(found[2].parent.id).toBe(slot.id);
		expect(() => found[3].parent).toThrow(/in get_parent: .* does not exist/);

		const id = found[0].id;
		found[0].name = "Mine";
		found[0].resize(20, 10);
		const [first] = slot.findAllWithCriteria(LAYERS);
		expect([first.name, first.width, found[0].name, found[0].id]).toEqual(["Mine", 20, "Mine", id]);
		expect(first.id).not.toBe(id);
		expect((await figma.getNodeByIdAsync(id))!.removed).toBe(true);
		found[0].remove();
		expect(found[0].removed).toBe(true);
	});

	it("a search gives an added layer another ID than children does, and a look-up finds it by both", async () => {
		const { figma, slot, own } = edited();
		expect(slot.children.at(-1).id).toBe(own.id);
		const found = slot.findAllWithCriteria(LAYERS).at(-1);
		expect(found.name).toBe("Own");
		expect(found.id).not.toBe(own.id);
		expect((await figma.getNodeByIdAsync(found.id))!.id).toBe(own.id);
	});

	it("in an instance, children and a search each keep the type they saw first", () => {
		const { component, frame } = fakeSlots();
		const card = component("Card");
		const area = frame("Area", card);
		const [seen, searched] = [card.createInstance(), card.createInstance()];
		searched.findAllWithCriteria({ types: ["FRAME"] });
		bind(card, area, "Area");
		expect([seen, searched].map((i) => i.children[0].type)).toEqual(["FRAME", "FRAME"]);
		expect([seen, searched].map((i) => slotsOf(i)[0].type)).toEqual(["SLOT", "FRAME"]);
		expect([seen, searched].map((i) => slotsOf(i)[0].limitViolations)).toEqual([[], undefined]);
	});
});

describe("what counts as a slot", () => {
	/** A component with a bound frame, and instances made before and after the binding. */
	async function boundFrame() {
		const t = await start();
		const card = t.component("Card");
		const area = t.frame("Area", card);
		t.rect("Inside", area);
		const before = card.createInstance();
		const key = bind(card, area, "Area");
		return { ...t, card, area, key, before, after: card.createInstance() };
	}

	it.each([["in the run that bound it", false], ["in a later run", true]])("a frame bound to a slot property is one, %s", async (_, later) => {
		const { call, childOf, nextRun, card, area, key, before, after } = await boundFrame();
		if (later) nextRun();
		expect(area.type).toBe(later ? "SLOT" : "FRAME");

		expect(await call("figma_append_to_slot", { slotId: area.id, nodeType: "RECTANGLE" })).toMatchObject({ isError: false, slot: { id: area.id, name: "Area" } });
		expect(area.children).toHaveLength(2);
		for (const instance of [before, after]) {
			const [slot] = slotsOf(instance);
			expect(await call("figma_append_to_slot", { instanceId: instance.id, slotName: "Area", nodeType: "RECTANGLE" })).toMatchObject({ isError: false, slot: { id: slot.id } });
		}
		expect(await childOf(card, area)).toEqual({ id: area.id, name: "Area", type: "SLOT", isSlot: true, propertyKey: key, childCount: 2 });
	});

	it.each([["in the run that deleted it", false], ["in a later run", true]])("a slot whose property is gone isn't, and keeps its children, %s", async (_, later) => {
		const { call, childOf, nextRun, picture, component, rect } = await start();
		const card = component("Card");
		const slot = card.createSlot();
		rect("Default", slot);
		const instance = card.createInstance();
		const [inInstance] = slotsOf(instance);
		card.deleteComponentProperty(slot.componentPropertyReferences.slotContentId);
		if (later) nextRun();
		expect(slot.type).toBe(later ? "FRAME" : "SLOT");
		const before = picture();

		const clear = { nodeType: "RECTANGLE", clearExisting: true };
		for (const layer of [slot, inInstance]) {
			expect(await call("figma_append_to_slot", { slotId: layer.id, ...clear })).toMatchObject({
				isError: true,
				error: later ? "Node is not a SLOT. Got: FRAME" : "Node is not a SLOT any more: it lost its link to a slot property, so it's a plain frame.",
			});
		}
		expect(await call("figma_append_to_slot", { instanceId: instance.id, slotName: "Slot", ...clear })).toMatchObject({
			isError: true,
			error: 'Slot "Slot" not found on instance. Available slots: (none)',
		});
		expect(await call("figma_reset_slot", { slotId: inInstance.id })).toMatchObject({ isError: true });
		expect(picture()).toBe(before);
		expect(await childOf(card, slot)).toEqual({ id: slot.id, name: "Slot", type: "FRAME" });
	});

	it("an ordinary child keeps the type Figma gives it", async () => {
		const { childOf, component, frame, text } = await start();
		const card = component("Card");
		const [area, title] = [frame("Area", card), text("Title", card)];
		expect(await childOf(card, area)).toEqual({ id: area.id, name: "Area", type: "FRAME" });
		expect(await childOf(card, title)).toEqual({ id: title.id, name: "Title", type: "TEXT" });
	});

	/** A Badge with a slot `Content`, used `badges` times in a Card, before the Card's own slots. */
	async function nested(badges: number, ownSlots: number) {
		const t = await start();
		const badge = t.component("Badge");
		badge.createSlot().name = "Content";
		t.rect("Badge default", badge.children[0]);
		const card = t.component("Card");
		for (let i = 0; i < badges; i++) badge.createInstance().put(card);
		const own = Array.from({ length: ownSlots }, () => {
			// A slot inside a plain frame keeps its link.
			const wrapper = t.frame("Wrapper", card);
			const slot = card.createSlot();
			slot.name = "Content";
			t.rect("Card default", slot);
			slot.put(wrapper);
			return slot;
		});
		const instance = card.createInstance();
		const all = slotsOf(instance);
		return { ...t, badge, card, own, instance, inBadges: all.slice(0, badges), inCard: all.slice(badges) };
	}

	it("an instance's own slot comes before a nested one's of the same name", async () => {
		const { call, instance, inBadges, inCard } = await nested(1, 1);
		const reply = await call("figma_append_to_slot", { instanceId: instance.id, slotName: "Content", nodeType: "RECTANGLE", clearExisting: true });
		expect(reply).toMatchObject({ isError: false, slot: { id: inCard[0].id } });
		expect(names(inCard[0])).toEqual(["Rectangle 1"]);
		expect(names(inBadges[0])).toEqual(["Badge default"]);
	});

	it.each([["its own slot's property was deleted", 1, 1], ["it has none of its own", 2, 0]])("a name never reaches a nested instance's slot: %s", async (_, badges, ownSlots) => {
		const { call, picture, card, own, instance, inBadges } = await nested(badges, ownSlots);
		for (const slot of own) card.deleteComponentProperty(slot.componentPropertyReferences.slotContentId);
		const before = picture();
		const byName = { instanceId: instance.id, slotName: "Content" };
		for (const reply of [await call("figma_append_to_slot", { ...byName, nodeType: "RECTANGLE", clearExisting: true }), await call("figma_reset_slot", byName)]) {
			expect(reply).toMatchObject({
				isError: true,
				error: `Slot "Content" not found on instance. Available slots: (none). An instance inside it has a slot with that name: ${inBadges.map((s) => s.id).join(", ")}. Give its ID as slotId to use it.`,
			});
		}
		expect(picture()).toBe(before);

		expect(await call("figma_append_to_slot", { slotId: inBadges[0].id, nodeType: "RECTANGLE" })).toMatchObject({ isError: false });
		expect(names(inBadges[0])).toEqual(["Badge default", "Rectangle 1"]);
	});

	it("two of its own with one name are refused", async () => {
		const { call, picture, instance, inCard } = await nested(0, 2);
		const before = picture();
		const byName = { instanceId: instance.id, slotName: "Content" };
		for (const reply of [await call("figma_append_to_slot", { ...byName, nodeType: "RECTANGLE", clearExisting: true }), await call("figma_reset_slot", byName)]) {
			expect(reply).toMatchObject({
				isError: true,
				error: `2 slots on this instance are named "Content": ${inCard.map((s) => s.id).join(", ")}. Give the one you mean as slotId.`,
			});
		}
		expect(picture()).toBe(before);
	});

	it("a name that isn't there lists the instance's own slots", async () => {
		const { call, instance } = await nested(1, 1);
		expect(await call("figma_append_to_slot", { instanceId: instance.id, slotName: "Footer", nodeType: "RECTANGLE" })).toMatchObject({
			isError: true,
			error: 'Slot "Footer" not found on instance. Available slots: Content',
		});
	});

	it("a nested instance that a reset brought back still has its slot, though children lists a dead one", async () => {
		const { call, component, rect } = await start();
		const badge = component("Badge");
		badge.createSlot().name = "Content";
		const card = component("Card");
		const main = card.createSlot();
		main.name = "Body";
		badge.createInstance().put(main);
		const instance = card.createInstance();
		const [body] = slotsOf(instance);
		rect("Own", body);
		expect(body.children).toHaveLength(2);
		body.resetSlot();
		expect(body.children.map((c: any) => c.removed)).toEqual([true]);
		const [, inBadge] = slotsOf(instance);

		const { slots } = await call("figma_get_slots", { nodeId: instance.id });
		expect(slots.map((s: any) => [s.name, s.children.map((c: any) => c.name)])).toEqual([["Body", ["Badge"]], ["Content", []]]);
		expect(await call("figma_append_to_slot", { instanceId: instance.id, slotName: "Content", nodeType: "RECTANGLE" })).toMatchObject({
			isError: true,
			error: `Slot "Content" not found on instance. Available slots: Body. An instance inside it has a slot with that name: ${inBadge.id}. Give its ID as slotId to use it.`,
		});
	});

	it("a layer on the page is refused without searching the page", async () => {
		const { call, page, frame, rect } = await start();
		const search = jest.spyOn(page, "findAllWithCriteria");
		for (const layer of [frame("Loose"), rect("Box")]) {
			expect(await call("figma_append_to_slot", { slotId: layer.id, nodeType: "RECTANGLE" })).toMatchObject({ isError: true, error: `Node is not a SLOT. Got: ${layer.kind}` });
		}
		expect(search).not.toHaveBeenCalled();
	});

	it("a reset checks again after its last look-up", async () => {
		const { call, component, rect } = await start();
		const card = component("Card");
		const slot = card.createSlot();
		rect("Default", slot);
		const [inInstance] = slotsOf(card.createInstance());
		rect("Mine", inInstance);
		const reset = jest.spyOn(inInstance, "resetSlot", "get");
		// The property goes between the look-up's answer and the handler's next line.
		const search = inInstance.parent.findAllWithCriteria.bind(inInstance.parent);
		let looks = 0;
		inInstance.parent.findAllWithCriteria = (criteria: any) => {
			const found = search(criteria);
			if (++looks === 1) card.deleteComponentProperty(slot.componentPropertyReferences.slotContentId);
			return found;
		};
		expect(await call("figma_reset_slot", { slotId: inInstance.id })).toMatchObject({ isError: true, error: expect.stringContaining("not a SLOT any more") });
		expect(reset).not.toHaveBeenCalled();
		expect(names(inInstance)).toEqual(["Default", "Mine"]);
	});
});

describe("slot reads", () => {
	/** A Card whose slot `Body` holds `Default`, and an instance of it. */
	async function card() {
		const t = await start();
		const main = t.component("Card");
		const body = main.createSlot();
		body.name = "Body";
		const inherited = t.rect("Default", body);
		const instance = main.createInstance();
		return { ...t, main, body, inherited, instance, slot: slotsOf(instance)[0], key: body.componentPropertyReferences.slotContentId };
	}
	const throwsOnName = (node: any) =>
		Object.defineProperty(node, "name", {
			get() {
				throw new Error("in get_name: The node does not exist");
			},
		});

	it("one bad child doesn't drop the rest", async () => {
		const { call, instance, slot, rect } = await card();
		slot.children[0].vanish();
		const [first, bad, hidden] = ["First", "Bad", "Hidden"].map((name) => rect(name, slot));
		throwsOnName(bad);
		hidden.visible = false;
		expect(slot.children).toHaveLength(4);
		const { slots } = await call("figma_get_slots", { nodeId: instance.id });
		expect(slots[0].children).toEqual([
			{ id: first.id, name: "First", type: "RECTANGLE" },
			{ id: hidden.id, name: "Hidden", type: "RECTANGLE" },
		]);
	});

	it("a reset counts every layer that's back, also where Figma lists dead ones", async () => {
		const { call, childOf, body, instance, slot, rect } = await card();
		rect("Second", body);
		for (const round of [1, 2]) {
			rect("Own", slot);
			await call("figma_get_slots", { nodeId: instance.id });
			if (round === 2) rect("Later", body);
			const back = ["Default", "Second", "Later"].slice(0, round + 1);
			expect(await call("figma_reset_slot", { slotId: slot.id })).toMatchObject({ isError: false, slot: { id: slot.id, name: "Body", childCount: back.length } });
			expect(slot.children.map((c: any) => c.removed)).toEqual([true, false, false].slice(0, back.length));
			expect(canvas(slot)).toEqual(back);
			expect((await childOf(instance, slot)).childCount).toBe(back.length);
			const { slots } = await call("figma_get_slots", { nodeId: instance.id });
			expect(slots[0].children.map((c: any) => c.name)).toEqual(back);
		}
	});

	it.each<[string, (slot: any) => void, Record<string, unknown>]>([
		["its name", (slot) => intercept(slot, "name", { get: boom }), {}],
		["its layers", (slot) => Object.defineProperty(slot, "children", { get: boom }), { name: "Body" }],
	])("a reset that worked says so, also when %s can't be read after it", async (_, breakRead, read) => {
		const { call, slot, rect } = await card();
		rect("Own", slot);
		const reset = slot.reset.bind(slot);
		slot.reset = () => {
			reset();
			breakRead(slot);
		};
		expect(await call("figma_reset_slot", { slotId: slot.id })).toEqual({
			isError: false,
			success: true,
			slot: { id: slot.id, ...read },
			warnings: ["The slot was reset, but reading it afterwards failed: Figma said no"],
		});
		expect(canvas(slot)).toEqual(["Default"]);
	});

	it("a reset that fails is still a failure", async () => {
		const { call, slot } = await card();
		slot.reset = boom;
		expect(await call("figma_reset_slot", { slotId: slot.id })).toMatchObject({ isError: true, error: expect.stringContaining("Figma said no") });
	});

	it("a nested instance whose name can't be read still has its ID, and hides no slot", async () => {
		const { call, instance, component } = await card();
		const outer = component("Page");
		outer.createSlot();
		instance.put(outer);
		Object.defineProperty(instance, "name", { get: boom });
		const reply = await call("figma_get_slots", { nodeId: outer.id });
		expect(reply).toMatchObject({ isError: false, slots: [{ name: "Slot" }, { nestedInstanceId: instance.id }] });
		expect(reply.slots[1]).not.toHaveProperty("nestedInstanceName");
	});

	it("a nested instance's slot has that instance's ID, which works with the slot's name", async () => {
		const { call, main, instance, slot, component, set } = await card();
		const outer = component("Page");
		const own = outer.createSlot();
		own.name = "Body";
		instance.put(outer);
		const use = outer.createInstance();
		const [mine, nested] = slotsOf(use);
		const { slots } = await call("figma_get_slots", { nodeId: use.id });
		expect(slots.map((s: any) => [s.id, s.nestedInstanceId, s.nestedInstanceName])).toEqual([[mine.id, undefined, undefined], [nested.id, use.children[1].id, "Card"]]);
		expect(slots[0]).not.toHaveProperty("nestedInstanceId");
		expect(await call("figma_append_to_slot", { instanceId: slots[1].nestedInstanceId, slotName: "Body", nodeType: "RECTANGLE" })).toMatchObject({ isError: false });
		expect([mine, nested].map((s) => s.kids.length)).toEqual([0, 2]);
		// The same when it's asked for the main component.
		expect((await call("figma_get_slots", { nodeId: outer.id })).slots.map((s: any) => s.nestedInstanceId)).toEqual([undefined, instance.id]);
		// A set's own slots are inside its variants, and still its own.
		const button = set("Button", ["State=rest"]);
		button.children[0].createSlot();
		expect((await call("figma_get_slots", { nodeId: button.id })).slots[0]).not.toHaveProperty("nestedInstanceId");
		expect((await call("figma_get_slots", { nodeId: main.id })).slots[0]).not.toHaveProperty("nestedInstanceId");
		expect((await call("figma_get_slots", { nodeId: instance.id })).slots).toEqual([expect.not.objectContaining({ nestedInstanceId: expect.anything() })]);
		expect(slot.id).toBeDefined();
	});

	it("dead entries that the search doesn't account for aren't guessed at", async () => {
		const { call, instance, slot, rect } = await card();
		rect("Own", slot);
		await call("figma_get_slots", { nodeId: instance.id });
		slot.resetSlot();
		rect("New", slot);
		const search = slot.findAllWithCriteria.bind(slot);
		slot.findAllWithCriteria = (criteria: any) => search(criteria).slice(1);
		const { slots } = await call("figma_get_slots", { nodeId: instance.id });
		expect(slots[0].children.map((c: any) => c.name)).toEqual(["New"]);
	});

	it.each([
		["nothing broken", {}, 1, []],
		["too few", { minChildren: 2, maxChildren: null }, 1, ["BELOW_MIN"]],
		["too many", { minChildren: null, maxChildren: 2 }, 3, ["ABOVE_MAX"]],
		["not a preferred component", { allowPreferredValuesOnly: true }, 1, ["HAS_NON_PREFERRED"]],
	])("limits are read on an instance: %s", async (_, slotSettings, count, limitViolations) => {
		const { call, main, instance, slot, rect, key } = await card();
		main.definitions[key].slotSettings = slotSettings;
		while (slot.children.length < count) rect("Own", slot);
		const reply = await call("figma_get_slots", { nodeId: instance.id });
		expect(reply.slots).toEqual([expect.objectContaining({ id: slot.id, propertyKey: key, limitViolations })]);
		expect(reply.slots[0]).not.toHaveProperty("needsReopen");
		expect(reply).not.toHaveProperty("note");
	});

	it("a main component's own slots have no limits to report, and a nested instance's does", async () => {
		const { call, main, instance, set, slot } = await card();
		const outer = set("Page", ["State=rest"]);
		const [variant] = outer.children;
		const own = variant.createSlot();
		instance.put(variant);
		for (const nodeId of [variant.id, outer.id]) {
			const { slots } = await call("figma_get_slots", { nodeId });
			expect(slots.map((s: any) => [s.id, s.limitViolations])).toEqual([[own.id, undefined], [slot.id, []]]);
			expect(slots[0]).not.toHaveProperty("needsReopen");
		}
		expect((await call("figma_get_slots", { nodeId: main.id })).slots[0]).not.toHaveProperty("limitViolations");
	});

	/** An instance of a Card whose frame became a slot after the instance was made. */
	async function boundLater(readBefore: (instance: any) => void) {
		const t = await start();
		const main = t.component("Card");
		const area = t.frame("Area", main);
		t.rect("Inside", area);
		const instance = main.createInstance();
		readBefore(instance);
		bind(main, area, "Area");
		return { ...t, instance, slotId: instance.children[0].id as string };
	}

	it("a slot the plugin had looked up as a frame works at once, by its ID too", async () => {
		const { call, figma, instance, slotId } = await boundLater((i) => expect(i.children[0].type).toBe("FRAME"));
		expect((await figma.getNodeByIdAsync(slotId) as any).resetSlot).toBeUndefined();
		const reply = await call("figma_get_slots", { nodeId: instance.id });
		expect(reply.slots).toEqual([expect.objectContaining({ id: slotId, limitViolations: [] })]);
		expect(reply).not.toHaveProperty("note");
		expect((await call("figma_append_to_slot", { slotId, nodeType: "RECTANGLE" })).slot).toEqual({ id: slotId, name: "Area", inInstance: true, limitViolations: [] });
		expect(await call("figma_reset_slot", { slotId })).toMatchObject({ isError: false, slot: { childCount: 1 } });
	});

	it("a slot that a search had found as a frame says to reopen the plugin, and can't be reset", async () => {
		const { call, nextRun, instance, slotId } = await boundLater((i) => i.findAllWithCriteria({ types: ["FRAME"] }));
		const reply = await call("figma_get_slots", { nodeId: instance.id });
		expect(reply).toMatchObject({ isError: false, note: REOPEN_NOTE, slots: [{ id: slotId, needsReopen: true }] });
		expect(reply.slots[0]).not.toHaveProperty("limitViolations");
		expect(REOPEN_NOTE).toContain(PLUGIN_NAME);
		expect(await call("figma_reset_slot", { slotId })).toEqual({
			isError: true,
			error: "This layer became a slot after the plugin was opened, so Figma can't reset it yet.",
			hint: REOPEN_NOTE,
		});

		nextRun();
		const later = await call("figma_get_slots", { nodeId: instance.id });
		expect(later.slots[0]).toMatchObject({ limitViolations: [] });
		expect(later).not.toHaveProperty("note");
		expect(await call("figma_reset_slot", { slotId })).toMatchObject({ isError: false });
	});

	it.each([["made with createSlot()", false], ["bound in this run", true]])("a main component's slot isn't reset: %s", async (_, bound) => {
		const { call, picture, main, body, frame } = await card();
		const slot = bound ? frame("Area", main) : body;
		if (bound) bind(main, slot, "Area");
		const reset = jest.fn();
		Object.defineProperty(slot, "resetSlot", { get: () => (bound ? undefined : reset) });
		const before = picture();
		const reply = await call("figma_reset_slot", { slotId: slot.id });
		expect(reply).toEqual({
			isError: true,
			error: "This slot is in a main component, so there's nothing to reset. figma_reset_slot brings an instance's slot back to this one's content.",
		});
		expect(reset).not.toHaveBeenCalled();
		expect(picture()).toBe(before);
	});
});

describe("a slot in a nested instance goes on working by the IDs from before an edit around it", () => {
	/** An instance of Card, whose slot holds a Badge with a slot of its own. All of it was listed, and then the outer slot got a layer. */
	async function listedThenEdited() {
		const t = await start();
		const badge = t.component("Badge");
		const icon = badge.createSlot();
		icon.name = "Icon";
		t.rect("Star", icon);
		badge.createSlot().name = "Label";
		const main = t.component("Card");
		const body = main.createSlot();
		body.name = "Body";
		badge.createInstance().put(body);
		const instance = main.createInstance();
		const { slots } = await t.call("figma_get_slots", { nodeId: instance.id });
		const inner = slots.find((s: any) => s.name === "Icon");
		await t.call("figma_lint_design", { nodeId: instance.id });
		expect(await t.call("figma_append_to_slot", { slotId: slots[0].id, nodeType: "RECTANGLE" })).toMatchObject({ isError: false });
		const now = slotsOf(instance).find((s: any) => s.name === "Icon");
		expect(now.id).not.toBe(inner.id);
		expect((await t.figma.getNodeByIdAsync(inner.id)).id).toBe(inner.id);
		return { ...t, badge, icon, instance, inner, now, badgeId: inner.nestedInstanceId as string };
	}

	it.each<[string, (t: Awaited<ReturnType<typeof listedThenEdited>>) => Record<string, unknown>]>([
		["its ID", (t) => ({ slotId: t.inner.id })],
		["its name", (t) => ({ instanceId: t.badgeId, slotName: "Icon" })],
	])("filled and reset by %s", async (_what, target) => {
		const t = await listedThenEdited();
		expect(await t.call("figma_append_to_slot", { ...target(t), nodeType: "RECTANGLE", properties: { name: "Mine" } })).toMatchObject({ isError: false, slot: { name: "Icon", inInstance: true } });
		expect(canvas(t.now)).toEqual(["Star", "Mine"]);
		expect(await t.call("figma_reset_slot", target(t))).toMatchObject({ isError: false, slot: { name: "Icon", childCount: 1 } });
		expect(canvas(t.now)).toEqual(["Star"]);
	});

	it("also with another instance of the same component in it, which has a slot on the same property", async () => {
		const { call, badge, inner, now } = await listedThenEdited();
		const other = badge.createInstance();
		other.name = "Other";
		expect(await call("figma_append_to_slot", { slotId: inner.id, sourceNodeId: other.id, clone: false })).toMatchObject({ isError: false });
		expect(await call("figma_append_to_slot", { slotId: inner.id, nodeType: "RECTANGLE", properties: { name: "Mine" } })).toMatchObject({ isError: false });
		expect(canvas(now)).toEqual(["Star", "Other", "Mine"]);
	});

	it("read, it's a slot of its instance", async () => {
		const { call, badgeId } = await listedThenEdited();
		const { slots } = await call("figma_get_slots", { nodeId: badgeId });
		expect(slots).toMatchObject([{ name: "Icon", type: "SLOT" }, { name: "Label", type: "SLOT" }]);
		expect(await call("figma_get_component", { nodeId: badgeId })).toMatchObject({
			component: { children: [{ name: "Icon", type: "SLOT", isSlot: true, childCount: 1 }, { name: "Label", type: "SLOT", isSlot: true, childCount: 0 }] },
		});
		expect(slots[0]).not.toHaveProperty("nestedInstanceId");
	});

	it("not once its property is gone", async () => {
		const { call, icon, inner, now } = await listedThenEdited();
		expect(await call("figma_delete_component_property", { nodeId: icon.parent.id, propertyName: icon.refs.slotContentId })).toMatchObject({ isError: false });
		for (const reply of [await call("figma_append_to_slot", { slotId: inner.id, nodeType: "RECTANGLE", clearExisting: true }), await call("figma_reset_slot", { slotId: inner.id })]) {
			expect(reply).toMatchObject({ isError: true, error: expect.stringContaining("not a SLOT any more") });
		}
		expect(canvas(now)).toEqual(["Star"]);
	});
});

describe("a layer that came back after a reset is found by its ID", () => {
	/**
	 * A Card with a slot holding Default, a Box with Deep in it, and a Badge with a slot of its own, and an
	 * instance of it whose slot was edited, read and reset.
	 */
	async function back(nest = false, prepare: (t: any, box: any) => void = () => {}) {
		const t = await start();
		const main = t.component("Card");
		const body = main.createSlot();
		body.name = "Body";
		t.rect("Default", body);
		const frame = t.frame("Box", body);
		t.rect("Deep", frame);
		prepare(t, frame);
		const badge = t.component("Badge");
		const icon = badge.createSlot();
		icon.name = "Icon";
		t.rect("Star", icon);
		badge.createInstance().put(body);
		const outer = nest ? t.component("Outer") : null;
		const inside = main.createInstance();
		if (outer) inside.put(outer);
		const instance = outer ? outer.createInstance() : inside;
		const [slot] = slotsOf(instance);
		const own = t.rect("Own", slot);
		await t.call("figma_lint_design", { nodeId: instance.id });
		const reset = await t.call("figma_reset_slot", { slotId: slot.id });
		expect(reset).toMatchObject({ isError: false, slot: { name: "Body", childCount: 3 } });
		expect(reset).not.toHaveProperty("warnings");
		const { slots } = await t.call("figma_get_slots", { nodeId: instance.id });
		const [listed, box, inBadge] = slots.find((s: any) => s.id === slot.id).children;
		// As the bug report has it: the look-up gives a removed node for an ID that's on the canvas.
		expect((await t.figma.getNodeByIdAsync(listed.id))?.removed).toBe(true);
		if (nest) expect(listed.id).toMatch(/^I[^I;]+;[^I;]+;[^I;]+$/);
		return { ...t, main, body, instance, slot, own, slots, listed, box, inBadge };
	}

	it.each([["in an instance", false], ["in a nested one", true]])("renamed, resized and deleted, %s", async (_, nest) => {
		const { call, slot, listed, body } = await back(nest);
		expect(await call("figma_rename_node", { nodeId: listed.id, newName: "Mine" })).toMatchObject({ isError: false });
		expect(await call("figma_resize_node", { nodeId: listed.id, width: 30, height: 20 })).toMatchObject({ isError: false });
		expect(slot.kids.map((kid: any) => [kid.name, kid.width])).toEqual([["Mine", 30], ["Box", 100], ["Badge", 100]]);
		expect(await call("figma_delete_node", { nodeId: listed.id })).toMatchObject({ isError: false });
		expect(canvas(slot)).toEqual(["Box", "Badge"]);
		expect(canvas(body)).toEqual(["Default", "Box", "Badge"]);
		expect(await call("figma_rename_node", { nodeId: listed.id, newName: "Again" })).toMatchObject({ isError: true });
	});

	it("a frame, and what's in it, by the IDs from before the first edit", async () => {
		const { call, slot, listed, box, instance } = await back();
		const deep = instance.findAllWithCriteria({ types: ["RECTANGLE"] }).find((layer: any) => layer.name === "Deep").id;
		for (const nodeId of [listed.id, box.id, deep]) {
			expect(await call("figma_rename_node", { nodeId, newName: "Mine" })).toMatchObject({ isError: false });
			expect(await call("figma_lint_design", { nodeId })).toMatchObject({ isError: false, rootNodeId: nodeId, rootNodeName: "Mine" });
		}
		expect(slot.all().map((kid: any) => kid.name)).toEqual(["Mine", "Mine", "Mine", "Badge", "Icon", "Star"]);
	});

	it.each([["in an instance", false], ["in a nested one", true]])("a slot in an instance in the slot, %s", async (_, nest) => {
		const { call, instance, slot, slots, inBadge } = await back(nest);
		expect(slots.map((s: any) => [s.name, s.nestedInstanceId, s.children.map((c: any) => c.name)])).toEqual([
			["Body", nest ? slot.parent.id : undefined, ["Default", "Box", "Badge"]],
			["Icon", inBadge.id, ["Star"]],
		]);
		const [, icon] = slots;
		for (const target of [{ slotId: icon.id }, { slotId: icon.id }, { instanceId: inBadge.id, slotName: "Icon" }]) {
			expect(await call("figma_append_to_slot", { ...target, nodeType: "RECTANGLE", properties: { name: "Mine" } })).toMatchObject({ isError: false, slot: { name: "Icon", inInstance: true } });
		}
		expect(instance.all().find((layer: any) => layer.name === "Icon").kids.map((kid: any) => kid.name)).toEqual(["Star", "Mine", "Mine", "Mine"]);
		expect(await call("figma_append_to_slot", { instanceId: slot.parent.id, slotName: "Icon", nodeType: "RECTANGLE" })).toMatchObject({ isError: true, error: expect.stringContaining("An instance inside it has a slot with that name") });
	});

	it("whole trees have every layer, as in an instance that was never touched", async () => {
		const { call, main, instance } = await back();
		const fresh = main.createInstance();
		const layersOf = (node: any): any[] => [node.name, ...(node.children ?? []).map(layersOf)];
		const [read, same] = await Promise.all([instance, fresh].map((n) => call("figma_get_component_for_development_deep", { nodeId: n.id })));
		expect(layersOf(read.component)).toEqual(layersOf(same.component));
		const [lint, sameLint] = await Promise.all([instance, fresh].map((n) => call("figma_lint_design", { nodeId: n.id, rules: ["all"] })));
		expect(lint.nodesScanned).toBe(sameLint.nodesScanned);
		expect(lint.categories.map((c: any) => [c.rule, c.nodes.map((n: any) => n.name)])).toEqual(sameLint.categories.map((c: any) => [c.rule, c.nodes.map((n: any) => n.name)]));
	});

	it.each([["in an instance", false], ["in a nested one", true]])("painted and drawn by the first ID, also after an edit gave it another, %s", async (_, nest) => {
		const { call, slot, listed, box, instance } = await back(nest);
		const deep = instance.findAllWithCriteria({ types: ["RECTANGLE"] }).find((layer: any) => layer.name === "Deep").id;
		const [first, frame] = slot.kids;
		for (const [nodeId, layer] of [[listed.id, first], [box.id, frame], [deep, frame.kids[0]]] as Array<[string, any]>) {
			expect(await call("figma_set_fills", { nodeId, fills: [{ type: "SOLID", color: "#FF0000" }] })).toMatchObject({ isError: false });
			expect(await call("figma_set_strokes", { nodeId, strokes: [{ type: "SOLID", color: "#00FF00" }], strokeWeight: 3 })).toMatchObject({ isError: false });
			expect([layer.fills, layer.strokes, layer.strokeWeight]).toMatchObject([[{ color: { r: 1, g: 0, b: 0 } }], [{ color: { r: 0, g: 1, b: 0 } }], 3]);
			expect(await call("figma_capture_screenshot", { nodeId })).toMatchObject({ isError: false, imageData: expect.any(String) });
			await call("figma_rename_node", { nodeId, newName: `${layer.name} mine` });
			expect(await call("figma_set_fills", { nodeId, fills: [] })).toMatchObject({ isError: false });
			expect(layer.fills).toEqual([]);
		}
	});

	it("a paint for a layer that's really gone is refused, and one for another layer searches nothing", async () => {
		const { call, instance, listed, rect } = await back();
		const search = jest.spyOn(instance, "findAllWithCriteria");
		const paint = (nodeId: string) => call("figma_set_fills", { nodeId, fills: [] });
		expect(await paint(rect("Loose").id)).toMatchObject({ isError: false });
		expect(search).not.toHaveBeenCalled();
		await call("figma_delete_node", { nodeId: listed.id });
		expect(await paint(listed.id)).toMatchObject({ isError: true });
	});

	it("selected in Figma, it's listed with an ID that works, after an edit too", async () => {
		const { call, plugin, page, slot, box } = await back();
		const select = (...layers: any[]) => {
			page.selection = layers.map((layer) => layer.seenById());
			plugin.posted.length = 0;
			plugin.emit("selectionchange");
			return plugin.posted[0].data;
		};
		const [, frame] = slot.kids;
		const [deep] = frame.kids;
		expect([frame, deep].map((layer) => layer.seenById().removed)).toEqual([true, true]);
		// One at a time: Figma never has a layer selected together with the frame it's in.
		const before = [select(frame), select(deep)];
		expect(before).toMatchObject([{ count: 1, nodes: [{ id: box.id, name: "Box", type: "FRAME" }] }, { count: 1, nodes: [{ name: "Deep", type: "RECTANGLE" }] }]);
		await call("figma_rename_node", { nodeId: before[1].nodes[0].id, newName: "Deep mine" });
		const after = [select(frame), select(deep)];
		expect(after.map((s) => s.nodes[0].name)).toEqual(["Box", "Deep mine"]);
		const ids = [...before, ...after].map((s) => s.nodes[0].id);
		for (const nodeId of ids) expect(await call("figma_resize_node", { nodeId, width: 40, height: 40 })).toMatchObject({ isError: false });
		const details = await call("figma_execute", { code: buildSelectionDetailsScript(ids) });
		expect(details.result.map((n: any) => n.name)).toEqual(["Box", "Deep mine", "Box", "Deep mine"]);
	});

	it("when the slot was reset in Figma itself, what's selected is listed and audited too", async () => {
		const t = await start();
		const main = t.component("Card");
		const body = main.createSlot();
		t.rect("Default", body);
		t.component("Badge").createInstance().put(body);
		const instance = main.createInstance();
		const [slot] = slotsOf(instance);
		t.rect("Own", slot);
		await t.call("figma_lint_design", { nodeId: instance.id });
		slot.resetSlot();
		const [first, badge] = slot.kids.map((layer: any) => layer.seenById());
		expect([first.removed, badge.removed]).toEqual([true, true]);
		t.page.selection = [badge];
		expect(await t.call("figma_audit_component_accessibility", {})).toMatchObject({ isError: false, component: { name: "Badge" } });
		t.page.selection = [first];
		t.plugin.posted.length = 0;
		t.plugin.emit("selectionchange");
		const heard = () => {
			t.page.selection = [slot.kids[0].seenById()];
			t.plugin.posted.length = 0;
			t.plugin.emit("selectionchange");
			return t.plugin.posted[0].data;
		};
		expect(heard()).toMatchObject({ count: 1, nodes: [{ name: "Default", type: "RECTANGLE" }] });
		// The layer that was kept goes with the next reset, and another one comes back.
		t.rect("Own again", slot);
		slot.resetSlot();
		expect(heard()).toMatchObject({ count: 1, nodes: [{ name: "Default", type: "RECTANGLE" }] });
	});

	it("checks that look into a frame see what's in it", async () => {
		const t = await start();
		const main = t.component("Card");
		const body = main.createSlot();
		body.name = "Body";
		const box = t.frame("Box", body);
		const paint = (r: number, g: number, b: number) => [{ type: "SOLID", color: { r, g, b } }];
		box.fills = paint(0, 0, 0.5);
		// Read from the top, the second one comes first.
		for (const [name, x, y] of [["Middle", 40, 80], ["Above", 0, 0], ["Below", 80, 160]] as const) Object.assign(t.text(name, box), { x, y, characters: name, fills: paint(1, 1, 1) });
		// Its background is the Box's, two steps up.
		Object.assign(t.text("Deep", t.frame("Inner", box)), { characters: "Deep", fills: paint(1, 1, 1) });
		const [outer, other] = ["Button", "Button"].map((name) => {
			const component = t.component(name);
			main.createInstance().put(component);
			return component;
		});
		const checks = async (component: any, instance: any) => {
			const lint = await t.call("figma_lint_design", { nodeId: instance.id, rules: ["wcag-reading-order", "wcag-reflow"] });
			const audit = await t.call("figma_audit_component_accessibility", { nodeId: component.id });
			return JSON.stringify([lint.categories.map((c: any) => [c.rule, c.nodes.map((n: any) => n.name)]), audit]).replaceAll(/"(id|nodeId)":"[^"]*",?/g, "");
		};
		const [slot] = slotsOf(outer);
		const untouched = await checks(other, other.kids[0]);
		for (const found of ["wcag-reading-order", "wcag-reflow", '"pairsChecked":4']) expect(untouched).toContain(found);
		t.rect("Own", slot);
		await t.call("figma_lint_design", { nodeId: outer.id });
		await t.call("figma_reset_slot", { slotId: slot.id });
		expect(slot.children.map((n: any) => n.removed)).toEqual([true]);
		expect(await checks(outer, outer.kids[0])).toBe(untouched);
	});

	it("of two nested instances of one component, the layer in the right one", async () => {
		const t = await start();
		const main = t.component("Card");
		const body = main.createSlot();
		body.name = "Body";
		t.rect("Default", body);
		const outer = t.component("Outer");
		for (let i = 0; i < 2; i++) main.createInstance().put(outer);
		const use = outer.createInstance();
		const [first, second] = slotsOf(use);
		t.rect("Own", second);
		await t.call("figma_get_slots", { nodeId: use.id });
		await t.call("figma_reset_slot", { slotId: second.id });
		const { slots } = await t.call("figma_get_slots", { nodeId: use.id });
		expect(await t.call("figma_rename_node", { nodeId: slots[1].children[0].id, newName: "Mine" })).toMatchObject({ isError: false });
		expect([first, second].map((slot) => slot.kids.map((kid: any) => kid.name))).toEqual([["Default"], ["Mine"]]);
	});

	it("the other ID that a search gives an added layer is that layer's too", async () => {
		const { call, instance } = await back();
		const [slot] = slotsOf(instance);
		await call("figma_append_to_slot", { slotId: slot.id, nodeType: "RECTANGLE", properties: { name: "Mine" } });
		const mine = instance.findAllWithCriteria({ types: ["RECTANGLE"] }).find((layer: any) => layer.name === "Mine");
		expect(mine.id).toContain(`${slot.id};`);
		expect(await call("figma_append_to_slot", { slotId: slot.id, sourceNodeId: mine.id, clone: false, clearExisting: true })).toMatchObject({ isError: false });
		expect(canvas(slot)).toEqual(["Mine"]);
	});

	it("moved to the front of its own slot by an ID from before an edit, it's kept when the rest is cleared", async () => {
		const { call, slot, listed } = await back();
		await call("figma_append_to_slot", { slotId: slot.id, nodeType: "RECTANGLE", properties: { name: "Mine" } });
		expect(slot.findAllWithCriteria({ types: ["RECTANGLE"] })[0].id).not.toBe(listed.id);
		expect(await call("figma_append_to_slot", { slotId: slot.id, sourceNodeId: listed.id, clone: false, clearExisting: true })).toMatchObject({ isError: false });
		expect(canvas(slot)).toEqual(["Default"]);
	});

	it("a frame deep in one can be deleted, from the main component or put in since", async () => {
		const { call, slot, box, instance } = await back(false, (t, frame) => t.rect("Dot", t.frame("Inner", frame)));
		expect(await call("figma_create_child", { parentId: box.id, nodeType: "FRAME", properties: { name: "Mine" } })).toMatchObject({ isError: false });
		const idOf = (name: string) => instance.findAllWithCriteria({ types: ["FRAME"] }).find((layer: any) => layer.name === name).id;
		expect(slot.all().map((kid: any) => kid.name)).toEqual(["Default", "Box", "Deep", "Inner", "Dot", "Mine", "Badge", "Icon", "Star"]);
		for (const name of ["Inner", "Mine"]) expect(await call("figma_delete_node", { nodeId: idOf(name) })).toMatchObject({ isError: false, deleted: { name } });
		expect(slot.all().map((kid: any) => kid.name)).toEqual(["Default", "Box", "Deep", "Badge", "Icon", "Star"]);
	});

	it("in a component that was deleted, it's refused, and nothing is moved into it", async () => {
		const t = await start();
		const main = t.component("Card");
		const body = main.createSlot();
		body.name = "Body";
		const badge = t.component("Badge");
		const icon = badge.createSlot();
		icon.name = "Icon";
		t.rect("Star", icon);
		badge.createInstance().put(body);
		const owner = t.component("Owner");
		const use = main.createInstance();
		use.put(owner);
		const [slot] = slotsOf(use);
		t.rect("Own", slot);
		await t.call("figma_lint_design", { nodeId: use.id });
		await t.call("figma_reset_slot", { slotId: slot.id });
		const { slots } = await t.call("figma_get_slots", { nodeId: owner.id });
		const inIcon = slots.find((s: any) => s.name === "Icon");
		// Figma keeps a deleted component, with all that's in it, and without a parent.
		owner.leave();
		owner.parent = null;
		const keep = t.rect("Keep");
		expect(await t.call("figma_append_to_slot", { slotId: inIcon.id, sourceNodeId: keep.id, clone: false })).toMatchObject({ isError: true, error: expect.stringContaining("deleted") });
		expect(names(t.page)).toContain("Keep");
		expect(await t.call("figma_rename_node", { nodeId: inIcon.children[0].id, newName: "x" })).toMatchObject({ isError: true, error: expect.stringContaining("deleted") });
		const [star] = inIcon.children;
		expect((await t.figma.getNodeByIdAsync(star.id))?.removed).toBe(true);
		expect(await t.call("figma_set_fills", { nodeId: star.id, fills: [] })).toMatchObject({ isError: true, error: expect.stringContaining("deleted") });
	});

	it("in a component that was deleted, it isn't painted either when only the layer around it reads as removed", async () => {
		const t = await start();
		const main = t.component("Card");
		const body = main.createSlot();
		t.rect("Deep", t.frame("Box", body));
		const owner = t.component("Owner");
		const use = main.createInstance();
		use.put(owner);
		const [slot] = slotsOf(use);
		t.rect("Own", slot);
		await t.call("figma_get_slots", { nodeId: use.id });
		await t.call("figma_reset_slot", { slotId: slot.id });
		const deep = slot.kids[0].kids[0];
		const paint = () => t.call("figma_set_fills", { nodeId: deep.id, fills: [{ type: "SOLID", color: "#FF0000" }] });
		expect((await t.figma.getNodeByIdAsync(deep.id)).removed).toBe(false);
		expect(await paint()).toMatchObject({ isError: false });
		const painted = deep.fills;
		owner.leave();
		owner.parent = null;
		expect(await paint()).toMatchObject({ isError: true, error: expect.stringContaining("deleted") });
		expect(deep.fills).toBe(painted);
	});

	it("a main component's frame that was a slot isn't cleared, also after a search has kept it", async () => {
		const t = await start();
		const owner = t.component("Owner");
		const plain = owner.createSlot();
		plain.name = "Plain";
		t.rect("Keep", plain);
		const main = t.component("Card");
		main.createSlot().name = "Body";
		const badge = t.component("Badge");
		const icon = badge.createSlot();
		icon.name = "Icon";
		t.rect("Star", icon);
		badge.createInstance().put(main.kids[0]);
		const use = main.createInstance();
		use.put(owner);
		const [slot] = slotsOf(use);
		t.rect("Own", slot);
		await t.call("figma_lint_design", { nodeId: use.id });
		await t.call("figma_reset_slot", { slotId: slot.id });
		await t.call("figma_get_slots", { nodeId: owner.id });
		expect(await t.call("figma_delete_component_property", { nodeId: owner.id, propertyName: plain.refs.slotContentId })).toMatchObject({ isError: false });
		expect(await t.call("figma_append_to_slot", { slotId: plain.id, nodeType: "RECTANGLE", clearExisting: true })).toMatchObject({ isError: true, error: expect.stringContaining("not a SLOT any more") });
		expect(names(plain)).toEqual(["Keep"]);
	});

	it("a paint asks for each layer once, all at the same time, and for none when the ID is still its own", async () => {
		const { call, instance, listed, plugin } = await back();
		const many = Array.from({ length: 500 }, (_, i) => ({ id: `I1:1;3:${i}`, removed: false }));
		const search = instance.findAllWithCriteria.bind(instance);
		instance.findAllWithCriteria = (criteria: any) => [...many, ...search(criteria)];
		const known = new Map(many.map((layer) => [layer.id, layer]));
		const lookUp = plugin.figma.getNodeByIdAsync;
		let [asked, open, most] = [0, 0, 0];
		plugin.figma.getNodeByIdAsync = async (id: string) => {
			asked++;
			most = Math.max(most, ++open);
			await Promise.resolve();
			open--;
			return known.get(id) ?? lookUp(id);
		};
		const paint = () => call("figma_set_fills", { nodeId: listed.id, fills: [] });
		expect(await paint()).toMatchObject({ isError: false });
		expect(asked).toBeLessThan(5);
		await call("figma_rename_node", { nodeId: listed.id, newName: "Mine" });
		[asked, most] = [0, 0];
		expect(await paint()).toMatchObject({ isError: false });
		expect(asked).toBeLessThan(520);
		expect(most).toBeGreaterThan(500);
	});

	it("read tools find it too", async () => {
		const { call, listed, inBadge } = await back();
		expect(await call("figma_lint_design", { nodeId: listed.id })).toMatchObject({ isError: false, rootNodeId: listed.id });
		expect(await call("figma_get_component", { nodeId: inBadge.id })).toMatchObject({ isError: false, component: { name: "Badge", children: [{ name: "Icon", isSlot: true, childCount: 1 }] } });
	});

	it("a layer that's really gone is still refused, and so is one of an instance that's gone", async () => {
		const { call, instance, own, listed, page } = await back();
		const gone = `I${instance.id};9:9`;
		for (const id of [own.id, gone]) expect(await call("figma_rename_node", { nodeId: id, newName: "x" })).toMatchObject({ isError: true });
		instance.remove();
		expect(await call("figma_rename_node", { nodeId: listed.id, newName: "x" })).toMatchObject({ isError: true });
		expect(names(page)).toEqual(["Card", "Badge"]);
	});

	it("a look-up that finds its node or nothing at all searches nothing, and one that finds a removed node searches one instance", async () => {
		const { call, main, instance, slot, listed, page, rect } = await back();
		const other = main.createInstance();
		const live = slotsOf(other)[0].children[0].id;
		const searches = [instance, page, slot, other].map((node) => jest.spyOn(node, "findAllWithCriteria"));
		const calls = () => searches.map((search) => search.mock.calls.length);
		await call("figma_rename_node", { nodeId: rect("Loose").id, newName: "x" });
		for (const id of ["9:9", `I${instance.id};9:9`]) await call("figma_rename_node", { nodeId: id, newName: "x" });
		expect(await call("figma_rename_node", { nodeId: live, newName: "x" })).toMatchObject({ isError: false });
		expect(calls()).toEqual([0, 0, 0, 0]);
		await call("figma_rename_node", { nodeId: listed.id, newName: "x" });
		// Then once for each layer that can hold others, to know what's in which.
		expect(calls()).toEqual([1, 0, 1, 0]);
	});

	it.each<[string, () => any]>([["fails", boom], ["doesn't have it", () => []]])("a search that %s leaves the refusal there was, but for a layer that was found before", async (_, search) => {
		const { call, main, listed, instance, rect } = await back();
		const other = main.createInstance();
		const [slot] = slotsOf(other);
		rect("Own", slot);
		slot.children;
		slot.resetSlot();
		for (const searched of [instance, other]) searched.findAllWithCriteria = search;
		expect(await call("figma_rename_node", { nodeId: slot.kids[0].id, newName: "x" })).toMatchObject({ isError: true, error: expect.stringContaining("was deleted") });
		expect(await call("figma_rename_node", { nodeId: listed.id, newName: "x" })).toMatchObject({ isError: false });
	});
});

describe("figma_create_slot", () => {
	/** A set `Card` with two variants, and what creating a slot needs. */
	async function card(variants = ["State=rest", "State=pressed"]) {
		const t = await start();
		const set = t.set("Card", variants);
		return {
			...t,
			set,
			variants: set.children as any[],
			create: (node: any, args: Record<string, unknown> = {}) => t.call("figma_create_slot", { nodeId: node.id, ...args }),
			/** The set's slot properties, by key. */
			slotKeys: (owner: any = set) => Object.keys(owner.definitions).filter((key) => owner.definitions[key].type === "SLOT"),
			/** Straight to code.js, past the tool's schema and JSON. */
			send: async (msg: Record<string, unknown>) => {
				t.plugin.posted.length = 0;
				await t.plugin.send({ type: "CREATE_SLOT", requestId: "r1", ...msg });
				return t.plugin.posted[0];
			},
		};
	}

	it("the second variant shares the first one's property, by name", async () => {
		const { create, slotKeys, variants } = await card();
		const first = await create(variants[0], { name: "Content" });
		const second = await create(variants[1], { name: "Content", width: 240, height: 80, layoutMode: "VERTICAL" });
		expect(first).toMatchObject({ isError: false, slot: { name: "Content", shared: false } });
		expect(second).toMatchObject({
			isError: false,
			slot: { name: "Content", type: "SLOT", shared: true, propertyKey: first.slot.propertyKey, width: 240, height: 80, layoutMode: "VERTICAL" },
		});
		expect(slotKeys()).toEqual([first.slot.propertyKey]);
		expect(variants.map((v) => slotsOf(v).map((s) => s.componentPropertyReferences.slotContentId))).toEqual([slotKeys(), slotKeys()]);
	});

	it("unnamed slots share too, as Slot", async () => {
		const { create, slotKeys, variants } = await card();
		const first = await create(variants[0]);
		const second = await create(variants[1]);
		expect(first.slot).toMatchObject({ name: "Slot", shared: false });
		expect(second.slot).toMatchObject({ name: "Slot", shared: true, propertyKey: first.slot.propertyKey });
		expect(slotKeys()).toEqual([first.slot.propertyKey]);
	});

	it("a variant with a Header can still share Footer", async () => {
		const { create, slotKeys, variants } = await card();
		const header = await create(variants[0], { name: "Header" });
		const footer = await create(variants[0], { name: "Footer" });
		expect((await create(variants[1], { name: "Header" })).slot).toMatchObject({ shared: true, propertyKey: header.slot.propertyKey });
		expect((await create(variants[1], { name: "Footer" })).slot).toMatchObject({ shared: true, propertyKey: footer.slot.propertyKey });
		expect(slotKeys()).toEqual([header.slot.propertyKey, footer.slot.propertyKey]);
	});

	it("a second slot of one name on one variant gets a property of its own", async () => {
		const { create, slotKeys, variants } = await card();
		const first = await create(variants[0], { name: "Content" });
		const second = await create(variants[0], { name: "Content" });
		expect(second.slot).toMatchObject({ name: "Content", shared: false });
		expect(slotKeys()).toEqual([first.slot.propertyKey, second.slot.propertyKey]);
	});

	it("a nested instance's slot doesn't use the property up", async () => {
		const { create, variants } = await card();
		const first = await create(variants[0], { name: "Content" });
		variants[0].createInstance().put(variants[1]);
		expect(slotsOf(variants[1])[0].componentPropertyReferences.slotContentId).toBe(first.slot.propertyKey);
		expect((await create(variants[1], { name: "Content" })).slot).toMatchObject({ shared: true, propertyKey: first.slot.propertyKey });
	});

	it("a TEXT property of that name doesn't count", async () => {
		const { create, set, slotKeys, variants } = await card();
		set.addComponentProperty("Content", "TEXT", "Hello");
		const first = await create(variants[0], { name: "Content" });
		expect(first.slot).toMatchObject({ shared: false });
		expect((await create(variants[1], { name: "Content" })).slot).toMatchObject({ shared: true, propertyKey: first.slot.propertyKey });
		expect(slotKeys()).toHaveLength(1);
	});

	it("shareWith picks the property, also when two have that name", async () => {
		const { create, slotKeys, variants } = await card();
		await create(variants[0], { name: "Content" });
		const second = await create(variants[0], { name: "Content" });
		const shareWith = second.slot.propertyKey;
		expect((await create(variants[1], { shareWith })).slot).toMatchObject({ name: "Content", shared: true, propertyKey: shareWith });
		expect(slotKeys()).toHaveLength(2);
	});

	it("shareWith works on a standalone component, for a property nothing uses", async () => {
		const { create, component, slotKeys } = await card();
		const lone = component("Lone");
		const shareWith = lone.addComponentProperty("Body", "SLOT", "");
		expect((await create(lone, { shareWith, name: "Body" })).slot).toMatchObject({ name: "Body", shared: true, propertyKey: shareWith });
		expect(slotKeys(lone)).toEqual([shareWith]);
	});

	describe("nothing changes when it's refused", () => {
		/** `rest` has two slots called Content and one called Footer; `pressed` has none. */
		async function crowded() {
			const t = await card();
			const [rest, pressed] = t.variants;
			const keys: string[] = [];
			for (const name of ["Content", "Content", "Footer"]) keys.push((await t.create(rest, { name })).slot.propertyKey);
			return { ...t, rest, pressed, keys, all: keys.join(", ") };
		}
		type Crowded = Awaited<ReturnType<typeof crowded>>;

		const REFUSED: Array<[string, (t: Crowded) => [any, Record<string, unknown>], (t: Crowded) => string]> = [
			[
				"two properties of that name",
				(t) => [t.pressed, { name: "Content" }],
				(t) => `The set has 2 slot properties named "Content": ${t.keys[0]}, ${t.keys[1]}. Nothing was made. Give the one to share as shareWith, or use another name.`,
			],
			[
				"two properties of that name, on the variant that uses them",
				(t) => [t.rest, { name: "Content" }],
				(t) => `The set has 2 slot properties named "Content": ${t.keys[0]}, ${t.keys[1]}. Nothing was made. Give the one to share as shareWith, or use another name.`,
			],
			["a key the set doesn't have", (t) => [t.pressed, { shareWith: "Content#9:9" }], (t) => `There's no property "Content#9:9" here. Slot properties here: ${t.all}.`],
			["an empty key", (t) => [t.pressed, { shareWith: "" }], (t) => `There's no property "" here. Slot properties here: ${t.all}.`],
			["a bare name", (t) => [t.pressed, { shareWith: "Footer" }], (t) => `There's no property "Footer" here. Slot properties here: ${t.all}.`],
			["a name every object has", (t) => [t.pressed, { shareWith: "toString" }], (t) => `There's no property "toString" here. Slot properties here: ${t.all}.`],
			["a property that isn't a SLOT", (t) => [t.pressed, { shareWith: "State" }], (t) => `"State" is a VARIANT property, not a SLOT. Slot properties here: ${t.all}.`],
			[
				"a key this component already has a slot on",
				(t) => [t.rest, { shareWith: t.keys[2] }],
				(t) => `This component already has a slot on "${t.keys[2]}": ${slotsOf(t.rest)[2].id}.`,
			],
			[
				"shareWith with another name",
				(t) => [t.pressed, { shareWith: t.keys[2], name: "Content" }],
				() => 'A slot takes the name of the property it shares, "Footer". Leave name out, or give that one.',
			],
			["the set itself", (t) => [t.set, {}], () => "Node must be a COMPONENT (standalone or a variant inside a COMPONENT_SET). Got: COMPONENT_SET. Give a variant's ID. Variants whose slots have the same name share one property."],
		];

		it.each(REFUSED)("%s", async (_, target, message) => {
			const t = await crowded();
			const before = t.picture();
			const [node, args] = target(t);
			expect(await t.create(node, args)).toMatchObject({ isError: true, error: message(t) });
			expect(t.picture()).toBe(before);
		});

		it("with no slot property at all, the refusal says so", async () => {
			const { create, component } = await card();
			expect(await create(component("Lone"), { shareWith: "Content#9:9" })).toMatchObject({
				isError: true,
				error: `There's no property "Content#9:9" here. Slot properties here: (none).`,
			});
		});
	});

	it.each([
		["a width of 0", { width: 0 }, "width must be a number of at least 0.01. Got: 0"],
		["a width that isn't a number", { width: Number.NaN }, "width must be a number of at least 0.01. Got: NaN"],
		["a width of null", { width: null }, "width must be a number of at least 0.01. Got: null"],
		["an infinite height", { height: Number.POSITIVE_INFINITY }, "height must be a number of at least 0.01. Got: Infinity"],
		["a height of 0.001", { height: 0.001 }, "height must be a number of at least 0.01. Got: 0.001"],
		["GRID", { layoutMode: "GRID" }, "GRID layoutMode is not allowed on slot nodes"],
		["a layout nobody knows", { layoutMode: "DIAGONAL" }, "layoutMode must be NONE, HORIZONTAL or VERTICAL. Got: DIAGONAL"],
	])("a bad input makes nothing: %s", async (_, input, error) => {
		const { send, variants } = await card();
		const createSlot = jest.spyOn(variants[0], "createSlot");
		expect(await send({ nodeId: variants[0].id, name: "Content", ...input })).toMatchObject({ success: false, error });
		// A slot made and removed again would leave undo steps behind.
		expect(createSlot).not.toHaveBeenCalled();
	});

	it("only a wrong type of node gets the hint to use a component", async () => {
		const { create, set, variants, frame } = await card();
		const hint = "Target a COMPONENT node (standalone or a variant inside a COMPONENT_SET).";
		for (const wrong of [set, frame("Loose")]) {
			expect(await create(wrong)).toMatchObject({ isError: true, error: expect.stringContaining("Node must be a COMPONENT"), hint });
		}
		const others = [create({ id: "9:9" }), create(variants[0], { width: 0 }), create(variants[0], { shareWith: "Content#9:9" }), create(variants[0], { shareWith: "Node must be a COMPONENT" })];
		variants[1].createSlot = undefined;
		for (const refused of [...others, create(variants[1])]) {
			const reply = await refused;
			expect(reply).toMatchObject({ isError: true });
			expect(reply).not.toHaveProperty("hint");
		}
	});

	/** What goes wrong with the new slot, or with its owner. */
	const FAILURES: Array<[string, (slot: any, owner: any) => void]> = [
		["the name", (slot) => intercept(slot, "name", { set: boom })],
		["a name that takes and then throws", (slot) => intercept(slot, "name", { set: (value, write) => (write(value), boom()) })],
		["the key's first read", (slot) => intercept(slot, REFERENCES, { get: boom })],
		["a key that isn't there", (slot) => intercept(slot, REFERENCES, { get: () => ({}) })],
		["the layout", (slot) => intercept(slot, "layoutMode", { set: boom })],
		["the size", (slot) => Object.assign(slot, { resize: boom })],
		["a binding that throws", (slot) => intercept(slot, REFERENCES, { set: boom })],
		["a binding that takes and then throws", (slot) => intercept(slot, REFERENCES, { set: (value, write) => (write(value), boom()) })],
		["a binding that silently doesn't take", (slot) => intercept(slot, REFERENCES, { set: () => {} })],
		[
			"the leftover's deletion, once",
			(_slot, owner) => {
				const remove = owner.deleteComponentProperty.bind(owner);
				let calls = 0;
				owner.deleteComponentProperty = (key: string) => (++calls === 1 ? boom() : remove(key));
			},
		],
		[
			"the key's last read",
			(slot, owner) => {
				const remove = owner.deleteComponentProperty.bind(owner);
				let deleted = false;
				owner.deleteComponentProperty = (key: string) => {
					remove(key);
					deleted = true;
				};
				intercept(slot, REFERENCES, { get: (read) => (deleted ? boom() : read()) });
			},
		],
	];

	it.each(FAILURES)("a failure leaves the set as it was: %s", async (_, fail) => {
		const { create, picture, set, variants } = await card();
		const shared = (await create(variants[0], { name: "Content" })).slot.propertyKey;
		const deleted: string[] = [];
		const createSlot = variants[1].createSlot.bind(variants[1]);
		variants[1].createSlot = () => {
			const slot = createSlot();
			fail(slot, set);
			const remove = set.deleteComponentProperty.bind(set);
			set.deleteComponentProperty = (key: string) => (deleted.push(key), remove(key));
			return slot;
		};
		const before = picture();
		const reply = await create(variants[1], { name: "Content", width: 200, layoutMode: "VERTICAL" });
		expect(reply.isError).toBe(true);
		expect(reply.error).toMatch(/Figma said no|Figma didn't/);
		expect(picture()).toBe(before);
		expect(deleted).not.toContain(shared);
	});

	it("what a failed clean-up leaves is named", async () => {
		const { create, set, variants } = await card();
		await create(variants[0], { name: "Content" });
		const createSlot = variants[1].createSlot.bind(variants[1]);
		let slot: any;
		variants[1].createSlot = () => {
			slot = Object.assign(createSlot(), { resize: boom, remove: boom });
			set.deleteComponentProperty = boom;
			return slot;
		};
		const { error } = await create(variants[1], { name: "Content", width: 200 });
		const key = slot.componentPropertyReferences.slotContentId;
		expect(error).toBe(`Figma said no. What was made couldn't all be removed again. Still there: layer ${slot.id}, property "${key}".`);
	});

	it("a clean-up that can't read the properties keeps the first reason", async () => {
		const { create, set, variants } = await card();
		const createSlot = variants[1].createSlot.bind(variants[1]);
		variants[1].createSlot = () => {
			intercept(set, "componentPropertyDefinitions", { get: () => { throw new Error("no definitions"); } });
			return Object.assign(createSlot(), { resize: boom });
		};
		const { error } = await create(variants[1], { name: "Content", width: 200 });
		expect(error).toBe("Figma said no. What was made couldn't all be removed again. Still there: maybe a slot property.");
	});

	it("a standalone component works as before", async () => {
		const { create, component, slotKeys, picture } = await card();
		const lone = component("Lone");
		const first = await create(lone, { name: "Content", width: 200 });
		const second = await create(lone, { name: "Content" });
		for (const reply of [first, second]) {
			expect(reply.slot).not.toHaveProperty("shared");
			expect(reply).not.toHaveProperty("note");
		}
		expect(slotKeys(lone)).toEqual([first.slot.propertyKey, second.slot.propertyKey]);

		const before = picture();
		const createSlot = lone.createSlot.bind(lone);
		lone.createSlot = () => Object.assign(createSlot(), { resize: boom });
		expect(await create(lone, { name: "Footer", width: 200 })).toMatchObject({ isError: true, error: "Figma said no" });
		expect(picture()).toBe(before);
	});

	it("the note says what's known, and no more", async () => {
		const { create, set, variants } = await card(["State=rest", "State=pressed", "State=hover"]);
		const first = await create(variants[0], { name: "Content" });
		const key = first.slot.propertyKey;
		expect(first.note).toBe(
			`This slot has a property of its own, "${key}". An instance that switches to a variant without a slot on it loses what was in the slot. To share it, call figma_create_slot on the other variants with shareWith set to that key.`,
		);
		const shared = (k: string) =>
			`This slot uses the property "${k}", which was there already. An instance keeps what's in it when it switches between variants whose slots use that property.`;
		// `hover` has no slot, so a switch to it still loses the content.
		expect((await create(variants[1], { name: "Content" })).note).toBe(shared(key));
		// Nothing used this one.
		const unused = set.addComponentProperty("Footer", "SLOT", "");
		expect((await create(variants[0], { name: "Footer" })).note).toBe(shared(unused));
	});
});

describe("figma_add_slot_property", () => {
	/** A set with a slot `Content` on `rest`, and a frame `Area` holding `Inside` on `pressed`. */
	async function card() {
		const t = await start();
		const set = t.set("Card", ["State=rest", "State=pressed"]);
		const [rest, pressed] = set.children as any[];
		const slot = rest.createSlot();
		slot.name = "Content";
		const area = t.frame("Area", pressed);
		t.rect("Inside", area);
		return {
			...t,
			set,
			rest,
			pressed,
			slot,
			area,
			key: slot.componentPropertyReferences.slotContentId as string,
			add: (nodeId: string, args: Record<string, unknown>) => t.call("figma_add_slot_property", { nodeId, ...args }),
			slotKeys: (owner: any = set) => Object.keys(owner.definitions).filter((k) => owner.definitions[k].type === "SLOT"),
		};
	}

	it.each([["the set's ID", "set"], ["the variant's ID", "pressed"]] as const)("a frame joins a property, given %s", async (_, target) => {
		const t = await card();
		const visible = t.set.addComponentProperty("Shown", "BOOLEAN", true);
		t.area.componentPropertyReferences = { visible };
		const reply = await t.add(t[target].id, { frameNodeId: t.area.id, propertyKey: t.key });
		expect(reply).toMatchObject({ isError: false, result: { propertyKey: t.key, frameId: t.area.id, frameName: "Content", shared: true } });
		expect(t.slotKeys()).toEqual([t.key]);
		expect(t.area.componentPropertyReferences).toEqual({ visible, slotContentId: t.key });
		expect(slotsOf(t.pressed)).toEqual([t.area]);
		expect(names(t.area)).toEqual(["Inside"]);
	});

	it.each([["a set", "set"], ["a variant, on its set", "pressed"], ["a standalone component", "lone"]])("a new property still works: %s", async (_, target) => {
		const t = await card();
		const lone = t.component("Lone");
		const area = target === "lone" ? t.frame("Area", lone) : t.area;
		const node = { set: t.set, pressed: t.pressed, lone }[target] as any;
		const owner = target === "lone" ? lone : t.set;
		const preferredValues = [{ type: "COMPONENT", key: "abc" }];
		const before = t.slotKeys(owner);
		const { isError, result } = await t.add(node.id, { frameNodeId: area.id, propertyName: "Body", description: "Main", preferredValues });
		expect(isError).toBe(false);
		expect(result).toEqual({ propertyKey: expect.stringMatching(/^Body#/), frameId: area.id, frameName: "Body", shared: false });
		expect(t.slotKeys(owner)).toEqual([...before, result.propertyKey]);
		expect(owner.definitions[result.propertyKey]).toMatchObject({ description: "Main", preferredValues });
		expect(area.componentPropertyReferences.slotContentId).toBe(result.propertyKey);
	});

	it("a new property beside one of the same name says so, and how to join that one", async () => {
		const t = await card();
		const first = await t.add(t.set.id, { frameNodeId: t.area.id, propertyName: "Content" });
		const own = first.result.propertyKey;
		expect(first).toMatchObject({ isError: false, result: { shared: false } });
		expect(first.note).toBe(
			`There was already a slot property named "Content" here: "${t.key}". This frame is on a new one, "${own}", and an instance doesn't carry a slot's content from one to the other when it switches variant. If they're the same slot, delete the new property with figma_delete_component_property, then call this again with propertyKey.`,
		);

		await t.call("figma_delete_component_property", { nodeId: t.set.id, propertyName: own });
		const joined = await t.add(t.set.id, { frameNodeId: t.area.id, propertyKey: t.key });
		expect(joined).toMatchObject({ isError: false, result: { shared: true } });
		expect(t.slotKeys()).toEqual([t.key]);
		expect(names(t.area)).toEqual(["Inside"]);
	});

	it("without one, or beside another type's, there's no such note", async () => {
		const t = await card();
		t.set.addComponentProperty("Body", "TEXT", "Hi");
		expect(await t.add(t.set.id, { frameNodeId: t.area.id, propertyName: "Body" })).toEqual({
			isError: false,
			success: true,
			result: { propertyKey: expect.stringMatching(/^Body#/), frameId: t.area.id, frameName: "Body", shared: false },
			hint: expect.stringContaining("Prefer figma_create_slot() for new slots"),
		});
	});

	it("a frame that joined a property isn't told to use figma_create_slot", async () => {
		const t = await card();
		expect(await t.add(t.set.id, { frameNodeId: t.area.id, propertyKey: t.key })).not.toHaveProperty("hint");
	});

	it("a check for the note that throws doesn't make the slot a failure", async () => {
		const t = await card();
		intercept(t.set, "componentPropertyDefinitions", { get: boom });
		expect(await t.add(t.set.id, { frameNodeId: t.area.id, propertyName: "Content" })).toMatchObject({ isError: false, result: { shared: false } });
	});

	it("a variant that holds an instance of another one can still join", async () => {
		const t = await card();
		t.rest.createInstance().put(t.pressed);
		expect(slotsOf(t.pressed)).toHaveLength(1);
		expect(await t.add(t.set.id, { frameNodeId: t.area.id, propertyKey: t.key })).toMatchObject({ isError: false, result: { shared: true } });
	});

	/** Links a layer in the frame to a new property of the set. */
	const link = (t: Awaited<ReturnType<typeof card>>, layer: any, field = "visible") => {
		layer.componentPropertyReferences = { [field]: t.set.addComponentProperty("Shown", "BOOLEAN", true) };
		return layer;
	};
	const cuts = (layer: any) =>
		`"${layer.name}" (${layer.id}), in this frame, is linked to a component property. Making the frame a slot would cut that link, and instances would lose what they set there. Move the layer out of the frame first, or remove its link if nothing needs it.`;

	it("what's inside an instance in the frame keeps its links, so it doesn't count", async () => {
		const t = await card();
		const badge = t.component("Badge");
		const shown = badge.addComponentProperty("Shown", "BOOLEAN", true);
		t.rect("Dot", badge).componentPropertyReferences = { visible: shown };
		badge.createInstance().put(t.area);
		expect(await t.add(t.set.id, { frameNodeId: t.area.id, propertyName: "Body" })).toMatchObject({ isError: false });
	});

	describe("refused, and nothing changes", () => {
		type Card = Awaited<ReturnType<typeof card>>;
		const REFUSED: Array<[string, (t: Card) => Record<string, unknown>, (t: Card) => string]> = [
			["a slot, with a key", (t) => ({ frameNodeId: t.slot.id, propertyKey: t.key }), (t) => `Frame ${t.slot.id} is already a slot, on "${t.key}".`],
			["a slot, with a name", (t) => ({ frameNodeId: t.slot.id, propertyName: "Body" }), (t) => `Frame ${t.slot.id} is already a slot, on "${t.key}".`],
			["a key that isn't there", (t) => ({ frameNodeId: t.area.id, propertyKey: "Content#9:9" }), (t) => `There's no property "Content#9:9" here. Slot properties here: ${t.key}.`],
			["a name every object has", (t) => ({ frameNodeId: t.area.id, propertyKey: "toString" }), (t) => `There's no property "toString" here. Slot properties here: ${t.key}.`],
			["a property that isn't a SLOT", (t) => ({ frameNodeId: t.area.id, propertyKey: "State" }), (t) => `"State" is a VARIANT property, not a SLOT. Slot properties here: ${t.key}.`],
			[
				"a variant that has a slot on that key",
				(t) => ({ frameNodeId: t.frame("Second", t.rest).id, propertyKey: t.key }),
				(t) => `This component already has a slot on "${t.key}": ${t.slot.id}.`,
			],
			["a layer that isn't a frame", (t) => ({ frameNodeId: t.rect("Box", t.pressed).id, propertyKey: t.key }), () => "frameNodeId must be a FRAME node"],
			["a linked layer in the frame, with a name", (t) => (link(t, t.area.children[0]), { frameNodeId: t.area.id, propertyName: "Body" }), (t) => cuts(t.area.children[0])],
			["a linked layer deeper in it, with a key", (t) => (link(t, t.text("Title", t.frame("Row", t.area))), { frameNodeId: t.area.id, propertyKey: t.key }), (t) => cuts(t.area.children[1].children[0])],
			["a linked instance in it", (t) => (t.component("Icon").createInstance().put(t.area), link(t, t.area.children[1], "mainComponent"), { frameNodeId: t.area.id, propertyName: "Body" }), (t) => cuts(t.area.children[1])],
		];
		it.each(REFUSED)("%s", async (_, args, message) => {
			const t = await card();
			const input = args(t);
			const before = t.picture();
			expect(await t.add(t.set.id, input)).toMatchObject({ isError: true, error: expect.stringContaining(message(t)) });
			expect(t.picture()).toBe(before);
		});

		it("a frame bound in this run, which still reads FRAME", async () => {
			const t = await card();
			const { result } = await t.add(t.set.id, { frameNodeId: t.area.id, propertyName: "Body" });
			expect(t.area.type).toBe("FRAME");
			const before = t.picture();
			for (const args of [{ propertyKey: t.key }, { propertyName: "Again" }]) {
				const reply = await t.add(t.set.id, { frameNodeId: t.area.id, ...args });
				expect(reply).toMatchObject({ isError: true, error: expect.stringContaining(`Frame ${t.area.id} is already a slot, on "${result.propertyKey}".`) });
			}
			expect(t.picture()).toBe(before);
		});

		it.each([["with a name", (t: Card) => ({ propertyName: "Body" })], ["with a key", (t: Card) => ({ propertyKey: t.key })]])(
			"a frame that holds a slot, %s",
			async (_, how) => {
				const t = await card();
				const inner = t.pressed.createSlot();
				inner.put(t.area);
				const before = t.picture();
				expect(await t.add(t.set.id, { frameNodeId: t.area.id, ...how(t) })).toMatchObject({
					isError: true,
					error: expect.stringContaining("Slot property cannot be applied to this frame node"),
				});
				expect(t.picture()).toBe(before);
			},
		);

		it.each([["with a name", (t: Card) => ({ propertyName: "Body" })], ["with a key", (t: Card) => ({ propertyKey: t.key })]])(
			"a link that silently doesn't take, %s",
			async (_, how) => {
				const t = await card();
				Object.defineProperty(t.area, "componentPropertyReferences", { get: () => ({}), set: () => {} });
				const before = t.picture();
				expect(await t.add(t.set.id, { frameNodeId: t.area.id, ...how(t) })).toMatchObject({ isError: true, error: expect.stringContaining("Figma didn't link the frame") });
				expect(t.picture()).toBe(before);
			},
		);
	});

	it("a new property that can't be deleted again is named", async () => {
		const t = await card();
		t.pressed.createSlot().put(t.area);
		t.set.deleteComponentProperty = () => {
			throw new Error("Figma said no");
		};
		const { error } = await t.add(t.set.id, { frameNodeId: t.area.id, propertyName: "Body" });
		const left = t.slotKeys().find((key) => key.startsWith("Body#"));
		expect(error).toMatch(/Slot property cannot be applied to this frame node/);
		expect(error).toContain(`The new property "${left}" couldn't be deleted again.`);
	});

	it("a layer whose slot property was just deleted is a frame, and can join", async () => {
		const t = await card();
		const second = t.pressed.createSlot();
		second.name = "Content";
		t.rect("Pressed default", second);
		const own = second.componentPropertyReferences.slotContentId;
		expect(own).not.toBe(t.key);
		expect(await t.call("figma_delete_component_property", { nodeId: t.set.id, propertyName: own })).toMatchObject({ isError: false });
		expect(second.type).toBe("SLOT");

		expect(await t.add(t.set.id, { frameNodeId: second.id, propertyKey: t.key })).toMatchObject({ isError: false, result: { shared: true } });
		expect(t.slotKeys()).toEqual([t.key]);
		expect(slotsOf(t.set)).toEqual([t.slot, second]);
		expect(names(second)).toEqual(["Pressed default"]);
	});
});

describe("figma_append_to_slot", () => {
	/** A set `Card` whose slot `Body` holds `Default`, and an instance of `rest`. */
	async function card() {
		const t = await start();
		const set = t.set("Card", ["State=rest", "State=pressed"]);
		const [rest] = set.children as any[];
		const body = rest.createSlot();
		body.name = "Body";
		const first = t.rect("Default", body);
		const instance = rest.createInstance();
		return {
			...t,
			set,
			rest,
			body,
			first,
			instance,
			slot: slotsOf(instance)[0],
			key: body.componentPropertyReferences.slotContentId as string,
			append: (slot: any, args: Record<string, unknown>) => t.call("figma_append_to_slot", { slotId: slot.id, ...args }),
		};
	}
	type Card = Awaited<ReturnType<typeof card>>;

	describe("a refused append changes nothing", () => {
		const NOT_ALLOWED = "Node is not allowed SLOT node";
		const REFUSED: Array<[string, (t: Card) => Record<string, unknown>, string]> = [
			["a copy of an instance of the slot's own component", (t) => ({ sourceNodeId: t.instance.id }), NOT_ALLOWED],
			["an instance of the slot's own component, moved", (t) => ({ sourceNodeId: t.instance.id, clone: false }), NOT_ALLOWED],
			["a main component", (t) => ({ sourceNodeId: t.component("Badge").id }), "ComponentNodes cannot be appended directly to a slot"],
			["a component set", (t) => ({ sourceNodeId: t.set.id }), "ComponentNodes cannot be appended directly to a slot"],
			["a source that isn't there", () => ({ sourceNodeId: "9:9" }), "Source node not found: 9:9"],
			["a width of 0", () => ({ nodeType: "RECTANGLE", properties: { width: 0 } }), "Expected number to be at least 0.01"],
			["an appendChild that throws", (t) => (Object.assign(t.body, { appendChild: boom }), { nodeType: "RECTANGLE" }), "Figma said no"],
			["a font that doesn't load", (t) => (Object.assign(t.plugin.figma, { loadFontAsync: async () => boom() }), { nodeType: "TEXT" }), "Figma said no"],
			["children that can't be read", (t) => (intercept(t.body, "children", { get: boom }), { nodeType: "RECTANGLE" }), "Figma said no"],
		];
		it.each(REFUSED)("%s", async (_, args, error) => {
			const t = await card();
			const input = args(t);
			const before = t.picture();
			expect(await t.append(t.body, { clearExisting: true, ...input })).toMatchObject({ isError: true, error: expect.stringContaining(error) });
			expect(t.picture()).toBe(before);
		});

		// The tool's schema refuses it, so only an older or another server sends it.
		it("a type nobody knows", async () => {
			const t = await card();
			const before = t.picture();
			const { result } = await t.window.command(9223, "APPEND_TO_SLOT", { slotId: t.body.id, nodeType: "WIDGET", clearExisting: true });
			expect(result).toMatchObject({ success: false, error: expect.stringContaining("Unsupported node type for slot content: WIDGET") });
			expect(t.picture()).toBe(before);
		});

		it("a copy that can't be removed again is named", async () => {
			const { append, rect, body, first } = await card();
			const source = rect("Badge");
			const clone = source.clone.bind(source);
			let copy: any;
			source.clone = () => (copy = Object.assign(clone(), { remove: boom }));
			body.appendChild = () => {
				throw new Error("in appendChild: no.");
			};
			const reply = await append(body, { sourceNodeId: source.id, clearExisting: true });
			expect(reply).toMatchObject({ isError: true, error: `in appendChild: no. The new layer, ${copy.id}, couldn't be removed again.` });
			expect(body.children).toEqual([first]);
		});
	});

	describe("clearing keeps what was just put in", () => {
		it("a layer that's already in the slot, moved", async () => {
			const { append, rect, body } = await card();
			const second = rect("Second", body);
			rect("Third", body);
			expect(await append(body, { sourceNodeId: second.id, clone: false, clearExisting: true })).toMatchObject({ isError: false, appendedNode: { id: second.id } });
			expect(body.children).toEqual([second]);
		});

		it("a layer that's already in the slot, copied", async () => {
			const { append, body, first } = await card();
			const { appendedNode } = await append(body, { sourceNodeId: first.id, clearExisting: true });
			expect(appendedNode.id).not.toBe(first.id);
			expect(body.children.map((c: any) => c.id)).toEqual([appendedNode.id]);
			expect(first.removed).toBe(true);
		});

		it("a layer from a frame that's in the slot", async () => {
			const { append, frame, rect, body } = await card();
			const group = frame("Group", body);
			const inner = rect("Inner", group);
			expect((await append(body, { sourceNodeId: inner.id, clone: false, clearExisting: true })).isError).toBe(false);
			expect(body.children).toEqual([inner]);
			expect(group.removed).toBe(true);
		});

		it("a hidden old child goes too", async () => {
			const { append, rect, body } = await card();
			rect("Hidden", body).visible = false;
			await append(body, { nodeType: "RECTANGLE", properties: { name: "New" }, clearExisting: true });
			expect(names(body)).toEqual(["New"]);
		});
	});

	it("without clearExisting the old children stay", async () => {
		const { append, slot } = await card();
		const reply = await append(slot, { nodeType: "TEXT", properties: { name: "Title", text: 0 } });
		expect(names(slot)).toEqual(["Default", "Title"]);
		expect(slot.children[1].characters).toBe("0");
		expect(reply).not.toHaveProperty("warning");
	});

	it("new content goes to the slot's corner, unless auto layout places it", async () => {
		const { append, rect, body } = await card();
		const badge = Object.assign(rect("Badge"), { x: 400, y: 300 });
		const place = async () => {
			await append(body, { sourceNodeId: badge.id });
			const { x, y } = body.children.at(-1);
			return [x, y];
		};
		expect(await place()).toEqual([0, 0]);
		body.layoutMode = "VERTICAL";
		expect(await place()).toEqual([400, 300]);
	});

	it("an old child that can't be removed is named, and the rest still go", async () => {
		const { append, rect, body } = await card();
		const stuck = rect("Stuck", body);
		rect("Third", body);
		stuck.remove = boom;
		const reply = await append(body, { nodeType: "RECTANGLE", properties: { name: "New" }, clearExisting: true });
		expect(reply).toMatchObject({
			isError: false,
			slot: { notRemoved: [{ id: stuck.id, error: "Figma said no" }] },
			warning: `The new content is in, but 1 of the old layers couldn't be removed: ${stuck.id}. Remove them by hand, or with figma_delete_node.`,
		});
		expect(names(body)).toEqual(["Stuck", "New"]);
	});

	it("old layers that can't be listed once the new one is in don't make it a failure", async () => {
		const { append, body } = await card();
		const put = body.appendChild.bind(body);
		body.appendChild = (child: any) => (put(child), intercept(body, "children", { get: boom }));
		expect(await append(body, { nodeType: "RECTANGLE", properties: { name: "New" }, clearExisting: true })).toMatchObject({
			isError: false,
			slot: { notCleared: "Figma said no" },
			warning: expect.stringContaining("the old layers are still there, because Figma couldn't list them: Figma said no"),
		});
		expect(canvas(body)).toEqual(["Default", "New"]);
	});

	describe("clearExisting when Figma's search and its list of children don't agree after a reset", () => {
		async function unclear() {
			const t = await card();
			t.rect("Own", t.slot);
			await t.call("figma_get_slots", { nodeId: t.instance.id });
			t.slot.resetSlot();
			const search = t.slot.findAllWithCriteria.bind(t.slot);
			return { ...t, miss: () => (t.slot.findAllWithCriteria = (criteria: any) => search(criteria).filter((n: any) => n.name !== "Default")) };
		}
		it("nothing is put in", async () => {
			const { append, slot, miss, page, plugin } = await unclear();
			miss();
			const before = names(page);
			const make = jest.spyOn(plugin.figma, "createRectangle");
			expect(await append(slot, { nodeType: "RECTANGLE", clearExisting: true })).toMatchObject({ isError: true, error: expect.stringMatching(/can't say which layers are in this slot, so nothing was changed. Close and reopen/) });
			expect(make).not.toHaveBeenCalled();
			expect(canvas(slot)).toEqual(["Default"]);
			expect(names(page)).toEqual(before);
		});
		it("once the new layer is in, the reply says that the old ones are still there", async () => {
			const { append, slot, miss } = await unclear();
			const put = slot.appendChild.bind(slot);
			slot.appendChild = (child: any) => (put(child), miss());
			expect(await append(slot, { nodeType: "RECTANGLE", properties: { name: "New" }, clearExisting: true })).toMatchObject({ isError: false, warning: expect.stringContaining("the old layers are still there") });
			expect(canvas(slot)).toEqual(["Default", "New"]);
		});
		it("without clearExisting, it's put in as ever", async () => {
			const { append, slot, miss } = await unclear();
			miss();
			expect(await append(slot, { nodeType: "RECTANGLE", properties: { name: "New" } })).toMatchObject({ isError: false });
			expect(canvas(slot)).toEqual(["Default", "New"]);
		});
	});

	it("clearExisting after a reset takes every old layer, and never the new one", async () => {
		const { append, rect, body, slot, call } = await card();
		rect("Second", body);
		for (const round of [1, 2]) {
			rect(`Own ${round}`, slot);
			await call("figma_get_slots", { nodeId: slot.instance().id });
			slot.resetSlot();
			expect(slot.children.map((c: any) => c.removed)).toEqual(round === 1 ? [true, false] : [true, true]);
			if (round === 2) rect("Beside them", slot);
			const reply = await append(slot, { nodeType: "RECTANGLE", properties: { name: "New" }, clearExisting: true });
			expect(reply.isError).toBe(false);
			expect(reply.slot).not.toHaveProperty("notRemoved");
			expect(reply).not.toHaveProperty("warning");
			expect(canvas(slot)).toEqual(["New"]);
			slot.resetSlot();
			expect(canvas(slot)).toEqual(["Default", "Second"]);
		}
	});

	describe("the slot's property goes while an append is on its way", () => {
		const NOT_ANY_MORE = expect.stringContaining("Node is not a SLOT any more");

		it("while the font loads", async () => {
			const { append, call, plugin, set, key, body, picture } = await card();
			let load = () => {};
			let asked = () => {};
			const waiting = new Promise<void>((resolve) => (asked = resolve));
			plugin.figma.loadFontAsync = () => new Promise<void>((resolve) => (asked(), (load = resolve)));
			const reply = append(body, { nodeType: "TEXT", clearExisting: true });
			await waiting;
			expect(await call("figma_delete_component_property", { nodeId: set.id, propertyName: key })).toMatchObject({ isError: false });
			const before = picture();
			load();
			expect(await reply).toMatchObject({ isError: true, error: NOT_ANY_MORE });
			expect(picture()).toBe(before);
		});

		it("between the last look-up and the append", async () => {
			const { append, set, key, body, picture } = await card();
			const search = body.parent.findAllWithCriteria.bind(body.parent);
			let before = "";
			body.parent.findAllWithCriteria = (criteria: any) => {
				const found = search(criteria);
				if (!before) {
					set.deleteComponentProperty(key);
					before = picture();
				}
				return found;
			};
			expect(await append(body, { nodeType: "RECTANGLE", clearExisting: true })).toMatchObject({ isError: true, error: NOT_ANY_MORE });
			expect(picture()).toBe(before);
		});

		it.each([["the append first", false], ["the deletion first", true]])("in the same turn, %s", async (_, deletionFirst) => {
			const { plugin, set, key, body } = await card();
			const commands = [
				{ type: "APPEND_TO_SLOT", requestId: "append", slotId: body.id, nodeType: "RECTANGLE", clearExisting: true },
				{ type: "DELETE_COMPONENT_PROPERTY", requestId: "delete", nodeId: set.id, propertyName: key },
			];
			await Promise.all((deletionFirst ? commands.reverse() : commands).map((msg) => plugin.send(msg)));
			const reply = (id: string) => plugin.posted.find((m) => m.requestId === id);
			expect(reply("delete").success).toBe(true);
			expect(slotsOf(set)).toEqual([]);
			// Whichever went first: a slot was cleared, a plain frame never is.
			expect(names(body)).toEqual(reply("append").success ? ["Rectangle 1"] : ["Default"]);
			if (deletionFirst) expect(reply("append").error).toEqual(NOT_ANY_MORE);
		});
	});

	describe("moving a linked layer in", () => {
		/** Each on the main component, linked, with the layer the refusal names. */
		const LINKED: Array<[string, (t: Card) => { source: any; named: any }]> = [
			[
				"a text",
				(t) => {
					const title = t.text("Title", t.rest);
					title.componentPropertyReferences = { characters: t.set.addComponentProperty("Title", "TEXT", "Hello") };
					return { source: title, named: title };
				},
			],
			[
				"a frame with a hidden linked text deep inside",
				(t) => {
					const header = t.frame("Header", t.rest);
					const title = t.text("Title", t.frame("Row", header));
					title.visible = false;
					title.componentPropertyReferences = { characters: t.set.addComponentProperty("Title", "TEXT", "Hello") };
					return { source: header, named: title };
				},
			],
			[
				"an instance whose visibility is linked",
				(t) => {
					const badge = t.component("Badge").createInstance();
					badge.put(t.rest);
					badge.componentPropertyReferences = { visible: t.set.addComponentProperty("Shown", "BOOLEAN", true) };
					return { source: badge, named: badge };
				},
			],
		];
		it.each(LINKED)("%s is refused, and copying it works", async (_, link) => {
			const t = await card();
			const { source, named } = link(t);
			const before = t.picture();
			expect(await t.append(t.body, { sourceNodeId: source.id, clone: false, clearExisting: true })).toMatchObject({
				isError: true,
				error: `"${named.name}" (${named.id}) is linked to a component property. Moving it into a slot would cut that link, and instances would lose what they set there. Leave clone out to put in a copy, or keep the layer outside the slot.`,
			});
			expect(t.picture()).toBe(before);
			expect(await t.append(t.body, { sourceNodeId: source.id })).toMatchObject({ isError: false });
			expect(Object.values(named.componentPropertyReferences)).toHaveLength(1);
		});

		it.each([["a slot", false], ["a frame that holds one", true]])("%s is refused", async (_, wrapped) => {
			const t = await card();
			const footer = t.rest.createSlot();
			const wrapper = t.frame("Wrapper", t.rest);
			if (wrapped) footer.put(wrapper);
			const before = t.picture();
			expect(await t.append(t.body, { sourceNodeId: (wrapped ? wrapper : footer).id, clone: false })).toMatchObject({
				isError: true,
				error: `"Slot" (${footer.id}) is a slot. Inside another slot it would become a plain frame. Put in an instance of a component that has a slot.`,
			});
			expect(t.picture()).toBe(before);
		});

		it("an instance with a slot of its own can move, and keeps it", async () => {
			const t = await card();
			const badge = t.component("Badge");
			badge.createSlot().name = "Icon";
			const instance = badge.createInstance();
			instance.put(t.rest);
			const [icon] = slotsOf(instance);
			expect(await t.append(t.body, { sourceNodeId: instance.id, clone: false })).toMatchObject({ isError: false });
			expect(slotsOf(t.body)).toEqual([icon]);
			expect(await t.append(icon, { nodeType: "RECTANGLE" })).toMatchObject({ isError: false });
		});
	});

	const STOPPED =
		"This slot no longer follows its main component's: what's in it stays when the main slot changes, and when the instance switches to a variant whose slot uses the same property. figma_reset_slot brings the main slot's content back and drops this edit.";

	it.each([["directly in the instance", false], ["in a plain frame of the instance", true]])("an instance's reply says the slot stopped following: %s", async (_, wrapped) => {
		const t = await card();
		if (wrapped) t.body.put(t.frame("Wrapper", t.rest));
		t.set.definitions[t.key].slotSettings = { minChildren: null, maxChildren: 1 };
		const [slot] = slotsOf(t.rest.createInstance());
		const reply = await t.append(slot, { nodeType: "RECTANGLE" });
		expect(reply).toMatchObject({ isError: false, note: STOPPED });
		expect(reply.slot).toEqual({ id: slot.id, name: "Body", inInstance: true, limitViolations: ["ABOVE_MAX"] });
		expect((await t.append(slot, { nodeType: "RECTANGLE", clearExisting: true })).slot.limitViolations).toEqual([]);
	});

	it("a main component's reply has no note and no limits", async () => {
		const { append, set, key, body } = await card();
		set.definitions[key].slotSettings = { minChildren: null, maxChildren: 1 };
		const reply = await append(body, { nodeType: "RECTANGLE" });
		expect(reply.slot).toEqual({ id: body.id, name: "Body" });
		expect(reply).not.toHaveProperty("note");
	});

	it("an append into a slot that a search had found as a frame says to reopen", async () => {
		const { append, component, frame } = await card();
		const main = component("Panel");
		const area = frame("Area", main);
		const instance = main.createInstance();
		instance.findAllWithCriteria({ types: ["FRAME"] });
		bind(main, area, "Area");
		const reply = await append(slotsOf(instance)[0], { nodeType: "RECTANGLE" });
		expect(reply).toMatchObject({ isError: false, slot: { inInstance: true, needsReopen: true }, note: `${STOPPED} ${REOPEN_NOTE}` });
		expect(reply.slot).not.toHaveProperty("limitViolations");
	});

	it.each([
		["the limits", (t: Card) => intercept(t.slot, "limitViolations", { get: boom }), "slot", "limitViolations"],
		["the slot's name", (t: Card) => intercept(t.slot, "name", { get: boom }), "slot", "name"],
		[
			"the new layer's width",
			(t: Card) => {
				const create = t.plugin.figma.createRectangle;
				t.plugin.figma.createRectangle = () => Object.defineProperty(create(), "width", { get: boom });
			},
			"appendedNode",
			"width",
		],
	])("a read that throws after the append isn't a failure: %s", async (_, fail, part, field) => {
		const t = await card();
		fail(t);
		const reply = await t.append(t.slot, { nodeType: "RECTANGLE" });
		const added = t.slot.children.at(-1);
		expect(reply).toMatchObject({ isError: false, slot: { id: t.slot.id }, appendedNode: { id: added.id, type: "RECTANGLE" } });
		expect(reply[part]).not.toHaveProperty(field);
		expect(reply.slot).not.toHaveProperty("needsReopen");
	});
});

describe("replies about what a change did", () => {
	/** A set `Card` whose two variants share the slot property `Body`, the second one's inside a plain frame. */
	async function card() {
		const t = await start();
		const set = t.set("Card", ["State=rest", "State=pressed"]);
		const [rest, pressed] = set.children as any[];
		const body = rest.createSlot();
		body.name = "Body";
		t.rect("Default", body);
		const key = body.componentPropertyReferences.slotContentId as string;
		const area = t.frame("Area", t.frame("Wrapper", pressed));
		t.rect("Pressed default", area);
		area.componentPropertyReferences = { slotContentId: key };
		return {
			...t,
			set,
			rest,
			pressed,
			body,
			area,
			key,
			remove: (node: any, propertyName: string) => t.call("figma_delete_component_property", { nodeId: node.id, propertyName }),
			rename: (node: any, newName: string) => t.call("figma_rename_node", { nodeId: node.id, newName }),
		};
	}
	const DELETED = { isError: false, success: true, message: "Component property deleted" };
	const FRAMES_NOW = "These layers are plain frames now, and kept their own content. In instances, whatever was added or changed there is gone, and the component's own content shows instead.";

	describe("figma_delete_component_property", () => {
		it("names the layers that were on a slot property, with their variants", async () => {
			const t = await card();
			const panel = t.component("Panel");
			const other = panel.createSlot();
			other.name = "Body";
			panel.createInstance().put(t.rest);
			t.rest.createSlot();

			expect(await t.remove(t.set, t.key)).toEqual({
				...DELETED,
				noLongerSlots: [
					{ id: t.body.id, name: "Body", variantId: t.rest.id, variantName: "State=rest" },
					{ id: t.area.id, name: "Body", variantId: t.pressed.id, variantName: "State=pressed" },
				],
				note: FRAMES_NOW,
			});
			expect([names(t.body), names(t.area)]).toEqual([["Default"], ["Pressed default"]]);
			expect(slotsOf(t.set).map((slot) => slot.name)).toEqual(["Body", "Slot"]);
		});

		it("a standalone component's slot has no variant", async () => {
			const t = await card();
			const panel = t.component("Panel");
			const slot = panel.createSlot();
			expect((await t.remove(panel, slot.componentPropertyReferences.slotContentId)).noLongerSlots).toEqual([{ id: slot.id, name: "Slot" }]);
		});

		it("a slot property that no layer uses gives an empty list", async () => {
			const t = await card();
			expect(await t.remove(t.set, t.set.addComponentProperty("Spare", "SLOT", ""))).toEqual({ ...DELETED, noLongerSlots: [] });
		});

		it("another type's reply is as it was, and nothing is searched", async () => {
			const t = await card();
			t.set.findAllWithCriteria = boom;
			expect(await t.remove(t.set, t.set.addComponentProperty("Label", "TEXT", "Hi"))).toEqual(DELETED);
			const { result } = await t.window.command(9223, "DELETE_COMPONENT_PROPERTY", { nodeId: t.set.id, propertyName: t.set.addComponentProperty("Label", "TEXT", "Hi") });
			expect(result).toEqual({ success: true });
		});

		it("a refused deletion is an error without a list", async () => {
			const t = await card();
			t.set.deleteComponentProperty = boom;
			const reply = await t.remove(t.set, t.key);
			expect(reply).toMatchObject({ isError: true, error: expect.stringContaining("Figma said no") });
			expect(reply).not.toHaveProperty("noLongerSlots");
			expect(slotsOf(t.set)).toEqual([t.body, t.area]);
		});

		it("on a variant, Figma's own refusal stands", async () => {
			const t = await card();
			t.rest.deleteComponentProperty = boom;
			expect(await t.remove(t.rest, t.key)).toMatchObject({ isError: true, error: expect.stringContaining("Figma said no") });
		});

		it("an older plugin's reply, without a list, is still a success", async () => {
			const t = await card();
			t.window.command = async () => ({ result: { success: true } }) as any;
			expect(await t.remove(t.set, t.key)).toEqual(DELETED);
		});

		it.each([
			["the search", (t: Awaited<ReturnType<typeof card>>) => (t.set.findAllWithCriteria = boom)],
			["the properties", (t: Awaited<ReturnType<typeof card>>) => intercept(t.set, "componentPropertyDefinitions", { get: boom })],
		])("a look-up that throws doesn't stop the deletion: %s", async (_, fail) => {
			const t = await card();
			fail(t);
			expect(await t.remove(t.set, t.key)).toEqual({ ...DELETED, warning: "Couldn't check which slots used this property." });
			expect(t.set.definitions).not.toHaveProperty([t.key]);
		});
	});

	describe("figma_set_instance_properties", () => {
		const setProperties = async (t: Awaited<ReturnType<typeof card>>, instance: any, properties: Record<string, unknown>) =>
			(await t.call("figma_set_instance_properties", { nodeId: instance.id, properties })).instance;

		it("switching variants returns the new variant's ID", async () => {
			const t = await card();
			const instance = t.rest.createInstance();
			expect((await setProperties(t, instance, { State: "pressed" })).componentId).toBe(t.pressed.id);
			expect((await setProperties(t, instance, { State: "rest" })).componentId).toBe(t.rest.id);
		});

		it("another property leaves it the same", async () => {
			const t = await card();
			const shown = t.set.addComponentProperty("Show icon", "BOOLEAN", true);
			expect((await setProperties(t, t.rest.createInstance(), { [shown]: false })).componentId).toBe(t.rest.id);
		});

		it("a second look-up that throws leaves the ID out, and the change is still a success", async () => {
			const t = await card();
			const instance = t.rest.createInstance();
			const change = instance.setProperties.bind(instance);
			instance.setProperties = (properties: Record<string, unknown>) => {
				change(properties);
				instance.getMainComponentAsync = async () => boom();
			};
			const reply = await setProperties(t, instance, { State: "pressed" });
			expect(reply).toMatchObject({ id: instance.id, propertiesSet: ["State"] });
			expect(reply).not.toHaveProperty("componentId");
		});
	});

	describe("figma_rename_node", () => {
		it("a slot's reply has its new key, which works at once", async () => {
			const t = await card();
			const { node } = await t.rename(t.body, "Content");
			expect(node).toEqual({ id: t.body.id, name: "Content", oldName: "Body", propertyKey: t.body.componentPropertyReferences.slotContentId });
			expect(node.propertyKey).not.toBe(t.key);
			expect([t.area.name, t.area.componentPropertyReferences.slotContentId]).toEqual(["Content", node.propertyKey]);

			expect(await t.remove(t.set, t.key)).toMatchObject({ isError: true });
			expect(await t.remove(t.set, node.propertyKey)).toMatchObject({ isError: false, noLongerSlots: [{ id: t.body.id }, { id: t.area.id }] });
		});

		it("an instance's slot has the key it's on, and that doesn't change", async () => {
			const t = await card();
			const [slot] = slotsOf(t.rest.createInstance());
			expect((await t.rename(slot, "Mine")).node).toEqual({ id: slot.id, name: "Mine", oldName: "Body", propertyKey: t.key });
			expect(t.set.definitions).toHaveProperty([t.key]);
		});

		it.each([
			["a layer in a component", (t: Awaited<ReturnType<typeof card>>) => t.rect("Icon", t.rest)],
			["a layer on the page", (t: Awaited<ReturnType<typeof card>>) => t.rect("Icon")],
			["a component", (t: Awaited<ReturnType<typeof card>>) => t.component("Icon")],
		])("%s has no key", async (_, make) => {
			const t = await card();
			const node = make(t);
			expect((await t.rename(node, "Glyph")).node).toEqual({ id: node.id, name: "Glyph", oldName: "Icon" });
		});

		it("a key that can't be read doesn't make the rename a failure", async () => {
			const t = await card();
			intercept(t.body, REFERENCES, { get: boom });
			expect(await t.rename(t.body, "Content")).toMatchObject({ isError: false, node: { id: t.body.id, name: "Content", oldName: "Body" } });
		});
	});
});
