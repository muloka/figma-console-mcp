/**
 * Image fills and descriptions, from the real tools through both plugin files
 * (#82).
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
				markdown = value.replace(/\n {2}- /g, "\n- ").replace(/ \* /g, " \\* ");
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

	it.each(["- a\n    - b", "**bold**"])("%j is kept, so there's no warning", async (descriptionMarkdown) => {
		expect((await describeIt(component(), { descriptionMarkdown })).warnings).toBeUndefined();
	});

	it("any difference counts, blanks at either end too", async () => {
		const node = component();
		const stored = Object.getOwnPropertyDescriptor(node, "descriptionMarkdown")!;
		Object.defineProperty(node, "descriptionMarkdown", { ...stored, get: () => stored.get!.call(node).trim() });
		const reply = await describeIt(node, { descriptionMarkdown: "    code\n" });
		expect(reply.node.descriptionMarkdown).toBe("code");
		expect(reply.warnings).toHaveLength(1);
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
