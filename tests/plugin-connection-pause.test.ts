/**
 * Pause must hold until Resume: while the window says "Paused — AI can't
 * make changes", no server may connect. This runs ui.html's real WebSocket
 * client (the whole connection IIFE) against a fake WebSocket, a fake fetch
 * and Jest's fake timers, with no DOM.
 */
import { uiSection } from "./helpers/plugin-sections";

/**
 * The connection IIFE, with one line added that hands the test its two
 * dialers and whether the scan's retry is armed.
 */
function connectionCode(): string {
	return (
		"(function() {\n" +
		uiSection("connection") +
		"      __expose({ wsReconnectPort: wsReconnectPort, wsConnectToPort: wsConnectToPort," +
		" scanRetryArmed: function() { return scanRetryTimer !== null; } });" +
		"\n})();\n"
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
	dial: {
		wsReconnectPort: (port: number) => void;
		wsConnectToPort: (port: number, v?: string) => void;
		scanRetryArmed: () => boolean;
	};
	handshake: jest.Mock;
	renderVersionLine: jest.Mock;
	log: jest.Mock;
	activity: jest.Mock;
}

function start(fetchImpl: (url: string) => Promise<unknown> = fakeFetch): Client {
	const window: Record<string, any> = { __figmaVariablesReady: false };
	const handshake = jest.fn(() => Promise.resolve({ success: true, fileInfo: { fileKey: "k" } }));
	const renderVersionLine = jest.fn();
	let dial: Client["dial"] | null = null;
	const log = jest.fn();
	const activity = jest.fn();
	const quiet = { log, warn: () => {}, error: () => {} };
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
		fetchImpl,
		undefined,
		quiet,
		() => {},
		renderVersionLine,
		handshake,
		activity,
		() => {},
		(d: Client["dial"]) => {
			dial = d;
		},
	);
	if (!dial) throw new Error("the connection IIFE didn't run to its end");
	return { window, dial, handshake, renderVersionLine, log, activity };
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

/**
 * Pause and Resume in one tick, as a fast click pair does. Pause closes the
 * old scan's sockets, and FakeSocket delivers each close event on a later
 * tick, so the old scan's events land after the Resume, while the new scan
 * is still running.
 */
function pauseThenResume(c: Client): void {
	c.window.__wsDisconnectAll();
	c.window.__wsManualScan();
}

/** The dials to `port` made after the first `since` sockets. */
const dialsTo = (port: number, since: number) => FakeSocket.all.slice(since).filter((s) => s.port === port);

describe("a fast Pause and Resume", () => {
	it("an open from before the Pause is closed after Resume, not added", async () => {
		FakeSocket.auto = false;
		const c = start();
		for (const s of FakeSocket.all) s.fail(); // the first scan finds nothing

		c.dial.wsConnectToPort(9230, "0.6.6");
		c.dial.wsReconnectPort(9231);
		c.window.__wsScanAndConnect();
		const fromDiscovery = FakeSocket.all.filter((s) => s.port === 9230).pop()!;
		const fromReconnect = FakeSocket.all.filter((s) => s.port === 9231).pop()!;
		const fromScan = FakeSocket.all.filter((s) => s.port === 9223).pop()!;
		const old = [fromDiscovery, fromReconnect, fromScan];
		expect(old.map((s) => s.readyState)).toEqual([0, 0, 0]);

		pauseThenResume(c);
		// Each one's open event was already queued when Pause closed it.
		for (const s of old) s.open();
		const holdsOld = () =>
			(c.window.__wsGetActiveConnections() as Array<{ ws: FakeSocket }>).filter((conn) => old.includes(conn.ws));
		expect(holdsOld()).toEqual([]);
		await jest.advanceTimersByTimeAsync(20000);

		expect(c.window.__wsIsPaused()).toBe(false);
		expect(holdsOld()).toEqual([]);
		expect(c.handshake).not.toHaveBeenCalled();
		for (const s of old) {
			// Once by Pause itself, once more by the stale open handler.
			expect(s.closes).toEqual([
				[1000, "Manual disconnect"],
				[1000, "Manual disconnect"],
			]);
			expect(s.sent).toEqual([]);
		}
	});

	it("a close queued before the Pause doesn't retry after Resume", async () => {
		FakeSocket.up.add(9223);
		const c = start();
		await jest.advanceTimersByTimeAsync(20);
		const sock = FakeSocket.all.find((s) => s.port === 9223 && s.readyState === 1)!;
		expect(live(c)).toBe(1);

		FakeSocket.up.delete(9223);
		// Its drop is already queued, so Pause's close() does nothing.
		sock.readyState = 3;
		const dialled = FakeSocket.all.length;
		pauseThenResume(c);
		c.log.mockClear();
		sock.onclose?.({ code: 1006, reason: "" });
		// The stale close returns before removeConnection and its log line.
		expect(c.log.mock.calls.filter((a) => String(a[0]).includes("disconnected from port"))).toEqual([]);
		await jest.advanceTimersByTimeAsync(1500);

		// The Resume scan's dial, and no same-port retry.
		expect(dialsTo(9223, dialled)).toHaveLength(1);
	});

	it("a close from before the Pause leaves the new scan alone", async () => {
		FakeSocket.auto = false;
		const c = start();
		pauseThenResume(c);
		await jest.advanceTimersByTimeAsync(1); // the old scan's close events

		expect(c.window.__wsIsScanning()).toBe(true);
		expect(c.dial.scanRetryArmed()).toBe(false);
	});

	it("a same-port retry from before the Pause doesn't dial", async () => {
		FakeSocket.up.add(9223);
		const c = start();
		await jest.advanceTimersByTimeAsync(20);
		const sock = FakeSocket.all.find((s) => s.port === 9223 && s.readyState === 1)!;
		expect(live(c)).toBe(1);

		FakeSocket.up.delete(9223);
		sock.fail(); // the server drops it: the close handler arms its 1s same-port retry
		const dialled = FakeSocket.all.length;
		pauseThenResume(c);
		await jest.advanceTimersByTimeAsync(1500);

		// The Resume scan's dial, not the retry's.
		expect(dialsTo(9223, dialled)).toHaveLength(1);
	});

	it("a discovery result from before the Pause doesn't dial", async () => {
		// Each probe waits until the test releases it, then answers as fakeFetch does then.
		const probes: string[] = [];
		const held: Array<() => void> = [];
		const gatedFetch = (url: string): Promise<unknown> => {
			probes.push(url);
			return new Promise((resolve, reject) => {
				held.push(() => {
					fakeFetch(url).then(resolve, reject);
				});
			});
		};
		const c = start(gatedFetch);
		for (let t = 0; probes.length === 0 && t < 10000; t += 100) await jest.advanceTimersByTimeAsync(100);
		expect(probes).toContain("http://localhost:9230/health");

		pauseThenResume(c);
		await jest.advanceTimersByTimeAsync(50);
		const resumeDial = FakeSocket.all.filter((s) => s.port === 9230).pop()!;
		expect(resumeDial.readyState).toBe(3); // the Resume scan's dial to 9230 failed

		FakeSocket.up.add(9230);
		const dialled = FakeSocket.all.length;
		for (const release of held.splice(0)) release();
		await jest.advanceTimersByTimeAsync(100);

		expect(dialsTo(9230, dialled)).toEqual([]);
	});

	it("Resume after a fast Pause still connects", async () => {
		FakeSocket.up.add(9224);
		const c = start();
		pauseThenResume(c);
		await jest.advanceTimersByTimeAsync(50);

		expect(c.window.__wsIsPaused()).toBe(false);
		expect(live(c)).toBe(1);
		expect(c.handshake).toHaveBeenCalledTimes(1);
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

const connectedLines = (c: Client) => c.activity.mock.calls.filter((a) => a[0] === "Connected").length;

describe("the Connected line", () => {
	it("the first connection logs it once", async () => {
		FakeSocket.up.add(9223);
		const c = start();
		await jest.advanceTimersByTimeAsync(50);
		expect(connectedLines(c)).toBe(1);
	});

	it("a second server doesn't log it again", async () => {
		FakeSocket.up.add(9223);
		FakeSocket.up.add(9224);
		const c = start();
		await jest.advanceTimersByTimeAsync(50);
		expect(live(c)).toBe(2);
		expect(connectedLines(c)).toBe(1);
	});

	it("a drop with another server still live logs nothing", async () => {
		FakeSocket.up.add(9223);
		FakeSocket.up.add(9224);
		const c = start();
		await jest.advanceTimersByTimeAsync(50);
		expect(live(c)).toBe(2);
		FakeSocket.up.delete(9224);
		FakeSocket.all.find((s) => s.port === 9224 && s.readyState === 1)!.fail();
		await jest.advanceTimersByTimeAsync(1500);
		expect(live(c)).toBe(1);
		expect(connectedLines(c)).toBe(1);
	});

	it("the same-port retry logs it again", async () => {
		FakeSocket.up.add(9223);
		const c = start();
		await jest.advanceTimersByTimeAsync(50);
		expect(connectedLines(c)).toBe(1);
		FakeSocket.all.find((s) => s.port === 9223 && s.readyState === 1)!.fail();
		await jest.advanceTimersByTimeAsync(1500);
		expect(live(c)).toBe(1);
		expect(connectedLines(c)).toBe(2);
	});

	it("discovery logs it", async () => {
		const c = start();
		await jest.advanceTimersByTimeAsync(20000);
		expect(connectedLines(c)).toBe(0);
		FakeSocket.up.add(9230);
		for (let t = 0; live(c) === 0 && t < 5000; t += 100) await jest.advanceTimersByTimeAsync(100);
		expect(live(c)).toBe(1);
		expect(connectedLines(c)).toBe(1);
	});

	it("Pause logs nothing, and Resume logs it once", async () => {
		FakeSocket.up.add(9223);
		const c = start();
		await jest.advanceTimersByTimeAsync(50);
		expect(connectedLines(c)).toBe(1);
		c.window.__wsDisconnectAll();
		await jest.advanceTimersByTimeAsync(20000);
		expect(connectedLines(c)).toBe(1);
		c.window.__wsManualScan();
		await jest.advanceTimersByTimeAsync(50);
		expect(connectedLines(c)).toBe(2);
	});
});
