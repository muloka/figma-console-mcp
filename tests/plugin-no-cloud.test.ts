/**
 * #29: the plugin has no cloud pairing. It talks to the local server only,
 * and its manifest allows localhost and nothing else.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_WS_PORT, PORT_RANGE_SIZE } from "../src/core/port-discovery";

const PLUGIN_DIR = join(__dirname, "..", "figma-desktop-bridge");
const read = (name: string): string => readFileSync(join(PLUGIN_DIR, name), "utf8");
const manifest = JSON.parse(read("manifest.json"));

describe("#29 plugin has no cloud pairing", () => {
	it("the manifest allows localhost only", () => {
		const domains: string[] = [
			...manifest.networkAccess.allowedDomains,
			...manifest.networkAccess.devAllowedDomains,
		];
		expect(domains.length).toBeGreaterThan(0);
		for (const d of domains) {
			expect(d).toMatch(/^(http|ws):\/\/localhost:\d+$/);
		}
	});

	it("the manifest lists exactly the server's port range", () => {
		const ports = Array.from({ length: PORT_RANGE_SIZE }, (_, i) => DEFAULT_WS_PORT + i);
		const expected = [
			...ports.map((p) => `http://localhost:${p}`),
			...ports.map((p) => `ws://localhost:${p}`),
		];
		expect(manifest.networkAccess.allowedDomains).toEqual(expected);
		expect(manifest.networkAccess.devAllowedDomains).toEqual(expected);
	});

	it("the manifest's reasoning names only the local server", () => {
		expect(manifest.networkAccess.reasoning).toBe(
			"Connects to the local MCP server via WebSocket (port range 9223-9232 for multi-instance).",
		);
	});

	it("no cloud code in the plugin", () => {
		for (const name of ["code.js", "ui.html", "manifest.json"]) {
			const text = read(name);
			expect({ name, cloud: /cloud/i.test(text) }).toEqual({ name, cloud: false });
			expect({ name, southleft: /southleft/i.test(text) }).toEqual({ name, southleft: false });
		}
	});

	it("the plugin stores only the window setting", () => {
		const code = read("code.js");
		expect(code).toContain("clientStorage.");
		const calls = [...code.matchAll(/clientStorage\.(\w+)Async\(\s*([^,)]*)/g)];
		expect(calls.length).toBeGreaterThan(0);
		for (const [, method, key] of calls) {
			expect({ method, key: key.trim() }).toEqual({ method, key: "'uiMinimized'" });
		}
		// No clientStorage use outside those calls (say, a key passed by variable).
		expect(code.split("clientStorage.").length - 1).toBe(calls.length);
	});
});
