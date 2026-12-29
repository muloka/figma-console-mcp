/**
 * Image fills, descriptions and screenshots, from the real tools through both
 * plugin files (#82, #78).
 */
import { joinedTools } from "./helpers/joined-tools";

/** A page with the given layers on it, by ID. `parent` puts one inside another. */
function board(layers: Record<string, any>, extra: Record<string, unknown> = {}) {
	const page: any = { id: "0:1", type: "PAGE", name: "Page 1", children: [], selection: [], loadAsync: async () => {} };
	const root = { id: "0:0", type: "DOCUMENT", name: "Test file", children: [page] };
	page.parent = root;
	for (const [id, layer] of Object.entries(layers)) Object.assign(layer, { id, removed: false, parent: layers[layer.parent] ?? page });
	return {
		root,
		currentPage: page,
		getNodeByIdAsync: async (id: string) => (id === page.id ? page : (layers[id] ?? null)),
		base64Encode: () => "aGk=",
		...extra,
	};
}

describe("figma_set_image_fill", () => {
	const PNG = Buffer.from("png").toString("base64");
	const tooLarge = () => {
		throw new Error("in createImage: Image is too large");
	};

	it("an image over Figma's limit: the error names the limit and what to do, and nothing changes", async () => {
		const card = { type: "FRAME", name: "Card", fills: ["before"] };
		const { call } = await joinedTools(board({ "1:2": card }, { createImage: tooLarge }));
		const reply = await call("figma_set_image_fill", { nodeIds: ["1:2"], imageData: PNG });
		expect(reply).toEqual({
			isError: true,
			error: "The image is more than 4096 px wide or tall, which is the most Figma takes, so nothing was changed. Export a smaller one and try again.",
		});
		expect(card.fills).toEqual(["before"]);
	});

	it.each(["Image type is unsupported", "The file is too large to read"])("another error about the image stays as Figma words it: %s", async (words) => {
		const createImage = () => {
			throw new Error(`in createImage: ${words}`);
		};
		const { call } = await joinedTools(board({ "1:2": { type: "FRAME", name: "Card", fills: [] } }, { createImage }));
		expect((await call("figma_set_image_fill", { nodeIds: ["1:2"], imageData: PNG })).error).toBe(`in createImage: ${words}`);
	});

	it("a layer it skipped is in the reply", async () => {
		const card = { type: "FRAME", name: "Card", fills: [] };
		const { call } = await joinedTools(board({ "1:2": card }, { createImage: () => ({ hash: "h1" }) }));
		const reply = await call("figma_set_image_fill", { nodeIds: ["1:2", "9:9"], imageData: PNG });
		expect(card.fills).toEqual([expect.objectContaining({ type: "IMAGE", imageHash: "h1" })]);
		expect(reply).toMatchObject({ success: true, imageHash: "h1", warnings: ['node "9:9" not found'] });
	});
});

describe("figma_set_description", () => {
	/** A component whose markdown Figma stores as the field notes measured: 2-space nesting flattened, a spaced * escaped. */
	function component(extra: Record<string, unknown> = {}) {
		let markdown = "old";
		let plain: string | null = null;
		return {
			type: "COMPONENT",
			name: "Button",
			writes: [] as string[],
			get description() {
				return plain ?? markdown.replace(/[*\\]/g, "");
			},
			set description(value: string) {
				this.writes.push("description");
				plain = value;
				markdown = value.replace(/\*/g, "\\*");
			},
			get descriptionMarkdown() {
				return markdown;
			},
			set descriptionMarkdown(value: string) {
				this.writes.push("descriptionMarkdown");
				plain = null;
				// As measured in live check 3.
				markdown = value
					.replace(/\r\n/g, "\n")
					.replace(/(?: +|\n)$/, "")
					.replace(/^#{3,} /gm, "")
					.replace(/^```(\w+) (.*)$/gm, "```$1\n$2")
					.replace(/^( *)[*+] /gm, "$1- ")
					.replace(/\n {2}- /g, "\n- ")
					.replace(/ \* /g, " \\* ")
					.replace(/__(\w+?)__/g, "**$1**")
					.replace(/(^| )_(\w+?)_/g, "$1*$2*")
					.replace(/(\w)_(\w)/g, "$1\\_$2");
			},
			...extra,
		};
	}
	const describeIt = async (node: any, args: Record<string, unknown>) => {
		const { call } = await joinedTools(board({ "1:2": node }));
		return call("figma_set_description", { nodeId: "1:2", description: "plain", ...args });
	};

	it("returns the markdown as Figma kept it, and says when it's different", async () => {
		const reply = await describeIt(component(), { descriptionMarkdown: "- a\n  - b\nc * d" });
		expect(reply.node.descriptionMarkdown).toBe("- a\n- b\nc \\* d");
		expect(reply.warnings).toEqual([expect.stringContaining("Figma changed the markdown")]);
	});

	it.each(["- a\n    - b", "**bold**", "# One\n\n## Two"])("%j is kept, so there's no warning", async (descriptionMarkdown) => {
		expect((await describeIt(component(), { descriptionMarkdown })).warnings).toBeUndefined();
	});

	it.each([
		["* a\n* b", "- a\n- b"],
		["+ a\n    + b", "- a\n    - b"],
		["- a\n", "- a"],
		["text  ", "text"],
		["a\r\nb", "a\nb"],
		["2 * 3", "2 \\* 3"],
		["snake_case", "snake\\_case"],
		["_it_ and __bold__", "*it* and **bold**"],
	])("%j says the same as %j, so there's no warning", async (descriptionMarkdown, kept) => {
		const reply = await describeIt(component(), { descriptionMarkdown });
		expect(reply.node.descriptionMarkdown).toBe(kept);
		expect(reply.warnings).toBeUndefined();
	});

	it.each([
		["### Small", "Small"],
		["```code here\n```", "```code\nhere\n```"],
		["- a\n  - b", "- a\n- b"],
	])("%j says something else as %j, so there is one", async (descriptionMarkdown, kept) => {
		const reply = await describeIt(component(), { descriptionMarkdown });
		expect(reply.node.descriptionMarkdown).toBe(kept);
		expect(reply.warnings).toEqual([
			"Figma changed the markdown it was given: descriptionMarkdown in this reply is what it kept. It has headings with # and ## only, a list needs 4 spaces for each level (2 don't nest it), and a code block needs a language, or its first word is taken for one.",
		]);
	});

	it("blanks at the start count, since four of them make a code block", async () => {
		const node = component();
		const stored = Object.getOwnPropertyDescriptor(node, "descriptionMarkdown")!;
		Object.defineProperty(node, "descriptionMarkdown", { ...stored, get: () => stored.get!.call(node).trim() });
		expect((await describeIt(node, { descriptionMarkdown: "    code\n" })).warnings).toHaveLength(1);
	});

	it("markdown that Figma refuses leaves the description as it was", async () => {
		const node = component();
		Object.defineProperty(node, "descriptionMarkdown", {
			get: () => "old",
			set: () => {
				throw new Error("in set_descriptionMarkdown: no");
			},
		});
		expect((await describeIt(node, { descriptionMarkdown: "**new**" })).error).toBe("in set_descriptionMarkdown: no");
		expect(node.writes).toEqual([]);
	});

	it("markdown is written once, not after a plain description", async () => {
		const node = component();
		await describeIt(node, { descriptionMarkdown: "**bold**" });
		expect(node.writes).toEqual(["descriptionMarkdown"]);
	});

	it("plain text alone comes back as both, without a warning", async () => {
		const reply = await describeIt(component(), { description: "a*b" });
		expect(reply.node).toMatchObject({ description: "a*b", descriptionMarkdown: "a\\*b" });
		expect(reply.warnings).toBeUndefined();
	});

	it("an empty markdown counts as none: the plain text is what's written, or both are cleared", async () => {
		expect((await describeIt(component(), { description: "plain", descriptionMarkdown: "" })).node.description).toBe("plain");
		expect((await describeIt(component(), { description: "", descriptionMarkdown: "" })).node).toMatchObject({ description: "", descriptionMarkdown: "" });
	});
});

describe("a screenshot of a layer that draws nothing (#78)", () => {
	const bounds = { x: 0, y: 0, width: 10, height: 10 };
	const layer = (name: string, extra: Record<string, unknown> = {}) => ({
		type: "FRAME",
		name,
		visible: true,
		opacity: 1,
		width: 10,
		height: 10,
		children: [],
		fills: [],
		absoluteBoundingBox: bounds,
		absoluteRenderBounds: bounds as unknown,
		exportAsync: async () => new Uint8Array(149),
		...extra,
	});
	const capture = async (layers: Record<string, any>, nodeId: string | undefined = "1:2") => {
		const { call } = await joinedTools(board(layers));
		return call("figma_capture_screenshot", { nodeId });
	};
	const nothing = { absoluteRenderBounds: null };

	it("a hidden layer: the image and a warning that names it", async () => {
		const reply = await capture({ "1:2": layer("Badge", { visible: false, ...nothing }) });
		expect(reply).toMatchObject({ success: true, imageData: "aGk=", warnings: ['"Badge" (1:2) is hidden, so the image is blank.'] });
	});

	it("a layer at 0 opacity: what Figma says about its bounds decides", async () => {
		expect((await capture({ "1:2": layer("Badge", { opacity: 0, ...nothing }) })).warnings).toEqual(['"Badge" (1:2) has 0 opacity, so the image is blank.']);
		expect((await capture({ "1:2": layer("Badge", { opacity: 0 }) })).warnings).toBeUndefined();
	});

	it.each([
		["in a hidden parent", { visible: false }, "is hidden"],
		["under a parent at 0 opacity", { opacity: 0 }, "has 0 opacity"],
	])("a visible layer %s: the warning names both", async (_where, parent, why) => {
		const reply = await capture({ "1:1": layer("Card", { ...parent, ...nothing }), "1:2": layer("Badge", { parent: "1:1", ...nothing }) });
		expect(reply.warnings).toEqual([`"Badge" (1:2) is inside "Card" (1:1), which ${why}, so the image is blank.`]);
	});

	it("a hidden layer further up is the one it names", async () => {
		const reply = await capture({
			"1:0": layer("Page area", { visible: false, ...nothing }),
			"1:1": layer("Card", { parent: "1:0", ...nothing }),
			"1:2": layer("Badge", { parent: "1:1", ...nothing }),
		});
		expect(reply.warnings).toEqual(['"Badge" (1:2) is inside "Page area" (1:0), which is hidden, so the image is blank.']);
	});

	it("a layer hidden while it's being exported was seen when that began, so no warning", async () => {
		const badge: any = layer("Badge");
		badge.exportAsync = async () => {
			Object.assign(badge, { visible: false, ...nothing });
			return new Uint8Array(149);
		};
		expect((await capture({ "1:2": badge })).warnings).toBeUndefined();
	});

	it("a hidden section, which has no render bounds to read", async () => {
		const { absoluteRenderBounds, opacity, ...section } = layer("Screens", { type: "SECTION", visible: false });
		expect((await capture({ "1:2": section })).warnings).toEqual(['"Screens" (1:2) is hidden, so the image is blank.']);
	});

	it("a layer Figma draws nothing for, for another reason", async () => {
		const reply = await capture({ "1:2": layer("Empty group", nothing) });
		expect(reply.warnings).toEqual(['Figma draws nothing for "Empty group" (1:2), so the image may be blank.']);
	});

	// Its render bounds are always null, and one that's shown exports what's behind it.
	it("a slice that's hidden, or in something that is", async () => {
		const slice = { type: "SLICE", ...nothing, opacity: undefined };
		expect((await capture({ "1:2": layer("Area", { ...slice, visible: false }) })).warnings).toEqual(['"Area" (1:2) is hidden, so the image is blank.']);
		for (const [parent, why] of [[{ visible: false }, "is hidden"], [{ opacity: 0 }, "has 0 opacity"]] as const) {
			const reply = await capture({ "1:1": layer("Card", { ...parent, ...nothing }), "1:2": layer("Area", { ...slice, parent: "1:1" }) });
			expect(reply.warnings).toEqual([`"Area" (1:2) is inside "Card" (1:1), which ${why}, so the image is blank.`]);
		}
	});

	it("a visible layer, a slice and a page have no warning", async () => {
		expect((await capture({ "1:2": layer("Card") })).warnings).toBeUndefined();
		expect((await capture({ "1:2": layer("Area", { type: "SLICE", ...nothing }) })).warnings).toBeUndefined();
		const figma = board({});
		Object.assign(figma.currentPage, { exportAsync: async () => new Uint8Array(9) });
		const { call } = await joinedTools(figma);
		const reply = await call("figma_capture_screenshot", {});
		expect(reply.success).toBe(true);
		expect(reply.warnings).toBeUndefined();
	});

	it("an export that fails is still an error", async () => {
		const exportAsync = async () => {
			throw new Error("in exportAsync: failed");
		};
		const reply = await capture({ "1:2": layer("Badge", { visible: false, ...nothing, exportAsync }) });
		expect(reply).toMatchObject({ isError: true, error: "in exportAsync: failed" });
	});
});
