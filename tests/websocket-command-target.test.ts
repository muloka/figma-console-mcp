import { FigmaWebSocketServer } from "../src/core/websocket-server";
import { newToolCallRecord, runInToolCall } from "../src/core/call-context";

describe("sendCommand records its resolved target in the current call", () => {
	let server: FigmaWebSocketServer | undefined;

	function setup(opts: { active?: string | null; send?: jest.Mock } = {}) {
		server = new FigmaWebSocketServer({} as any);
		const send = opts.send ?? jest.fn();
		const client = () => ({ ws: { readyState: 1, send }, fileInfo: { fileName: "f" }, lastActivity: 0 });
		(server as any).clients = new Map([
			["file-key", client()],
			["other", client()],
		]);
		(server as any)._activeFileKey = opts.active === undefined ? "file-key" : opts.active;
		return { server, send };
	}

	afterEach(() => {
		if (server) {
			const pending = (server as any).pendingRequests as Map<string, { timeoutId: ReturnType<typeof setTimeout> }>;
			for (const { timeoutId } of pending.values()) clearTimeout(timeoutId);
			pending.clear();
			server = undefined;
		}
	});

	it("a sent command records its resolved target", () => {
		const { server } = setup();
		const record = newToolCallRecord();
		runInToolCall(record, () => {
			void server.sendCommand("PING", {}, 50);
		});
		expect([...record.files]).toEqual(["file-key"]);
	});

	it("a command that times out stays recorded", async () => {
		const { server } = setup();
		const record = newToolCallRecord();
		const p = runInToolCall(record, () => server.sendCommand("PING", {}, 50));
		await expect(p).rejects.toThrow(/timed out/);
		expect([...record.files]).toEqual(["file-key"]);
	});

	it("an explicit target is recorded, not the active file", () => {
		const { server } = setup();
		const record = newToolCallRecord();
		runInToolCall(record, () => {
			void server.sendCommand("PING", {}, 50, "other");
		});
		expect([...record.files]).toEqual(["other"]);
	});

	it("a command rejected before sending records nothing", async () => {
		const { server } = setup();
		const record = newToolCallRecord();
		await expect(runInToolCall(record, () => server.sendCommand("PING", {}, 50, "missing"))).rejects.toThrow();
		expect(record.files.size).toBe(0);

		(server as any)._activeFileKey = null;
		await expect(runInToolCall(record, () => server.sendCommand("PING", {}, 50))).rejects.toThrow();
		expect(record.files.size).toBe(0);
	});

	it("a send that throws records nothing", async () => {
		const send = jest.fn(() => {
			throw new Error("socket gone");
		});
		const { server } = setup({ send });
		const record = newToolCallRecord();
		await expect(runInToolCall(record, () => server.sendCommand("PING", {}, 50))).rejects.toThrow(/Failed to send/);
		expect(record.files.size).toBe(0);
	});

	it("sendCommand outside any call still sends", () => {
		const { server, send } = setup();
		expect(() => void server.sendCommand("PING", {}, 50)).not.toThrow();
		expect(send).toHaveBeenCalledTimes(1);
	});
});
