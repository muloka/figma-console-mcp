/**
 * Concurrent variable reads of one file share one REFRESH_VARIABLES.
 *
 * Clients run read-only tools in parallel, so several live reads of the same
 * file can be in flight at once. They join the read already in flight instead
 * of each sending their own. The server is never started: sendCommand is
 * replaced by a mock whose replies the test settles by hand.
 */
import { FigmaWebSocketServer } from "../src/core/websocket-server";
import { WebSocketConnector } from "../src/core/websocket-connector";
import { VariablesCache } from "../src/core/variables-cache";

interface Deferred<T> {
	promise: Promise<T>;
	resolve: (value: T) => void;
	reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

const snapshot = (fileKey: string, tag = fileKey) => ({
	success: true,
	timestamp: 1,
	fileKey,
	variables: [{ id: `v-${tag}`, name: tag }],
	variableCollections: [],
});

/** Lets settled promises run their handlers. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function setup() {
	const server = new FigmaWebSocketServer({ port: 0 });
	const sends: Array<{ targetFileKey?: string; reply: Deferred<any> }> = [];
	const sendCommand = jest
		.spyOn(server, "sendCommand")
		.mockImplementation((_method, _params, _timeoutMs, targetFileKey) => {
			const reply = deferred<any>();
			sends.push({ targetFileKey, reply });
			return reply.promise;
		});
	const activeFile = jest.spyOn(server, "getActiveFileKey").mockReturnValue(null);
	const connector = new WebSocketConnector(server);
	return { server, connector, sendCommand, sends, activeFile };
}

describe("shared variable reads", () => {
	it("concurrent readVariables for one file send one REFRESH_VARIABLES and all get its data", async () => {
		const { connector, sendCommand, sends } = setup();

		const reads = [
			connector.readVariables("A"),
			connector.readVariables("A"),
			connector.readVariables("A"),
		];
		expect(sendCommand).toHaveBeenCalledTimes(1);
		expect(sendCommand).toHaveBeenCalledWith("REFRESH_VARIABLES", {}, 300000, "A");

		const data = snapshot("A");
		sends[0].reply.resolve({ success: true, data });
		const results = await Promise.all(reads);
		for (const result of results) expect(result).toBe(data);
	});

	it("different files don't share", async () => {
		const { connector, sendCommand, sends } = setup();

		const a = connector.readVariables("A");
		const b = connector.readVariables("B");
		expect(sendCommand).toHaveBeenCalledTimes(2);
		expect(sends.map((s) => s.targetFileKey)).toEqual(["A", "B"]);

		sends[0].reply.resolve({ success: true, data: snapshot("A") });
		sends[1].reply.resolve({ success: true, data: snapshot("B") });
		expect((await a).fileKey).toBe("A");
		expect((await b).fileKey).toBe("B");
	});

	it("an untargeted read keys on the active file", async () => {
		const { connector, sendCommand, sends, activeFile } = setup();
		activeFile.mockReturnValue("A");

		const untargeted = connector.readVariables(undefined);
		const targeted = connector.readVariables("A");
		expect(sendCommand).toHaveBeenCalledTimes(1);

		// The read of A is still in flight; a read of the new active file doesn't join it.
		activeFile.mockReturnValue("B");
		const afterSwitch = connector.readVariables(undefined);
		expect(sendCommand).toHaveBeenCalledTimes(2);

		sends[0].reply.resolve({ success: true, data: snapshot("A") });
		sends[1].reply.resolve({ success: true, data: snapshot("B") });
		expect((await untargeted).fileKey).toBe("A");
		expect((await targeted).fileKey).toBe("A");
		expect((await afterSwitch).fileKey).toBe("B");
	});

	it("an untargeted read with no active file is sent unshared", async () => {
		const { connector, sendCommand, sends } = setup();

		const first = connector.readVariables(undefined);
		const second = connector.readVariables(undefined);
		expect(sendCommand).toHaveBeenCalledTimes(2);

		sends[0].reply.reject(new Error("No active file connected."));
		sends[1].reply.reject(new Error("No active file connected."));
		await expect(first).rejects.toThrow("No active file connected.");
		await expect(second).rejects.toThrow("No active file connected.");
	});

	it("a connector bound to a file shares with other reads of that file", async () => {
		const { server, connector, sendCommand, sends } = setup();
		const bound = new WebSocketConnector(server, "A");

		const viaBound = bound.readVariables(undefined);
		const viaKey = connector.readVariables("A");
		expect(sendCommand).toHaveBeenCalledTimes(1);
		expect(sends[0].targetFileKey).toBe("A");

		const data = snapshot("A");
		sends[0].reply.resolve({ success: true, data });
		expect(await viaBound).toBe(data);
		expect(await viaKey).toBe(data);
	});

	it("a failed shared read rejects every waiter and the next read sends again", async () => {
		const { connector, sendCommand, sends } = setup();

		const first = connector.readVariables("A");
		const second = connector.readVariables("A");
		expect(sendCommand).toHaveBeenCalledTimes(1);
		sends[0].reply.reject(new Error("WebSocket command REFRESH_VARIABLES timed out after 300000ms"));
		await expect(first).rejects.toThrow("timed out");
		await expect(second).rejects.toThrow("timed out");

		const third = connector.readVariables("A");
		expect(sendCommand).toHaveBeenCalledTimes(2);
		sends[1].reply.resolve({ success: true, data: snapshot("A") });
		expect((await third).fileKey).toBe("A");
	});

	it("a plugin-side failure reaches every waiter as an error", async () => {
		const { connector, sendCommand, sends } = setup();

		const first = connector.readVariables("A");
		const second = connector.readVariables("A");
		expect(sendCommand).toHaveBeenCalledTimes(1);
		sends[0].reply.resolve({ success: false, error: "Figma API not available" });
		await expect(first).rejects.toThrow("Figma API not available");
		await expect(second).rejects.toThrow("Figma API not available");
	});

	it("forgetSharedReads makes the next read send again while the old one still settles", async () => {
		const { server, connector, sendCommand, sends } = setup();

		const before = connector.readVariables("A");
		server.forgetSharedReads();
		const after = connector.readVariables("A");
		expect(sendCommand).toHaveBeenCalledTimes(2);

		const oldData = snapshot("A", "old");
		const newData = snapshot("A", "new");
		sends[0].reply.resolve({ success: true, data: oldData });
		expect(await before).toBe(oldData);
		sends[1].reply.resolve({ success: true, data: newData });
		expect(await after).toBe(newData);
	});

	it("an old read settling after forgetSharedReads leaves the newer shared read in place", async () => {
		const { server, connector, sendCommand, sends } = setup();

		const read1 = connector.readVariables("A");
		server.forgetSharedReads();
		const read2 = connector.readVariables("A");
		expect(sendCommand).toHaveBeenCalledTimes(2);

		sends[0].reply.resolve({ success: true, data: snapshot("A", "old") });
		await read1;
		await flush();

		// read 2 is still in flight, and read 3 joins it.
		const read3 = connector.readVariables("A");
		expect(sendCommand).toHaveBeenCalledTimes(2);

		const newData = snapshot("A", "new");
		sends[1].reply.resolve({ success: true, data: newData });
		expect(await read2).toBe(newData);
		expect(await read3).toBe(newData);
	});

	it("invalidating a cache wired to forgetSharedReads stops a later read joining an earlier one", async () => {
		const { server, connector, sendCommand, sends } = setup();
		// The wiring the server uses for its own variables cache.
		const cache = new VariablesCache((k) => server.forgetSharedReads(k));

		const beforeWrite = connector.readVariables("A");
		cache.clear(); // a variable write
		const afterWrite = connector.readVariables("A");
		expect(sendCommand).toHaveBeenCalledTimes(2);

		const readOfB = connector.readVariables("B");
		expect(sendCommand).toHaveBeenCalledTimes(3);

		cache.delete("A"); // a document edit in A
		const afterEdit = connector.readVariables("A");
		expect(sendCommand).toHaveBeenCalledTimes(4);

		// An edit in A doesn't end B's shared read: a later read of B joins it.
		const joinsB = connector.readVariables("B");
		expect(sendCommand).toHaveBeenCalledTimes(4);

		const data = sends.map((send, i) => snapshot(send.targetFileKey ?? "?", `read-${i}`));
		sends.forEach((send, i) => send.reply.resolve({ success: true, data: data[i] }));
		expect(await beforeWrite).toBe(data[0]);
		expect(await afterWrite).toBe(data[1]);
		expect(await readOfB).toBe(data[2]);
		expect(await afterEdit).toBe(data[3]);
		expect(await joinsB).toBe(data[2]);
	});

	it("shareRead removes a settled read, so a later read of the same key runs again", async () => {
		const server = new FigmaWebSocketServer({ port: 0 });
		const read = jest.fn(async () => "value");

		expect(await server.shareRead("k", read)).toBe("value");
		await flush();
		expect(await server.shareRead("k", read)).toBe("value");
		expect(read).toHaveBeenCalledTimes(2);
	});
});

describe("shared component scans and per-file forgetting", () => {
	it("concurrent getLocalComponents for one file send one GET_LOCAL_COMPONENTS and all get its reply", async () => {
		const { connector, sendCommand, sends, activeFile } = setup();
		activeFile.mockReturnValue("A");

		const scans = [
			connector.getLocalComponents(),
			connector.getLocalComponents(),
			connector.getLocalComponents(),
		];
		expect(sendCommand).toHaveBeenCalledTimes(1);
		expect(sendCommand).toHaveBeenCalledWith("GET_LOCAL_COMPONENTS", {}, 300000);

		const reply = { success: true, data: { components: [] } };
		sends[0].reply.resolve(reply);
		for (const result of await Promise.all(scans)) expect(result).toBe(reply);
	});

	it("bound connectors for two files send two scans", async () => {
		const { server, sendCommand, sends } = setup();
		const a = new WebSocketConnector(server, "A").getLocalComponents();
		const b = new WebSocketConnector(server, "B").getLocalComponents();
		expect(sendCommand).toHaveBeenCalledTimes(2);
		expect(sends.map((s) => s.targetFileKey)).toEqual(["A", "B"]);
		sends[0].reply.resolve({ tag: "A" });
		sends[1].reply.resolve({ tag: "B" });
		expect(await a).toEqual({ tag: "A" });
		expect(await b).toEqual({ tag: "B" });
	});

	it("a failed shared scan rejects every caller and the next scan sends again", async () => {
		const { connector, sendCommand, sends, activeFile } = setup();
		activeFile.mockReturnValue("A");

		const first = connector.getLocalComponents();
		const second = connector.getLocalComponents();
		expect(sendCommand).toHaveBeenCalledTimes(1);
		sends[0].reply.reject(new Error("timed out"));
		await expect(first).rejects.toThrow("timed out");
		await expect(second).rejects.toThrow("timed out");

		const third = connector.getLocalComponents();
		expect(sendCommand).toHaveBeenCalledTimes(2);
		sends[1].reply.resolve({ ok: true });
		expect(await third).toEqual({ ok: true });
	});

	it("forgetSharedReads(\"A\") ends only A's shared reads", async () => {
		const { server, sendCommand, sends } = setup();
		const a = new WebSocketConnector(server, "A");
		const b = new WebSocketConnector(server, "B");

		const scanA = a.getLocalComponents();
		const scanB = b.getLocalComponents();
		const varsA = a.readVariables("A");
		expect(sendCommand).toHaveBeenCalledTimes(3);

		server.forgetSharedReads("A");
		const scanA2 = a.getLocalComponents();
		const varsA2 = a.readVariables("A");
		expect(sendCommand).toHaveBeenCalledTimes(5);
		const scanB2 = b.getLocalComponents();
		expect(sendCommand).toHaveBeenCalledTimes(5);

		sends[0].reply.resolve({});
		sends[1].reply.resolve({ tag: "B" });
		sends[2].reply.resolve({ success: true, data: snapshot("A") });
		sends[3].reply.resolve({});
		sends[4].reply.resolve({ success: true, data: snapshot("A") });
		await Promise.all([scanA, scanB, varsA, scanA2, varsA2]);
		expect(await scanB2).toEqual({ tag: "B" });
	});

	it("forgetSharedReads matches the whole file key", async () => {
		const { server, connector, sendCommand, sends } = setup();

		const first = connector.readVariables("AB");
		server.forgetSharedReads("A");
		server.forgetSharedReads("B");
		const second = connector.readVariables("AB");
		expect(sendCommand).toHaveBeenCalledTimes(1);

		sends[0].reply.resolve({ success: true, data: snapshot("AB") });
		await Promise.all([first, second]);
	});

	it("forgetSharedReads() with no key ends every shared read", async () => {
		const { server, connector, sendCommand, sends } = setup();

		const a = connector.readVariables("A");
		const b = connector.readVariables("B");
		server.forgetSharedReads();
		const a2 = connector.readVariables("A");
		const b2 = connector.readVariables("B");
		expect(sendCommand).toHaveBeenCalledTimes(4);

		for (const s of sends) s.reply.resolve({ success: true, data: snapshot("A") });
		await Promise.all([a, b, a2, b2]);
	});
});
