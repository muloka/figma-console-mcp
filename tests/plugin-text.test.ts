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

	it("the text's own family isn't there, and only a style is given: the error says to give a family too", async () => {
		const t = await start();
		const layer = t.text("Label", { fontName: { family: "Gone", style: "Regular" } });
		expect((await setText(t, layer, { text: "New", fontStyle: "Bold" })).error).toBe('No font family is called "Gone" here, so nothing was changed. The text uses it, so give a fontFamily too.');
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

const PARTS_LOST = "Parts of the old text looked different, such as a bold word or a link. The new text has the look of the old one's first character all through.";

describe("figma_set_text says when new text drops formatting on parts", () => {
	const bigDeal = (t: Started, change: Record<string, unknown>) => t.text("Big deal").format(4, 8, change);
	it.each<[string, Record<string, unknown>, Record<string, unknown>, boolean]>([
		["a bold word", { fontName: inter("Bold") }, { text: "New" }, true],
		["a link", { hyperlink: { type: "URL", value: "https://example.com" } }, { text: "New" }, true],
		["a bullet list", { listOptions: { type: "UNORDERED" } }, { text: "New" }, true],
		["a bigger word", { fontSize: 30 }, { text: "New" }, true],
		["a bigger word, when the size is given too", { fontSize: 30 }, { text: "New", fontSize: 20 }, false],
		["a bold word, when the style is given too", { fontName: inter("Bold") }, { text: "New", fontStyle: "Medium" }, false],
		["a bold word, when the text stays", { fontName: inter("Bold") }, { text: "Big deal", fontSize: 20 }, false],
	])("%s", async (_what, change, args, says) => {
		const t = await start();
		const reply = await setText(t, bigDeal(t, change), args);
		expect(reply.success).toBe(true);
		expect(reply.warnings).toEqual(says ? [PARTS_LOST] : undefined);
	});
	it("a size that fails after it says so too", async () => {
		const t = await start();
		const layer = bigDeal(t, { hyperlink: { type: "URL", value: "https://example.com" } });
		layer.setRangeFontSize = () => {
			throw new Error("range refused");
		};
		expect((await setText(t, layer, { text: "New", fontSize: 22 })).error).toBe(`range refused (The text had already changed, at least in part. ${PARTS_LOST})`);
	});
	it("and so does one after which the text can't be read", async () => {
		const t = await start();
		const layer = bigDeal(t, { hyperlink: { type: "URL", value: "https://example.com" } });
		const read = layer.getStyledTextSegments.bind(layer);
		layer.getStyledTextSegments = (fields: any) => {
			if (layer.characters === "New") throw new Error("can't read");
			return read(fields);
		};
		expect((await setText(t, layer, { text: "New" })).error).toBe(`can't read (The text had already changed, at least in part. ${PARTS_LOST})`);
	});
	it("text that looks the same throughout gives no warning", async () => {
		const t = await start();
		expect((await setText(t, t.text("Label"), { text: "New" })).warnings).toBeUndefined();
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
		expect(reply.warnings).toEqual([PARTS_LOST]);
	});

	it("only a family, on new text that starts from a part that had Regular anyway: no warning", async () => {
		const t = await start();
		const layer = t.text("Big deal").format(4, 8, { fontName: inter("Semi Bold") });
		const reply = await setText(t, layer, { text: "New", fontFamily: "Roboto" });
		expect(reply.node.fonts).toEqual([{ family: "Roboto", style: "Regular" }]);
		expect(reply.warnings).toBeUndefined();
	});

	it("only a family, on new text that starts from the part that got Regular: the reply says so", async () => {
		const t = await start();
		const layer = t.text("Big deal", { fontName: inter("Semi Bold") }).format(4, 8, { fontName: inter("Regular") });
		const reply = await setText(t, layer, { text: "New", fontFamily: "Roboto" });
		expect(reply.warnings).toEqual(['"Roboto" has no style "Semi Bold", so its Regular was used. Its styles: Regular, Bold.']);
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

	it.each([[13.3, "the whole text"], [18.66, "a part"]])("a size of %s matches the 32-bit number that Figma keeps, on %s", async (fontSize, where) => {
		const t = await start();
		const { id } = t.style("Body");
		const layer = where === "a part" ? t.text("Big deal").format(0, 3, { fontSize, textStyleId: id }) : t.text("Big deal", { fontSize, textStyleId: id });
		expect((layer.getStyledTextSegments(["fontSize"])[0] as any).fontSize).not.toBe(fontSize);
		const reply = await setText(t, layer, { text: "Big deal", fontSize });
		expect(t.writes).toEqual(where === "a part" ? [`fontSize ${fontSize} at 3-8`] : []);
		expect(reply.warnings).toBeUndefined();
	});

	it("line breaks from another system are the ones Figma has", async () => {
		const t = await start();
		const layer = t.text("a\nb\nc");
		expect((await setText(t, layer, { text: "a\r\nb\r\nc" })).node).toMatchObject({ characters: "a\nb\nc", changed: [] });
		expect((await setText(t, layer, { text: "a\r\nb\r\nc!" })).node).toMatchObject({ characters: "a\nb\nc!", changed: ["text"] });
	});

	it("a text's own characters, given back, change nothing, whatever its line breaks", async () => {
		const t = await start();
		const layer = t.text("a\r\nb");
		layer.format(0, 1, { fontName: { family: "Inter", style: "Bold" } });
		expect((await setText(t, layer, { text: "a\r\nb" })).node).toMatchObject({ characters: "a\r\nb", changed: [] });
		expect(t.writes).toEqual([]);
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

	// Bold on top of a style: the part keeps the style's ID and has another font.
	it.each([["Bold", "Big "], ["Regular", "deal"]])("off the part that wasn't %s yet, while the rest keeps it", async (fontStyle, written) => {
		const t = await start();
		const { id } = t.style("Body");
		const layer = t.text("Big deal", { textStyleId: id }).format(4, 8, { fontName: inter("Bold") });
		const reply = await setText(t, layer, { text: "Big deal", fontStyle });
		const parts = layer.getStyledTextSegments(["textStyleId"]);
		expect(parts.filter((part) => part.textStyleId === "").map((part) => part.characters)).toEqual([written]);
		expect(reply.warnings).toEqual([`The text style "Body" (${id}) is gone from part of this text.`]);
	});

	it("off everything, when the parts had different fonts and the text is new", async () => {
		const t = await start();
		const { id } = t.style("Body");
		const layer = t.text("Big deal", { textStyleId: id }).format(4, 8, { fontName: inter("Bold") });
		const reply = await setText(t, layer, { text: "New", fontStyle: "Bold" });
		expect(reply.warnings).toEqual([`This layer no longer uses the text style "Body" (${id}).`]);
	});

	it("off an empty text", async () => {
		const t = await start();
		const { id } = t.style("Body");
		const reply = await setText(t, t.text("", { textStyleId: id }), { text: "", fontSize: 40 });
		expect(reply.warnings).toEqual([`This layer no longer uses the text style "Body" (${id}).`]);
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

describe("figma_set_text names a variable that a write takes off", () => {
	const said = (what: string, { id, name }: { id: string; name: string }) => `This text's ${what} no longer follows the variable "${name}" (${id}).`;

	it("the size's, on a new size, and the new text keeps the others", async () => {
		const t = await start();
		const [size, family] = [t.variable("Size/Body"), t.variable("Font/Body")];
		const layer = t.text("Label", { variables: { fontSize: size.id, fontFamily: family.id } });
		expect((await setText(t, layer, { text: "New", fontSize: 40 })).warnings).toEqual([said("size", size)]);
		expect(Object.keys(layer.boundVariables)).toEqual(["fontFamily"]);
	});

	it.each([
		[{ fontStyle: "Bold" }, ["font style", "font weight"]],
		[{ fontFamily: "Roboto" }, ["font family"]],
	])("the font's, on %j", async (args, lost) => {
		const t = await start();
		const bound = { "font family": t.variable("Font/Body"), "font style": t.variable("Style/Body"), "font weight": t.variable("Weight/Body") };
		const layer = t.text("Label", { variables: { fontFamily: bound["font family"].id, fontStyle: bound["font style"].id, fontWeight: bound["font weight"].id } });
		expect((await setText(t, layer, { text: "Label", ...args })).warnings).toEqual(lost.map((what) => said(what, bound[what as keyof typeof bound])));
	});

	it("off an empty text, and off a part that new text replaces", async () => {
		const t = await start();
		const size = t.variable("Size/Body");
		expect((await setText(t, t.text("", { variables: { fontSize: size.id } }), { text: "", fontSize: 40 })).warnings).toEqual([said("size", size)]);
		expect((await setText(t, t.text("Big deal").format(4, 8, { variables: { fontSize: size.id } }), { text: "New" })).warnings).toEqual([said("size", size)]);
	});

	it("none when it stays: the same size, or new text alone", async () => {
		const t = await start();
		const layer = t.text("Label", { variables: { fontSize: t.variable("Size/Body").id } });
		expect((await setText(t, layer, { text: "Label", fontSize: 10 })).warnings).toBeUndefined();
		expect((await setText(t, layer, { text: "New" })).warnings).toBeUndefined();
	});

	it("one that can't be read goes by its ID, and a failure after the write says it too", async () => {
		const t = await start();
		const layer = t.text("Label", { variables: { fontStyle: "VariableID:gone" } });
		t.figma.variables!.getVariableByIdAsync = async () => {
			throw new Error("no such library");
		};
		Object.defineProperty(layer, "characters", {
			get: () => "Label",
			set: () => {
				throw new Error("Figma said no");
			},
		});
		const { error } = await setText(t, layer, { text: "New", fontStyle: "Bold" });
		expect(error).toBe("Figma said no (The font had already changed, at least in part. This text's font style no longer follows the variable VariableID:gone.)");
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
			["a link", (layer) => layer.format(3, 5, { hyperlink: { type: "URL", value: "https://example.com" } })],
			["a list", (layer) => layer.format(3, 5, { listOptions: { type: "UNORDERED" } })],
			["a variable, with the same value", (layer, t) => layer.format(0, 5, { variables: { fontSize: t.variable("Size/Body").id } })],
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

describe("a text child's size (#82)", () => {
	const LONG = "x".repeat(60);
	const child = async (t: Started, properties: Record<string, unknown>) => {
		const reply = await t.call("figma_create_child", { parentId: t.frame().id, nodeType: "TEXT", properties: { text: LONG, ...properties } });
		return { reply, layer: (await t.figma.getNodeByIdAsync(reply.node.id)) as any };
	};

	it("a width and no height: that width, as tall as the text needs", async () => {
		const { reply, layer } = await child(await start(), { width: 120 });
		expect(reply.node.width).toBe(120);
		expect(reply.node.height).toBeGreaterThan(12);
		expect(layer.textAutoResize).toBe("HEIGHT");
		await layer.format(0, 1, { fontSize: 20 });
		expect(layer.height).toBeGreaterThan(reply.node.height);
	});

	it("neither: it hugs its text, as before", async () => {
		const { reply, layer } = await child(await start(), {});
		expect(layer.textAutoResize).toBe("WIDTH_AND_HEIGHT");
		expect(reply.node.height).toBe(12);
	});

	it.each([{ width: 120, height: 40 }, { width: 120, height: 12 }, { height: 40 }])("%j is a fixed box", async (size) => {
		const { reply, layer } = await child(await start(), size);
		expect(layer.textAutoResize).toBe("NONE");
		expect(reply.node).toMatchObject(size);
	});

	it("an empty one with only a width is made, and grows once it has text", async () => {
		const { reply, layer } = await child(await start(), { text: undefined, width: 120 });
		expect(reply).toMatchObject({ success: true, node: { width: 120, height: 12 } });
		expect(layer.textAutoResize).toBe("HEIGHT");
	});

	it("an empty one with only a height is as wide as other new layers, since no width at all would show no text later", async () => {
		const { reply, layer } = await child(await start(), { text: undefined, height: 40 });
		expect(reply).toMatchObject({ success: true, node: { width: 100, height: 40 } });
		expect(layer.textAutoResize).toBe("NONE");
	});

	it("other layers keep the size rules they had", async () => {
		const t = await start();
		const reply = await t.call("figma_create_child", { parentId: t.frame().id, nodeType: "RECTANGLE", properties: { width: 30 } });
		expect(reply.node).toMatchObject({ width: 30, height: 100 });
	});
});

describe("figma_resize_node without a height (#82)", () => {
	const LONG = "x".repeat(60);
	const resize = (t: Started, layer: { id: string }, args: Record<string, unknown>) => t.call("figma_resize_node", { nodeId: layer.id, ...args });

	it.each([true, false])("a layer keeps its height (withConstraints %s)", async (withConstraints) => {
		const t = await start();
		const layer = t.frame();
		const reply = await resize(t, layer, { width: 250, withConstraints });
		expect(layer.withConstraints).toBe(withConstraints);
		expect(reply).toMatchObject({ message: "Node resized to 250x100", node: { width: 250, height: 100 } });
		expect(reply.node.sizingChanged).toBeUndefined();
	});

	it("text that set its own height still does, and the reply has the real one", async () => {
		const t = await start();
		const layer = t.text(LONG);
		layer.auto = "HEIGHT";
		layer.resize(300, 12);
		const reply = await resize(t, layer, { width: 100 });
		expect(layer.textAutoResize).toBe("HEIGHT");
		expect(reply.node).toMatchObject({ width: 100, height: 36 });
		expect(reply.message).toBe("Node resized to 100x36");
	});

	it("text that set both: the width is now fixed, the height still follows, and the reply says so", async () => {
		const t = await start();
		const layer = t.text(LONG);
		const reply = await resize(t, layer, { width: 100 });
		expect(layer.textAutoResize).toBe("HEIGHT");
		expect(reply.node).toMatchObject({ width: 100, height: 36 });
		expect(reply.node.sizingChanged).toContainEqual({ mode: "textAutoResize", from: "WIDTH_AND_HEIGHT", to: "HEIGHT" });
	});

	it.each(["NONE", "TRUNCATE"])("text in a fixed box (%s) keeps its box", async (mode) => {
		const t = await start();
		const layer = t.text(LONG);
		layer.auto = mode;
		[layer.w, layer.h] = [300, 50];
		const reply = await resize(t, layer, { width: 100 });
		expect(layer.textAutoResize).toBe(mode);
		expect(reply.node).toMatchObject({ width: 100, height: 50 });
	});

	it("text whose sizing Figma changes in the resize still sets its own height", async () => {
		const t = await start();
		const layer = t.text(LONG);
		layer.auto = "HEIGHT";
		layer.resize(300, 12);
		const real = layer.resize.bind(layer);
		layer.resize = (w: number, h: number) => {
			real(w, h);
			layer.auto = "NONE";
		};
		expect((await resize(t, layer, { width: 100, withConstraints: false })).node).toMatchObject({ width: 100, height: 36 });
		expect(layer.textAutoResize).toBe("HEIGHT");
	});

	it("an empty text takes a width", async () => {
		const t = await start();
		const layer = t.text("");
		expect((await resize(t, layer, { width: 120 })).node).toMatchObject({ width: 120, height: 12 });
		expect(layer.textAutoResize).toBe("HEIGHT");
	});

	it("someone gives the text a fixed box while its font loads: it keeps that box", async () => {
		const t = await start();
		const layer = t.text(LONG);
		const load = t.figma.loadFontAsync;
		t.figma.loadFontAsync = async (font: unknown) => {
			await load(font);
			layer.auto = "NONE";
			[layer.w, layer.h] = [55, 40];
		};
		expect((await resize(t, layer, { width: 100 })).node).toMatchObject({ width: 100, height: 40 });
		expect(layer.textAutoResize).toBe("NONE");
	});

	it("someone gives the text another font while its own loads: nothing is changed", async () => {
		const t = await start();
		const layer = t.text(LONG);
		const load = t.figma.loadFontAsync;
		t.figma.loadFontAsync = async (font: unknown) => {
			await load(font);
			layer.format(0, 5, { fontName: { family: "Roboto", style: "Bold" } });
		};
		const reply = await resize(t, layer, { width: 100 });
		expect(reply).toMatchObject({ isError: true, error: expect.stringContaining("The text changed while this was getting ready, so nothing was changed. Try again.") });
		expect(t.writes).toEqual([]);
	});

	it("a layer that's 0 px high: the error says to give a height", async () => {
		const t = await start();
		const flat = t.frame();
		flat.h = 0;
		expect((await resize(t, flat, { width: 100 })).error).toMatch(/at least 0\.01.*The layer is 0 px high, so it needs a height too\.$/);
		// However Figma words it. Another error keeps to itself.
		for (const [said, reply] of [["Expected number to be at least 0.01", "Expected number to be at least 0.01. The layer"], ["The height is too small.", "The height is too small. The layer"], ["This layer is locked", "This layer is locked"]]) {
			flat.resize = flat.resizeWithoutConstraints = () => { throw new Error(said); };
			const { error } = await resize(t, flat, { width: 100 });
			expect(error).toContain(reply);
			expect(error.includes("0 px high")).toBe(reply.endsWith("The layer"));
		}
	});

	it("the text is deleted while its font loads: that's the error", async () => {
		const t = await start();
		const layer = t.text(LONG);
		const load = t.figma.loadFontAsync;
		t.figma.loadFontAsync = async (font: unknown) => {
			await load(font);
			layer.remove();
		};
		expect((await resize(t, layer, { width: 100 })).error).toContain(`Node ${layer.id} isn't on a page: it was deleted`);
		expect(t.writes).toEqual([]);
	});

	it("the size is set and the sizing isn't: the error says so", async () => {
		const t = await start();
		const layer = t.text(LONG);
		Object.defineProperty(layer, "textAutoResize", { get: () => "WIDTH_AND_HEIGHT", set: () => { throw new Error("Figma said no"); } });
		expect((await resize(t, layer, { width: 100 })).error).toMatch(/Figma said no \(The size had already changed, to 100 x \d+\.\)$/);
		// The reply goes out also when the size can't be read any more.
		Object.defineProperty(layer, "width", { get: () => { throw new Error("The node does not exist"); } });
		expect((await resize(t, layer, { width: 100 })).error).toMatch(/Figma said no \(The size had already changed\.\)$/);
	});

	it("a resize that Figma refuses leaves the text's sizing as it was", async () => {
		const t = await start();
		const layer = t.text(LONG);
		layer.resize = () => {
			throw new Error("in resize: This property cannot be overridden in an instance");
		};
		expect((await resize(t, layer, { width: 100 })).error).toContain("cannot be overridden");
		expect(layer.textAutoResize).toBe("WIDTH_AND_HEIGHT");
	});

	it.each(["WIDTH_AND_HEIGHT", "HEIGHT"])("text in a font this computer lacks (%s): refused before it changes", async (mode) => {
		const t = await start();
		const layer = t.text(LONG, { fontName: { family: "Gone Sans", style: "Regular" } });
		layer.auto = mode;
		const reply = await resize(t, layer, { width: 100 });
		expect(reply.error).toContain('"Gone Sans Regular" can\'t be loaded, so nothing was changed');
		expect(t.writes).toEqual([]);
	});

	it("Fill that became Fixed is in the reply", async () => {
		const t = await start();
		const layer = t.frame();
		layer.sizing.horizontal = "FILL";
		const reply = await resize(t, layer, { width: 250, height: 100 });
		expect(reply.node.sizingChanged).toEqual([{ mode: "layoutSizingHorizontal", from: "FILL", to: "FIXED" }]);
	});

	it("Hug that became Fixed on the other axis is in it too", async () => {
		const t = await start();
		const layer = t.frame();
		layer.sizing.vertical = "HUG";
		const reply = await resize(t, layer, { width: 100, height: 250 });
		expect(reply.node.sizingChanged).toEqual([{ mode: "layoutSizingVertical", from: "HUG", to: "FIXED" }]);
	});

	it.each([{ width: 250 }, { width: 250, height: 0 }])("a line, which is 0 high and has to stay so: %j", async (size) => {
		const t = await start();
		const line = t.frame();
		line.h = 0;
		line.resize = (w: number, h: number) => {
			if (h !== 0) throw new Error("in resize: A line's height must be 0");
			line.w = w;
		};
		expect((await resize(t, line, size)).node).toMatchObject({ width: 250, height: 0 });
	});

	it("a height of 0 on another layer isn't taken as no height", async () => {
		const t = await start();
		const reply = await resize(t, t.frame(), { width: 250, height: 0 });
		expect(reply.error).toContain('Property "height" failed validation');
		expect(reply.error).not.toContain("0 px high");
		expect(t.writes).toEqual([]);
	});
});
