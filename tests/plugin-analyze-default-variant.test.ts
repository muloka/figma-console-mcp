/** ANALYZE_COMPONENT_SET finds `State=Default` in any case, in the size of Figma's default variant. */
import { runHandler } from "./helpers/plugin-handlers";

function variant(name: string, id: string, fill: number) {
	return {
		id,
		name,
		type: "COMPONENT",
		visible: true,
		children: [
			{
				id: id + ":c",
				name: "Box",
				type: "FRAME",
				visible: true,
				strokes: [{ color: { r: 0, g: 0, b: 0 } }],
				strokeWeight: 1,
				fills: [{ color: { r: fill, g: 0, b: 0 } }],
				effects: [],
				opacity: 1,
				boundVariables: {},
				children: [],
			},
		],
	};
}

async function analyze(names: string[], axes: Record<string, string[]>) {
	const variants = names.map((n, i) => variant(n, `v:${i}`, i / 10));
	const set = {
		id: "s:1",
		name: "Button",
		type: "COMPONENT_SET",
		children: variants,
		defaultVariant: variants[0],
		componentPropertyDefinitions: Object.fromEntries(
			Object.entries(axes).map(([k, v]) => [k, { type: "VARIANT", variantOptions: v }]),
		),
	};
	const sent = await runHandler("ANALYZE_COMPONENT_SET", {
		msg: { nodeId: "s:1" },
		globals: { extractSlots: () => [] },
		figma: {
			getNodeByIdAsync: async (id: string) => (id === "s:1" ? set : null),
			variables: {
				getLocalVariablesAsync: async () => [],
				getLocalVariableCollectionsAsync: async () => [],
			},
		},
	});
	expect(sent).toHaveLength(1);
	expect(sent[0]).toMatchObject({ success: true });
	return sent[0].data;
}

describe("ANALYZE_COMPONENT_SET default variant", () => {
	it("State=Default with a size axis", async () => {
		const data = await analyze(
			["Size=Small, State=Default", "Size=Large, State=Hover", "Size=Large, State=Default"],
			{ Size: ["Small", "Large"], State: ["Default", "Hover"] },
		);
		expect(data.stateMachine.defaultState).toBe("default");
		expect(data.stateMachine.defaultSignature).toBeDefined();
		// Small's fill (index 0) differs from Large's (index 2).
		expect(data.stateMachine.defaultSignature).toEqual(data.variants[0].signature);
		expect(data.stateMachine.defaultSignature).not.toEqual(data.variants[2].signature);
	});

	it("lowercase names still match", async () => {
		const data = await analyze(
			["size=small, state=default", "size=large, state=hover", "size=large, state=default"],
			{ size: ["small", "large"], state: ["default", "hover"] },
		);
		expect(data.stateMachine.defaultState).toBe("default");
		expect(data.stateMachine.defaultSignature).toEqual(data.variants[0].signature);
	});

	it("no size axis", async () => {
		const data = await analyze(["State=Default", "State=Hover"], { State: ["Default", "Hover"] });
		expect(data.stateMachine.defaultSignature).toBeDefined();
	});
});
