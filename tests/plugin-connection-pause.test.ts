/**
 * Pause must hold until Resume: while the window says "Paused — AI can't
 * make changes", no server may connect. This runs ui.html's real WebSocket
 * client (the whole connection IIFE) against a fake WebSocket, a fake fetch
 * and Jest's fake timers, with no DOM.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const uiHtml = readFileSync(join(__dirname, "..", "figma-desktop-bridge", "ui.html"), "utf8");

const IIFE_START = "    (function() {\n      // Port range for multi-instance support";
const IIFE_END = "\n    })();\n";

/** The connection IIFE, with one line added that hands its two dialers to the test. */
function connectionCode(): string {
	const start = uiHtml.indexOf(IIFE_START);
	const end = uiHtml.indexOf(IIFE_END, start);
	if (start < 0 || end < 0) throw new Error("ui.html has no connection IIFE");
	return (
		uiHtml.slice(start, end) +
		"\n      __expose({ wsReconnectPort: wsReconnectPort, wsConnectToPort: wsConnectToPort });" +
		IIFE_END
	);
}

type Handler<E> = ((event: E) => void) | null;

class FakeSocket {
	static all: FakeSocket[] = [];
	/** Ports with a server listening. */
	static up = new Set<number>();
	/** Settle each dial on its own after 10ms; off, the test settles them. */
	static auto = true;

	readyState = 0;
	port: number;
	closes: Array<[number | undefined, string | undefined]> = [];
	sent: string[] = [];
	onopen: Handler<unknown> = null;
	onclose: Handler<{ code: number; reason: string }> = null;
	onerror: Handler<unknown> = null;
	onmessage: Handler<{ data: string }> = null;

	constructor(url: string) {
		this.port = Number(url.slice(url.lastIndexOf(":") + 1));
		FakeSocket.all.push(this);
		if (FakeSocket.auto) setTimeout(() => this.settle(), 10);
	}

	settle(): void {
		if (this.readyState !== 0) return;
		if (FakeSocket.up.has(this.port)) this.open();
		else this.fail();
	}

	/** The open event, delivered whatever happened since (a queued event does). */
	open(): void {
		this.readyState = 1;
		this.onopen?.({});
	}

	fail(): void {
		this.readyState = 3;
		this.onerror?.({});
		this.onclose?.({ code: 1006, reason: "" });
	}

	close(code?: number, reason?: string): void {
		this.closes.push([code, reason]);
		if (this.readyState === 3) return;
		const wasConnecting = this.readyState === 0;
		this.readyState = 3;
		setTimeout(() => {
			if (wasConnecting) this.onerror?.({});
			this.onclose?.(wasConnecting ? { code: 1006, reason: "" } : { code: code ?? 1005, reason: reason ?? "" });
		}, 0);
	}

	send(data: string): void {
		this.sent.push(data);
	}
}

/** Answers /health only on ports in FakeSocket.up, the way our server does. */
function fakeFetch(url: string): Promise<unknown> {
	const port = Number(url.split(":")[2].split("/")[0]);
	if (!FakeSocket.up.has(port)) return Promise.reject(new TypeError("connection refused"));
	return Promise.resolve({
		ok: true,
		json: () => Promise.resolve({ status: "ok", version: "0.6.6", clients: 0 }),
	});
}

interface Client {
	window: Record<string, any>;
	dial: { wsReconnectPort: (port: number) => void; wsConnectToPort: (port: number, v?: string) => void };
	handshake: jest.Mock;
	renderVersionLine: jest.Mock;
}

function start(): Client {
	const window: Record<string, any> = { __figmaVariablesReady: false };
	const handshake = jest.fn(() => Promise.resolve({ success: true, fileInfo: { fileKey: "k" } }));
	const renderVersionLine = jest.fn();
	let dial: Client["dial"] | null = null;
	const quiet = { log: () => {}, warn: () => {}, error: () => {} };
	new Function(
		"window",
		"WebSocket",
		"fetch",
		"AbortSignal",
		"console",
		"deriveAndRenderStatus",
		"renderVersionLine",
		"_origSendPluginCommand",
		"logWithHistory",
		"showUpdateBanner",
		"__expose",
		connectionCode(),
	)(
		window,
		FakeSocket,
		fakeFetch,
		undefined,
		quiet,
		() => {},
		renderVersionLine,
		handshake,
		() => {},
		() => {},
		(d: Client["dial"]) => {
			dial = d;
		},
	);
	if (!dial) throw new Error("the connection IIFE didn't run to its end");
	return { window, dial, handshake, renderVersionLine };
}

const live = (c: Client) => (c.window.__wsGetActiveConnections() as Array<{ ws: FakeSocket }>).length;

beforeEach(() => {
	jest.useFakeTimers();
	FakeSocket.all = [];
	FakeSocket.up = new Set();
	FakeSocket.auto = true;
});

afterEach(() => {
	jest.clearAllTimers();
	jest.useRealTimers();
});

describe("Pause holds until Resume", () => {
	it("a scan in flight when Pause is pressed doesn't connect a server that starts later", async () => {
		const c = start();
		// The first scan finds nothing (all ports refused at 10ms) and arms its
		// retry at 3s; this is the retry scan, mid-flight.
		await jest.advanceTimersByTimeAsync(3015);
		expect(FakeSocket.all.filter((s) => s.readyState === 0).length).toBeGreaterThan(0);

		c.window.__wsDisconnectAll();
		const dialledBeforePause = FakeSocket.all.length;
		FakeSocket.up.add(9224);
		await jest.advanceTimersByTimeAsync(20000); // past every scan retry and several discovery passes

		expect(c.window.__wsIsPaused()).toBe(true);
		expect(live(c)).toBe(0);
		expect(FakeSocket.all.slice(dialledBeforePause)).toEqual([]);
		expect(FakeSocket.all.some((s) => s.readyState === 1)).toBe(false);
		expect(c.handshake).not.toHaveBeenCalled();
	});

	it("Resume still connects once the server is there", async () => {
		const c = start();
		await jest.advanceTimersByTimeAsync(3015);
		c.window.__wsDisconnectAll();
		FakeSocket.up.add(9224);
		await jest.advanceTimersByTimeAsync(20000);

		c.window.__wsManualScan();
		await jest.advanceTimersByTimeAsync(50);

		expect(c.window.__wsIsPaused()).toBe(false);
		expect(live(c)).toBe(1);
		expect(c.handshake).toHaveBeenCalledTimes(1);
	});

	it("an open that lands after Pause is closed, not added", async () => {
		FakeSocket.auto = false;
		const c = start();
		for (const s of FakeSocket.all) s.fail(); // the first scan finds nothing

		c.dial.wsConnectToPort(9230, "0.6.6");
		c.dial.wsReconnectPort(9231);
		c.window.__wsScanAndConnect();
		const fromDiscovery = FakeSocket.all.filter((s) => s.port === 9230).pop()!;
		const fromReconnect = FakeSocket.all.filter((s) => s.port === 9231).pop()!;
		const fromScan = FakeSocket.all.filter((s) => s.port === 9223).pop()!;
		expect([fromDiscovery, fromReconnect, fromScan].map((s) => s.readyState)).toEqual([0, 0, 0]);

		c.window.__wsDisconnectAll();
		// Each one's open event was already queued when Pause closed it.
		for (const s of [fromDiscovery, fromReconnect, fromScan]) s.open();
		await jest.advanceTimersByTimeAsync(20000);

		expect(live(c)).toBe(0);
		expect(c.window.__wsGetActiveConnections()).toEqual([]);
		expect(c.handshake).not.toHaveBeenCalled();
		for (const s of [fromDiscovery, fromReconnect, fromScan]) {
			// Once by Pause itself, once more by the open handler's guard.
			expect(s.closes).toEqual([
				[1000, "Manual disconnect"],
				[1000, "Manual disconnect"],
			]);
			expect(s.sent).toEqual([]);
		}
	});
});

describe("the version line on connect", () => {
	it("SERVER_HELLO repaints the activity header's version", async () => {
		FakeSocket.up.add(9223);
		const c = start();
		await jest.advanceTimersByTimeAsync(20);
		const sock = FakeSocket.all.find((s) => s.port === 9223 && s.readyState === 1)!;
		expect(live(c)).toBe(1);
		c.renderVersionLine.mockClear();

		sock.onmessage?.({
			data: JSON.stringify({ type: "SERVER_HELLO", data: { port: 9223, pid: 1, serverVersion: "0.6.6" } }),
		});

		expect(c.window.__wsServerVersion()).toBe("0.6.6");
		expect(c.renderVersionLine).toHaveBeenCalled();
	});
});
