/**
 * The slot tools and code.js together, on a model of Figma's slots
 * (./helpers/fake-slots): a call goes through the tool, the connector, the
 * window and the plugin, and back.
 */
import { fakeSlots } from "./helpers/fake-slots";
import { joinedTools } from "./helpers/joined-tools";
import { PLUGIN_NAME } from "../src/core/plugin-name";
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

	it("a reset of a slot that missed the main one's new child lists the old one as removed", () => {
		const { component, rect } = fakeSlots();
		const card = component("Card");
		const main = card.createSlot();
		rect("Default", main);
		const [slot] = slotsOf(card.createInstance());
		rect("Own", slot);
		rect("Later", main);
		slot.resetSlot();
		expect(slot.children.map((c: any) => c.removed)).toEqual([true, false]);
		expect(slot.children[1].name).toBe("Later");
		expect(() => slot.children[0].name).toThrow(/does not exist/);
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

	it("a removed instance that a reset left in the list brings no slots with it", async () => {
		const { call, component, rect } = await start();
		const badge = component("Badge");
		badge.createSlot().name = "Content";
		const card = component("Card");
		const main = card.createSlot();
		main.name = "Body";
		badge.createInstance().put(main);
		const instance = card.createInstance();
		const [body, inBadge] = slotsOf(instance);
		rect("Own", body);
		rect("Later", main);
		body.resetSlot();
		expect(inBadge.removed).toBe(true);
		expect(slotsOf(instance)).toContain(inBadge);

		expect(await call("figma_append_to_slot", { instanceId: instance.id, slotName: "Body", nodeType: "RECTANGLE" })).toMatchObject({ isError: false });
		expect(await call("figma_append_to_slot", { instanceId: instance.id, slotName: "Content", nodeType: "RECTANGLE" })).toMatchObject({
			isError: true,
			error: 'Slot "Content" not found on instance. Available slots: Body',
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

	it("a reset counts the children that are there", async () => {
		const { call, childOf, body, instance, slot, rect } = await card();
		rect("Own", slot);
		rect("Later", body);
		expect(await call("figma_reset_slot", { slotId: slot.id })).toMatchObject({ isError: false, slot: { id: slot.id, name: "Body", childCount: 1 } });
		expect(slot.children).toHaveLength(2);
		expect((await childOf(instance, slot)).childCount).toBe(1);
		expect((await call("figma_get_slots", { nodeId: instance.id })).slots[0].children.map((c: any) => c.name)).toEqual(["Later"]);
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

	it("a slot from this run says to reopen the plugin, and can't be reset", async () => {
		const { call, nextRun, component, frame, rect } = await start();
		const main = component("Card");
		const area = frame("Area", main);
		rect("Inside", area);
		const instance = main.createInstance();
		bind(main, area, "Area");
		const [slot] = slotsOf(instance);

		const reply = await call("figma_get_slots", { nodeId: instance.id });
		expect(reply).toMatchObject({ isError: false, note: REOPEN_NOTE, slots: [{ id: slot.id, needsReopen: true }] });
		expect(reply.slots[0]).not.toHaveProperty("limitViolations");
		expect(REOPEN_NOTE).toContain(PLUGIN_NAME);
		expect(await call("figma_reset_slot", { slotId: slot.id })).toEqual({
			isError: true,
			error: "This layer became a slot after the plugin was opened, so Figma can't reset it yet.",
			hint: REOPEN_NOTE,
		});

		nextRun();
		const later = await call("figma_get_slots", { nodeId: instance.id });
		expect(later.slots[0]).toMatchObject({ limitViolations: [] });
		expect(later).not.toHaveProperty("note");
		expect(await call("figma_reset_slot", { slotId: slot.id })).toMatchObject({ isError: false });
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
