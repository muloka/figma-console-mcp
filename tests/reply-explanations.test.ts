import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { CancelledCommandError, cancelledCommandMessage } from "../src/core/cancelled-command";
import { DEV_MODE_EXPLANATION } from "../src/core/editor-guards";
import { pluginTooOldMessage } from "../src/core/plugin-minimums";
import { PLUGIN_NAME, PLUGIN_NAME_WITH_OLD } from "../src/core/plugin-name";
import { READ_ONLY_ERROR, attachReplyExplanations } from "../src/core/reply-explanations";

type Handler = (...args: unknown[]) => Promise<any>;

const RAW = 'Error: in set_name: Can\'t set "name" in read-only mode';
const CREATE_RAW = 'Error: in createRectangle: Can\'t call "createRectangle" in read-only mode';
const CURLY_RAW = "Error: in set_name: Can’t set \"name\" in read-only mode";
const MCP = { _mcp: "figma-console-mcp" };
const RUNNING_HINT = "Make sure the " + PLUGIN_NAME_WITH_OLD + " plugin is running and the variable ID is correct";

/** A reply whose one text item is `body` as JSON. */
const json = (body: Record<string, unknown>, isError = false) => ({
	content: [{ type: "text", text: JSON.stringify(body) }],
	...(isError ? { isError: true } : {}),
});
const body = (r: any) => JSON.parse(r.content[0].text);

/** A server whose tool `name` answers `reply`, or throws it when it's an Error, with the replies explained. */
function setup(name: string, reply: unknown) {
	const server = new McpServer({ name: "t", version: "0" });
	const spy = jest.fn(async () => {
		if (reply instanceof Error) throw reply;
		return reply;
	});
	server.registerTool(name, { description: "d", inputSchema: z.object({}) }, spy as never);
	attachReplyExplanations(server);
	const call = () => ((server as any)._registeredTools[name].handler as Handler)({}, {});
	return { server, call, spy };
}

describe("READ_ONLY_ERROR", () => {
	it("matches Figma's create and property errors, with either apostrophe, and not the explanation", () => {
		for (const raw of [RAW, CREATE_RAW, CURLY_RAW]) expect(READ_ONLY_ERROR.test(raw)).toBe(true);
		expect(READ_ONLY_ERROR.test(DEV_MODE_EXPLANATION)).toBe(false);
		expect(READ_ONLY_ERROR.test("Can't set name in read-only mode")).toBe(false);
	});
});

describe("attachReplyExplanations: Figma's read-only error", () => {
	it("an error reply explains Dev Mode, keeps Figma's text in figmaError and drops the hint, keys otherwise as they were", async () => {
		const s = setup("figma_create_child", json({ ...MCP, error: RAW, hint: "Make sure the parent node supports children" }, true));
		const r = await s.call();
		expect(r.isError).toBe(true);
		expect(body(r)).toEqual({ ...MCP, error: DEV_MODE_EXPLANATION, figmaError: RAW });

		const ordered = setup(
			"figma_rename_node",
			json({ ...MCP, error: RAW, message: "Failed to rename node", hint: "Check the node ID", timestamp: 1 }, true),
		);
		const o = body(await ordered.call());
		expect(Object.keys(o)).toEqual(["_mcp", "error", "figmaError", "message", "timestamp"]);
		expect(o).toEqual({ ...MCP, error: DEV_MODE_EXPLANATION, figmaError: RAW, message: "Failed to rename node", timestamp: 1 });
	});

	it("the create form, and a curly apostrophe, are explained the same way", async () => {
		for (const raw of [CREATE_RAW, CURLY_RAW]) {
			const r = await setup("figma_create_child", json({ ...MCP, error: raw, hint: "x" }, true)).call();
			expect(r.isError).toBe(true);
			expect(body(r)).toEqual({ ...MCP, error: DEV_MODE_EXPLANATION, figmaError: raw });
		}
	});

	it("the annotation shape keeps its error code, and its message becomes the explanation", async () => {
		const message = "Cannot set annotations. " + RAW;
		const r = await setup(
			"figma_set_annotations",
			json(
				{
					...MCP,
					error: "set_annotations_failed",
					message,
					hint: "Annotations require the " + PLUGIN_NAME_WITH_OLD + " plugin to be running in Figma.",
				},
				true,
			),
		).call();
		expect(body(r)).toEqual({ ...MCP, error: "set_annotations_failed", message: DEV_MODE_EXPLANATION, figmaError: message });
	});

	it("when error and message both carry it, both are explained and figmaError holds error's text", async () => {
		const r = await setup("figma_set_annotations", json({ ...MCP, error: RAW, message: "Cannot set annotations. " + CREATE_RAW }, true)).call();
		expect(body(r)).toEqual({ ...MCP, error: DEV_MODE_EXPLANATION, figmaError: RAW, message: DEV_MODE_EXPLANATION });
	});

	it("a failed script's envelope without isError is explained, from figma_execute or a FigJam tool (Review Focus 3)", async () => {
		for (const tool of ["figma_execute", "figjam_auto_arrange"]) {
			const r = await setup(tool, json({ ...MCP, success: false, error: RAW, timestamp: 1 })).call();
			expect(r.isError).toBeUndefined();
			expect(body(r)).toEqual({ ...MCP, success: false, error: DEV_MODE_EXPLANATION, figmaError: RAW, timestamp: 1 });
		}
	});

	it("a figma_execute reply with success: true whose result holds the phrase comes back byte-for-byte (Review Focus 3)", async () => {
		const reply = json({ ...MCP, success: true, result: 'Can\'t set "x" in read-only mode', timestamp: 1 });
		const r = await setup("figma_execute", reply).call();
		expect(JSON.stringify(r)).toBe(JSON.stringify(reply));
	});

	it("suggestions and hints go with the hint", async () => {
		const message = "Failed to set instance properties via the " + PLUGIN_NAME + " plugin";
		const suggested = await setup(
			"figma_set_instance_properties",
			json({ ...MCP, error: RAW, message, suggestions: ["Verify the node is a component INSTANCE (not a regular frame)"] }, true),
		).call();
		expect(body(suggested)).toEqual({ ...MCP, error: DEV_MODE_EXPLANATION, figmaError: RAW, message });
		const hinted = await setup(
			"figma_append_to_slot",
			json({ ...MCP, error: RAW, hints: ["Use figma_get_slots on the instance to find slot IDs/names"] }, true),
		).call();
		expect(body(hinted)).toEqual({ ...MCP, error: DEV_MODE_EXPLANATION, figmaError: RAW });
	});

	it("a success reply whose data holds the phrase comes back byte-for-byte (Review Focus 3)", async () => {
		const replies = [
			json({ ...MCP, nodes: [{ name: RAW }] }),
			// A node renamed to the phrase: the success message quotes it.
			json({ ...MCP, success: true, message: `Node renamed to "${RAW}"`, node: { name: RAW } }),
			{ content: [{ type: "text", text: `Renamed to ${RAW}` }] },
		];
		for (const reply of replies) {
			const r = await setup("figma_rename_node", reply).call();
			expect(JSON.stringify(r)).toBe(JSON.stringify(reply));
		}
	});

	it("without isError, items are read one by one: a success: false item is explained, and plain text beside it isn't", async () => {
		const reply = {
			content: [
				{ type: "text", text: JSON.stringify({ ...MCP, success: false, error: RAW }) },
				{ type: "text", text: `Renamed to ${RAW}` },
			],
		};
		const r = await setup("figma_execute", reply).call();
		expect(r.isError).toBeUndefined();
		expect(JSON.parse(r.content[0].text)).toEqual({ ...MCP, success: false, error: DEV_MODE_EXPLANATION, figmaError: RAW });
		expect(r.content[1]).toEqual(reply.content[1]);
	});

	it("an error item whose JSON is an array or a primitive comes back byte-for-byte", async () => {
		for (const value of [[RAW], RAW]) {
			const reply = { content: [{ type: "text", text: JSON.stringify(value) }], isError: true };
			const r = await setup("figma_create_child", reply).call();
			expect(JSON.stringify(r)).toBe(JSON.stringify(reply));
		}
	});

	it("a non-JSON error text is explained, with Figma's text after it", async () => {
		const r = await setup("figma_create_child", { content: [{ type: "text", text: RAW }], isError: true }).call();
		expect(r).toEqual({ content: [{ type: "text", text: DEV_MODE_EXPLANATION + " Figma's error: " + RAW }], isError: true });
	});

	it("a thrown error is rethrown explained, with one prefix", async () => {
		for (const message of [RAW, "[figma-console-mcp] " + RAW]) {
			const err = new Error(message);
			await expect(setup("figma_create_child", err).call()).rejects.toBe(err);
			expect(err.message).toBe("[figma-console-mcp] " + DEV_MODE_EXPLANATION + " Figma's error: " + RAW);
		}
	});

	it("a thrown error already explained is rethrown unchanged, as when one rejection reaches two calls", async () => {
		const explained = "[figma-console-mcp] " + DEV_MODE_EXPLANATION + " Figma's error: " + RAW;
		const err = new Error(explained);
		await expect(setup("figma_create_child", err).call()).rejects.toBe(err);
		expect(err.message).toBe(explained);
		// The same Error through one server twice.
		const shared = new Error(RAW);
		const s = setup("figma_create_child", shared);
		await expect(s.call()).rejects.toBe(shared);
		await expect(s.call()).rejects.toBe(shared);
		expect(shared.message).toBe(explained);
	});

	it("a thrown error without the phrase, and a thrown cancellation, are rethrown as they were", async () => {
		const other = new Error("[figma-console-mcp] Node not found: 1:1");
		await expect(setup("figma_create_child", other).call()).rejects.toBe(other);
		expect(other.message).toBe("[figma-console-mcp] Node not found: 1:1");
		const cancelled = new CancelledCommandError("replaced");
		await expect(setup("figma_create_child", cancelled).call()).rejects.toBe(cancelled);
		expect(cancelled.message).toBe(cancelledCommandMessage("replaced"));
	});
});

describe("attachReplyExplanations: a cancelled command", () => {
	it("an error reply loses an 'is running' hint and keeps its error, its other keys and their order", async () => {
		const update = await setup(
			"figma_update_variable",
			json({ ...MCP, error: cancelledCommandMessage("replaced"), message: "Failed to update variable", hint: RUNNING_HINT }, true),
		).call();
		expect(update.isError).toBe(true);
		const b = body(update);
		expect(b).toEqual({ ...MCP, error: cancelledCommandMessage("replaced"), message: "Failed to update variable" });
		expect(Object.keys(b)).toEqual(["_mcp", "error", "message"]);

		const execute = await setup(
			"figma_execute",
			json(
				{
					...MCP,
					error: cancelledCommandMessage("closed"),
					outcomeUnknown: true,
					message: "Failed to execute code in Figma plugin context",
					hint: "Make sure the " + PLUGIN_NAME_WITH_OLD + " plugin is running in Figma",
				},
				true,
			),
		).call();
		expect(Object.keys(body(execute))).toEqual(["_mcp", "error", "outcomeUnknown", "message"]);
	});

	it("the annotation hint goes too, when the cancellation is in message", async () => {
		const r = await setup(
			"figma_set_annotations",
			json(
				{
					...MCP,
					error: "set_annotations_failed",
					message: "Cannot set annotations. " + cancelledCommandMessage("switched"),
					hint: "Annotations require the " + PLUGIN_NAME_WITH_OLD + " plugin to be running in Figma.",
				},
				true,
			),
		).call();
		expect(body(r)).toEqual({
			...MCP,
			error: "set_annotations_failed",
			message: "Cannot set annotations. " + cancelledCommandMessage("switched"),
		});
	});

	it("any other hint stays", async () => {
		const reply = json(
			{ ...MCP, error: "[figma-console-mcp] " + cancelledCommandMessage("replaced"), hint: "Run it again with dryRun: true to see what's left." },
			true,
		);
		const r = await setup("figma_import_tokens", reply).call();
		expect(JSON.stringify(r)).toBe(JSON.stringify(reply));
	});
});

describe("attachReplyExplanations: a plugin too old for the command", () => {
	/** sendCommand's refusal of a lint with the caller's own word lists, in a file with this name. */
	const refusal = (fileName: string) =>
		pluginTooOldMessage("LINT_DESIGN", { tokenRolesGiven: true }, { fileName, forkPluginRevision: 3 }, "/x/manifest.json")!;

	it.each(["Design", "two\nlines", 'a "quoted" name'])("an 'is running' hint goes, in a file called %j", async (fileName) => {
		const error = refusal(fileName);
		const r = await setup("figma_lint_design", json({ ...MCP, error, hint: RUNNING_HINT }, true)).call();
		expect(r.isError).toBe(true);
		expect(body(r)).toEqual({ ...MCP, error });

		const message = "Cannot lint. " + error;
		const inMessage = await setup("figma_lint_design", json({ ...MCP, error: "lint_failed", message, hint: RUNNING_HINT }, true)).call();
		expect(body(inMessage)).toEqual({ ...MCP, error: "lint_failed", message });
	});

	it("any other hint stays", async () => {
		const reply = json({ ...MCP, error: refusal("Design"), hint: "Leave tokenRoles out to use the default lists." }, true);
		const r = await setup("figma_lint_design", reply).call();
		expect(JSON.stringify(r)).toBe(JSON.stringify(reply));
	});

	it("a success reply that holds the same words comes back byte-for-byte", async () => {
		const reply = json({ ...MCP, success: true, message: refusal("Design"), hint: RUNNING_HINT });
		const r = await setup("figma_lint_design", reply).call();
		expect(JSON.stringify(r)).toBe(JSON.stringify(reply));
	});
});

describe("attachReplyExplanations: the wrapper", () => {
	it("an error reply carrying neither comes back byte-for-byte", async () => {
		const reply = json({ ...MCP, error: "Node not found: 1:1", hint: RUNNING_HINT }, true);
		const r = await setup("figma_rename_node", reply).call();
		expect(JSON.stringify(r)).toBe(JSON.stringify(reply));
	});

	it("a second attach doesn't wrap again, and the inner handler's symbol markers are on the wrapper", async () => {
		const marker = Symbol.for("figma-console-mcp.test-marker");
		const server = new McpServer({ name: "t", version: "0" });
		server.registerTool("figma_rename_node", { description: "d", inputSchema: z.object({}) }, (async () => json({ ...MCP })) as never);
		const inner = (server as any)._registeredTools.figma_rename_node.handler;
		inner[marker] = true;
		attachReplyExplanations(server);
		const wrapped = (server as any)._registeredTools.figma_rename_node.handler;
		expect(wrapped).not.toBe(inner);
		expect(wrapped[marker]).toBe(true);
		attachReplyExplanations(server);
		expect((server as any)._registeredTools.figma_rename_node.handler).toBe(wrapped);
	});

	it("arguments reach the handler unchanged", async () => {
		const s = setup("figma_rename_node", json({ ...MCP }));
		const args = { nodeId: "1:1" };
		const ctx = { c: 1 };
		await ((s.server as any)._registeredTools.figma_rename_node.handler as Handler)(args, ctx);
		expect(s.spy).toHaveBeenCalledTimes(1);
		expect((s.spy.mock.calls[0] as unknown[])[0]).toBe(args);
		expect((s.spy.mock.calls[0] as unknown[])[1]).toBe(ctx);
	});
});
