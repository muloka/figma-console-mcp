import { readFileSync } from "node:fs";
import { join } from "node:path";
import { IS_DELETED_NODE_SOURCE } from "../src/core/deleted-node-script";
import { sliceSection } from "./helpers/plugin-sections";

const collapse = (s: string) => s.replace(/\s+/g, " ").trim();

describe("IS_DELETED_NODE_SOURCE", () => {
	it("the server's copy matches the plugin's", () => {
		const codeJs = readFileSync(join(__dirname, "..", "figma-desktop-bridge", "code.js"), "utf8");
		expect(collapse(sliceSection(codeJs, "live-node", "code.js"))).toContain(collapse(IS_DELETED_NODE_SOURCE));
	});
});
