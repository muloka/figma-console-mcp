/**
 * The server owns the token-misuse word lists and sends them with every lint
 * call: resolveTokenRoles, the figma_lint_design tool, and the path through
 * the connector and the ui.html relay.
 */
import { asRegisterTool } from "./helpers/as-register-tool";
import { registerWriteTools } from "../src/core/write-tools";
import { DEFAULT_TOKEN_ROLES, hasOwnTokenRoles, resolveTokenRoles, type TokenRoles } from "../src/core/token-roles";
import { WebSocketConnector } from "../src/core/websocket-connector";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { uiSection } from "./helpers/plugin-sections";

const DEFAULTS: TokenRoles = {
	background: ["bg", "background", "surface", "container"],
	foreground: ["text", "fg", "foreground", "font"],
	neither: ["stroke", "border", "outline", "divider", "ring", "shadow"],
};

describe("resolveTokenRoles", () => {
	it("no tokenRoles gives the defaults", () => {
		const roles = resolveTokenRoles();
		expect(roles).toEqual(DEFAULTS);
		expect(Object.values(roles).flat()).not.toContain("fill");
	});

	it("a list given replaces its default", () => {
		expect(resolveTokenRoles({ background: ["canvas"] })).toEqual({ ...DEFAULTS, background: ["canvas"] });
	});

	it("a word given in one list leaves the defaults it was in", () => {
		expect(resolveTokenRoles({ foreground: ["text", "surface"] })).toEqual({
			...DEFAULTS,
			background: ["bg", "background", "container"],
			foreground: ["text", "surface"],
		});
	});

	it("words are lowercased, and repeats dropped", () => {
		expect(resolveTokenRoles({ neither: ["Stroke", "STROKE", "Ring"] }).neither).toEqual(["stroke", "ring"]);
	});

	it("a word in two given lists is refused", () => {
		expect(() => resolveTokenRoles({ background: ["text"], foreground: ["Text"] })).toThrow(
			/"text" is in both tokenRoles.background and tokenRoles.foreground/,
		);
	});

	it("the defaults never change", () => {
		const roles = resolveTokenRoles({ background: ["canvas"], foreground: ["bg"] });
		roles.neither.push("x");
		expect(DEFAULT_TOKEN_ROLES).toEqual(DEFAULTS);
		expect(roles.neither).not.toBe(DEFAULT_TOKEN_ROLES.neither);
		expect(resolveTokenRoles().background).not.toBe(DEFAULT_TOKEN_ROLES.background);
	});
});

describe("hasOwnTokenRoles", () => {
	it("is true when any of the three lists was given, an empty one included", () => {
		for (const key of ["background", "foreground", "neither"]) {
			expect(hasOwnTokenRoles({ [key]: ["canvas"] })).toBe(true);
			expect(hasOwnTokenRoles({ [key]: [] })).toBe(true);
		}
	});

	it("is false without one: {} asks for the defaults", () => {
		expect(hasOwnTokenRoles()).toBe(false);
		expect(hasOwnTokenRoles({})).toBe(false);
		expect(hasOwnTokenRoles({ background: undefined })).toBe(false);
	});
});

describe("figma_lint_design and tokenRoles", () => {
	const tools: Record<string, { schema: any; handler: (args: any) => Promise<any> }> = {};
	const connector = { lintDesign: jest.fn() };
	const server = {
		registerTool: asRegisterTool((name: string, _d: string, schema: any, handler: any) => {
			tools[name] = { schema, handler };
		}),
	} as any;
	registerWriteTools(server, async () => connector as any);

	beforeEach(() => {
		connector.lintDesign.mockReset();
		connector.lintDesign.mockResolvedValue({ success: true, data: { ok: true } });
	});

	it("a lint call with no tokenRoles sends the defaults", async () => {
		await tools.figma_lint_design.handler({});
		expect(connector.lintDesign).toHaveBeenCalledTimes(1);
		expect(connector.lintDesign.mock.calls[0]).toEqual([undefined, ["wcag", "design-system", "layout"], 10, 100, DEFAULT_TOKEN_ROLES, false]);
	});

	it("a custom list reaches the connector merged", async () => {
		await tools.figma_lint_design.handler({ tokenRoles: { foreground: ["surface"] } });
		const roles = connector.lintDesign.mock.calls[0][4];
		expect(roles.background).not.toContain("surface");
		expect(roles.foreground).toEqual(["surface"]);
	});

	it("a word in two lists is refused without contacting the plugin", async () => {
		const reply = await tools.figma_lint_design.handler({ tokenRoles: { background: ["text"], foreground: ["text"] } });
		expect(reply.isError).toBe(true);
		const body = JSON.parse(reply.content[0].text);
		expect(body.error).toContain("in both");
		expect(body).not.toHaveProperty("hint");
		expect(connector.lintDesign).not.toHaveBeenCalled();
	});

	it("tokenRoles words are single words", () => {
		const schema = tools.figma_lint_design.schema.tokenRoles;
		expect(schema.safeParse({ background: ["Surface", "BG", "bg2"] }).success).toBe(true);
		for (const bad of ["on-surface", "onSurface", "bg/x", "bg_x", "", "two words"]) {
			expect(schema.safeParse({ background: [bad] }).success).toBe(false);
		}
	});
});

describe("tokenRoles, the whole path", () => {
	const uiHtml = readFileSync(join(__dirname, "..", "figma-desktop-bridge", "ui.html"), "utf8");
	const roles: TokenRoles = { background: ["canvas"], foreground: ["ink"], neither: ["line"] };

	async function connectorParams(...args: [string, string[], number, number, TokenRoles?]) {
		const calls: Array<[string, any]> = [];
		const fakeServer = {
			sendCommand: async (method: string, params: any) => {
				calls.push([method, params]);
				return { success: true };
			},
		};
		await new WebSocketConnector(fakeServer as any).lintDesign(...args);
		expect(calls[0][0]).toBe("LINT_DESIGN");
		return calls[0][1];
	}

	function relayMessage(wire: any): any {
		const entryStart = uiHtml.indexOf("'LINT_DESIGN': function(params)");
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
				uiSection("lint-design") +
				"\nreturn {" +
				entry +
				"};",
		)(window, parent, { log: () => {}, error: () => {}, warn: () => {} }, () => 0);
		void table.LINT_DESIGN(wire);
		expect(posted).toHaveLength(1);
		return posted[0];
	}

	it("tokenRoles travel from the connector to the plugin message", async () => {
		const params = await connectorParams("1:2", ["token-misuse"], 10, 100, roles);
		expect(params.tokenRoles).toEqual(roles);
		const message = relayMessage(JSON.parse(JSON.stringify(params)));
		expect(message.type).toBe("LINT_DESIGN");
		expect(message.tokenRoles).toEqual(roles);
	});

	it("without tokenRoles the message has none", async () => {
		const params = await connectorParams("1:2", ["token-misuse"], 10, 100);
		expect("tokenRoles" in params).toBe(false);
		const message = relayMessage(JSON.parse(JSON.stringify(params)));
		expect(message.type).toBe("LINT_DESIGN");
		expect("tokenRoles" in message).toBe(false);
	});
});
