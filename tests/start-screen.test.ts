import { REMINDER_DELAY_MS, StartScreen } from "../src/core/start-screen";
import type { StartState } from "../src/core/relay-record";
import { connectedLine, disconnectedLine, notConnectedReminder, startScreenText, updateAlert } from "../src/core/start-screen-text";
import { terminalStyle } from "../src/core/terminal-style";

const text = { manifestPath: "/m/manifest.json", platform: "darwin" as const, style: terminalStyle(false) };
const info = { version: "0.6.8", httpPort: null, bridgeStarted: true };
const A = { fileKey: "A", fileName: "Untitled" };
const B = { fileKey: "B", fileName: "Deck" };

function make(state: StartState = "current") {
	const out: string[] = [];
	const screen = new StartScreen({ ...text, state, write: (t) => out.push(t) });
	const banner = startScreenText({ ...text, ...info, state });
	return { screen, out, all: () => out.join(""), banner };
}

describe("StartScreen", () => {
	beforeEach(() => jest.useFakeTimers());
	afterEach(() => jest.useRealTimers());

	it("waits 20 s", () => {
		expect(REMINDER_DELAY_MS).toBe(20_000);
	});

	it("start writes the start screen for its state", () => {
		const { screen, all, banner } = make("first");
		screen.start(info);
		expect(all()).toBe(banner);
		screen.stop();
	});

	it("reminds once, 20 s after start, when nothing has connected", () => {
		const { screen, all, banner } = make("current");
		screen.start(info);
		jest.advanceTimersByTime(19_999);
		expect(all()).toBe(banner);
		jest.advanceTimersByTime(1);
		expect(all()).toBe(banner + notConnectedReminder("current", text));
		jest.advanceTimersByTime(120_000);
		expect(all()).toBe(banner + notConnectedReminder("current", text));
	});

	it("a first start gets the short reminder", () => {
		const { screen, all, banner } = make("first");
		screen.start(info);
		jest.advanceTimersByTime(20_000);
		expect(all()).toBe(banner + notConnectedReminder("first", text));
	});

	it("no reminder once a file has connected, even after it disconnects", () => {
		const { screen, all, banner } = make();
		screen.start(info);
		jest.advanceTimersByTime(5_000);
		screen.fileConnected(A);
		screen.fileDisconnected(A);
		jest.advanceTimersByTime(120_000);
		expect(all()).toBe(banner + connectedLine(A, text.style) + disconnectedLine(A, text.style));
	});

	it("no reminder when the plugin bridge didn't start", () => {
		const { screen, all, banner } = make();
		screen.start({ ...info, bridgeStarted: false });
		jest.advanceTimersByTime(120_000);
		expect(all()).toBe(banner);
	});

	it("a connection before the start screen follows it, and there's no reminder", () => {
		const { screen, all, banner } = make();
		screen.fileConnected(A);
		expect(all()).toBe("");
		screen.start(info);
		jest.advanceTimersByTime(120_000);
		expect(all()).toBe(banner + connectedLine(A, text.style));
	});

	it("the first out-of-date connection gets the steps, later ones one line", () => {
		const { screen, all, banner } = make();
		screen.start(info);
		screen.fileConnected({ ...A, pluginUpdateAvailable: true });
		screen.fileConnected({ ...B, pluginUpdateAvailable: true });
		screen.fileConnected({ fileKey: "C", fileName: "Up to date", pluginUpdateAvailable: false });
		expect(all()).toBe(
			banner +
			connectedLine(A, text.style) + updateAlert(A, true, text) +
			connectedLine(B, text.style) + updateAlert(B, false, text) +
			connectedLine({ fileKey: "C", fileName: "Up to date" }, text.style),
		);
		screen.stop();
	});

	it("stop cancels the reminder", () => {
		const { screen, all, banner } = make();
		screen.start(info);
		screen.stop();
		jest.advanceTimersByTime(120_000);
		expect(all()).toBe(banner);
	});
});

describe("the reminder timer", () => {
	it("doesn't keep the process alive", () => {
		const spy = jest.spyOn(global, "setTimeout");
		try {
			const { screen } = make();
			screen.start(info);
			const handle = spy.mock.results[spy.mock.results.length - 1].value as NodeJS.Timeout;
			expect(handle.hasRef()).toBe(false);
			screen.stop();
		} finally {
			spy.mockRestore();
		}
	});

	it("a connect alert after an update start is the one-line form", () => {
		const { screen, all, banner } = make("update");
		screen.start(info);
		screen.fileConnected({ ...A, pluginUpdateAvailable: true });
		expect(all()).toBe(banner + connectedLine(A, text.style) + updateAlert(A, false, text));
		screen.stop();
	});

	it("a repeat connect of a connected file with the same flag writes nothing", () => {
		const { screen, all, banner } = make();
		screen.start(info);
		screen.fileConnected({ ...A, pluginUpdateAvailable: true });
		screen.fileConnected({ ...A, pluginUpdateAvailable: true });
		expect(all()).toBe(banner + connectedLine(A, text.style) + updateAlert(A, true, text));
		const b = make();
		b.screen.start(info);
		b.screen.fileConnected(A);
		b.screen.fileConnected({ ...A, pluginUpdateAvailable: false });
		expect(b.all()).toBe(b.banner + connectedLine(A, text.style));
	});

	it("a connected file whose flag changes prints its connected line again, alerting only the first time", () => {
		const { screen, all, banner } = make();
		screen.start(info);
		screen.fileConnected({ ...A, pluginUpdateAvailable: true });
		screen.fileConnected({ ...A, pluginUpdateAvailable: false });
		expect(all()).toBe(banner + connectedLine(A, text.style) + updateAlert(A, true, text) + connectedLine(A, text.style));
	});

	it("connect, disconnect, connect writes all three lines", () => {
		const { screen, all, banner } = make();
		screen.start(info);
		screen.fileConnected(A);
		screen.fileDisconnected(A);
		screen.fileConnected(A);
		const c = connectedLine(A, text.style);
		expect(all()).toBe(banner + c + disconnectedLine(A, text.style) + c);
	});
});
