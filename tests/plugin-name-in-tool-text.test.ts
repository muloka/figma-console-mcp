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

describe("runtime replies that send a person to the plugin", () => {
	it("the not-connected error names both the new and the old plugin", async () => {
		const { FigmaWebSocketServer } = await import("../src/core/websocket-server");
		const server: any = Object.create(FigmaWebSocketServer.prototype);
		server._heldPin = null;
		server._activeFileKey = null;
		server.clients = new Map();
		await expect(server.sendCommand("PING")).rejects.toThrow(
			new RegExp(`${PLUGIN_NAME}.*${OLD_PLUGIN_NAME}`.replace(/[()]/g, "\\$&")),
		);
		server._activeFileKey = "k";
		await expect(server.sendCommand("PING")).rejects.toThrow(OLD_PLUGIN_NAME);
		await expect(server.sendCommand("PING")).rejects.toThrow(PLUGIN_NAME);
	});
});
