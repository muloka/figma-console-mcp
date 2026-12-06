import { mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readRelayRecord, relayRecordPath, rememberConnectedRelay, startState } from "../src/core/relay-record";

const home = () => mkdtempSync(join(tmpdir(), "fcm-relay-"));

describe("the Toko Relay record", () => {
	it("lives in ~/.figma-console-mcp/toko-relay-seen.json", () => {
		expect(relayRecordPath("/h")).toBe(join("/h", ".figma-console-mcp", "toko-relay-seen.json"));
	});

	it("is null when nothing has connected yet", () => {
		expect(readRelayRecord(home())).toBeNull();
	});

	it("keeps both numbers a connection reports, under the names it sends them", () => {
		const h = home();
		rememberConnectedRelay({ pluginVersion: "1.36.0", forkPluginRevision: 3 }, h);
		expect(JSON.parse(readFileSync(relayRecordPath(h), "utf8"))).toEqual({ pluginVersion: "1.36.0", forkPluginRevision: 3 });
		expect(readRelayRecord(h)).toEqual({ pluginVersion: "1.36.0", forkPluginRevision: 3 });
	});

	it("writes nothing for a connection without a version", () => {
		for (const pluginVersion of [undefined, null, ""]) {
			const h = home();
			rememberConnectedRelay({ pluginVersion, forkPluginRevision: 3 }, h);
			expect(existsSync(relayRecordPath(h))).toBe(false);
		}
	});

	it("stores a missing or malformed revision as null", () => {
		for (const forkPluginRevision of [undefined, null, -1, 2.5]) {
			const h = home();
			rememberConnectedRelay({ pluginVersion: "1.36.0", forkPluginRevision }, h);
			expect(readRelayRecord(h)).toEqual({ pluginVersion: "1.36.0", forkPluginRevision: null });
		}
	});

	it("leaves the file alone when the numbers haven't changed", () => {
		const h = home();
		rememberConnectedRelay({ pluginVersion: "1.36.0", forkPluginRevision: 3 }, h);
		utimesSync(relayRecordPath(h), 0, 0);
		rememberConnectedRelay({ pluginVersion: "1.36.0", forkPluginRevision: 3 }, h);
		expect(statSync(relayRecordPath(h)).mtimeMs).toBe(0);
		rememberConnectedRelay({ pluginVersion: "1.36.0", forkPluginRevision: 4 }, h);
		expect(readRelayRecord(h)).toEqual({ pluginVersion: "1.36.0", forkPluginRevision: 4 });
	});

	it("reads a malformed or half-written file as null", () => {
		for (const body of ["{", "[]", "null", '{"pluginVersion":5,"forkPluginRevision":3}', '{"pluginVersion":"1.36.0","forkPluginRevision":"3"}', '{"pluginVersion":"","forkPluginRevision":3}']) {
			const h = home();
			mkdirSync(dirname(relayRecordPath(h)), { recursive: true });
			writeFileSync(relayRecordPath(h), body);
			expect(readRelayRecord(h)).toBeNull();
		}
	});

	it("ignores a home folder it can't write to", () => {
		const notADir = join(home(), "file");
		writeFileSync(notADir, "");
		expect(() => rememberConnectedRelay({ pluginVersion: "1.36.0", forkPluginRevision: 3 }, notADir)).not.toThrow();
	});
});

describe("startState", () => {
	it("is first with no record", () => {
		expect(startState(null, "1.36.0", 3)).toBe("first");
	});
	it("is update when the recorded revision or version is older", () => {
		expect(startState({ pluginVersion: "1.36.0", forkPluginRevision: 2 }, "1.36.0", 3)).toBe("update");
		expect(startState({ pluginVersion: "1.35.0", forkPluginRevision: 9 }, "1.36.0", 3)).toBe("update");
		expect(startState({ pluginVersion: "1.36.0", forkPluginRevision: null }, "1.36.0", 3)).toBe("update");
	});
	it("is current when the record matches or is newer", () => {
		expect(startState({ pluginVersion: "1.36.0", forkPluginRevision: 3 }, "1.36.0", 3)).toBe("current");
		expect(startState({ pluginVersion: "1.36.0", forkPluginRevision: 4 }, "1.36.0", 3)).toBe("current");
	});
});
