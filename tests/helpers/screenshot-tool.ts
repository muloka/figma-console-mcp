/**
 * Builds the real server over a fake bridge with two connected files (A active,
 * B not) and runs figma_take_screenshot three ways. Prints what each call
 * returned, what the bridge was sent and whether the REST layer was reached.
 * With `switchTo`, that file becomes active after each send, as a click into
 * it during the capture would.
 *
 * Executed via `tsx` from Jest, like editor-guards.ts.
 */
import { LocalFigmaConsoleMCP } from "../../src/local.js";

type Reply = { isError?: boolean; content: Array<{ type: string; text?: string }> };
type Registered = { executor: (args: unknown, ctx: unknown) => Promise<Reply> };

type Sent = { method: string; targetFileKey?: string; nodeId?: string };
const files = [
	{ fileKey: "A", fileName: "Active deck" },
	{ fileKey: "B", fileName: "Other file" },
];

type Opts = { answer?: unknown; error?: string; pageId?: string; withApi?: boolean; noUrl?: boolean; switchTo?: string };

function build(opts: Opts = {}) {
	const nodeError = opts.error;
	const sent: Sent[] = [];
	const imageRequests: Array<{ fileKey: string; nodeId: string }> = [];
	let active = "A";
	const ws = {
		isClientConnected: () => true,
		isStarted: () => true,
		getActiveFileKey: () => active,
		getConnectedFileInfo: () =>
			opts.noUrl
				? null
				: {
						fileKey: active,
						fileName: files.find((f) => f.fileKey === active)?.fileName,
						currentPageId: active === "A" ? opts.pageId : "7:7",
					},
		getConnectedFiles: () => files.map((f) => ({ ...f, isActive: f.fileKey === active })),
		getFileEditorType: () => "figma",
		shareRead: (_k: string, read: () => Promise<unknown>) => read(),
		forgetSharedReads: () => {},
		sendCommand: async (method: string, params: { nodeId?: string }, _t?: number, targetFileKey?: string) => {
			const target = targetFileKey ?? active;
			if (!files.some((f) => f.fileKey === target)) throw new Error(`File ${target} is not connected`);
			sent.push({ method, targetFileKey: target, nodeId: params?.nodeId });
			if (opts.switchTo) active = opts.switchTo;
			if (nodeError) throw new Error(nodeError);
			if (opts.answer) return opts.answer;
			return {
				success: true,
				image: { base64: "aGk=", format: "PNG", scale: 1, byteLength: 2, node: { id: params?.nodeId || "0:1" } },
			};
		},
	};
	const instance = new LocalFigmaConsoleMCP() as unknown as {
		wsServer: unknown;
		getFigmaAPI: () => Promise<unknown>;
		createRequestServer(t: "stdio" | "http"): { _registeredTools: Record<string, Registered> };
	};
	instance.wsServer = ws;
	let restCalls = 0;
	const realGetApi = instance.getFigmaAPI.bind(instance);
	instance.getFigmaAPI = () => {
		restCalls++;
		if (!opts.withApi) return realGetApi();
		// Records which file REST renders; a data: URL keeps fetch off the network.
		return Promise.resolve({
			getImages: async (fileKey: string, nodeId: string) => {
				imageRequests.push({ fileKey, nodeId });
				return { images: { [nodeId]: "data:image/png;base64,aGk=" } };
			},
		});
	};
	const tool = instance.createRequestServer("stdio")._registeredTools.figma_take_screenshot;
	return { tool, sent, restCalls: () => restCalls, imageRequests };
}

const text = (r: Reply) => r.content.find((c) => c.type === "text")?.text ?? "";

async function main(): Promise<void> {
	delete process.env.FIGMA_ACCESS_TOKEN;
	const out: Record<string, unknown> = {};

	const a = build();
	const ra = await a.tool.executor({ fileKey: "B", nodeId: "5:6", format: "png", scale: 1 }, {});
	out.nonActive = { isError: ra.isError === true, hasImage: ra.content.some((c) => c.type === "image"), sent: a.sent, restCalls: a.restCalls() };

	// What the plugin and its window really answer for a hidden layer.
	const a2 = build({ answer: JSON.parse(process.env.BLANK_ANSWER ?? "null") });
	const ra2 = await a2.tool.executor({ nodeId: "5:6", format: "png", scale: 1 }, {});
	out.blank = { warnings: JSON.parse(text(ra2)).warnings, hasImage: ra2.content.some((c) => c.type === "image"), restCalls: a2.restCalls() };

	const b = build();
	const rb = await b.tool.executor({ fileKey: "Z", nodeId: "5:6", format: "png", scale: 1 }, {});
	out.notConnected = { isError: rb.isError === true, text: text(rb), sent: b.sent };

	const c = build({ error: "Unable to establish connection to Figma after 10 seconds. Please check your internet connection." });
	const rc = await c.tool.executor({ nodeId: "5:6", format: "png", scale: 1 }, {});
	out.nodeError = { isError: rc.isError === true, text: text(rc), restCalls: c.restCalls() };

	const c2 = build({ error: "Node not found: 5:6" });
	const rc2 = await c2.tool.executor({ nodeId: "5:6", format: "png", scale: 1 }, {});
	out.nodeNotFound = { isError: rc2.isError === true, text: text(rc2), restCalls: c2.restCalls() };

	// REST fallback is keyed by the fileKey asked for, never the active file's URL.
	const d = build({ error: "boom", pageId: "9:9", withApi: true });
	const rd = await d.tool.executor({ fileKey: "B", nodeId: "5:6", format: "png", scale: 1 }, {});
	const e = build({ pageId: "9:9", withApi: true });
	const re = await e.tool.executor({ fileKey: "B", nodeId: "5:6", format: "pdf", scale: 1 }, {});
	out.restKeyed = {
		bridgeFailure: { isError: rd.isError === true, imageRequests: d.imageRequests },
		pdf: { isError: re.isError === true, imageRequests: e.imageRequests, sent: e.sent },
	};

	// The active file's node-id (from its URL) is used only when it is the target.
	const f = build({ pageId: "9:9" });
	await f.tool.executor({ fileKey: "B", format: "png", scale: 1 }, {});
	const g = build({ pageId: "9:9" });
	await g.tool.executor({ format: "png", scale: 1 }, {});
	out.urlGuard = { otherFile: f.sent, activeFile: g.sent };

	// Bridge failure for a file that isn't connected: the bridge reason leads, no figma_navigate.
	const h = build({ withApi: true });
	const rh = await h.tool.executor({ fileKey: "Z", nodeId: "5:6", format: "png", scale: 1 }, {});
	out.leadsWithBridge = { text: text(rh) };

	// No node id, no URL for that file: a clear error, not a TypeError.
	const i = build({ error: "boom", withApi: true, noUrl: true });
	const ri = await i.tool.executor({ fileKey: "B", format: "png", scale: 1 }, {});
	out.noNodeId = { isError: ri.isError === true, text: text(ri), imageRequests: i.imageRequests };

	// Without fileKey, B becomes active during a capture that fails: the REST
	// fallback renders A, the file the capture was sent to, with or without a
	// nodeId (#112).
	for (const [name, args] of [
		["implicitSwitch", { nodeId: "5:6", format: "png", scale: 1 }],
		["implicitSwitchNoNode", { format: "png", scale: 1 }],
	] as const) {
		const j = build({ error: "boom", withApi: true, pageId: "9:9", switchTo: "B" });
		const rj = await j.tool.executor(args, {});
		out[name] = { isError: rj.isError === true, sent: j.sent, imageRequests: j.imageRequests };
	}

	process.stdout.write(JSON.stringify(out) + "\n", () => process.exit(0));
}

main().catch((err) => {
	console.error(err);
	process.exit(1);
});
