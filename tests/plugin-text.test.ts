/**
 * figma_set_text, a text layer's figma_create_child and figma_resize_node, from
 * the real tools through both plugin files, over ./helpers/fake-text (#81, #82).
 */
import { fakeText, INTER } from "./helpers/fake-text";
import { joinedTools } from "./helpers/joined-tools";

const inter = (style: string) => ({ family: "Inter", style });

async function start() {
	const fake = fakeText();
	const { call, plugin, connector } = await joinedTools(fake.figma as any);
	return { ...fake, figma: plugin.figma, call, connector };
}
type Started = Awaited<ReturnType<typeof start>>;
const setText = ({ call }: Started, layer: { id: string }, args: Record<string, unknown>) => call("figma_set_text", { nodeId: layer.id, ...args });

describe("figma_set_text finds the font before it changes anything", () => {
	it.each(["Semi Bold", "Semibold", "SemiBold", "semi-bold", " SEMI_BOLD "])("%j is Inter's Semi Bold", async (fontStyle) => {
		const t = await start();
		const layer = t.text("Label");
		const reply = await setText(t, layer, { text: "New", fontStyle });
		expect(reply).toMatchObject({ success: true, node: { id: layer.id, name: "Label", characters: "New", fonts: [inter("Semi Bold")], changed: ["font", "text"] } });
		expect(layer.fontName).toEqual(inter("Semi Bold"));
	});

	it("a family that spells it SemiBold keeps its own spelling", async () => {
		const t = await start();
		t.fonts.Work = ["Regular", "Semi Bold", "SemiBold"];
		const reply = await setText(t, t.text("Label"), { text: "Label", fontFamily: "Work", fontStyle: "SemiBold" });
		expect(reply.node.fonts).toEqual([{ family: "Work", style: "SemiBold" }]);
		const loose = await setText(t, t.text("Label"), { text: "Label", fontFamily: "work", fontStyle: "SemiBold" });
		expect(loose.node.fonts).toEqual([{ family: "Work", style: "SemiBold" }]);
	});

	it("a style that's listed and won't load isn't replaced by one spelled alike", async () => {
		const t = await start();
		t.fonts.Work = ["Semi Bold", "SemiBold"];
		const load = t.figma.loadFontAsync;
		t.figma.loadFontAsync = async (font: { style: string }) => {
			if (font.style === "SemiBold") throw new Error("font server down");
			return load(font);
		};
		const reply = await setText(t, t.text("Label"), { text: "New", fontFamily: "Work", fontStyle: "SemiBold" });
		expect(reply.error).toContain('"Work SemiBold" can\'t be loaded, so nothing was changed: font server down');
		expect(t.writes).toEqual([]);
	});

	it("a style that doesn't exist changes nothing, not even the text, and the error lists the real ones", async () => {
		const t = await start();
		const layer = t.text("Label");
		const reply = await setText(t, layer, { text: "New", fontStyle: "Heavy", fontSize: 40 });
		expect(reply.isError).toBe(true);
		expect(reply.error).toBe(`"Inter" has no style "Heavy", so nothing was changed. Its styles: ${INTER.join(", ")}.`);
		expect(reply.hint).toBeUndefined();
		expect(t.writes).toEqual([]);
		expect(layer.characters).toBe("Label");
	});

	it("a family that isn't there changes nothing", async () => {
		const t = await start();
		const reply = await setText(t, t.text("Label"), { text: "New", fontFamily: "Intre" });
		expect(reply.error).toBe('No font family is called "Intre" here, so nothing was changed.');
		expect(t.writes).toEqual([]);
	});

	it("a font that's listed and won't load changes nothing", async () => {
		const t = await start();
		const load = t.figma.loadFontAsync;
		t.figma.loadFontAsync = async (font: { style: string }) => {
			if (font.style === "Bold") throw new Error("font server down");
			return load(font);
		};
		const reply = await setText(t, t.text("Label"), { text: "New", fontStyle: "Bold" });
		expect(reply.error).toContain('"Inter Bold" can\'t be loaded, so nothing was changed: font server down');
		expect(t.writes).toEqual([]);
	});

	it("two families spelled alike: the exact name decides, also when the style's isn't exact", async () => {
		const t = await start();
		Object.assign(t.fonts, { "Open Sans": ["Semi Bold"], OpenSans: ["Semi Bold"] });
		const reply = await setText(t, t.text("Label"), { text: "Label", fontFamily: "OpenSans", fontStyle: "semibold" });
		expect(reply.node.fonts).toEqual([{ family: "OpenSans", style: "Semi Bold" }]);
	});

	it("the family's name is matched loosely too", async () => {
		const t = await start();
		const reply = await setText(t, t.text("Label"), { text: "Label", fontFamily: "avenir next", fontStyle: "book" });
		expect(reply.node.fonts).toEqual([{ family: "Avenir Next", style: "Book" }]);
	});

	it("a new family keeps the style it has too", async () => {
		const t = await start();
		const reply = await setText(t, t.text("Label", { fontName: inter("Bold") }), { text: "Label", fontFamily: "Roboto" });
		expect(reply.node.fonts).toEqual([{ family: "Roboto", style: "Bold" }]);
		expect(reply.warnings).toBeUndefined();
	});

	it("a new family without the style takes Regular, and the reply says so", async () => {
		const t = await start();
		const reply = await setText(t, t.text("Label", { fontName: inter("Semi Bold") }), { text: "Label", fontFamily: "Roboto" });
		expect(reply.node.fonts).toEqual([{ family: "Roboto", style: "Regular" }]);
		expect(reply.warnings).toEqual(['"Roboto" has no style "Semi Bold", so its Regular was used. Its styles: Regular, Bold.']);
	});

	it("a new family with neither the style nor Regular changes nothing", async () => {
		const t = await start();
		const reply = await setText(t, t.text("Label"), { text: "New", fontFamily: "Avenir Next" });
		expect(reply.error).toBe('"Avenir Next" has no style "Regular", so nothing was changed. Its styles: Book, Demi Bold.');
		expect(t.writes).toEqual([]);
	});
});

describe("figma_set_text and text in several fonts", () => {
	const mixedText = (t: Started, second = { family: "Inter", style: "Bold" }) => t.text("Big deal").format(4, 8, { fontName: second });

	it("one family and a style: the family stays", async () => {
		const t = await start();
		const layer = t.text("Big deal", { fontName: { family: "Roboto", style: "Regular" } }).format(4, 8, { fontName: { family: "Roboto", style: "Bold" } });
		const reply = await setText(t, layer, { text: "Big deal", fontStyle: "Bold" });
		expect(reply.node.fonts).toEqual([{ family: "Roboto", style: "Bold" }]);
		expect(t.writes).toEqual(["fontName Roboto/Bold at 0-4"]);
	});

	it("several families and only a style: refused, and the error asks for fontFamily", async () => {
		const t = await start();
		const reply = await setText(t, mixedText(t, { family: "Roboto", style: "Bold" }), { text: "New", fontStyle: "Bold" });
		expect(reply.error).toBe("This text uses several font families (Inter, Roboto), so fontStyle needs a fontFamily with it. Nothing was changed.");
		expect(t.writes).toEqual([]);
	});

	it("several families, a style and a family: all of it changes", async () => {
		const t = await start();
		const reply = await setText(t, mixedText(t, { family: "Roboto", style: "Bold" }), { text: "Big deal", fontFamily: "Inter", fontStyle: "Medium" });
		expect(reply.node.fonts).toEqual([inter("Medium")]);
	});

	it("only a family: each part keeps its style", async () => {
		const t = await start();
		const layer = mixedText(t);
		const reply = await setText(t, layer, { text: "Big deal", fontFamily: "Roboto" });
		expect(reply.node.fonts).toEqual([{ family: "Roboto", style: "Regular" }, { family: "Roboto", style: "Bold" }]);
	});

	it("only a family, on new text: a style the new text doesn't use isn't warned about", async () => {
		const t = await start();
		const layer = t.text("Big deal", { fontName: inter("Bold") }).format(4, 8, { fontName: inter("Medium") });
		const reply = await setText(t, layer, { text: "New", fontFamily: "Roboto" });
		expect(reply.node.fonts).toEqual([{ family: "Roboto", style: "Bold" }]);
		expect(reply.warnings).toBeUndefined();
	});

	it("two parts that get the same Regular: one warning", async () => {
		const t = await start();
		const layer = t.text("Big deal", { fontName: inter("Bold") }).format(4, 8, { fontName: { family: "Roboto", style: "Bold" } });
		const reply = await setText(t, layer, { text: "Big deal", fontFamily: "Pacifico" });
		expect(reply.warnings).toEqual(['"Pacifico" has no style "Bold", so its Regular was used. Its styles: Regular.']);
	});

	it("the fonts this computer has are listed only when a name isn't exact, and then once", async () => {
		const t = await start();
		const layer = t.text("abcdef");
		INTER.forEach((style, i) => layer.format(i, i + 1, { fontName: inter(style) }));
		const list = jest.fn(t.figma.listAvailableFontsAsync);
		t.figma.listAvailableFontsAsync = list;
		expect((await setText(t, t.text("Label"), { text: "New", fontFamily: "Roboto", fontStyle: "Bold" })).success).toBe(true);
		expect(list).not.toHaveBeenCalled();
		expect((await setText(t, layer, { text: "abcdef", fontFamily: "Roboto" })).success).toBe(true);
		expect(list).toHaveBeenCalledTimes(1);
	});

	it("an emoji before a part doesn't shift it", async () => {
		const t = await start();
		const layer = t.text("A😀B").format(3, 4, { fontName: inter("Bold") });
		const reply = await setText(t, layer, { text: "A😀B", fontStyle: "Bold" });
		expect(reply.success).toBe(true);
		expect(t.writes).toEqual(["fontName Inter/Bold at 0-3"]);
	});

	it("only the family it already has: nothing is written", async () => {
		const t = await start();
		const reply = await setText(t, mixedText(t), { text: "Big deal", fontFamily: "Inter" });
		expect(reply.node.changed).toEqual([]);
		expect(t.writes).toEqual([]);
	});

	it("new text keeps working, and the reply gives the font it ended up in", async () => {
		const t = await start();
		const reply = await setText(t, mixedText(t), { text: "New" });
		expect(reply.node).toMatchObject({ characters: "New", fonts: [inter("Regular")], fontSizes: [10] });
	});
});

describe("figma_set_text leaves what already matches", () => {
	it("the same text, font and size: no write, and the reply says so", async () => {
		const t = await start();
		const { id } = t.style("Heading");
		const layer = t.text("Big deal", { fontName: inter("Bold"), fontSize: 24, textStyleId: id }).format(0, 3, { bold: "a link" });
		const reply = await setText(t, layer, { text: "Big deal", fontFamily: "Inter", fontStyle: "Bold", fontSize: 24 });
		expect(t.writes).toEqual([]);
		expect(reply).toMatchObject({ success: true, message: "Nothing to change: the text, font and size already match", node: { changed: [] } });
		expect(reply.warnings).toBeUndefined();
	});

	it("a variable font's own axis values stay when the family and style match", async () => {
		const t = await start();
		const layer = t.text("Label", { fontName: { ...inter("Regular"), variationSettings: { wght: 650 } } as any });
		const reply = await setText(t, layer, { text: "Label", fontStyle: "Regular" });
		expect(t.writes).toEqual([]);
		expect(reply.node.fonts).toEqual([inter("Regular")]);
	});

	it("a new size on the same text writes only the size", async () => {
		const t = await start();
		const layer = t.text("Label").format(0, 2, { bold: "a link" });
		await setText(t, layer, { text: "Label", fontSize: 12 });
		expect(t.writes).toEqual(["fontSize 12 at 0-5"]);
	});

	it("a size part of the text has is written on the other part only", async () => {
		const t = await start();
		const layer = t.text("Big deal").format(0, 3, { fontSize: 24 });
		await setText(t, layer, { text: "Big deal", fontSize: 24 });
		expect(t.writes).toEqual(["fontSize 24 at 3-8"]);
	});

	it("emptying a text writes the empty text", async () => {
		const t = await start();
		const reply = await setText(t, t.text("Label"), { text: "" });
		expect(reply.node).toMatchObject({ characters: "", changed: ["text"] });
	});

	it("an empty text takes text, a font and a size", async () => {
		const t = await start();
		const layer = t.text("");
		const reply = await setText(t, layer, { text: "Hi", fontStyle: "Bold", fontSize: 20 });
		expect(reply.node).toMatchObject({ characters: "Hi", fonts: [inter("Bold")], fontSizes: [20], changed: ["font", "text", "size"] });
	});

	it("an empty text can stay empty and still take a font", async () => {
		const t = await start();
		const reply = await setText(t, t.text(""), { text: "", fontStyle: "Bold" });
		expect(reply.node).toMatchObject({ characters: "", fonts: [inter("Bold")], changed: ["font"] });
	});
});

describe("figma_set_text names a text style that a write takes off", () => {
	it("off the whole layer", async () => {
		const t = await start();
		const { id } = t.style("Heading/H1");
		const reply = await setText(t, t.text("Label", { textStyleId: id }), { text: "Label", fontSize: 40 });
		expect(reply.warnings).toEqual([`This layer no longer uses the text style "Heading/H1" (${id}).`]);
	});

	it("off the part that had it", async () => {
		const t = await start();
		const { id } = t.style("Heading/H1");
		const reply = await setText(t, t.text("Big deal").format(0, 3, { textStyleId: id }), { text: "Big deal", fontSize: 40 });
		expect(reply.warnings).toEqual([`The text style "Heading/H1" (${id}) is gone from the part of this text that used it.`]);
	});

	it("off one part, while another keeps its own", async () => {
		const t = await start();
		const [kept, lost] = [t.style("Title"), t.style("Body")];
		const layer = t.text("Big deal", { textStyleId: lost.id }).format(0, 3, { textStyleId: kept.id, fontSize: 24 });
		const reply = await setText(t, layer, { text: "Big deal", fontSize: 24 });
		expect(reply.warnings).toEqual([expect.stringContaining(`"Body" (${lost.id})`)]);
		expect(layer.getStyledTextSegments(["textStyleId"])[0].textStyleId).toBe(kept.id);
	});

	it("off a part that new text replaces", async () => {
		const t = await start();
		const { id } = t.style("Link");
		const reply = await setText(t, t.text("Big deal").format(4, 8, { textStyleId: id }), { text: "New" });
		expect(reply.warnings).toEqual([`The text style "Link" (${id}) is gone from the part of this text that used it.`]);
	});

	it("new text alone, which Figma leaves the style on, gives no warning", async () => {
		const t = await start();
		const { id } = t.style("Heading/H1");
		const reply = await setText(t, t.text("Label", { textStyleId: id }), { text: "New" });
		expect(reply.warnings).toBeUndefined();
	});

	it("a style that can't be read is named by its ID, and the text still changes", async () => {
		const t = await start();
		t.figma.getStyleByIdAsync = async () => {
			throw new Error("no such library");
		};
		const reply = await setText(t, t.text("Label", { textStyleId: "S:gone," }), { text: "Label", fontSize: 40 });
		expect(reply).toMatchObject({ success: true, warnings: ["This layer no longer uses the text style S:gone,."] });
	});
});

describe("figma_set_text when something is missing or goes wrong", () => {
	const missing = { family: "Gone Sans", style: "Regular" };

	it("a font this computer lacks: refused before anything changes, and the error says what helps", async () => {
		const t = await start();
		const reply = await setText(t, t.text("Label", { fontName: missing }), { text: "New" });
		expect(reply.error).toContain('"Gone Sans Regular" can\'t be loaded, so nothing was changed');
		expect(reply.error).toContain("figma_set_text can give it another font");
		expect(t.writes).toEqual([]);
	});

	it("with another font given, the font goes first and the text after it", async () => {
		const t = await start();
		const reply = await setText(t, t.text("Label", { fontName: missing }), { text: "New", fontFamily: "Inter", fontStyle: "Regular" });
		expect(reply.success).toBe(true);
		expect(t.writes).toEqual(["fontName Inter/Regular at 0-5", 'characters "New"']);
	});

	describe("the text changes while the fonts load: nothing is written, and the error says to try again", () => {
		it.each<[string, (layer: ReturnType<Started["text"]>, t: Started) => void]>([
			["its words", (layer) => void (layer.text = "Typed")],
			["one part's font", (layer) => layer.format(3, 5, { fontName: inter("Medium") })],
			["one part's size", (layer) => layer.format(3, 5, { fontSize: 30 })],
			["its text style", (layer, t) => layer.format(0, 5, { textStyleId: t.style("Other").id })],
		])("%s", async (_what, edit) => {
			const t = await start();
			const layer = t.text("Label");
			const load = t.figma.loadFontAsync;
			t.figma.loadFontAsync = async (font: { style: string }) => {
				await load(font);
				edit(layer, t);
			};
			const reply = await setText(t, layer, { text: "Label", fontStyle: "Bold" });
			expect(reply.error).toBe("The text changed while this was getting ready, so nothing was changed. Try again.");
			expect(t.writes).toEqual([]);
		});

		it("another command's new text stays", async () => {
			const t = await start();
			const layer = t.text("Old");
			const load = t.figma.loadFontAsync;
			let first!: Promise<any>;
			const release = await new Promise<() => void>((loading) => {
				t.figma.loadFontAsync = (font: unknown) => new Promise<void>((done) => loading(() => done(load(font))));
				first = setText(t, layer, { text: "Old", fontSize: 20 });
			});
			t.figma.loadFontAsync = load;
			expect((await setText(t, layer, { text: "New" })).success).toBe(true);
			release();
			expect((await first).error).toContain("The text changed while this was getting ready");
			expect(layer.characters).toBe("New");
		});

		it("it's deleted", async () => {
			const t = await start();
			const layer = t.text("Label");
			const load = t.figma.loadFontAsync;
			t.figma.loadFontAsync = async (font: unknown) => {
				await load(font);
				layer.remove();
			};
			const reply = await setText(t, layer, { text: "New" });
			expect(reply.error).toContain(`Node ${layer.id} isn't on a page: it was deleted`);
			expect(t.writes).toEqual([]);
		});
	});

	it("text that Figma leaves as it was is an error, and the size isn't set after it", async () => {
		const t = await start();
		const layer = t.text("Main");
		Object.defineProperty(layer, "characters", { get: () => "Main", set: () => {} });
		const reply = await setText(t, layer, { text: "Override", fontSize: 22 });
		expect(reply.isError).toBe(true);
		expect(reply.error).toBe("Figma left the text as it was. When a property of an instance sets this text, use figma_set_instance_properties.");
		expect(t.writes).toEqual([]);
	});

	it("a write that fails after another says what had changed", async () => {
		const t = await start();
		const layer = t.text("Label");
		layer.setRangeFontSize = () => {
			throw new Error("in setRangeFontSize: no");
		};
		const reply = await setText(t, layer, { text: "New", fontStyle: "Bold", fontSize: 40 });
		expect(reply.isError).toBe(true);
		expect(reply.error).toBe("in setRangeFontSize: no (The font and text had already changed, at least in part.)");
	});

	it("a size that fails on the second part says so too, with the style the first part lost", async () => {
		const t = await start();
		const { id } = t.style("Heading");
		const layer = t.text("Big deal").format(0, 3, { textStyleId: id });
		const set = layer.setRangeFontSize.bind(layer);
		layer.setRangeFontSize = (start: number, end: number, value: number) => {
			if (start > 0) throw new Error("range refused");
			set(start, end, value);
		};
		const reply = await setText(t, layer, { text: "Big deal", fontSize: 20 });
		expect(reply.error).toBe(`range refused (The size had already changed, at least in part. The text style "Heading" (${id}) is gone from the part of this text that used it.)`);
	});

	it("a text that can't be read any more after a write still gets a reply", async () => {
		const t = await start();
		const layer = t.text("Label");
		const read = layer.getStyledTextSegments.bind(layer);
		layer.getStyledTextSegments = (fields) => {
			if (layer.characters === "New") throw new Error("in getStyledTextSegments: gone");
			return read(fields);
		};
		const reply = await Promise.race([setText(t, layer, { text: "New" }).catch(String), new Promise((done) => setTimeout(done, 500, "no reply"))]);
		expect(reply).toMatchObject({ isError: true, error: "in getStyledTextSegments: gone (The text had already changed, at least in part.)" });
	});

	it.each([{ fontSize: 0 }, { fontSize: 0.5 }, { fontStyle: "" }, { fontFamily: "" }])("%j is refused, not left out", async (args) => {
		const t = await start();
		await expect(setText(t, t.text("Label"), { text: "New", ...args })).rejects.toThrow();
		expect(t.writes).toEqual([]);
	});

	it.each([
		[{ fontSize: 0 }, "at least 1"],
		[{ fontStyle: "" }, 'has no style ""'],
		[{ fontFamily: "" }, 'No font family is called ""'],
	])("nor does the connector, the window or the plugin leave out %j", async (options, error) => {
		const t = await start();
		const reply = await t.connector.setTextContent(t.text("Label").id, "New", options);
		expect(reply).toMatchObject({ success: false, error: expect.stringContaining(error) });
	});

	it("a layer that isn't text says so once", async () => {
		const t = await start();
		const reply = await setText(t, t.frame(), { text: "New" });
		expect(reply.error).toBe("Node must be a TEXT node. Got: FRAME");
	});
});
