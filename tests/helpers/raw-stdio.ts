/**
 * A raw newline-delimited JSON-RPC session over a spawned `node --import tsx
 * <script>` process (the PID is the server itself, so SIGKILL reaches it), for tests that need exact control of the message sequence (e.g. a
 * server/discover probe followed by an initialize fallback).
 */
import { spawn } from "node:child_process";
import { basename, join } from "node:path";

const REPO_ROOT = join(__dirname, "..", "..");

/** Child env: process.env minus MCP_HTTP_PORT (never open HTTP, e.g. on a live :3333), then the caller's overrides. */
export function childEnv(env: Record<string, string> = {}): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(process.env)) if (v !== undefined) out[k] = v;
	delete out.MCP_HTTP_PORT;
	return { ...out, ...env };
}

/** Ties a spawned child to this Jest run (see tests/setup/remove-tmpdir.cjs); scripts ignore it. After `node -e <code>` it must follow `--`. */
export function testRunMarker(): string {
	return `--fcm-test-run=${basename(process.env.FCM_JEST_TMPDIR ?? "")}`;
}

export type KillResult = { code: number | null; signal: NodeJS.Signals | null; forced: boolean };

export function rawStdioSession(
	scriptPath: string,
	env: Record<string, string> = {},
	opts: { stdinClosed?: boolean } = {},
) {
	const child = spawn(process.execPath, ["--import", "tsx", scriptPath, testRunMarker()], {
		cwd: REPO_ROOT,
		env: childEnv(env),
		stdio: [opts.stdinClosed ? "ignore" : "pipe", "pipe", "ignore"],
	});
	const replies = new Map<number, any>();
	const waiters = new Map<number, (m: any) => void>();
	const pending = new Map<number, { timer: NodeJS.Timeout; reject: (e: Error) => void }>();
	let exited: Promise<KillResult> | undefined;
	let exitInfo: { code: number | null; signal: NodeJS.Signals | null } | undefined;
	child.once("exit", (code, signal) => {
		exitInfo = { code, signal };
	});
	let buffer = "";
	child.stdout!.on("data", (d) => {
		buffer += d.toString();
		let nl: number;
		while ((nl = buffer.indexOf("\n")) >= 0) {
			const line = buffer.slice(0, nl);
			buffer = buffer.slice(nl + 1);
			try {
				const m = JSON.parse(line);
				if (typeof m.id === "number") {
					replies.set(m.id, m);
					waiters.get(m.id)?.(m);
				}
			} catch {
				/* not a JSON-RPC line */
			}
		}
	});
	return {
		send(message: unknown): void {
			child.stdin?.write(`${JSON.stringify(message)}\n`);
		},
		reply(id: number): Promise<any> {
			return new Promise<any>((resolve, reject) => {
				if (replies.has(id)) return resolve(replies.get(id));
				const timer = setTimeout(() => {
					pending.delete(id);
					reject(new Error(`no reply to id ${id}`));
				}, 30_000);
				pending.set(id, { timer, reject });
				waiters.set(id, (m) => {
					clearTimeout(timer);
					pending.delete(id);
					resolve(m);
				});
			});
		},
		/** End the child's stdin (EOF). No-op when spawned with stdinClosed. */
		closeStdin(): void {
			child.stdin?.end();
		},
		/** Resolves with the exit status, or "timeout" if the child is still running after timeoutMs. */
		exited(timeoutMs: number): Promise<{ code: number | null; signal: NodeJS.Signals | null } | "timeout"> {
			if (exitInfo) return Promise.resolve(exitInfo);
			return new Promise((resolve) => {
				const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
					clearTimeout(timer);
					resolve({ code, signal });
				};
				const timer = setTimeout(() => {
					child.removeListener("exit", onExit);
					resolve("timeout");
				}, timeoutMs);
				child.once("exit", onExit);
			});
		},
		/** SIGTERM, wait for exit, SIGKILL after 5 s (forced: true). Safe to call twice. */
		kill(): Promise<KillResult> {
			if (exited) return exited;
			for (const { timer, reject } of pending.values()) {
				clearTimeout(timer);
				reject(new Error("session killed"));
			}
			pending.clear();
			exited = new Promise<KillResult>((resolve) => {
				if (exitInfo) return resolve({ ...exitInfo, forced: false });
				let forced = false;
				const force = setTimeout(() => {
					forced = true;
					child.kill("SIGKILL");
				}, 5_000);
				child.once("exit", (code, signal) => {
					clearTimeout(force);
					resolve({ code, signal, forced });
				});
				child.kill("SIGTERM");
			});
			return exited;
		},
	};
}
