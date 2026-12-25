/**
 * figma_get_text_styles: the one tool of src/core/text-style-tools.ts. It reads
 * a file's local text styles through the plugin's GET_TEXT_STYLES.
 */
import { registerTextStyleTools } from "../src/core/text-style-tools";
import { asRegisterTool } from "./helpers/as-register-tool";

function setup(getTextStyles: () => Promise<unknown>) {
	const tools: Record<string, { description: string; schema: any; handler: (args: any) => Promise<any> }> = {};
	const server = {
		registerTool: asRegisterTool((name, description, schema, handler) => {
			tools[name] = { description, schema, handler };
		}),
	};
	const askedFor: Array<string | undefined> = [];
	const getDesktopConnector = async (fileKey?: string) => {
		askedFor.push(fileKey);
		return { getTextStyles };
	};
	registerTextStyleTools(server as any, getDesktopConnector);
	return { tools, askedFor };
}

const parse = (reply: any) => JSON.parse(reply.content[0].text);

describe("figma_get_text_styles", () => {
	it("is the only tool registered, and takes fileKey", () => {
		const { tools } = setup(async () => ({ success: true }));
		expect(Object.keys(tools)).toEqual(["figma_get_text_styles"]);
		expect(Object.keys(tools.figma_get_text_styles.schema)).toEqual(["fileKey"]);
	});

	it("sends people to the setter that works under dynamic-page (#90)", () => {
		const { description } = setup(async () => ({ success: true })).tools.figma_get_text_styles;
		expect(description).toContain("node.setTextStyleIdAsync(id)");
		expect(description).not.toContain("setting textStyleId");
	});

	it("reads the file its fileKey names, and returns the plugin's reply", async () => {
		const styles = { success: true, data: { styles: [{ id: "S:1", name: "Body", fontSize: 16 }] } };
		const { tools, askedFor } = setup(async () => styles);
		const reply = await tools.figma_get_text_styles.handler({ fileKey: "K" });
		expect(askedFor).toEqual(["K"]);
		expect(parse(reply)).toEqual(styles);
		expect(reply).not.toHaveProperty("isError");
	});

	it("flags a reply that says it failed, and keeps its error", async () => {
		const { tools } = setup(async () => ({ success: false, error: "boom" }));
		const reply = await tools.figma_get_text_styles.handler({});
		expect(reply.isError).toBe(true);
		expect(parse(reply)).toEqual({ success: false, error: "boom" });
	});

	it("turns a thrown string into an error reply", async () => {
		const { tools } = setup(() => Promise.reject("raw"));
		const reply = await tools.figma_get_text_styles.handler({});
		expect(reply.isError).toBe(true);
		expect(parse(reply)).toEqual({ error: "raw" });
	});
});
