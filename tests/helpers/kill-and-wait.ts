import type { ChildProcess } from "node:child_process";

export type KillResult = { code: number | null; signal: NodeJS.Signals | null; forced: boolean };

/** SIGTERM, wait for exit, SIGKILL after graceMs (forced: true). Returns at once for a child that already exited. */
export function killAndWait(child: ChildProcess | undefined, graceMs = 5000): Promise<KillResult> {
	if (!child) return Promise.resolve({ code: null, signal: null, forced: false });
	if (child.exitCode !== null || child.signalCode !== null) {
		return Promise.resolve({ code: child.exitCode, signal: child.signalCode, forced: false });
	}
	return new Promise<KillResult>((resolve) => {
		let forced = false;
		const timer = setTimeout(() => {
			forced = true;
			child.kill("SIGKILL");
		}, graceMs);
		child.once("exit", (code, signal) => {
			clearTimeout(timer);
			resolve({ code, signal, forced });
		});
		child.kill("SIGTERM");
	});
}
