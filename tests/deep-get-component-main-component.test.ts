/**
 * DEEP_GET_COMPONENT reports each INSTANCE's main component.
 *
 * The plugin runs with documentAccess "dynamic-page", where an instance's
 * `mainComponent` is write-only: reading it throws, and the handler's
 * try/catch used to swallow that, so no instance at any depth carried a
 * `mainComponent`. These tests run the real handler from code.js against
 * fake nodes whose `mainComponent` getter throws the same way.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const codeJs = readFileSync(join(__dirname, "..", "figma-desktop-bridge", "code.js"), "utf8");

const START = "else if (msg.type === 'DEEP_GET_COMPONENT')";
const handlerStart = codeJs.indexOf(START);
const handlerSlice = codeJs.slice(handlerStart, codeJs.indexOf("else if (msg.type ===", handlerStart + 1));

type FakeNode = Record<string, any>;

function node(type: string, id: string, props: FakeNode = {}): FakeNode {
	return { type, id, name: id, visible: true, ...props };
}

/** An instance as the plugin sees it under dynamic-page. */
function instance(id: string, main: FakeNode | null, children: FakeNode[] = []): FakeNode {
	const n = node("INSTANCE", id, {
		children,
		getMainComponentAsync: jest.fn(async () => main),
	});
	Object.defineProperty(n, "mainComponent", {
		get() {
			throw new Error("mainComponent is write-only with documentAccess: dynamic-page");
		},
	});
	return n;
}

async function deepGet(root: FakeNode, depth?: number) {
	const postMessage = jest.fn();
	const figma = {
		mixed: Symbol("mixed"),
		getNodeByIdAsync: async (id: string) => (id === root.id ? root : null),
		variables: {
			getLocalVariablesAsync: async () => [],
			getLocalVariableCollectionsAsync: async () => [],
		},
		ui: { postMessage },
	};
	const quiet = { log: () => {}, error: () => {} };
	const run = new Function(
		"msg",
		"figma",
		"extractSlots",
		"console",
		"return (async () => { if (false) {} " + handlerSlice + " })();",
	);
	await run(
		{ type: "DEEP_GET_COMPONENT", requestId: "r1", nodeId: root.id, depth },
		figma,
		() => [],
		quiet,
	);
	expect(postMessage).toHaveBeenCalledTimes(1);
	const reply = postMessage.mock.calls[0][0];
	expect(reply).toMatchObject({ type: "DEEP_GET_COMPONENT_RESULT", requestId: "r1", success: true });
	return reply.data;
}

describe("DEEP_GET_COMPONENT main component references", () => {
	const set = node("COMPONENT_SET", "set:1", { name: "Button" });
	const variant = node("COMPONENT", "comp:1", { name: "Size=Large", key: "k1", parent: set });
	const icon = node("COMPONENT", "comp:2", { name: "Icon", key: "k2", parent: node("PAGE", "page:1") });

	it("finds the handler", () => {
		expect(handlerStart).toBeGreaterThan(-1);
	});

	it("reads an instance's main component through getMainComponentAsync", async () => {
		const button = instance("inst:1", variant);
		const data = await deepGet(node("FRAME", "frame:1", { children: [button] }));

		expect(button.getMainComponentAsync).toHaveBeenCalledTimes(1);
		expect(data.children[0].mainComponent).toEqual({
			id: "comp:1",
			name: "Size=Large",
			key: "k1",
			isVariant: true,
			componentSetName: "Button",
			componentSetId: "set:1",
		});
	});

	it("a standalone component has no component set fields", async () => {
		const data = await deepGet(node("FRAME", "frame:1", { children: [instance("inst:2", icon)] }));

		expect(data.children[0].mainComponent).toEqual({
			id: "comp:2",
			name: "Icon",
			key: "k2",
			isVariant: false,
		});
	});

	it("nested instances each get their own reference, in child order", async () => {
		const tree = node("FRAME", "frame:1", {
			children: [
				instance("inst:outer", variant, [instance("inst:inner", icon)]),
				node("TEXT", "text:1"),
				instance("inst:last", icon),
			],
		});
		const data = await deepGet(tree);

		expect(data.children.map((c: FakeNode) => c.id)).toEqual(["inst:outer", "text:1", "inst:last"]);
		expect(data.children[0].mainComponent.id).toBe("comp:1");
		expect(data.children[0].children[0].mainComponent.id).toBe("comp:2");
		expect(data.children[1].mainComponent).toBeUndefined();
		expect(data.children[2].mainComponent.id).toBe("comp:2");
	});

	it("an instance whose main component is missing gets no reference", async () => {
		const data = await deepGet(node("FRAME", "frame:1", { children: [instance("inst:3", null)] }));

		expect(data.children[0].id).toBe("inst:3");
		expect(data.children[0].mainComponent).toBeUndefined();
	});

	it("a failing lookup drops only that instance's reference", async () => {
		const broken = instance("inst:4", null);
		broken.getMainComponentAsync = jest.fn(async () => {
			throw new Error("lookup failed");
		});
		const data = await deepGet(node("FRAME", "frame:1", { children: [broken, instance("inst:5", icon)] }));

		expect(data.children[0].id).toBe("inst:4");
		expect(data.children[0].mainComponent).toBeUndefined();
		expect(data.children[1].mainComponent.id).toBe("comp:2");
	});

	it("the depth limit still stops the walk", async () => {
		const data = await deepGet(
			node("FRAME", "frame:1", { children: [instance("inst:6", variant, [node("TEXT", "text:2")])] }),
			1,
		);

		expect(data.children[0].mainComponent.id).toBe("comp:1");
		expect(data.children[0].children).toBeUndefined();
		expect(data.children[0]).toMatchObject({ childCount: 1, _depthLimitReached: true });
	});
});
