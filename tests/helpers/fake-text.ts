/**
 * A model of Figma's text layers for figma_set_text, figma_create_child and
 * figma_resize_node: fonts, formatting per character, text styles and sizing.
 * From the field notes (text-ranges-and-geometry, nodes-layout-and-text) and
 * the typings. What's assumed says so.
 */
type Font = { family: string; style: string };
type Format = { fontName: Font; fontSize: number; textStyleId: string; bold?: string; variables?: Variables; hyperlink?: unknown; listOptions?: unknown };
/** The variable's ID by field. Measured (live check 3): a write takes the ones off that set what it changes. */
type Variables = Partial<Record<"fontSize" | "fontFamily" | "fontStyle" | "fontWeight", string>>;

/** What's left of a part's variables when it gets another font or size. */
function without(format: Format, next: Partial<Format>): Variables | undefined {
	const { fontSize, fontFamily, fontStyle, fontWeight } = format.variables ?? {};
	const { fontName } = next;
	const left = {
		...(fontSize && next.fontSize === undefined && { fontSize }),
		...(fontFamily && (!fontName || fontName.family === format.fontName.family) && { fontFamily }),
		...(fontStyle && (!fontName || fontName.style === format.fontName.style) && { fontStyle }),
		...(fontWeight && (!fontName || fontName.style === format.fontName.style) && { fontWeight }),
	};
	return Object.keys(left).length ? left : undefined;
}

/** Assumed: a size is a 32-bit number, as measured for opacity, which reads 0.4 as 0.4000000059604645. */
const stored = (format: Format): Format => ({ ...format, fontSize: Math.fround(format.fontSize) });

export const INTER = ["Thin", "Regular", "Medium", "Semi Bold", "Bold", "Bold Italic"];

export function fakeText() {
	const mixed = Symbol("mixed");
	const nodes = new Map<string, any>();
	const fonts: Record<string, string[]> = { Inter: INTER, Roboto: ["Regular", "Bold"], Pacifico: ["Regular"], "Avenir Next": ["Book", "Demi Bold"] };
	const styles = new Map<string, { id: string; name: string; type: string }>();
	const variables = new Map<string, { id: string; name: string }>();
	const loaded = new Set<string>();
	/** Every write to a layer, in order. */
	const writes: string[] = [];
	let lastId = 0;
	const key = (font: Font) => `${font.family}/${font.style}`;

	class Layer {
		readonly id = `1:${++lastId}`;
		removed = false;
		parent: any = null;
		children?: Layer[];
		visible = true;
		opacity = 1;
		x = 0;
		y = 0;
		fills: unknown = [];
		w = 100;
		h = 100;
		sizing: Record<string, string> = { horizontal: "FIXED", vertical: "FIXED" };
		constructor(readonly type: string, public name: string) {
			nodes.set(this.id, this);
			if (type === "FRAME" || type === "PAGE") this.children = [];
		}
		get width() { return this.w; }
		get height() { return this.h; }
		get layoutSizingHorizontal() { return this.sizing.horizontal; }
		get layoutSizingVertical() { return this.sizing.vertical; }
		resize(width: number, height: number) {
			for (const [side, value] of Object.entries({ width, height })) {
				if (value === undefined) throw new Error(`in resize: Property "${side}" failed validation: Required value missing`);
				if (!(value >= 0.01)) throw new Error(`in resize: Property "${side}" failed validation: Expected number to be at least 0.01`);
			}
			writes.push(`resize ${width}x${height}`);
			this.withConstraints = true;
			if (width !== this.w) this.sizing.horizontal = "FIXED";
			// Assumed: the same for a height that changes. Only the width was measured.
			if (height !== this.h) this.sizing.vertical = "FIXED";
			this.w = width;
			this.h = height;
		}
		/** Which of the two was called last. The model has no constraints. Assumed: both change the sizing the same way. */
		withConstraints?: boolean;
		resizeWithoutConstraints(width: number, height: number) {
			this.resize(width, height);
			this.withConstraints = false;
		}
		appendChild(child: Layer) {
			child.leave();
			child.parent = this;
			this.children!.push(child);
		}
		leave() { if (this.parent) this.parent.children = this.parent.children.filter((c: Layer) => c !== this); }
		remove() {
			this.leave();
			this.removed = true;
		}
	}

	/** The width of a character is half its size, and a line is 1.2 times as high. */
	class Text extends Layer {
		text = "";
		/** One for each character. An empty text has the one it will use. */
		formats: Format[] = [{ fontName: { family: "Inter", style: "Regular" }, fontSize: 10, textStyleId: "" }];
		auto = "WIDTH_AND_HEIGHT";
		constructor(name: string) {
			super("TEXT", name);
			this.settle();
		}
		private one<K extends keyof Format>(field: K): Format[K] | symbol {
			const [first] = this.formats;
			return this.formats.every((f) => JSON.stringify(f[field]) === JSON.stringify(first[field])) ? first[field] : mixed;
		}
		private needsFonts(what: string) {
			for (const { fontName } of this.formats) {
				if (!loaded.has(key(fontName))) throw new Error(`in ${what}: Cannot write to node with unloaded font "${fontName.family} ${fontName.style}". Please call figma.loadFontAsync({ family: "${fontName.family}", style: "${fontName.style}" }) and await the returned promise first.`);
			}
		}
		/** What the text needs, by its sizing. */
		settle() {
			const size = Math.max(...this.formats.map((f) => f.fontSize));
			const natural = this.text.length * size * 0.5;
			if (this.auto === "WIDTH_AND_HEIGHT") [this.w, this.h] = [natural, size * 1.2];
			if (this.auto === "HEIGHT") this.h = (natural === 0 ? 1 : Math.ceil(natural / this.w)) * size * 1.2;
		}
		get width() { return this.w; }
		get height() { return this.h; }
		get hasMissingFont() { return this.formats.some(({ fontName }) => !fonts[fontName.family]?.includes(fontName.style)); }
		get characters() { return this.text; }
		set characters(value: string) {
			this.needsFonts("set_characters");
			writes.push(`characters ${JSON.stringify(value)}`);
			// The typings: "will reset styles applied to character ranges". Assumed: to the first one's.
			this.formats = Array.from({ length: Math.max(1, value.length) }, () => ({ ...this.formats[0], bold: undefined }));
			this.text = value;
			this.settle();
		}
		get fontName() { return this.one("fontName"); }
		set fontName(value: any) {
			if (!loaded.has(key(value))) throw new Error(`in set_fontName: Cannot use unloaded font "${value.family} ${value.style}"`);
			writes.push(`fontName ${key(value)}`);
			// Also when the value is the style's own.
			this.formats = this.formats.map((f) => ({ ...f, fontName: { family: value.family, style: value.style }, textStyleId: "", variables: without(f, { fontName: value }) }));
			this.settle();
		}
		get fontSize() { return this.one("fontSize"); }
		set fontSize(value: any) {
			this.needsFonts("set_fontSize");
			if (!(value >= 1)) throw new Error('in set_fontSize: Property "fontSize" failed validation: Expected number to be at least 1');
			writes.push(`fontSize ${value}`);
			this.formats = this.formats.map((f) => ({ ...f, fontSize: Math.fround(value), textStyleId: "", variables: without(f, { fontSize: value }) }));
			this.settle();
		}
		/** Measured: a range setter takes the style off its range, even when the value is the style's own. */
		private range(field: "fontName" | "fontSize", start: number, end: number, value: any) {
			if (start >= end || end > this.text.length) throw new Error(`in setRange: bad range ${start}-${end}`);
			writes.push(`${field} ${field === "fontName" ? key(value) : value} at ${start}-${end}`);
			this.formats = this.formats.map((f, i) => (i >= start && i < end ? { ...f, variables: without(f, { [field]: value }) } : f));
			this.format(start, end, { [field]: value, textStyleId: "" });
		}
		setRangeFontName(start: number, end: number, value: Font) {
			if (!loaded.has(key(value))) throw new Error(`in setRangeFontName: Cannot use unloaded font "${value.family} ${value.style}"`);
			this.range("fontName", start, end, { family: value.family, style: value.style });
		}
		setRangeFontSize(start: number, end: number, value: number) {
			this.needsFonts("setRangeFontSize");
			if (!(value >= 1)) throw new Error('in setRangeFontSize: Property "fontSize" failed validation: Expected number to be at least 1');
			this.range("fontSize", start, end, value);
		}
		get textStyleId() { return this.one("textStyleId"); }
		/** Each field's variables, in the order the text has them. */
		get boundVariables() {
			const bound: Record<string, Array<{ type: string; id: string }>> = {};
			for (const { variables: ofPart = {} } of this.formats) {
				for (const [field, id] of Object.entries(ofPart)) {
					const list = (bound[field] ??= []);
					if (!list.some((alias) => alias.id === id)) list.push({ type: "VARIABLE_ALIAS", id });
				}
			}
			return bound;
		}
		get textAutoResize() { return this.auto; }
		set textAutoResize(value: string) {
			this.needsFonts("set_textAutoResize");
			writes.push(`textAutoResize ${value}`);
			this.auto = value;
			this.settle();
		}
		resize(width: number, height: number) {
			const heightChanges = height !== this.h;
			super.resize(width, height);
			if (this.auto === "WIDTH_AND_HEIGHT" || heightChanges) this.auto = "NONE";
			if (!this.hasMissingFont) this.settle();
		}
		getStyledTextSegments(fields: Array<keyof Format>) {
			const segments: any[] = [];
			// By UTF-16 code unit, as Figma's offsets are: an emoji has two.
			this.text.split("").forEach((character, i) => {
				const values = Object.fromEntries(fields.map((field) => [field, this.formats[i][field]]));
				const last = segments.at(-1);
				if (last && fields.every((field) => JSON.stringify(last[field]) === JSON.stringify(values[field]))) {
					last.characters += character;
					last.end = i + 1;
				} else segments.push({ characters: character, start: i, end: i + 1, ...values });
			});
			return segments;
		}
		getRangeAllFontNames(start: number, end: number) {
			if (start >= end) throw new Error("in getRangeAllFontNames: Empty range selected. 'end' must be greater than 'start'");
			return this.formats.slice(start, end).map((f) => f.fontName);
		}
		/** For a test: gives some characters another format, or a style. */
		format(start: number, end: number, change: Partial<Format>) {
			this.formats = this.formats.map((f, i) => (i >= start && i < end ? stored({ ...f, ...change }) : f));
			this.settle();
			return this;
		}
	}

	const page: any = new Layer("PAGE", "Page 1");
	page.loadAsync = async () => {};
	page.selection = [];
	const put = (layer: any, parent = page) => {
		parent.appendChild(layer);
		return layer;
	};
	const figma = {
		mixed,
		root: { id: "0:0", type: "DOCUMENT", name: "Test file", children: [page] },
		currentPage: page,
		getNodeByIdAsync: async (id: string) => {
			const node = nodes.get(id);
			return node && !node.removed ? node : null;
		},
		getStyleByIdAsync: async (id: string) => styles.get(id) ?? null,
		variables: { getVariableByIdAsync: async (id: string) => variables.get(id) ?? null },
		listAvailableFontsAsync: async () => Object.entries(fonts).flatMap(([family, all]) => all.map((style) => ({ fontName: { family, style } }))),
		loadFontAsync: async (font: Font) => {
			if (!fonts[font.family]?.includes(font.style)) throw new Error(`in loadFontAsync: The font "${font.family} ${font.style}" could not be loaded`);
			loaded.add(key(font));
		},
		createText: () => put(new Text("Text")),
		createFrame: () => put(new Layer("FRAME", "Frame")),
		createRectangle: () => put(new Layer("RECTANGLE", "Rectangle")),
	};
	page.parent = figma.root;
	return {
		figma,
		page,
		mixed,
		fonts,
		writes,
		style: (name: string) => {
			const style = { id: `S:${++lastId},`, name, type: "TEXT" };
			styles.set(style.id, style);
			return style;
		},
		variable: (name: string) => {
			const variable = { id: `VariableID:${++lastId}:1`, name };
			variables.set(variable.id, variable);
			return variable;
		},
		/** A text layer in one format, with its fonts not loaded yet. */
		text: (characters: string, format: Partial<Format> = {}, parent = page) => {
			const layer = new Text("Label");
			layer.text = characters;
			layer.formats = Array.from({ length: Math.max(1, characters.length) }, () => stored({ ...layer.formats[0], ...format }));
			layer.settle();
			return put(layer, parent) as Text;
		},
		frame: (parent = page) => put(new Layer("FRAME", "Row"), parent) as Layer,
	};
}
