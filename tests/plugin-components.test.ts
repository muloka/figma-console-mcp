/**
 * The component tools and code.js together, on a model of Figma's components
 * (./helpers/fake-slots): making a set, deleting, copying a variant and placing one.
 */
import { fakeSlots } from "./helpers/fake-slots";
import { joinedTools } from "./helpers/joined-tools";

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
		it("Size=a, State=b is fine, with or without the space", async () => {
			expect((await combine("Size=a, State=b", "Size=a,State=c")).reply).toMatchObject({ isError: false, variantCount: 2 });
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

	it("a set Figma finds errors in is a failure that names the set, and isn't arranged", async () => {
		const t = await start();
		const ids = [t.component("Size=a").id, t.component("State=b, Size=c").id];
		const reply = await make(t, { componentIds: ids, name: "Button", autoArrange: true });
		const set = t.page.children.at(-1);
		expect(reply).toMatchObject({ isError: true, componentSet: { id: set.id, name: "Button" } });
		expect(reply.error).toContain(`The component set "Button" (${set.id}) was made, but then this failed`);
		expect(reply).not.toHaveProperty("hint");
		expect(names(t.page)).toEqual(["Button"]);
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

