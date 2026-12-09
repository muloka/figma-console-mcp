/**
 * GET_LOCAL_COMPONENTS finds components in one search after the pages load,
 * with no timer yields (#53 item 1: background tabs throttle setTimeout).
 */
import { runHandler } from "./helpers/plugin-handlers";

type Counter = { reads: number };

function withDefs(node: any, defs: Record<string, unknown>, counter: Counter): any {
	Object.defineProperty(node, "componentPropertyDefinitions", {
		get() {
			counter.reads++;
			return defs;
		},
	});
	return node;
}

function build(options: { throwingKey?: boolean } = {}) {
	const counters: Record<string, Counter> = {
		standalone: { reads: 0 },
		set: { reads: 0 },
		inFrame: { reads: 0 },
		nestedSet: { reads: 0 },
		broken: { reads: 0 },
	};
	const variantReads = { reads: 0 };
	const countVariantReads = (node: any) =>
		Object.defineProperty(node, "componentPropertyDefinitions", {
			get() {
				variantReads.reads++;
				throw new Error("componentPropertyDefinitions read on a variant");
			},
		});
	const link = (children: any[], parent: any) => children.forEach((c) => (c.parent = parent));

	const standalone = withDefs(
		{ id: "1:1", type: "COMPONENT", key: "k-standalone", name: "Button", description: "A button", width: 100, height: 40, children: [] },
		{
			Label: { type: "TEXT", defaultValue: "Click" },
			Disabled: { type: "BOOLEAN", defaultValue: false },
		},
		counters.standalone,
	);
	const v1 = { id: "2:2", type: "COMPONENT", key: "k-v1", name: "Size=sm, State=default", description: "", width: 20, height: 20, children: [] } as any;
	const v2 = { id: "2:3", type: "COMPONENT", key: "k-v2", name: "Size=lg, State=hover", description: "Large", width: 40, height: 40, children: [] } as any;
	const set = withDefs(
		{ id: "2:1", type: "COMPONENT_SET", key: "k-set", name: "Chip", description: "", width: 80, height: 40, children: [v1, v2] },
		{ Icon: { type: "BOOLEAN", defaultValue: true } },
		counters.set,
	);
	link([v1, v2], set);
	[v1, v2].forEach(countVariantReads);
	const inFrameComp = withDefs(
		{ id: "3:2", type: "COMPONENT", key: "k-inframe", name: "Badge", description: "", width: 16, height: 16, children: [] },
		{},
		counters.inFrame,
	);
	const frame = { id: "3:1", type: "FRAME", name: "Frame", children: [inFrameComp] } as any;
	link([inFrameComp], frame);

	const nv = { id: "4:3", type: "COMPONENT", key: "k-nv", name: "Mode=a", description: "", width: 8, height: 8, children: [] } as any;
	const nestedSet = withDefs(
		{ id: "4:2", type: "COMPONENT_SET", key: "k-nested", name: "Toggle", description: "", width: 8, height: 8, children: [nv] },
		{},
		counters.nestedSet,
	);
	link([nv], nestedSet);
	countVariantReads(nv);
	const section = { id: "4:1", type: "SECTION", name: "Section", children: [nestedSet] } as any;
	link([nestedSet], section);

	const broken = withDefs(
		{ id: "5:1", type: "COMPONENT", name: "Broken", description: "", width: 1, height: 1, children: [] },
		{},
		counters.broken,
	);
	Object.defineProperty(broken, "key", {
		get() {
			throw new Error("unresolvable");
		},
	});

	const pages = [
		{ id: "0:1", type: "PAGE", name: "A", children: [standalone] },
		{ id: "0:2", type: "PAGE", name: "B", children: [set] },
		{ id: "0:3", type: "PAGE", name: "C", children: [frame, ...(options.throwingKey ? [broken] : [])] },
		{ id: "0:4", type: "PAGE", name: "D", children: [section] },
	] as any[];
	pages.forEach((p) => link(p.children, p));

	const matches: any[] = [];
	const walk = (n: any, types: string[]) => {
		if (types.includes(n.type)) matches.push(n);
		(n.children ?? []).forEach((c: any) => walk(c, types));
	};

	const loadAllPagesAsync = jest.fn(async () => {});
	const findAllWithCriteria = jest.fn((criteria: { types: string[] }) => {
		const out: any[] = [];
		matches.length = 0;
		pages.forEach((p) => walk(p, criteria.types));
		out.push(...matches);
		return out;
	});
	const figma = {
		fileKey: "FILE",
		root: { name: "File", children: pages, findAllWithCriteria },
		loadAllPagesAsync,
	};
	return { figma, counters, variantReads, loadAllPagesAsync, findAllWithCriteria };
}

async function run(options: { throwingKey?: boolean } = {}) {
	const world = build(options);
	const setTimeoutFn = jest.fn((fn: () => void) => fn());
	const sent = await runHandler("GET_LOCAL_COMPONENTS", {
		msg: {},
		figma: world.figma,
		globals: { setTimeout: setTimeoutFn, extractSlots: () => [] },
	});
	return { ...world, setTimeoutFn, reply: sent[0] };
}

describe("GET_LOCAL_COMPONENTS", () => {
	it("the reply keeps its shape", async () => {
		const { reply } = await run();
		expect(reply.type).toBe("GET_LOCAL_COMPONENTS_RESULT");
		expect(reply.success).toBe(true);
		expect(reply.data.components).toEqual([
			{
				key: "k-standalone",
				nodeId: "1:1",
				name: "Button",
				type: "COMPONENT",
				description: "A button",
				width: 100,
				height: 40,
				properties: [
					{ name: "Label", type: "TEXT", defaultValue: "Click" },
					{ name: "Disabled", type: "BOOLEAN", defaultValue: false },
				],
			},
			{
				key: "k-inframe",
				nodeId: "3:2",
				name: "Badge",
				type: "COMPONENT",
				description: null,
				width: 16,
				height: 16,
				properties: [],
			},
		]);
		expect(reply.data.componentSets).toEqual([
			{
				key: "k-set",
				nodeId: "2:1",
				name: "Chip",
				type: "COMPONENT_SET",
				description: null,
				variantAxes: [
					{ name: "Size", values: ["sm", "lg"] },
					{ name: "State", values: ["default", "hover"] },
				],
				variants: [
					{ key: "k-v1", nodeId: "2:2", name: "Size=sm, State=default", description: null, variantProperties: { Size: "sm", State: "default" }, width: 20, height: 20 },
					{ key: "k-v2", nodeId: "2:3", name: "Size=lg, State=hover", description: "Large", variantProperties: { Size: "lg", State: "hover" }, width: 40, height: 40 },
				],
				defaultVariant: { key: "k-v1", nodeId: "2:2", name: "Size=sm, State=default", description: null, variantProperties: { Size: "sm", State: "default" }, width: 20, height: 20 },
				properties: [{ name: "Icon", type: "BOOLEAN", defaultValue: true }],
				slots: [],
			},
			{
				key: "k-nested",
				nodeId: "4:2",
				name: "Toggle",
				type: "COMPONENT_SET",
				description: null,
				variantAxes: [{ name: "Mode", values: ["a"] }],
				variants: [{ key: "k-nv", nodeId: "4:3", name: "Mode=a", description: null, variantProperties: { Mode: "a" }, width: 8, height: 8 }],
				defaultVariant: { key: "k-nv", nodeId: "4:3", name: "Mode=a", description: null, variantProperties: { Mode: "a" }, width: 8, height: 8 },
				properties: [],
				slots: [],
			},
		]);
		expect(reply.data.totalComponents).toBe(2);
		expect(reply.data.totalComponentSets).toBe(2);
		expect(reply.data.fileName).toBe("File");
		expect(reply.data.fileKey).toBe("FILE");
	});

	it("no timer yields", async () => {
		const { setTimeoutFn } = await run();
		expect(setTimeoutFn).not.toHaveBeenCalled();
	});

	it("one search after the pages load", async () => {
		const { findAllWithCriteria, loadAllPagesAsync } = await run();
		expect(findAllWithCriteria).toHaveBeenCalledTimes(1);
		expect(findAllWithCriteria).toHaveBeenCalledWith({ types: ["COMPONENT_SET", "COMPONENT"] });
		expect(loadAllPagesAsync).toHaveBeenCalledTimes(1);
		expect(loadAllPagesAsync.mock.invocationCallOrder[0]).toBeLessThan(findAllWithCriteria.mock.invocationCallOrder[0]);
	});

	it("definitions are read once per component", async () => {
		const { counters } = await run();
		expect(counters.standalone.reads).toBe(1);
		expect(counters.set.reads).toBe(1);
		expect(counters.inFrame.reads).toBe(1);
		expect(counters.nestedSet.reads).toBe(1);
	});

	it("definitions are never read on a variant", async () => {
		const { variantReads } = await run();
		expect(variantReads.reads).toBe(0);
	});

	it("a node that throws is skipped", async () => {
		const { reply } = await run({ throwingKey: true });
		expect(reply.success).toBe(true);
		expect(reply.data.components.map((c: any) => c.nodeId)).toEqual(["1:1", "3:2"]);
		expect(reply.data.componentSets.map((s: any) => s.nodeId)).toEqual(["2:1", "4:2"]);
	});
});
