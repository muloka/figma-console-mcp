/**
 * The plugin's metadata-change entries (#36): a description change carries its
 * Markdown, and annotations keep their shape.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sliceSection } from "./helpers/plugin-sections";

const codeJs = readFileSync(join(__dirname, "..", "figma-desktop-bridge", "code.js"), "utf8");

function entriesFor(change: unknown): Array<Record<string, unknown>> {
	const run = new Function("change", sliceSection(codeJs, "metadata-change") + "\nreturn metadataEntriesFor(change);");
	return run(change);
}

const node = (extra: Record<string, unknown> = {}) => ({
	id: "1:2",
	name: "Button",
	type: "COMPONENT",
	removed: false,
	description: "See Docs",
	descriptionMarkdown: "[See Docs](https://example.com)",
	...extra,
});

describe("metadataEntriesFor", () => {
	it("a description change records both fields", () => {
		const entries = entriesFor({ type: "PROPERTY_CHANGE", node: node(), properties: ["description"] });
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({
			node_id: "1:2",
			node_name: "Button",
			node_type: "COMPONENT",
			field: "description",
			new_value: "See Docs",
			new_value_markdown: "[See Docs](https://example.com)",
		});
	});

	it("both names give one entry", () => {
		const entries = entriesFor({
			type: "PROPERTY_CHANGE",
			node: node(),
			properties: ["description", "descriptionMarkdown"],
		});
		expect(entries).toHaveLength(1);
	});

	it("a cleared description keeps an empty Markdown", () => {
		const entries = entriesFor({
			type: "PROPERTY_CHANGE",
			node: node({ description: "", descriptionMarkdown: "" }),
			properties: ["description", "descriptionMarkdown"],
		});
		expect(entries).toHaveLength(1);
		expect(entries[0]).toHaveProperty("new_value", "");
		expect(entries[0]).toHaveProperty("new_value_markdown", "");
	});

	it("no Markdown field, no key", () => {
		const entries = entriesFor({
			type: "PROPERTY_CHANGE",
			node: node({ descriptionMarkdown: undefined }),
			properties: ["description"],
		});
		expect(entries).toHaveLength(1);
		expect("new_value_markdown" in entries[0]).toBe(false);
	});

	it("a removed node records nothing", () => {
		const removed = new Proxy(
			{},
			{
				get(_t, prop) {
					if (prop === "removed") return true;
					throw new Error(`read of ${String(prop)} on a removed node`);
				},
			},
		);
		expect(entriesFor({ type: "PROPERTY_CHANGE", node: removed, properties: ["description", "annotations"] })).toEqual([]);
	});

	it("annotations keep their shape", () => {
		const entries = entriesFor({
			type: "PROPERTY_CHANGE",
			node: node({
				annotations: [
					{ label: "Use for hero", labelMarkdown: "**Use** for hero", categoryId: "c1", properties: [{ type: "fills" }], extra: 1 },
					{ properties: undefined },
				],
			}),
			properties: ["annotations"],
		});
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({ field: "annotations" });
		expect(entries[0].new_value).toEqual([
			{ label: "Use for hero", labelMarkdown: "**Use** for hero", categoryId: "c1", properties: [{ type: "fills" }] },
			{ label: null, labelMarkdown: null, categoryId: null, properties: [] },
		]);
		expect("new_value_markdown" in entries[0]).toBe(false);
	});

	it("other changes record nothing", () => {
		expect(entriesFor({ type: "CREATE", node: node(), properties: ["description"] })).toEqual([]);
		expect(entriesFor({ type: "PROPERTY_CHANGE", node: node() })).toEqual([]);
	});

	it("the listener uses it", () => {
		const at = codeJs.indexOf("figma.on('documentchange'");
		expect(at).toBeGreaterThan(-1);
		const end = codeJs.indexOf("figma.on('currentpagechange'", at);
		expect(end).toBeGreaterThan(at);
		const listener = codeJs.slice(at, end);
		expect(listener).toContain("metadataEntriesFor(");
		expect(listener).not.toContain("change.node[prop]");
	});
});
