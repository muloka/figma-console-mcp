/**
 * The component tools and code.js together, on a model of Figma's components
 * (./helpers/fake-slots): making a set, deleting, copying a variant and placing one.
 */
import { fakeSlots } from "./helpers/fake-slots";
import { joinedTools } from "./helpers/joined-tools";
import { runHandler } from "./helpers/plugin-handlers";
import { lint, node as box, solid } from "./helpers/lint-tree";

async function start() {
	const file = fakeSlots();
	const tools = await joinedTools(file.figma);
	// The object code.js runs against, so that a test can change it.
	return { ...file, ...tools, figma: tools.plugin.figma };
}
type Started = Awaited<ReturnType<typeof start>>;

const boom = (): never => {
	throw new Error("Figma said no");
};
/** Makes setting `property` on one node throw, reads left as they are. */
function refuseSetting(node: any, property: string, when: (value: any) => boolean = () => true) {
	const own = Object.getOwnPropertyDescriptor(node, property) ?? Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), property)!;
	let value = node[property];
	Object.defineProperty(node, property, {
		configurable: true,
		get: () => (own.get ? own.get.call(node) : value),
		set: (next) => {
			if (when(next)) boom();
			if (own.set) own.set.call(node, next);
			else value = next;
		},
	});
}
const names = (node: any): string[] => node.children.map((c: any) => c.name);
/** Call it before; what it returns checks that nothing was changed since, not even and put back. */
function untouched(t: Started) {
	const [picture, changes] = [t.picture(), t.changes()];
	return () => expect([t.changes() - changes, t.picture()]).toEqual([0, picture]);
}

describe("figma_create_component_set", () => {
	const make = (t: Started, args: Record<string, unknown>) => t.call("figma_create_component_set", args);

	describe("combining components: refused, and nothing changes", () => {
		const STATES = [{ State: "a" }, { State: "b" }];
		const CASES: Array<[string, (t: Started, ids: string[]) => Record<string, unknown>, RegExp]> = [
			["a stale second ID", (_t, [a]) => ({ componentIds: [a, "9:9"], variantProperties: STATES }), /Component not found: 9:9/],
			["a frame", (t, [a]) => ({ componentIds: [a, t.frame("F").id], variantProperties: STATES }), /is a FRAME, not a COMPONENT/],
			["a variant", (t, [a]) => ({ componentIds: [a, t.set("S", ["State=x"]).children[0].id], variantProperties: STATES }), /already a variant in set "S"/],
			["the same component twice", (_t, [a]) => ({ componentIds: [a, a], variantProperties: STATES }), /"One" \(.*\) twice/],
			["the same values in another order", (_t, ids) => ({ componentIds: ids, variantProperties: [{ A: "1", B: "2" }, { B: "2", A: "1" }] }), /identical properties/],
			["a blank value", (_t, ids) => ({ componentIds: ids, variantProperties: [{ State: "a" }, { State: " " }] }), /is blank/],
			["a comma in a value", (_t, ids) => ({ componentIds: ids, variantProperties: [{ State: "a" }, { State: "b,c" }] }), /must not contain/],
		];
		it.each(CASES)("%s", async (_name, args, message) => {
			const t = await start();
			const ids = [t.component("One").id, t.component("Two").id];
			const input = args(t, ids);
			const expectUntouched = untouched(t);
			const reply = await make(t, input);
			expect(reply).toMatchObject({ isError: true, error: expect.stringMatching(message) });
			expectUntouched();
		});
	});

	describe("without variantProperties, each name is read as Figma reads it", () => {
		const combine = async (...given: string[]) => {
			const t = await start();
			const ids = given.map((name) => t.component(name).id);
			const expectUntouched = untouched(t);
			return { reply: await make(t, { componentIds: ids }), expectUntouched };
		};
		it.each([
			[["Size=a,b", "Size=c"], "Size=a,b"],
			[["Size=a", "Size=b,"], "Size=b,"],
			[["Size=", "Size=b"], "Size="],
			[["Size=a=b", "Size=c"], "Size=a=b"],
			[["Size=a, Size=b", "Size=c"], "Size=a, Size=b"],
			[["One, two", "Three"], "One, two"],
			[["Size=a", "  "], "  "],
		])("%j is refused", async (given, bad) => {
			const { reply, expectUntouched } = await combine(...given);
			expect(reply).toMatchObject({ isError: true, error: expect.stringContaining(`Figma can't read "${bad}"`) });
			expectUntouched();
		});
		it("Size=a, State=b is fine, with or without the space, and in any order", async () => {
			expect((await combine("Size=a, State=b", "Size=a,State=c", "State=d, Size=a")).reply).toMatchObject({ isError: false, variantCount: 3 });
		});
		it.each([
			[["Size=a", "State=b"], '"Size=a" has Size, and "State=b" has State'],
			[["Size=a", "Size=b", "Size=c, State=d"], '"Size=a" has Size, and "Size=c, State=d" has Size, State'],
			[["Size=a", "Plain"], '"Size=a" has Size, and "Plain" has Property 1'],
		])("%j have different properties, which Figma finds errors in, so they're refused", async (given, which) => {
			const { reply, expectUntouched } = await combine(...given);
			expect(reply).toMatchObject({ isError: true, error: `The variants of a set all need the same properties, so nothing was changed: ${which}. Pass variantProperties with a value for each property.` });
			expectUntouched();
		});
		it("plain names work, with a note", async () => {
			const { reply } = await combine("Primary", "constructor");
			expect(reply).toMatchObject({ isError: false, warnings: [expect.stringContaining("Property 1=Primary"), expect.stringContaining("Property 1=constructor")] });
		});
	});

	describe("Figma refuses", () => {
		const modes: Array<[string, (t: Started) => Record<string, unknown>]> = [
			["from a base", (t) => ({ baseComponentId: t.component("Base").id, properties: { State: ["a", "b", "c"] } })],
			["from components", (t) => ({ componentIds: [t.component("One").id, t.component("Two").id], variantProperties: [{ State: "a" }, { State: "b" }] })],
		];
		it.each(modes)("the combine, %s: everything is as it was", async (_name, args) => {
			const t = await start();
			const input = args(t);
			const before = t.picture();
			t.figma.combineAsVariants = boom;
			expect(await make(t, input)).toMatchObject({ isError: true, error: "Figma said no" });
			expect(t.picture()).toBe(before);
		});
		it("a copy's name: that copy goes too", async () => {
			const t = await start();
			const base = t.component("Base");
			const before = t.picture();
			const clone = base.clone.bind(base);
			base.clone = () => {
				const copy = clone();
				refuseSetting(copy, "name");
				return copy;
			};
			expect(await make(t, { baseComponentId: base.id, properties: { State: ["a", "b"] } })).toMatchObject({ isError: true });
			expect(t.picture()).toBe(before);
		});
		it("the clean-up: the reply names what's left, and the rest is still cleaned up", async () => {
			const t = await start();
			const [one, two] = [t.component("One"), t.component("Two")];
			refuseSetting(one, "name", (value) => value === "One");
			t.figma.combineAsVariants = boom;
			const reply = await make(t, { componentIds: [one.id, two.id], variantProperties: [{ State: "a" }, { State: "b" }] });
			expect(reply.error).toBe(`Figma said no (cleaning up failed too: "One" (${one.id}) didn't get its name back)`);
			expect(two.name).toBe("Two");
		});
		it("the parent look-up: nothing has changed yet", async () => {
			const t = await start();
			const ids = [t.component("One").id, t.component("Two").id];
			const expectUntouched = untouched(t);
			const look = t.figma.getNodeByIdAsync;
			t.figma.getNodeByIdAsync = async (id: string) => (id === "7:7" ? boom() : look(id));
			expect(await make(t, { componentIds: ids, variantProperties: [{ State: "a" }, { State: "b" }], parentId: "7:7" })).toMatchObject({ isError: true });
			expectUntouched();
		});
	});

	it("a component deleted while the last look-up runs is refused", async () => {
		const t = await start();
		const [one, two] = [t.component("One"), t.component("Two")];
		const look = t.figma.getNodeByIdAsync;
		t.figma.getNodeByIdAsync = async (id: string) => {
			if (id === two.id) one.remove();
			return look(id);
		};
		expect(await make(t, { componentIds: [one.id, two.id], variantProperties: [{ State: "a" }, { State: "b" }] })).toMatchObject({ isError: true, error: expect.stringContaining("was deleted") });
		expect(two.name).toBe("Two");
	});

	/** Makes Figma find errors in the next set. */
	function errorsIn(t: Started) {
		const combine = t.figma.combineAsVariants;
		t.figma.combineAsVariants = (...args) => Object.defineProperty(combine(...args), "componentPropertyDefinitions", { get: boom });
	}

	it("a set Figma finds errors in is a failure that names the set, and isn't arranged", async () => {
		const t = await start();
		const ids = [t.component("Size=a").id, t.component("Size=b").id];
		errorsIn(t);
		const reply = await make(t, { componentIds: ids, name: "Button", autoArrange: true });
		const set = t.page.children.at(-1);
		expect(reply).toMatchObject({ isError: true, componentSet: { id: set.id, name: "Button" } });
		expect(reply.error).toContain(`The component set "Button" (${set.id}) was made, but then this failed`);
		expect(reply).not.toHaveProperty("hint");
		expect(names(t.page)).toEqual(["Button"]);
	});

	it("such a failure still says what was noted before it", async () => {
		const t = await start();
		const ids = [t.component("Size=a").id, t.component("Size=b").id];
		errorsIn(t);
		expect(await make(t, { componentIds: ids, parentId: "9:9" })).toMatchObject({ isError: true, warnings: [expect.stringContaining('parentId "9:9" not found')] });
		const plain = [t.component("One").id, t.component("Two").id];
		Object.defineProperty(t.figma, "combineAsVariants", { value: boom });
		expect(await make(t, { componentIds: plain })).not.toHaveProperty("warnings");
	});

	it("on another page, or with a selection that fails, it's still a success", async () => {
		const t = await start();
		const other = t.addPage("Other");
		Object.defineProperty(t.page, "selection", { get: () => [], set: boom });
		const ids = [t.component("State=a").id, t.component("State=b").id];
		expect(await make(t, { componentIds: ids, parentId: other.id })).toMatchObject({ isError: false, componentSet: { parentId: other.id } });
		const more = [t.component("State=a").id, t.component("State=b").id];
		expect(await make(t, { componentIds: more })).toMatchObject({ isError: false });
	});

	it("too many combinations are refused before they're made", async () => {
		const t = await start();
		const many = Array.from({ length: 40 }, (_, i) => `v${i}`);
		const base = t.component("Base");
		expect(await make(t, { baseComponentId: base.id, properties: Object.fromEntries("ABCDEFGH".split("").map((axis) => [axis, many])) })).toMatchObject({ isError: true, error: expect.stringContaining("capped at 100") });
		expect(base.name).toBe("Base");
	});
});

describe("figma_delete_node", () => {
	const remove = (t: Started, node: any, more = {}) => t.call("figma_delete_node", { nodeId: node.id, ...more });

	/** Each kind of holder, with a component one level down, or two. */
	const holders: Array<[string, (t: Started) => any]> = [
		["a frame", (t) => t.frame("Holder")],
		["a section", (t) => t.section("Holder")],
		["a page", (t) => t.addPage("Holder")],
	];
	describe.each(holders)("%s that holds a component", (_name, holder) => {
		const setUp = async () => {
			const t = await start();
			const outer = holder(t);
			const button = t.component("Button", t.frame("Row", outer));
			const set = t.set("Card", ["State=rest", "State=pressed"]);
			set.put(outer);
			return { ...t, outer, button, set, instances: [button.createInstance(), set.children[1].createInstance()] };
		};
		it("is refused, with the components named", async () => {
			const t = await setUp();
			const expectUntouched = untouched(t);
			const reply = await remove(t, t.outer);
			expect(reply).toMatchObject({ isError: true, error: expect.stringContaining(`"Button" (${t.button.id}), "Card" (${t.set.id}).`) });
			expect(reply.error).toContain("holds 2 main components");
			expectUntouched();
		});
		it("goes with deleteComponents, and the instances stay instances", async () => {
			const t = await setUp();
			const variants = t.set.children.map((v: any) => (v.remove = jest.fn()));
			expect(await remove(t, t.outer, { deleteComponents: true })).toMatchObject({
				isError: false,
				deleted: { id: t.outer.id, name: "Holder", components: [{ id: t.button.id, name: "Button", type: "COMPONENT" }, { id: t.set.id, name: "Card", type: "COMPONENT_SET" }] },
			});
			for (const variant of variants) expect(variant).not.toHaveBeenCalled();
			expect(t.outer.removed).toBe(true);
			expect(t.instances.map((i) => i.type)).toEqual(["INSTANCE", "INSTANCE"]);
		});
	});

	it("a group that goes with its last component is a success", async () => {
		const t = await start();
		const group = t.group("Group");
		const button = t.component("Button", group);
		expect(await remove(t, group, { deleteComponents: true })).toMatchObject({ isError: false, deleted: { name: "Group", components: [{ id: button.id }] } });
		expect(group.removed).toBe(true);
	});

	it("the same when Figma still says that the group is there, and throws when it's removed", async () => {
		// The field notes measured this lag on an instance that Figma replaced.
		const t = await start();
		const group = t.group("Group");
		t.component("Button", group);
		let removed = false;
		Object.defineProperty(group, "removed", { get: () => removed, set: () => {} });
		const real = group.remove.bind(group);
		let calls = 0;
		group.remove = () => {
			if (++calls === 1) return real();
			removed = true;
			throw new Error(`in remove: The node with id "${group.id}" does not exist`);
		};
		expect(await remove(t, group, { deleteComponents: true })).toMatchObject({ isError: false, deleted: { name: "Group" } });
		expect(calls).toBe(2);
	});

	it("a component, a set, a variant and a frame without one go as they are", async () => {
		const t = await start();
		const set = t.set("Card", ["State=rest", "State=pressed"]);
		const frame = t.frame("Row");
		t.component("Icon").createInstance().put(frame);
		for (const node of [t.component("Button"), set.children[0], set, frame]) {
			const reply = await remove(t, node);
			expect(reply).toMatchObject({ isError: false, deleted: { id: node.id } });
			expect(reply.deleted).not.toHaveProperty("components");
		}
	});

	it("a page is loaded before it's searched, for a layer on it too", async () => {
		const t = await start();
		const other = t.addPage("Other");
		const frame = t.frame("Holder", other);
		t.component("Button", frame);
		let loaded = false;
		other.loadAsync = async () => void (loaded = true);
		for (const node of [other, frame]) {
			const search = node.findAllWithCriteria.bind(node);
			node.findAllWithCriteria = (criteria: any) => (loaded ? search(criteria) : boom());
			loaded = false;
			expect(await remove(t, node)).toMatchObject({ isError: true, error: expect.stringContaining('holds a main component: "Button"') });
		}
	});

	it.each(["findAllWithCriteria", "loadAsync"])("%s fails: nothing is deleted", async (method) => {
		const t = await start();
		const other = t.addPage("Other");
		other[method] = boom;
		expect(await remove(t, other, { deleteComponents: true })).toMatchObject({ isError: true, error: 'Nothing was deleted, because looking for main components in "Other" failed: Figma said no' });
		expect(other.removed).toBe(false);
	});

	it("names fifty of them and counts the rest", async () => {
		const t = await start();
		const frame = t.frame("Holder");
		for (let i = 1; i <= 52; i++) t.component(`C${i}`, frame);
		const { error } = await remove(t, frame);
		expect(error).toContain("holds 52 main components");
		expect(error).toMatch(/"C50" \([\d:]+\) and 2 more\. Nothing was deleted/);
	});

	it("a page that takes too long to load: nothing is deleted, so a time-out is true", async () => {
		const t = await start();
		const frame = t.frame("Holder", t.addPage("Other"));
		const now = jest.spyOn(Date, "now");
		const started = Date.now();
		frame.parent.loadAsync = async () => void now.mockReturnValue(started + 56_000);
		try {
			expect(await remove(t, frame)).toMatchObject({ isError: true, error: expect.stringMatching(/"Holder" wasn't deleted.*took too long/) });
			expect(frame.removed).toBe(false);
		} finally {
			now.mockRestore();
		}
		expect(await remove(t, frame)).toMatchObject({ isError: false });
	});

	it("a delete that waited behind a long command: nothing is deleted either", async () => {
		const t = await start();
		const frame = t.frame("Holder");
		const now = jest.spyOn(Date, "now");
		const sent = Date.now();
		const read = t.figma.ui.onmessage;
		t.figma.ui.onmessage = (message: any) => {
			now.mockReturnValue(sent + 56_000);
			return read(message);
		};
		try {
			expect(await remove(t, frame)).toMatchObject({ isError: true, error: expect.stringMatching(/"Holder" wasn't deleted.*took too long/) });
			expect(frame.removed).toBe(false);
		} finally {
			now.mockRestore();
		}
	});

	it("a node that someone deletes while its page loads is refused", async () => {
		const t = await start();
		const frame = t.frame("Holder", t.addPage("Other"));
		frame.parent.loadAsync = async () => frame.remove();
		expect(await remove(t, frame)).toMatchObject({ isError: true, error: expect.stringContaining("was deleted") });
	});

	it("a page divider can go, also beside the only page", async () => {
		const t = await start();
		const divider = t.addPage("---");
		divider.isPageDivider = true;
		expect(await remove(t, divider)).toMatchObject({ isError: false, deleted: { name: "---" } });
		expect(divider.removed).toBe(true);
	});

	it.each([
		["the components", (t: Started, frame: any) => t.component("Button", frame)],
		["no component", () => null],
	])("the holder itself can't be removed, after %s: the error says what's gone", async (_name, fill) => {
		const t = await start();
		const frame = t.frame("Holder");
		const button = fill(t, frame);
		frame.remove = boom;
		const { error } = await remove(t, frame, { deleteComponents: true });
		expect(error).toBe(button ? `Only partly deleted. These components are gone: "Button" (${button.id}). The rest is still there, because this failed: Figma said no. One undo in Figma brings them back.` : "Figma said no");
	});

	it("a failure partway says what's gone", async () => {
		const t = await start();
		const frame = t.frame("Holder");
		const [one, two] = [t.component("One", frame), t.component("Two", frame)];
		two.remove = boom;
		const reply = await remove(t, frame, { deleteComponents: true });
		expect(reply).toMatchObject({ isError: true, error: expect.stringContaining(`These components are gone: "One" (${one.id}).`) });
		expect(reply.error).toContain("Figma said no");
		expect(frame.removed).toBe(false);
	});

	it("the document is refused before its components go", async () => {
		const t = await start();
		const button = t.component("Button");
		expect(await remove(t, t.figma.root, { deleteComponents: true })).toMatchObject({ isError: true, error: expect.stringContaining("whole document") });
		expect(button.removed).toBe(false);
	});

	it("the file's only page is refused before its components go, whatever dividers there are", async () => {
		const t = await start();
		t.addPage("---").isPageDivider = true;
		const button = t.component("Button");
		expect(await remove(t, t.page, { deleteComponents: true })).toMatchObject({ isError: true, error: expect.stringContaining("only page") });
		expect(button.removed).toBe(false);
	});

	it("so is the page in view, which Figma can't delete, and another page can go", async () => {
		const t = await start();
		const other = t.addPage("Other");
		const button = t.component("Button");
		expect(await remove(t, t.page, { deleteComponents: true })).toEqual({
			isError: true,
			error: `"Page 1" is the page in view, which Figma can't delete, so nothing was deleted. Open another page first: figma.setCurrentPageAsync(page) in figma_execute does that.`,
		});
		expect(button.removed).toBe(false);
		t.figma.currentPage = other;
		expect(await remove(t, t.page, { deleteComponents: true })).toMatchObject({ isError: false });
		expect(button.removed).toBe(true);
	});
});

describe("figma_clone_node", () => {
	const clone = (t: Started, node: any, more = {}) => t.call("figma_clone_node", { nodeId: node.id, ...more });

	/** "Card": two variants, each with a linked label in a frame, two layers of one name, a linked icon and a slot with a layer in it. */
	async function card() {
		const t = await start();
		const icon = t.component("Icon");
		t.rect("Dot", icon).componentPropertyReferences = { visible: icon.addComponentProperty("Dot", "BOOLEAN", true) };
		const set = t.set("Card", ["Size=S, State=Rest", "Size=S, State=Pressed"]);
		const label = set.addComponentProperty("Label", "TEXT", "Hi");
		const shown = set.addComponentProperty("Shown", "BOOLEAN", true);
		const swap = set.addComponentProperty("Icon", "INSTANCE_SWAP", icon.id);
		let slotKey = "";
		set.children.forEach((variant: any, i: number) => {
			variant.y = i * 200;
			const row = t.frame("Row", variant);
			t.text("Label", row).componentPropertyReferences = { characters: label };
			t.text("Label", row).componentPropertyReferences = { visible: shown };
			const badge = icon.createInstance();
			badge.put(variant);
			badge.componentPropertyReferences = { mainComponent: swap };
			// Bound in this run, so its object still reads FRAME
			const area = t.frame("Content", variant);
			t.rect("Placeholder", area);
			slotKey ||= set.addComponentProperty("Content", "SLOT", "");
			area.componentPropertyReferences = { slotContentId: slotKey };
		});
		set.resize(400, 324);
		return { ...t, set, slotKey };
	}
	/** Each layer's links, by its place. */
	const links = (node: any): unknown[] => (node.children ? node.children.map((c: any) => [c.name, { ...c.componentPropertyReferences }, c.type === "INSTANCE" ? [] : links(c)]) : []);

	it("with variantName, the copy is a variant with the original's links and slot", async () => {
		const t = await card();
		const [rest, pressed] = t.set.children;
		const reply = await clone(t, pressed, { variantName: "State=Hover,Size=S" });
		expect(reply).toMatchObject({ isError: false, clonedNode: { name: "Size=S, State=Hover", parentId: t.set.id, x: 0, y: 320 } });
		expect(reply).not.toHaveProperty("warnings");
		const copy = t.set.children[2];
		expect(copy.id).toBe(reply.clonedNode.id);
		expect(links(copy)).toEqual(links(pressed));
		expect(copy.findAllWithCriteria({ types: ["SLOT"] })).toHaveLength(1);
		expect(t.set.defaultVariant).toBe(rest);
		expect(t.set.height).toBe(320 + 100 + 24);
	});

	it("the copy's name has the original's order of properties, not the set's", async () => {
		const t = await start();
		const set = t.set("Card", ["Size=S, State=Rest", "State=Pressed, Size=S"]);
		const { clonedNode } = await clone(t, set.children[1], { variantName: "Size=S, State=Hover" });
		expect(clonedNode.name).toBe("State=Hover, Size=S");
	});

	it("a copy with other layers than the original's is removed again", async () => {
		const t = await card();
		const before = t.picture();
		const [rest] = t.set.children;
		const copyOf = rest.clone.bind(rest);
		rest.clone = () => {
			const copy = copyOf();
			copy.children[0].remove();
			return copy;
		};
		expect(await clone(t, rest, { variantName: "Size=S, State=Hover" })).toMatchObject({ isError: true, error: expect.stringMatching(/layers, and its copy \d+ \(the copy was removed again\)/) });
		expect(t.picture()).toBe(before);
	});

	it("the copy goes below the lowest variant, whatever the layer order", async () => {
		const t = await card();
		const [first, second] = t.set.children;
		[first.y, second.y] = [200, 0];
		const reply = await clone(t, second, { variantName: "Size=S, State=Hover" });
		expect(reply).toMatchObject({ isError: false, clonedNode: { y: 320 } });
		expect(reply).not.toHaveProperty("warnings");
		expect(t.set.defaultVariant).toBe(second);
	});

	it("without it, the reply says where the copy is and what it lost", async () => {
		const t = await card();
		const reply = await clone(t, t.set.children[0]);
		expect(reply).toMatchObject({ isError: false, clonedNode: { parentId: t.page.id }, warnings: [expect.stringContaining('outside "Card"')] });
		expect(t.set.children).toHaveLength(2);
	});

	it("another layer's copy has a parentId and no warning", async () => {
		const t = await start();
		const reply = await clone(t, t.rect("Box", t.frame("F")));
		expect(reply).toMatchObject({ isError: false, clonedNode: { parentId: t.page.id } });
		expect(reply).not.toHaveProperty("warnings");
	});

	it.each([
		["", /has to give each property/],
		["Hover", /has to give each property/],
		["State=Hover", /Size=…, State=…/],
		["Size=S, State=Hover, Tone=Dark", /has to give each property/],
		["Size=S, State=a,b", /has to give each property/],
		["State=Pressed, Size=S", /already has the variant "Size=S, State=Pressed"/],
	])("variantName %j is refused before anything is copied", async (variantName, message) => {
		const t = await card();
		const expectUntouched = untouched(t);
		expect(await clone(t, t.set.children[0], { variantName })).toMatchObject({ isError: true, error: expect.stringMatching(message) });
		expectUntouched();
	});

	it("a set Figma finds errors in is refused before anything is copied", async () => {
		const t = await start();
		const set = t.set("Broken", ["Size=S", "Size=S"]);
		const expectUntouched = untouched(t);
		expect(await clone(t, set.children[0], { variantName: "Size=L" })).toMatchObject({ isError: true, error: expect.stringMatching(/finds errors in "Broken".*so nothing was copied/) });
		expectUntouched();
	});

	it("a link left on a layer inside a slot isn't copied, since Figma refuses it there", async () => {
		const t = await card();
		const [slot] = t.set.children[0].findAllWithCriteria({ types: ["SLOT"] });
		slot.children[0].refs = { visible: Object.keys(t.set.definitions)[1] };
		expect(await clone(t, t.set.children[0], { variantName: "Size=S, State=Hover" })).toMatchObject({ isError: false });
	});

	it("variantName on something that isn't a variant is refused", async () => {
		const t = await start();
		const button = t.component("Button");
		const expectUntouched = untouched(t);
		expect(await clone(t, button, { variantName: "State=a" })).toMatchObject({ isError: true, error: expect.stringContaining("isn't one") });
		expectUntouched();
	});

	it("a set with auto layout keeps its size, and Figma places the copy", async () => {
		const t = await card();
		t.set.layoutMode = "VERTICAL";
		const { clonedNode } = await clone(t, t.set.children[0], { variantName: "Size=S, State=Hover" });
		expect(t.set.children[2].id).toBe(clonedNode.id);
		expect(t.set.height).toBe(324);
	});

	it("a new default variant is reported", async () => {
		const t = await card();
		t.set.layoutMode = "VERTICAL";
		for (const variant of t.set.children) variant.y = 500;
		const append = t.set.appendChild.bind(t.set);
		t.set.appendChild = (copy: any) => {
			append(copy);
			copy.y = 0;
		};
		const reply = await clone(t, t.set.children[0], { variantName: "Size=S, State=Hover" });
		expect(reply.warnings).toEqual([expect.stringContaining('The default variant of "Card" is now "Size=S, State=Hover"')]);
	});

	it("when Figma finds errors in the set with the copy in it, the copy goes and the set keeps its size", async () => {
		const t = await card();
		const before = t.picture();
		const definitions = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(t.set), "componentPropertyDefinitions")!.get!;
		Object.defineProperty(t.set, "componentPropertyDefinitions", {
			configurable: true,
			get: () => (t.set.children.length > 2 ? boom() : definitions.call(t.set)),
		});
		expect(await clone(t, t.set.children[0], { variantName: "Size=S, State=Hover" })).toMatchObject({ isError: true, error: "Figma said no (the copy was removed again)" });
		expect(t.picture()).toBe(before);
	});

	it.each(["appendChild", "resizeWithoutConstraints"])("when %s fails, the copy goes", async (method) => {
		const t = await card();
		const before = t.picture();
		t.set[method] = boom;
		expect(await clone(t, t.set.children[0], { variantName: "Size=S, State=Hover" })).toMatchObject({ isError: true, error: "Figma said no (the copy was removed again)" });
		expect(t.picture()).toBe(before);
	});
});

describe("figma_instantiate_component", () => {
	/** "Button", whose default variant is its last layer. */
	async function button() {
		const t = await start();
		const set = t.set("Button", ["Size=Small, State=Hover", "Size=S, State=Hover", "Size=S, State=Rest", "Size=Small, State=Rest"]);
		set.children.forEach((variant: any, i: number) => (variant.y = (3 - i) * 200));
		// The variants an instance was made from. Setting its properties can switch it afterwards.
		const made: string[] = [];
		for (const variant of set.children) {
			const create = variant.createInstance.bind(variant);
			variant.createInstance = () => {
				made.push(variant.name);
				return create();
			};
		}
		const place = async (args: Record<string, unknown>) => {
			const reply = await t.call("figma_instantiate_component", { nodeId: set.id, ...args });
			const instance = t.page.children.at(-1);
			return { reply, made, main: (await instance.getMainComponentAsync()).name };
		};
		return { ...t, set, place };
	}
	it.each([
		[{ Size: "S", State: "Hover" }, "Size=S, State=Hover"],
		[{ State: "Hover", Size: "S" }, "Size=S, State=Hover"],
		[{ Size: "S" }, "Size=S, State=Rest"],
		[{ State: "Rest" }, "Size=Small, State=Rest"],
		[{}, "Size=Small, State=Rest"],
		[undefined, "Size=Small, State=Rest"],
	])("%j places %s", async (variant, name) => {
		const { reply, made, main } = await (await button()).place({ variant });
		expect([made, main]).toEqual([[name], name]);
		expect(reply).not.toHaveProperty("warnings");
	});
	it("a variant the set doesn't have: the default, and one warning that names it", async () => {
		const { reply, main } = await (await button()).place({ variant: { Size: "XL" } });
		expect(main).toBe("Size=Small, State=Rest");
		expect(reply.warnings).toEqual(['No variant of "Button" has Size=XL. Its default variant, "Size=Small, State=Rest", was placed.']);
	});
	it("an override on top of the variant that was asked for wins", async () => {
		const { reply, main } = await (await button()).place({ variant: { Size: "S", State: "Rest" }, overrides: { State: "Hover" } });
		expect(main).toBe("Size=S, State=Hover");
		expect(reply).not.toHaveProperty("warnings");
	});
	it("a variant given by its own ID is still switched", async () => {
		const t = await button();
		expect((await t.place({ nodeId: t.set.children[0].id, variant: { Size: "S" } })).main).toBe("Size=S, State=Hover");
	});
	it("an override that switches the variant afterwards: the warning names that one", async () => {
		const t = await button();
		const { reply, main } = await t.place({ variant: { Size: "XL" }, overrides: { Size: "S" } });
		expect(main).toBe("Size=S, State=Rest");
		expect(reply.warnings).toEqual(['No variant of "Button" has Size=XL. Its default variant, "Size=Small, State=Rest", was placed. The overrides switched it to "Size=S, State=Rest".']);
	});
	it.each([
		["gives nothing", async () => null],
		["fails", async () => boom()],
	])("when looking the placed variant up %s, it's still a success with the warning", async (_name, look) => {
		const t = await button();
		const standard = t.set.children[3];
		const create = standard.createInstance;
		standard.createInstance = () => Object.assign(create(), { getMainComponentAsync: look });
		const reply = await t.call("figma_instantiate_component", { nodeId: t.set.id, variant: { Size: "XL" } });
		expect(reply).toMatchObject({ isError: false, warnings: ['No variant of "Button" has Size=XL. Its default variant, "Size=Small, State=Rest", was placed.'] });
	});
	it.each([undefined, {}, { State: "a" }])("a set whose names Figma can't read, asked for %j: the default", async (variant) => {
		const t = await start();
		const set = t.set("Broken", ["Property 1=Size=a,b", "Property 1=Size=c"]);
		const reply = await t.call("figma_instantiate_component", { nodeId: set.id, variant });
		expect(reply).toMatchObject({ isError: false });
		expect((await t.page.children.at(-1).getMainComponentAsync()).id).toBe(set.children[0].id);
		expect(reply.warnings ?? []).toHaveLength(variant && "State" in variant ? 1 : 0);
	});
	it("a parent that doesn't take the instance: an error, and no instance is left on the page", async () => {
		const t = await start();
		const badge = t.component("Badge");
		const parentId = t.component("Card").createInstance().id;
		const before = names(t.page);
		expect(await t.call("figma_instantiate_component", { nodeId: badge.id, parentId })).toMatchObject({ isError: true, error: expect.stringContaining("Cannot move node") });
		expect(names(t.page)).toEqual(before);
	});
	it("while its fonts load, the instance is in its parent already, and what someone puts in it stays", async () => {
		const t = await start();
		const badge = t.component("Badge");
		badge.createSlot();
		t.text("Label", badge);
		const [good, bad] = [t.frame("Frame"), t.component("Card").createInstance()];
		const work = t.rect("Work");
		const places: string[] = [];
		t.plugin.figma.loadFontAsync = async () => {
			for (const parent of [t.page, good]) for (const kid of parent.children) if (kid.name === "Badge" && kid.type === "INSTANCE") {
				places.push(parent.name);
				kid.findAllWithCriteria({ types: ["SLOT"] })[0].appendChild(work);
			}
		};
		expect(await t.call("figma_instantiate_component", { nodeId: badge.id, parentId: bad.id })).toMatchObject({ isError: true });
		expect([work.removed, places]).toEqual([false, []]);
		expect(await t.call("figma_instantiate_component", { nodeId: badge.id, parentId: good.id })).toMatchObject({ isError: false });
		expect([work.removed, places]).toEqual([false, ["Frame"]]);
	});
	it("when it fails after that, the error says that the instance is there, unless it's gone", async () => {
		const t = await start();
		const badge = t.component("Badge");
		t.text("Label", badge);
		const placed = () => t.page.children.filter((n: any) => n.type === "INSTANCE");
		for (const isGone of [false, true]) {
			t.plugin.figma.loadFontAsync = async () => {
				const [instance] = placed();
				if (isGone) instance.remove();
				else Object.defineProperty(instance, "width", { get: () => { throw new Error("no width"); } });
			};
			const { error } = await t.call("figma_instantiate_component", { nodeId: badge.id });
			if (isGone) expect(error).not.toContain("in place");
			else expect(error).toBe(`no width. The new instance, ${placed()[0].id}, is in place all the same.`);
			placed().forEach((n: any) => n.remove());
		}
	});
	it("a parent that's deleted while the library loads leaves it on the page", async () => {
		const t = await start();
		const [badge, frame] = [t.component("Badge"), t.frame("Going")];
		t.plugin.figma.importComponentByKeyAsync = async () => (frame.remove(), badge);
		const reply = await t.call("figma_instantiate_component", { componentKey: "key", parentId: frame.id });
		expect(reply).toMatchObject({ isError: false, warnings: [expect.stringContaining("was deleted; instance placed on current page")] });
		expect(t.page.children.filter((n: any) => n.type === "INSTANCE")).toHaveLength(1);
	});
	it("one that can't be removed again is named", async () => {
		const t = await start();
		const badge = t.component("Badge");
		const parentId = t.component("Card").createInstance().id;
		const create = badge.createInstance.bind(badge);
		badge.createInstance = () => Object.assign(create(), { remove: boom });
		const reply = await t.call("figma_instantiate_component", { nodeId: badge.id, parentId });
		expect(reply).toMatchObject({ isError: true, error: expect.stringContaining(`. The new instance, ${t.page.children.at(-1).id}, couldn't be removed again.`) });
	});
	it("a set from a library is searched the same way", async () => {
		const t = await button();
		Object.assign(t.figma, { importComponentByKeyAsync: boom, importComponentSetByKeyAsync: async () => t.set });
		const library = { componentKey: "k", nodeId: undefined };
		expect((await t.place({ ...library, variant: { Size: "S", State: "Hover" } })).main).toBe("Size=S, State=Hover");
		const { reply, main } = await t.place({ ...library, variant: { Size: "XL" } });
		expect(main).toBe("Size=Small, State=Rest");
		expect(reply.warnings).toEqual([expect.stringContaining('No variant of "Button" has Size=XL')]);
	});
});

describe("the accessibility checks compare with a neutral variant", () => {
	const RED = "#FF0000";
	const GREY = "#CCCCCC";
	/** A set of 100×40 variants, [name, fill], the first at the top left. */
	const setOf = (name: string, variants: Array<[string, string]>, standard = 0) => {
		const children = variants.map(([variant, fill], i) => box(variant, { type: "COMPONENT", y: i * 100, fills: solid(fill) }));
		const set = box(name, { type: "COMPONENT_SET", children });
		set.defaultVariant = children[standard];
		return set;
	};
	const colorOnly = async (variants: Array<[string, string]>) => {
		const { data, by } = await lint(setOf("Button", variants), { rules: ["wcag-color-only"] });
		return { found: (by["wcag-color-only"] ?? []).map((f) => [f.name, f.comparedWith]), skipped: data.skippedRules };
	};
	const audit = async (variants: Array<[string, string]>, name = "Button", standard = 0) => {
		const set = setOf(name, variants, standard);
		set.parent = { type: "PAGE", parent: null };
		const [reply] = await runHandler("AUDIT_COMPONENT_ACCESSIBILITY", { msg: { nodeId: set.id }, figma: { getNodeByIdAsync: async () => set } });
		if (!reply.success) throw new Error(reply.error);
		return reply.data;
	};
	const TOP_LEFT_ERROR: Array<[string, string]> = [["State=Error", RED], ["State=Rest", GREY]];

	it("lint: Error at the top left is compared with Rest", async () => {
		expect((await colorOnly(TOP_LEFT_ERROR)).found).toEqual([["Button / State=Error", "State=Rest"]]);
	});
	it("audit: the same", async () => {
		const data = await audit(TOP_LEFT_ERROR);
		expect(data.colorDifferentiation).toMatchObject({ checked: 1, issues: [{ variant: "State=Error", comparedWith: "State=Rest", defaultColor: GREY }] });
		expect(data.scores.colorDifferentiation).toBe(0);
	});
	it("audit: the colour-blind check reads the default variant, not the first layer or the neutral one", async () => {
		// This red on white loses contrast for tritanopia; black doesn't.
		const seen = async (standard: number) => (await audit([["State=Rest", "#000000"], ["State=Error", "#CC0000"]], "Button", standard)).colorBlindSimulation.simulations[2];
		expect(await seen(1)).toMatchObject({ type: "tritanopia", issues: 1, details: [{ nodeName: "State=Error (fill)", originalFg: "#CC0000" }] });
		expect(await seen(0)).toMatchObject({ issues: 0 });
	});
	it("audit: every variant that shows a state is compared, not only the first", async () => {
		const data = await audit([["Size=S, State=Rest", GREY], ["Size=L, State=Rest", GREY], ["Size=S, State=Error", GREY], ["Size=L, State=Error", RED]]);
		expect(data.colorDifferentiation).toMatchObject({ checked: 2, issues: [{ variant: "Size=L, State=Error", comparedWith: "Size=L, State=Rest" }] });
		expect(data.scores.colorDifferentiation).toBe(50);
	});
	it("audit: Enabled is a neutral state, so each style is compared with its own", async () => {
		const data = await audit([["Style=Filled, State=Enabled", RED], ["Style=Filled, State=Pressed", RED], ["Style=Tonal, State=Enabled", GREY], ["Style=Tonal, State=Pressed", GREY]]);
		expect(data.colorDifferentiation).toMatchObject({ checked: 2, issues: [] });
		expect(data.scores.colorDifferentiation).toBe(100);
	});
	it("audit: of two neutral variants that are equally close, it's the default one", async () => {
		const data = await audit([["Tone=A, State=Rest", RED], ["Tone=B, State=Rest", GREY], ["Tone=C, State=Error", RED]], "Button", 1);
		expect(data.colorDifferentiation.issues).toEqual([expect.objectContaining({ comparedWith: "Tone=B, State=Rest" })]);
	});
	it("audit: color counts for 15 of the 100 when it has a score", async () => {
		const { scores, overallScore } = await audit(TOP_LEFT_ERROR);
		expect(scores.colorDifferentiation).toBe(0);
		expect(overallScore).toBe(Math.round((scores.variantCoverage * 20 + scores.focusIndicator * 20 + scores.targetSize * 15 + scores.annotations * 10 + scores.colorBlindSafety * 20) / 100));
	});
	it("audit: Warning and Success are compared too", async () => {
		const data = await audit([["State=Rest", GREY], ["State=Warning", RED], ["State=Success", RED]]);
		expect(data.colorDifferentiation).toMatchObject({ checked: 2, issues: [{ state: "warning" }, { state: "success" }] });
	});
	it.each<[string, Array<[string, string]>, string]>([
		["the same size", [["Size=S, State=Default", RED], ["Size=L, State=Default", GREY], ["Size=L, State=Error", RED]], "Size=L, State=Default"],
		["Size=Default says nothing about the state", [["Size=Default, State=Error", RED], ["Size=Default, State=Rest", GREY]], "Size=Default, State=Rest"],
		["Error=False", [["Error=True", RED], ["Error=False", GREY]], "Error=False"],
		["Error=Off and Error=On", [["Error=On", RED], ["Error=Off", GREY]], "Error=Off"],
		["Error=No and Error=Yes", [["Error=Yes", RED], ["Error=No", GREY]], "Error=No"],
		["State=Enabled", [["State=Error", RED], ["State=Enabled", GREY]], "State=Enabled"],
		["no neutral word: the default variant", [["Type=Info", GREY], ["Type=Error", RED]], "Type=Info"],
	])("lint: %s", async (_name, variants, expected) => {
		const { found, skipped } = await colorOnly(variants);
		expect(found).toEqual([[expect.any(String), expected]]);
		expect(skipped).toBeUndefined();
	});
	it("lint: with nothing to compare with, it says so", async () => {
		const { found, skipped } = await colorOnly([["State=Error", RED], ["State=Success", GREY]]);
		expect(found).toEqual([]);
		expect(skipped).toEqual([{ rule: "wcag-color-only", reason: expect.stringMatching(/Nothing to compare.*Button \/ State=Error.*Button \/ State=Success/) }]);
	});
	it("lint: a set with one variant, and that one an error", async () => {
		expect((await colorOnly([["State=Error", RED]])).skipped).toEqual([{ rule: "wcag-color-only", reason: expect.stringContaining("Button / State=Error") }]);
	});
	it("audit: with nothing to compare with, there's no score, and the others share its weight", async () => {
		const data = await audit([["State=Error", RED], ["State=Disabled", GREY]]);
		expect(data.colorDifferentiation).toMatchObject({ checked: 0, notCompared: ["State=Error", "State=Disabled"] });
		expect(data.scores.colorDifferentiation).toBeNull();
		const { variantCoverage, focusIndicator, targetSize, annotations, colorBlindSafety } = data.scores;
		expect(data.overallScore).toBe(Math.round((variantCoverage * 20 + focusIndicator * 20 + targetSize * 15 + annotations * 10 + colorBlindSafety * 20) / 85));
	});
	it("audit: a presentational set's colors aren't compared, and that isn't a pass", async () => {
		const data = await audit([["Type=Info", GREY], ["Type=Error", RED], ["Type=Warning", RED]], "Badge");
		expect(data.colorDifferentiation).toMatchObject({ checked: 0, notCompared: ["Type=Error", "Type=Warning"], note: expect.stringContaining("text") });
		const { variantCoverage, colorDifferentiation, targetSize, annotations, colorBlindSafety } = data.scores;
		expect(colorDifferentiation).toBeNull();
		expect(data.overallScore).toBe(Math.round((variantCoverage * 25 + annotations * 15 + colorBlindSafety * 25 + targetSize * 10) / 75));
	});
	it("audit: a presentational set without such states keeps its 100", async () => {
		const { scores, overallScore } = await audit([["Size=S", GREY], ["Size=L", GREY]], "Badge");
		expect(scores.colorDifferentiation).toBe(100);
		expect(overallScore).toBe(Math.round((scores.variantCoverage * 25 + 100 * 25 + scores.annotations * 15 + scores.colorBlindSafety * 25 + scores.targetSize * 10) / 100));
	});
	it("audit: no states to check still scores 100", async () => {
		expect((await audit([["State=Rest", GREY], ["State=Hover", RED]])).scores.colorDifferentiation).toBe(100);
	});
	it("audit: Inactive isn't active", async () => {
		expect((await audit([["State=Rest", GREY], ["State=Inactive", RED]])).colorDifferentiation).toMatchObject({ checked: 1, issues: [{ state: "disabled" }] });
	});
	/** The states the audit found, each with the variant it named, and the missing ones. */
	const foundIn = (coverage: any) => Object.fromEntries(Object.entries(coverage.found).filter(([, name]) => name !== null));
	const states = async (names: string[]) => {
		const { variantCoverage, scores } = await audit(names.map((name) => [name, GREY]));
		const found = foundIn(variantCoverage);
		expect(scores.variantCoverage).toBe(Math.round((Object.keys(found).length / 7) * 100));
		return [found, variantCoverage.missing];
	};
	it("audit: states are counted from what the values say, whole (#140)", async () => {
		const names = ["Size=Default, State=Focus", "Size=Default, State=Inactive"];
		expect(await states(names)).toEqual([{ focus: names[0], disabled: names[1] }, ["default", "hover", "error", "active", "loading"]]);
		expect((await audit(names.map((name) => [name, GREY]))).variantCoverage.coverage).toBe("2/7");
	});
	it("audit: a set with all seven", async () => {
		const names = ["State=Rest", "State=Hovered", "State=Focus visible", "State=Disabled", "State=Invalid", "State=Pressed", "State=Loading"];
		expect(await states(names)).toEqual([Object.fromEntries(["default", "hover", "focus", "disabled", "error", "active", "loading"].map((state, i) => [state, names[i]])), []]);
	});
	it.each<[string, string[], string[]]>([
		["Enabled=False is disabled, and Enabled=True the plain one", ["Enabled=False", "Enabled=True"], ["default", "disabled"]],
		["No error and Not selected are plain", ["Validation=No error, Choice=Not selected", "Validation=Error, Choice=Not selected"], ["default", "error"]],
		["Not disabled=False is disabled", ["Not disabled=False", "Not disabled=True"], ["default", "disabled"]],
		["a not is about the word after it", ["State=Focus without ring", "State=Disabled (no icon)", "State=Rest"], ["default", "focus", "disabled"]],
		["Focus=False isn't a focus variant", ["Focus=False", "Focus=True"], ["default", "focus"]],
		["sizes alone: the default variant is the plain one", ["Size=S", "Size=L"], ["default"]],
		["one variant, and that one an error", ["State=Error"], ["error"]],
		["a name Figma can't read says nothing", ["State=Rest", "State=Hover, Error"], ["default"]],
	])("audit: %s", async (_, names, found) => {
		expect(Object.keys((await states(names))[0])).toEqual(found);
	});
	it("audit: a kind called Error is at rest when its state is (#141)", async () => {
		const names = ["Type=Error, State=Default", "Type=Error, State=Hover", "Type=Success, State=Default", "Type=Success, State=Hover"];
		expect((await states(names))[0]).toEqual({ default: names[0], hover: names[1], error: names[0] });
	});
	it("its color is still compared with a variant that shows no status, by both checks", async () => {
		const variants: Array<[string, string]> = [["Type=Primary, State=Default", GREY], ["Type=Danger, State=Default", RED], ["Type=Danger, State=Hover", RED]];
		const expected = variants.slice(1).map(([name]) => [name, "Type=Primary, State=Default"]);
		expect((await colorOnly(variants)).found).toEqual(expected.map(([name, base]) => [`Button / ${name}`, base]));
		expect((await audit(variants)).colorDifferentiation.issues.map((issue: any) => [issue.variant, issue.comparedWith])).toEqual(expected);
		const none: Array<[string, string]> = [["Type=Error, State=Default", RED], ["Type=Success, State=Default", GREY]];
		expect((await colorOnly(none)).skipped).toEqual([{ rule: "wcag-color-only", reason: expect.stringContaining("Button / Type=Error, State=Default") }]);
		expect((await audit(none)).colorDifferentiation).toMatchObject({ checked: 0, notCompared: none.map(([name]) => name) });
	});
	it("audit: the default state is Figma's default variant, not the first layer", async () => {
		for (const rest of ["", ", State=Rest"]) {
			expect((await audit([[`Size=S${rest}`, GREY], [`Size=L${rest}`, GREY]], "Button", 1)).variantCoverage.found.default).toBe(`Size=L${rest}`);
		}
	});
	it("audit: a component on its own covers the default state, and what its name says", async () => {
		for (const [name, found] of [["Button", ["default"]], ["Button Disabled", ["default", "disabled"]], ["Button Not selected", ["default"]]] as const) {
			const component = box(name, { type: "COMPONENT", fills: solid(GREY) });
			component.parent = { type: "PAGE", parent: null };
			const [reply] = await runHandler("AUDIT_COMPONENT_ACCESSIBILITY", { msg: { nodeId: component.id }, figma: { getNodeByIdAsync: async () => component } });
			expect(Object.keys(foundIn(reply.data.variantCoverage))).toEqual(found);
		}
	});
	it("audit: the focus ring is looked for on the focus variant, not on Focus=False", async () => {
		const set = setOf("Button", [["Focus=False", GREY], ["Focus=True", GREY]]);
		set.children[1].strokes = solid("#0000FF");
		set.parent = { type: "PAGE", parent: null };
		const [reply] = await runHandler("AUDIT_COMPONENT_ACCESSIBILITY", { msg: { nodeId: set.id }, figma: { getNodeByIdAsync: async () => set } });
		expect(reply.data.focusIndicator).toMatchObject({ hasVariant: true, hasVisibleIndicator: true });
	});
	describe("audit: a focus ring that's a layer of its own", () => {
		const [BLUE, YELLOW] = ["#0000FF", "#FFCC00"];
		type Layers = { on?: any[]; own?: Record<string, unknown> };
		/** A blue button on white, 100 by 40, at rest and with focus. */
		const focusOf = async (rest: Layers, focus: Layers, names = ["Type=Danger, State=Default", "Type=Danger, State=Focus"]) => {
			const children = [rest, focus].map(({ on, own }, i) => box(names[i], { type: "COMPONENT", fills: solid(BLUE), children: on, more: own }));
			const set = box("Button", { type: "COMPONENT_SET", children });
			set.defaultVariant = children[0];
			set.parent = { type: "PAGE", parent: null };
			const [reply] = await runHandler("AUDIT_COMPONENT_ACCESSIBILITY", { msg: { nodeId: set.id }, figma: { getNodeByIdAsync: async () => set } });
			return { ...reply.data.focusIndicator, score: reply.data.scores.focusIndicator };
		};
		const ring = (o: Record<string, unknown> = {}) => box("Focus ring", { strokes: solid(YELLOW), strokeWeight: 2, w: 108, h: 48, ...o });
		const icon = () => box("Icon", { type: "VECTOR", strokes: solid("#FFFFFF"), strokeWeight: 1, w: 16, h: 16 });
		const shadow = (more = {}) => [{ type: "DROP_SHADOW", visible: true, ...more }];
		const none = { hasVariant: true, hasVisibleIndicator: false, contrastRatio: null, score: 50, details: "Focus variant exists but no visible stroke or shadow detected" };

		it("around the component, it's compared with what's behind the component", async () => {
			expect(await focusOf({}, { on: [ring()] })).toEqual({ hasVariant: true, hasVisibleIndicator: true, contrastRatio: 1.5, score: 100, details: 'Focus ring (stroke) on the layer "Focus ring" with 1.5:1 contrast' });
		});
		it("inside it, with the component's own fill", async () => {
			expect(await focusOf({}, { on: [ring({ w: 92, h: 32 })] })).toMatchObject({ hasVisibleIndicator: true, contrastRatio: 5.7 });
		});
		it("deeper down, or as a shadow or a gradient, it counts too", async () => {
			expect(await focusOf({}, { on: [box("Ring", { type: "INSTANCE", w: 108, h: 48, children: [ring()] })] })).toMatchObject({ hasVisibleIndicator: true, contrastRatio: 1.5 });
			expect(await focusOf({}, { on: [ring({ strokes: [], effects: shadow() })] })).toMatchObject({ hasVisibleIndicator: true, contrastRatio: null, details: 'Focus indicator via drop shadow on the layer "Focus ring"' });
			expect(await focusOf({}, { on: [ring({ strokes: [{ type: "GRADIENT_LINEAR", visible: true }] })] })).toMatchObject({ hasVisibleIndicator: true, contrastRatio: null, details: 'Focus ring (stroke) on the layer "Focus ring"' });
		});
		it("the ring is reported, not the border that the resting variant has too", async () => {
			const border = { strokes: solid("#000000"), strokeWeight: 1 };
			expect(await focusOf({ own: border }, { own: border, on: [ring()] })).toMatchObject({ contrastRatio: 1.5, details: expect.stringContaining('"Focus ring"') });
			expect(await focusOf({ own: border }, { own: { ...border, strokeWeight: 3 } })).toMatchObject({ contrastRatio: 21, details: "Focus ring (stroke) with 21.0:1 contrast" });
		});
		it("what the resting variant shows as well isn't a focus ring", async () => {
			expect(await focusOf({ on: [icon()] }, { on: [icon()] })).toEqual(none);
			expect(await focusOf({ on: [ring()] }, { on: [ring()] })).toEqual(none);
		});
		it("nor is what the same variant without focus shows", async () => {
			const red = { on: [ring({ strokes: solid("#FF0000") })] };
			expect(await focusOf(red, red, ["State=Default, Error=True", "State=Focus, Error=True"])).toEqual(none);
		});
		it("one that gets thicker or changes color is", async () => {
			for (const now of [ring({ strokeWeight: 4 }), ring({ strokes: solid("#000000") })]) {
				expect(await focusOf({ on: [ring()] }, { on: [now] })).toMatchObject({ hasVisibleIndicator: true, details: expect.stringContaining('"Focus ring"') });
			}
		});
		it("a border on the variant itself still counts when the resting one has it too, as it did before", async () => {
			const own = { strokes: solid("#000000"), strokeWeight: 1 };
			expect(await focusOf({ own }, { own })).toMatchObject({ hasVisibleIndicator: true, details: "Focus ring (stroke) with 21.0:1 contrast" });
		});
		it("nor is one that can't be seen", async () => {
			const faint = [{ ...solid(YELLOW)[0], opacity: 0 }];
			for (const unseen of [ring({ visible: false }), ring({ strokeWeight: 0 }), ring({ strokes: faint }), box("Off", { visible: false, children: [ring()] }), ring({ strokes: [], effects: shadow({ visible: false }) })]) {
				expect(await focusOf({}, { on: [unseen] })).toEqual(none);
			}
			expect(await focusOf({ on: [ring({ visible: false })] }, { on: [ring()] })).toMatchObject({ hasVisibleIndicator: true });
		});
	});
	it("audit: No error isn't compared as an error", async () => {
		expect((await audit([["Validation=No error", GREY], ["Validation=Error", RED]])).colorDifferentiation).toMatchObject({ checked: 1, issues: [{ variant: "Validation=Error", comparedWith: "Validation=No error" }] });
	});
	it("lint: a disabled variant is exempt from contrast however its name says it, and an enabled one isn't", async () => {
		const pale = () => [box("Label", { type: "TEXT", fills: solid("#DDDDDD") })];
		const names = ["Enabled=False", "State=Disabled", "Disabled=True", "State=Inactive", "Enabled=True", "State=Not disabled", "Disabled=False"];
		const variants = names.map((name) => box(name, { type: "COMPONENT", fills: solid("#FFFFFF"), children: pale() }));
		const instances = names.map((name) => {
			const [property, value] = name.split("=");
			return box(`Use of ${name}`, { type: "INSTANCE", fills: solid("#FFFFFF"), children: pale(), componentProperties: { [property]: { type: "VARIANT", value } } });
		});
		const checked = async (layers: any[], root: any) => {
			const { by } = await lint(root, { rules: ["wcag-contrast"] });
			return layers.filter((layer) => (by["wcag-contrast"] ?? []).some((f) => f.id === layer.children[0].id)).map((layer) => layer.name);
		};
		expect(await checked(variants, box("Button", { type: "COMPONENT_SET", children: variants }))).toEqual(["Enabled=True", "State=Not disabled", "Disabled=False"]);
		expect(await checked(instances, box("Page", { type: "PAGE", children: instances }))).toEqual(["Use of Enabled=True", "Use of State=Not disabled", "Use of Disabled=False"]);
	});
	it("audit: a component on its own", async () => {
		const component = box("Button", { type: "COMPONENT", fills: solid(GREY) });
		component.parent = { type: "PAGE", parent: null };
		const [reply] = await runHandler("AUDIT_COMPONENT_ACCESSIBILITY", { msg: { nodeId: component.id }, figma: { getNodeByIdAsync: async () => component } });
		expect(reply).toMatchObject({ success: true });
	});
	describe("in the tools' own replies", () => {
		const onCanvas = async (variants: Array<[string, string]>) => {
			const t = await start();
			const set = t.set("Button", variants.map(([variant]) => variant));
			set.children.forEach((variant: any, i: number) => Object.assign(variant, { y: i * 200, fills: solid(variants[i][1]) }));
			return {
				lint: await t.call("figma_lint_design", { nodeId: set.id, rules: ["wcag-color-only"] }),
				audit: await t.call("figma_audit_component_accessibility", { nodeId: set.id }),
			};
		};
		it("what each variant was compared with", async () => {
			const { lint, audit } = await onCanvas(TOP_LEFT_ERROR);
			expect(lint).toMatchObject({ isError: false, categories: [{ rule: "wcag-color-only", nodes: [{ name: "Button / State=Error", comparedWith: "State=Rest" }] }] });
			expect(audit).toMatchObject({ isError: false, colorDifferentiation: { issues: [{ variant: "State=Error", comparedWith: "State=Rest" }] } });
		});
		it("what couldn't be compared", async () => {
			const { lint, audit } = await onCanvas([["State=Error", RED], ["State=Disabled", GREY]]);
			expect(lint.skippedRules).toEqual([{ rule: "wcag-color-only", reason: expect.stringContaining("Button / State=Error") }]);
			expect(audit).toMatchObject({ scores: { colorDifferentiation: null }, colorDifferentiation: { notCompared: ["State=Error", "State=Disabled"] } });
		});
	});
});

describe("figma_analyze_component_set compares each variant with the resting one (#141)", () => {
	const GREY = solid("#CCCCCC");
	const RED = solid("#FF0000");
	const bound = (name: string, color = "#CCCCCC") => [{ ...solid(color)[0], boundVariables: { color: { type: "VARIABLE_ALIAS", id: `V:${name}` } } }];
	/** A set, with what each variant or its layers get: `look(variant, name)` changes it. The first is at the top left. */
	async function analyze(variants: string[], look: (variant: any, name: string, t: Started) => void = () => {}) {
		const t = await start();
		t.figma.variables = {
			getLocalVariablesAsync: async () => [
				...["rest", "hover"].map((name) => ({ id: `V:${name}`, name: `fill/${name}`, variableCollectionId: "C", resolvedType: "COLOR" })),
				...["C", "D"].map((variableCollectionId) => ({ id: `V:brand${variableCollectionId}`, name: "brand", variableCollectionId, resolvedType: "COLOR" })),
			],
			getLocalVariableCollectionsAsync: async () => [{ id: "C", name: "Colors" }, { id: "D", name: "Dark" }],
		};
		const set = t.set("Button", variants);
		set.children.forEach((variant: any, i: number) => {
			Object.assign(variant, { y: i * 200, fills: GREY, strokes: [], effects: [], opacity: 1, strokeWeight: 1 });
			look(variant, variants[i], t);
		});
		const { analysis } = await t.call("figma_analyze_component_set", { nodeId: set.id });
		const of = (name: string) => analysis.variants.find((v: any) => v.name === name);
		return { analysis, of, state: analysis.stateMachine, diff: (name: string) => of(name).diffFromDefault, base: (name: string) => of(name).comparedWith?.name ?? null };
	}
	const redOnHover = (variant: any, name: string) => /Hover/.test(name) && Object.assign(variant, { fills: RED });

	it.each([
		["State=Default", "State=Hover", "default"],
		["State=Rest", "State=Hover", "Rest"],
		["State=Enabled", "State=Hover", "Enabled"],
		["Status=Default", "Status=Hover", "default"],
		["Interaction=Default", "Interaction=Hover", "default"],
		["state=default", "state=Hover", "default"],
	])("%s is what %s is compared with", async (rest, hover, defaultState) => {
		const { state, diff, base, of } = await analyze([rest, hover], redOnHover);
		expect(diff(hover)).toEqual({ fillHex: "#ff0000" });
		expect([base(hover), base(rest), diff(rest)]).toEqual([rest, null, null]);
		expect(of(hover).comparedWith.id).toBe(of(rest).id);
		expect(state).toMatchObject({ defaultState, defaultSignature: of(rest).signature });
		expect(state).not.toHaveProperty("note");
	});

	it("with several sizes, its own size's", async () => {
		const names = ["Size=Large, State=Rest", "Size=Large, State=Hover", "Size=Small, State=Rest", "Size=Small, State=Hover"];
		const { diff, base } = await analyze(names, (variant, name) => Object.assign(variant, { strokes: RED, strokeWeight: /Large/.test(name) ? 2 : 1, fills: /Hover/.test(name) ? RED : GREY }));
		expect(base(names[1])).toBe(names[0]);
		expect(base(names[3])).toBe(names[2]);
		expect(diff(names[3])).toEqual({ fillHex: "#ff0000" });
	});

	it("an error at the top left is compared too", async () => {
		const { state, base, diff } = await analyze(["State=Error", "State=Rest"], (variant, name) => /Error/.test(name) && Object.assign(variant, { fills: RED }));
		expect([base("State=Error"), diff("State=Error"), base("State=Rest"), state.defaultState]).toEqual(["State=Rest", { fillHex: "#ff0000" }, null, "Rest"]);
	});

	it("with nothing to compare with, it says so", async () => {
		const { state, diff, base } = await analyze(["State=Error", "State=Disabled"], (variant, name) => /Error/.test(name) && Object.assign(variant, { fills: RED }));
		expect([diff("State=Error"), base("State=Error"), state.defaultState]).toEqual([null, null, null]);
		expect(state.note).toMatch(/^Nothing to compare these variants with, so every diffFromDefault is null/);
		expect(state).not.toHaveProperty("defaultSignature");
	});

	it("a color goes by its variable, and one without a variable by its hex", async () => {
		const names = ["State=Rest", "State=Hover", "State=Pressed", "State=Focus"];
		const { diff } = await analyze(names, (variant, name) => {
			variant.fills = name === "State=Pressed" ? RED : bound(name === "State=Hover" ? "hover" : "rest");
		});
		expect(names.slice(1).map(diff)).toEqual([{ fillToken: "fill/hover" }, { fillToken: null, fillHex: "#ff0000" }, null]);
	});

	it("strokes and texts have variables too", async () => {
		const { diff } = await analyze(["State=Rest", "State=Hover"], (variant, name, t) => {
			const paint = bound(/Hover/.test(name) ? "hover" : "rest");
			Object.assign(t.text("Label", variant), { fills: paint });
			variant.strokes = paint;
		});
		expect(diff("State=Hover")).toEqual({ strokeToken: "fill/hover", textToken: "fill/hover" });
	});

	const alpha = (color: string, opacity: number) => ({ ...solid(color)[0], opacity });
	const gradient = (...colors: string[]) => ({ type: "GRADIENT_LINEAR", gradientStops: colors.map((color, position) => ({ position, color: { ...solid(color)[0].color, a: 1 } })) });
	it.each<[string, unknown[], unknown[], unknown]>([
		["a hidden paint doesn't count, and the next one does", [{ ...GREY[0], visible: false }, GREY[0]], [{ ...GREY[0], visible: false }, RED[0]], { fillHex: "#ff0000" }],
		["a color that's more see-through", RED, [alpha("#FF0000", 0.25)], { fillHex: "#ff000040" }],
		["a second paint over the first", bound("rest"), [...bound("rest"), alpha("#000000", 0.08)], { fillHex: "#00000014" }],
		["and over a hardcoded one", RED, [RED[0], alpha("#000000", 0.08)], { fillHex: "#ff0000, #00000014" }],
		["a gradient", RED, [gradient("#FF0000", "#0000FF")], { fillHex: "GRADIENT_LINEAR #ff0000 #0000ff" }],
		["an image", RED, [{ type: "IMAGE" }], { fillHex: "IMAGE" }],
		["two variables with one name", bound("brandC"), bound("brandD"), { fillToken: "Dark/brand" }],
		["several fonts' worth of fills", GREY, "mixed" as never, { fillHex: "mixed" }],
	])("%s", async (_, rest, hover, expected) => {
		const { diff } = await analyze(["State=Rest", "State=Hover"], (variant, name, t) => {
			const fills = /Hover/.test(name) ? hover : rest;
			variant.fills = (fills as unknown) === "mixed" ? t.figma.mixed : fills;
		});
		expect(diff("State=Hover")).toEqual(expected);
	});

	it("the text, the stroke, its weight, the opacity and the effects count, and null is for one that's gone", async () => {
		const shadow = [{ type: "DROP_SHADOW" }];
		const { diff } = await analyze(["State=Rest", "State=Hover"], (variant, name, t) => {
			const hover = /Hover/.test(name);
			Object.assign(t.text("Label", variant), { fills: hover ? RED : GREY });
			Object.assign(variant, hover ? { fills: [], opacity: 0.5, effects: shadow } : { strokes: RED });
		});
		expect(diff("State=Hover")).toEqual({ fillHex: null, strokeHex: null, textHex: "#ff0000", opacity: 0.5, effects: shadow });
	});

	it("a main layer inside is read as before, and the variant's own look beside it", async () => {
		const { diff, of } = await analyze(["State=Rest", "State=Hover"], (variant, name, t) => {
			const hover = /Hover/.test(name);
			const field = Object.assign(t.frame("Field", variant), { fills: GREY, strokes: hover ? RED : GREY, effects: [], opacity: 1, strokeWeight: 1 });
			Object.assign(t.text("Value", field), { fills: GREY });
			if (hover) variant.fills = RED;
		});
		expect(of("State=Rest").signature).toMatchObject({ strokeHex: "#cccccc", textHex: "#cccccc", self: { fillHex: "#cccccc" } });
		expect(diff("State=Hover")).toEqual({ strokeHex: "#ff0000", self: { fillHex: "#ff0000" } });
	});

	it("a layer that's hidden in one of the two is named, both ways", async () => {
		const { diff } = await analyze(["State=Rest", "State=Error"], (variant, name, t) => {
			const error = /Error/.test(name);
			t.text("Hint", variant).visible = !error;
			t.text("Message", variant).visible = error;
			t.text("Never", variant).visible = false;
		});
		expect(diff("State=Error")).toEqual({ visibilityChanges: { Hint: false, Message: true } });
	});

	it("the same layer is compared, also when another one takes its place", async () => {
		const frame = (t: Started, name: string, variant: any, more: object = {}) => Object.assign(t.frame(name, variant), { fills: GREY, strokes: [], effects: [], opacity: 1, strokeWeight: 1, ...more });
		// A frame that's only there on hover: the button itself looks the same.
		const appears = await analyze(["State=Rest", "State=Hover", "State=Pressed", "State=Loading"], (variant, name, t) => {
			if (/Loading/.test(name)) frame(t, "Spinner", variant, { strokes: RED });
			frame(t, "Glow", variant, { fills: RED, strokes: RED, visible: name !== "State=Rest" });
			if (/Pressed/.test(name)) variant.fills = RED;
		});
		expect(appears.diff("State=Hover")).toEqual({ visibilityChanges: { Glow: true } });
		expect(appears.diff("State=Pressed")).toEqual({ self: { fillHex: "#ff0000" }, visibilityChanges: { Glow: true } });
		expect(appears.diff("State=Loading")).toEqual({ visibilityChanges: { Glow: true }, addedLayers: { Spinner: { type: "FRAME", fillHex: "#cccccc", strokeHex: "#ff0000", strokeWeight: 1 } } });
		// The box gets a stroke on focus, and an icon comes before it.
		const stroke = await analyze(["State=Rest", "State=Focus"], (variant, name, t) => {
			frame(t, "Icon", variant);
			frame(t, "Box", variant, /Focus/.test(name) ? { strokes: RED } : {});
		});
		expect(stroke.diff("State=Focus")).toEqual({ strokeHex: "#ff0000" });
		// A ring that's no frame, and has a stroke on focus only.
		const ring = await analyze(["State=Rest", "State=Focus"], (variant, name, t) => {
			Object.assign(t.rect("Ring", variant), { fills: [], strokes: /Focus/.test(name) ? RED : [], effects: [], opacity: 1, strokeWeight: 1 });
			frame(t, "Box", variant);
		});
		expect(ring.diff("State=Focus")).toEqual({ strokeHex: "#ff0000" });
	});

	it("a layer that the other variant doesn't have isn't one that was hidden, and layers can share a name", async () => {
		const { diff } = await analyze(["State=Rest", "State=Hover"], (variant, name, t) => {
			const hover = /Hover/.test(name);
			t.text("Label", variant).visible = hover;
			t.text("Label", variant).visible = !hover;
			if (!hover) t.text("Hint", variant).visible = false;
			else t.text("Extra", variant);
		});
		expect(diff("State=Hover")).toEqual({ visibilityChanges: { Label: true, "Label (2)": false }, addedLayers: { Extra: { type: "TEXT" } } });
	});

	it("a focus ring that only the focus variant has is a difference, with how it looks", async () => {
		const ring = { fills: [], strokes: RED, effects: [], opacity: 1, strokeWeight: 2 };
		const { diff } = await analyze(["State=Rest", "State=Focus", "State=Loading"], (variant, name, t) => {
			t.text("Label", variant).visible = name !== "State=Loading";
			if (name !== "State=Loading") Object.assign(t.text("Hint", variant), { fills: GREY });
			if (/Focus/.test(name)) Object.assign(t.frame("Focus ring", variant), ring);
			// Hidden in the one variant that has it: nobody sees a difference.
			if (/Focus/.test(name)) t.frame("Spare", variant).visible = false;
			if (/Rest/.test(name)) t.frame("Unused", variant).visible = false;
		});
		expect(diff("State=Focus")).toEqual({ addedLayers: { "Focus ring": { type: "FRAME", strokeHex: "#ff0000", strokeWeight: 2 } } });
		expect(diff("State=Loading")).toEqual({ visibilityChanges: { Label: false }, removedLayers: ["Hint"] });
	});

	it("the text is the first one you see", async () => {
		const { diff } = await analyze(["State=Rest", "State=Hover"], (variant, name, t) => {
			const field = Object.assign(t.frame("Field", variant), { fills: GREY, strokes: GREY, effects: [], opacity: 1, strokeWeight: 1 });
			Object.assign(t.text("Hidden", field), { fills: GREY, visible: false });
			Object.assign(t.text("Value", field), { fills: /Hover/.test(name) ? RED : GREY });
		});
		expect(diff("State=Hover")).toEqual({ textHex: "#ff0000" });
	});

	it("without a property for the state, it's what the values say", async () => {
		const { state, of } = await analyze(["Enabled=True", "Enabled=False"], (variant, name) => /False/.test(name) && Object.assign(variant, { fills: RED }));
		expect(state).toMatchObject({ defaultState: "default", states: { default: [of("Enabled=True").id], disabled: [of("Enabled=False").id] } });
		expect(of("Enabled=False")).toMatchObject({ state: "disabled", cssSelector: ':disabled, [aria-disabled="true"]' });
	});

	it.each<[string, string, string, string | null]>([
		["Selected=False", "Selected=True", "selected", '[aria-selected="true"]'],
		["isPressed=No", "isPressed=Yes", "pressed", ":active"],
		["Error=False", "Error=True", "error", '[aria-invalid="true"]'],
		["Not selected=True", "Not selected=False", "selected", '[aria-selected="true"]'],
		["Property 1=Default", "Property 1=Hovered", "hover", ":hover"],
		["Property 1=Default", "Property 1=Selected", "selected", '[aria-selected="true"]'],
		["Type=Primary", "Type=Danger", "danger", null],
		["Type=Info", "Type=Error", "error", null],
		["Type=Danger, Error=False", "Type=Danger, Error=True", "error", '[aria-invalid="true"]'],
		["Type=Danger, Disabled=False", "Type=Danger, Disabled=True", "disabled", ':disabled, [aria-disabled="true"]'],
		["Selected=False, Disabled=False", "Selected=True, Disabled=True", "disabled", ':disabled, [aria-disabled="true"]'],
		["Type=Danger, Property 1=Default", "Type=Danger, Property 1=Hover", "hover", ":hover"],
	])("beside %s, %s is %s, with the selector %s", async (rest, name, expected, selector) => {
		const { state, of } = await analyze([rest, name]);
		expect(of(name)).toMatchObject({ state: expected, cssSelector: selector });
		expect(state.states[expected]).toContain(of(name).id);
		expect(state.cssMapping).toEqual(selector ? { [expected]: selector } : {});
	});

	/** Each kind at rest and on hover, the first kind at rest at the top left. */
	const kinds = (property: string, values: string[], states = ["Default", "Hover"]) => values.flatMap((value) => states.map((state) => `${property}=${value}, State=${state}`));
	it.each([["Type", "Error", "Success"], ["Status", "Error", "Success"]])("with a property for the state, %s=%s and %s say what kind it is", async (property, ...values) => {
		const names = kinds(property, values);
		const { state, base, diff } = await analyze(names, redOnHover);
		expect(names.map(base)).toEqual([null, names[0], null, names[2]]);
		expect([diff(names[1]), diff(names[3])]).toEqual([{ fillHex: "#ff0000" }, { fillHex: "#ff0000" }]);
		expect(state).toMatchObject({ defaultState: "default", cssMapping: { Hover: ":hover" } });
		expect(state).not.toHaveProperty("note");
	});

	it.each([["Type", "Primary", "Danger"], ["Validation", "None", "Error"]])("%s=%s beside %s: on hover each goes with its own, and at rest the second goes with the plain one", async (property, ...values) => {
		const names = kinds(property, values);
		expect(names.map((await analyze(names)).base)).toEqual([null, names[0], names[0], names[2]]);
	});

	it("also when no state has a word for being at rest", async () => {
		const names = kinds("Type", ["Danger", "Primary"], ["Empty", "Hover"]);
		expect(names.map((await analyze(names)).base)).toEqual([null, names[0], names[0], names[0]]);
	});

	it.each([
		["a true/false property", "Disabled=False", "Disabled=True"],
		["a second state property with a resting value", "Status=Default", "Status=Error"],
	])("%s still counts beside State", async (_, rest, shown) => {
		const names = [rest, shown].flatMap((value) => ["Default", "Hover"].map((state) => `${value}, State=${state}`));
		expect(names.map((await analyze(names)).base)).toEqual([null, names[0], names[0], names[0]]);
	});

	it("the default variant is Figma's, not the first layer", async () => {
		const largeFirst = (variant: any, name: string) => Object.assign(variant, /L/.test(name) ? { y: 0, fills: RED } : { y: 200 });
		const { base } = await analyze(["Size=S", "Size=L"], largeFirst);
		expect([base("Size=S"), base("Size=L")]).toEqual(["Size=L", null]);
		const { state, of } = await analyze(["Size=S, State=Rest", "Size=L, State=Rest"], largeFirst);
		expect(state.defaultSignature).toMatchObject({ fillHex: "#ff0000" });
		expect(state.defaultSignature).toEqual(of("Size=L, State=Rest").signature);
	});

	it("how a layer looks while it's hidden isn't a difference", async () => {
		const { diff } = await analyze(["State=Rest", "State=Hover"], (variant, name, t) => {
			const hover = /Hover/.test(name);
			Object.assign(t.frame("Glow", variant), { fills: hover ? RED : GREY, strokes: RED, effects: [], opacity: 1, strokeWeight: 1, visible: hover });
		});
		expect(diff("State=Hover")).toEqual({ visibilityChanges: { Glow: true } });
	});

	it("names that every object has are names like any other", async () => {
		const { state, of, diff } = await analyze(["State=Rest", "State=constructor"], (variant, name, t) => {
			t.text("toString", variant).visible = name === "State=Rest";
		});
		expect(state.states).toEqual({ Rest: [of("State=Rest").id], constructor: [of("State=constructor").id] });
		expect(of("State=constructor").cssSelector).toBeNull();
		expect(diff("State=constructor")).toEqual({ visibilityChanges: { toString: false } });
	});

	it("sides with different weights don't make the reply fail", async () => {
		const { diff } = await analyze(["State=Rest", "State=Hover"], (variant, name, t) => /Hover/.test(name) && Object.assign(variant, { strokeWeight: t.figma.mixed }));
		expect(diff("State=Hover")).toEqual({ strokeWeight: "mixed" });
	});

	it("a set Figma finds errors in fails with its reason", async () => {
		const t = await start();
		const set = t.set("Button", ["State=Rest", "State=Hover, Red"]);
		expect(await t.call("figma_analyze_component_set", { nodeId: set.id })).toMatchObject({ isError: true, message: expect.stringContaining("Component set has existing errors") });
	});
});
