import { readFileSync } from "node:fs";
import { join } from "node:path";
import { OLD_PLUGIN_NAME, PLUGIN_NAME } from "../src/core/plugin-name";

const baseline = readFileSync(join(__dirname, "snapshots", "tools-list.baseline.json"), "utf8");

describe("plugin name in tool text", () => {
	it("tool text names the old plugin only as formerly", () => {
		const withoutFormerly = baseline.split(`(formerly ${OLD_PLUGIN_NAME})`).join("");
		expect(withoutFormerly).not.toContain("Desktop Bridge");
	});

	it("tool text names the new plugin", () => {
		expect(baseline).toContain(PLUGIN_NAME);
	});
});
