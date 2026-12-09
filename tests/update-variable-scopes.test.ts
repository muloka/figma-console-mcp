/**
 * UPDATE_VARIABLE takes optional `scopes`, alone or with a value. These tests
 * follow them from the connector through the ui.html relay to the code.js
 * handler, so a later server can send them without a new plugin revision.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WebSocketConnector } from "../src/core/websocket-connector";
import { runHandler } from "./helpers/plugin-handlers";
import { uiSection } from "./helpers/plugin-sections";

const uiHtml = readFileSync(join(__dirname, "..", "figma-desktop-bridge", "ui.html"), "utf8");

async function connectorParams(...args: [string, string | undefined, any, string[]?]) {
	const calls: Array<[string, any]> = [];
	const fakeServer = {
		sendCommand: async (method: string, params: any) => {
			calls.push([method, params]);
			return { success: true };
		},
	};
	await new WebSocketConnector(fakeServer as any).updateVariable(...args);
	expect(calls[0][0]).toBe("UPDATE_VARIABLE");
	return calls[0][1];
}

async function relayMessage(wire: any): Promise<any> {
	const entryStart = uiHtml.indexOf("'UPDATE_VARIABLE': function(params)");
	expect(entryStart).toBeGreaterThan(-1);
	const entry = uiHtml.slice(entryStart, uiHtml.indexOf("\n", entryStart)).replace(/,\s*$/, "");
	const posted: any[] = [];
	const window: Record<string, any> = { __figmaPendingRequests: new Map() };
	const parent = { postMessage: (m: any) => posted.push(m.pluginMessage) };
	const table = new Function(
		"window",
		"parent",
		"console",
		"setTimeout",
		"let requestIdCounter = 0;\n" +
			uiSection("send-plugin-command") +
			"\n" +
			uiSection("update-variable") +
			"\nreturn {" +
			entry +
			"};",
	)(window, parent, { log: () => {}, error: () => {}, warn: () => {} }, () => 0);
	// the request never gets a reply, so don't await it
	void table.UPDATE_VARIABLE(wire);
	expect(posted).toHaveLength(1);
	return posted[0];
}

function fakeVariable(over: Record<string, unknown> = {}) {
	return { id: "VariableID:1:1", resolvedType: "COLOR", scopes: [] as string[], setValueForMode: jest.fn(), ...over } as any;
}

async function handler(variable: any, msg: Record<string, unknown>, extraGlobals: Record<string, unknown> = {}) {
	const sent = await runHandler("UPDATE_VARIABLE", {
		msg: { variableId: "VariableID:1:1", ...msg },
		figma: { variables: { getVariableByIdAsync: async () => variable } },
		sections: [],
		globals: { hexToFigmaRGB: (v: unknown) => ({ hex: v }), serializeVariable: (v: any) => ({ scopes: v.scopes }), ...extraGlobals },
	});
	expect(sent).toHaveLength(1);
	return sent[0];
}

describe("UPDATE_VARIABLE scopes, the whole path", () => {
	it("scopes travel from the connector to the handler", async () => {
		const params = await connectorParams("VariableID:1:1", "1:0", "#ff0000", ["ALL_FILLS"]);
		const wire = JSON.parse(JSON.stringify(params));
		const message = await relayMessage(wire);
		const variable = fakeVariable();
		const reply = await handler(variable, message);
		expect(reply.success).toBe(true);
		expect(variable.scopes).toEqual(["ALL_FILLS"]);
		expect(variable.setValueForMode).toHaveBeenCalledTimes(1);
	});

	it("no scopes, exactly today's payload", async () => {
		const params = await connectorParams("VariableID:1:1", "1:0", "#ff0000");
		expect(params).toStrictEqual({ variableId: "VariableID:1:1", modeId: "1:0", value: "#ff0000" });
		const message = await relayMessage(JSON.parse(JSON.stringify(params)));
		expect("scopes" in message).toBe(false);
	});
});

describe("UPDATE_VARIABLE scopes, the handler", () => {
	it("scopes without a value sets only scopes", async () => {
		const variable = fakeVariable();
		const reply = await handler(variable, { scopes: ["ALL_FILLS"] });
		expect(reply.success).toBe(true);
		expect(variable.scopes).toEqual(["ALL_FILLS"]);
		expect(variable.setValueForMode).not.toHaveBeenCalled();
	});

	it("both set both", async () => {
		const variable = fakeVariable();
		const reply = await handler(variable, { modeId: "1:0", value: "#ff0000", scopes: ["ALL_FILLS"] });
		expect(reply.success).toBe(true);
		expect(variable.scopes).toEqual(["ALL_FILLS"]);
		expect(variable.setValueForMode).toHaveBeenCalledWith("1:0", { hex: "#ff0000" });
	});

	it("a value write that throws puts the old scopes back", async () => {
		const variable = fakeVariable({ scopes: ["ALL_SCOPES"] });
		let during: string[] = [];
		variable.setValueForMode = jest.fn(() => {
			during = variable.scopes.slice();
			throw new Error("Invalid value");
		});
		const reply = await handler(variable, { modeId: "1:0", value: "#ff0000", scopes: ["ALL_FILLS"] });
		expect(during).toEqual(["ALL_FILLS"]);
		expect(variable.scopes).toEqual(["ALL_SCOPES"]);
		expect(reply.success).toBe(false);
		expect(reply.error).toBe("Invalid value");
	});

	it("a value conversion that throws puts the old scopes back", async () => {
		const variable = fakeVariable({ scopes: ["ALL_SCOPES"] });
		const reply = await handler(variable, { modeId: "1:0", value: "#ff0000", scopes: ["ALL_FILLS"] }, {
			hexToFigmaRGB: () => {
				throw new Error("Bad hex");
			},
		});
		expect(variable.scopes).toEqual(["ALL_SCOPES"]);
		expect(variable.setValueForMode).not.toHaveBeenCalled();
		expect(reply.success).toBe(false);
		expect(reply.error).toBe("Bad hex");
	});

	it("a restore that throws does not replace the value write's error", async () => {
		let stored: string[] = ["ALL_SCOPES"];
		let assignments = 0;
		const variable = fakeVariable();
		Object.defineProperty(variable, "scopes", {
			get: () => stored,
			set: (v: string[]) => {
				assignments++;
				if (assignments === 2) throw new Error("Restore failed");
				stored = v;
			},
		});
		variable.setValueForMode = jest.fn(() => {
			throw new Error("Invalid value");
		});
		const reply = await handler(variable, { modeId: "1:0", value: "#ff0000", scopes: ["ALL_FILLS"] });
		expect(assignments).toBe(2);
		expect(reply.success).toBe(false);
		expect(reply.error).toBe("Invalid value");
	});

	it.each([
		["modeId without value is refused", { modeId: "1:0" }, "modeId and value must be given together"],
		["value without modeId is refused", { value: "#ff0000" }, "modeId and value must be given together"],
		["nothing to update is refused", {}, "Nothing to update: give modeId and value, scopes, or both"],
		["scopes must be an array", { scopes: "ALL_FILLS" }, "scopes must be an array of scope names"],
	])("%s", async (_name, msg, error) => {
		const variable = fakeVariable();
		const reply = await handler(variable, msg);
		expect(reply.success).toBe(false);
		expect(reply.error).toBe(error);
		expect(variable.setValueForMode).not.toHaveBeenCalled();
		expect(variable.scopes).toEqual([]);
	});

	it.each([
		["FLOAT", 0],
		["BOOLEAN", false],
		["STRING", ""],
	])("falsy values are values (%s)", async (resolvedType, value) => {
		const variable = fakeVariable({ resolvedType });
		const reply = await handler(variable, { modeId: "1:0", value });
		expect(reply.success).toBe(true);
		expect(variable.setValueForMode).toHaveBeenCalledWith("1:0", value);
	});
});
