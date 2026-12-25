/**
 * When a write ends, the plugin tells every connected server, and each one
 * drops what it had cached for that file (#132). A command that outlives its
 * time limit ends after the server has given up on it, and another server's
 * command never reported here at all, so nothing else would say so.
 */
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { attachCacheInvalidation } from "../src/core/cache-invalidation";
import { createEmptyManifest, DesignSystemManifestCache } from "../src/core/design-system-manifest";
import { cacheGeneration, setCacheIfCurrent, VariablesCache } from "../src/core/variables-cache";
import { FigmaWebSocketServer } from "../src/core/websocket-server";
import { nodeCases } from "./helpers/plugin-handlers";
import { loadJoined, until, type WholeWindow } from "./helpers/whole-window";

const ENDED = { type: "WRITE_ENDED" };

describe("from the plugin to every server", () => {
	const told = (window: WholeWindow, port: number) => window.socket(port).sent.filter((m) => m.type === "WRITE_ENDED");
	const answers = (window: WholeWindow, port: number) => window.socket(port).sent.filter((m) => m.id);
	const turns = async (n = 10) => {
		for (let i = 0; i < n; i++) await new Promise((resolve) => setImmediate(resolve));
	};
	const RENAME = { nodeId: "1:2", newName: "Card" };
	const node = () => nodeCases("RECTANGLE").live.node;
	const hold = () => {
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		return { held, release: () => release() };
	};

	it("a write reaches the server that sent it and the other one", async () => {
		const live = node();
		const { window } = await loadJoined({ ports: [9223, 9224], figma: { getNodeByIdAsync: async () => live } });
		const answer = await window.command(9223, "RENAME_NODE", RENAME);
		expect(answer.result.success).toBe(true);
		await turns();
		expect(told(window, 9223)).toEqual([ENDED]);
		expect(told(window, 9224)).toEqual([ENDED]);
	});

	it("a read reaches neither", async () => {
		const { window } = await loadJoined({ ports: [9223, 9224] });
		await window.command(9223, "GET_SLOTS", { nodeId: "1:2" });
		await turns();
		expect(told(window, 9223)).toEqual([]);
		expect(told(window, 9224)).toEqual([]);
	});

	it("a script that outlives its limit reaches both twice, and is answered once", async () => {
		const { held, release } = hold();
		const { window } = await loadJoined({ ports: [9223, 9224], figma: { held } });
		const answer = await window.command(9223, "EXECUTE_CODE", { code: "await figma.held; return 1;", timeout: 20 });
		expect(answer.result.error).toBe("Error: Execution timed out after 20ms");
		await turns();
		expect([told(window, 9223), told(window, 9224)]).toEqual([[ENDED], [ENDED]]);
		release();
		await until("the second message", () => told(window, 9224).length > 1);
		await turns();
		expect([told(window, 9223), told(window, 9224)]).toEqual([
			[ENDED, ENDED],
			[ENDED, ENDED],
		]);
		expect(answers(window, 9223)).toHaveLength(1);
	});

	it("a server that was away when the script ended is told which file it is again, which counts as well", async () => {
		const { held, release } = hold();
		const { window } = await loadJoined({
			ports: [9223, 9224],
			figma: { held },
			// The window dials again 1 s after a drop: run its clock 50 times as fast.
			setTimeout: (fn, ms) => {
				const timer = setTimeout(fn, ms / 50);
				timer.unref();
				return timer;
			},
		});
		await window.command(9223, "EXECUTE_CODE", { code: "await figma.held; return 1;", timeout: 20 });
		await turns();
		const dropped = window.socket(9223);
		const back = window.reconnect(9223);
		release();
		await until("the end of the script", () => told(window, 9224).length > 1);
		await back;
		expect(window.socket(9223)).not.toBe(dropped);
		expect(dropped.sent.filter((m) => m.type === "WRITE_ENDED")).toHaveLength(1);
		// The server takes this as fileConnected and drops the file's caches: see below.
		await until("the file's info on the new socket", () => window.socket(9223).sent.some((m) => m.type === "FILE_INFO"));
		expect(told(window, 9223)).toEqual([]);
	});

	it("the window stops waiting first: both hear about the write when it really ends", async () => {
		const { held, release } = hold();
		const live = node();
		const timers = new Map<number, { fn: () => void; ms: number }>();
		let last = 0;
		const { window } = await loadJoined({
			ports: [9223, 9224],
			figma: {
				getNodeByIdAsync: async () => {
					await held;
					return live;
				},
			},
			setTimeout: (fn, ms) => {
				timers.set(++last, { fn, ms });
				return last;
			},
			clearTimeout: (id) => {
				timers.delete(id as number);
			},
		});
		const answered = window.command(9223, "RENAME_NODE", RENAME);
		// Start-up leaves 15 s timers too. The rename's is the last.
		[...timers.values()].filter((t) => t.ms === 15000).at(-1)!.fn();
		expect(await answered).toEqual({
			result: { success: false, error: "RENAME_NODE request timed out after 15000ms" },
		});
		await turns();
		expect([told(window, 9223), told(window, 9224)]).toEqual([[], []]);
		release();
		await until("the message", () => told(window, 9224).length > 0);
		await turns();
		expect(live.name).toBe("Card");
		expect([told(window, 9223), told(window, 9224)]).toEqual([[ENDED], [ENDED]]);
		expect(answers(window, 9223)).toHaveLength(1);
	});
});

describe("a server that hears it", () => {
	let server: FigmaWebSocketServer;
	let variablesCache: VariablesCache;
	let manifestCache: DesignSystemManifestCache;
	const sockets: WebSocket[] = [];

	beforeEach(async () => {
		server = new FigmaWebSocketServer({ port: 0, host: "127.0.0.1" });
		variablesCache = new VariablesCache((fileKey) => server.forgetSharedReads(fileKey));
		manifestCache = new DesignSystemManifestCache((fileKey) => server.forgetSharedReads(fileKey));
		attachCacheInvalidation(server, { variablesCache, manifestCache });
		await server.start();
	});
	afterEach(async () => {
		await server.stop();
		for (const socket of sockets.splice(0)) socket.terminate();
	});

	/** Resolves once the server has handled the next message of this type. */
	const handled = (type: string) =>
		new Promise<void>((resolve) => {
			const listen = (message: any) => {
				if (message.type !== type) return;
				server.off("pluginMessage", listen);
				resolve();
			};
			server.on("pluginMessage", listen);
		});
	/** A plugin's socket that hasn't said which file it is. */
	async function dial(): Promise<WebSocket> {
		const socket = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`);
		sockets.push(socket);
		await new Promise((resolve, reject) => socket.once("open", resolve).once("error", reject));
		return socket;
	}
	async function plugin(fileKey: string): Promise<WebSocket> {
		const socket = await dial();
		const seen = handled("FILE_INFO");
		socket.send(JSON.stringify({ type: "FILE_INFO", data: { fileKey, fileName: fileKey, currentPage: "p" } }));
		await seen;
		return socket;
	}
	async function writeEnded(socket: WebSocket, message: object = ENDED): Promise<void> {
		const seen = handled("WRITE_ENDED");
		socket.send(JSON.stringify(message));
		await seen;
	}

	const variables = (value: string) => ({ data: { variables: [value], variableCollections: [] }, timestamp: Date.now() });
	/** What a read does: takes the generation first, stores through it. */
	const startRead = (fileKey: string) => {
		const [v, m] = [cacheGeneration(variablesCache, fileKey), manifestCache.generation(fileKey)];
		return () => [
			setCacheIfCurrent(variablesCache, fileKey, variables("old"), v),
			manifestCache.setIfCurrent(fileKey, createEmptyManifest(fileKey), undefined, m),
		];
	};
	const cached = (fileKey: string) => [variablesCache.has(fileKey), manifestCache.get(fileKey) !== null];
	/** Whether a read that starts now would join the one in flight. */
	const joins = (fileKey: string) => {
		const read = jest.fn(() => new Promise(() => {}));
		void server.shareRead(`REFRESH_VARIABLES:${fileKey}`, read);
		return read.mock.calls.length === 0;
	};

	it("drops both caches and the shared reads of that file, and no other's", async () => {
		const a = await plugin("A");
		await plugin("B");
		for (const file of ["A", "B"]) {
			expect(startRead(file)()).toEqual([true, true]);
			expect(joins(file)).toBe(false);
			expect(joins(file)).toBe(true);
		}
		await writeEnded(a);
		expect({ A: cached("A"), B: cached("B") }).toEqual({ A: [false, false], B: [true, true] });
		expect({ A: joins("A"), B: joins("B") }).toEqual({ A: false, B: true });
	});

	it("goes by the socket, not by a file key in the message", async () => {
		const a = await plugin("A");
		await plugin("B");
		startRead("A")();
		startRead("B")();
		await writeEnded(a, { type: "WRITE_ENDED", data: { fileKey: "B" }, fileKey: "B" });
		expect({ A: cached("A"), B: cached("B") }).toEqual({ A: [false, false], B: [true, true] });
	});

	it("does nothing for a socket that hasn't said which file it is", async () => {
		await plugin("A");
		const unknown = await dial();
		const heard = jest.fn();
		server.on("writeEnded", heard);
		startRead("A")();
		await writeEnded(unknown);
		expect(heard).not.toHaveBeenCalled();
		expect(cached("A")).toEqual([true, true]);
	});

	it("the server gives up first: the old value a read cached after the time-out goes", async () => {
		const a = await plugin("A");
		await expect(server.sendCommand("EXECUTE_CODE", { code: "" }, 50, "A")).rejects.toThrow(/timed out/);
		expect(startRead("A")()).toEqual([true, true]);
		await writeEnded(a);
		expect(cached("A")).toEqual([false, false]);
	});

	it("the window gives up first: the same", async () => {
		const a = await plugin("A");
		const error = "RENAME_NODE request timed out after 15000ms";
		a.on("message", (raw) => {
			const { id } = JSON.parse(String(raw));
			if (id) a.send(JSON.stringify({ id, result: { success: false, error } }));
		});
		await expect(server.sendCommand("RENAME_NODE", {}, 5000, "A")).resolves.toMatchObject({ success: false });
		expect(startRead("A")()).toEqual([true, true]);
		await writeEnded(a);
		expect(cached("A")).toEqual([false, false]);
	});

	it("a read that started before it isn't cached", async () => {
		const a = await plugin("A");
		const finish = startRead("A");
		await writeEnded(a);
		expect(finish()).toEqual([false, false]);
		expect(cached("A")).toEqual([false, false]);
	});

	it("a reconnect within 5 seconds counts, since the message may have been missed", async () => {
		const a = await plugin("A");
		const left = jest.fn();
		server.on("fileDisconnected", left);
		const closed = new Promise((resolve) => server.once("disconnected", () => resolve(undefined)));
		a.close();
		await closed;
		expect(startRead("A")()).toEqual([true, true]);
		await plugin("A");
		expect(cached("A")).toEqual([false, false]);
		expect(left).not.toHaveBeenCalled();
	});
});
