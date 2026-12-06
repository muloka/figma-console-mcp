/**
 * Decides when each piece of start screen text is written: the screen itself,
 * connection lines, update alerts and the one-time "hasn't connected" reminder.
 */

import type { StartState } from "./relay-record.js";
import {
	connectedLine,
	disconnectedLine,
	notConnectedReminder,
	startScreenText,
	updateAlert,
	type ScreenText,
} from "./start-screen-text.js";

export const REMINDER_DELAY_MS = 20_000;

export interface StartScreenOptions extends ScreenText {
	write: (text: string) => void;
	state: StartState;
	reminderDelayMs?: number;
}

export class StartScreen {
	private started = false;
	private held = "";
	private anyConnected = false;
	private updateAlertShown: boolean;
	// Connected files and whether each one's Toko Relay was out of date.
	private readonly connected = new Map<string, boolean>();
	private timer: NodeJS.Timeout | null = null;

	constructor(private readonly options: StartScreenOptions) {
		// An "update" start screen already shows the update steps.
		this.updateAlertShown = options.state === "update";
	}

	start(info: { version: string; httpPort: number | null; bridgeStarted: boolean }): void {
		const { write, state, reminderDelayMs, manifestPath, platform, style } = this.options;
		const text: ScreenText = { manifestPath, platform, style };
		this.started = true;
		write(startScreenText({ ...text, ...info, state }));
		if (this.held) {
			write(this.held);
			this.held = "";
		}
		if (info.bridgeStarted && !this.anyConnected) {
			this.timer = setTimeout(() => {
				this.timer = null;
				write(notConnectedReminder(state, text));
			}, reminderDelayMs ?? REMINDER_DELAY_MS);
			this.timer.unref();
		}
	}

	fileConnected(file: { fileKey: string; fileName?: string; pluginUpdateAvailable?: boolean }): void {
		this.anyConnected = true;
		this.clearTimer();
		const outdated = file.pluginUpdateAvailable === true;
		// A reconnect inside the server's grace period emits no disconnect.
		if (this.connected.get(file.fileKey) === outdated) return;
		this.connected.set(file.fileKey, outdated);
		let out = connectedLine(file, this.options.style);
		if (outdated) {
			out += updateAlert(file, !this.updateAlertShown, this.options);
			this.updateAlertShown = true;
		}
		this.emit(out);
	}

	fileDisconnected(file: { fileKey: string; fileName?: string }): void {
		this.connected.delete(file.fileKey);
		this.emit(disconnectedLine(file, this.options.style));
	}

	stop(): void {
		this.clearTimer();
	}

	private emit(text: string): void {
		if (this.started) this.options.write(text);
		else this.held += text;
	}

	private clearTimer(): void {
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
	}
}
