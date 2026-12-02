/**
 * A raw newline-delimited JSON-RPC session over a spawned `tsx <script>`
 * process, for tests that need exact control of the message sequence (e.g. a
 * server/discover probe followed by an initialize fallback).
 */
import { spawn } from "node:child_process";
import { join } from "node:path";

const REPO_ROOT = join(__dirname, "..", "..");
const TSX = join(REPO_ROOT, "node_modules", ".bin", process.platform === "win32" ? "tsx.cmd" : "tsx");

export function rawStdioSession(scriptPath: string, env: Record<string, string>) {
	const child = spawn(TSX, [scriptPath], {
		cwd: REPO_ROOT,
		env: { ...process.env, ...env } as Record<string, string>,
		stdio: ["pipe", "pipe", "ignore"],
	});
	const replies = new Map<number, any>();
	const waiters = new Map<number, (m: any) => void>();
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
			child.stdin!.write(`${JSON.stringify(message)}\n`);
		},
		reply(id: number): Promise<any> {
			return new Promise<any>((resolve, reject) => {
				if (replies.has(id)) return resolve(replies.get(id));
				const t = setTimeout(() => reject(new Error(`no reply to id ${id}`)), 30_000);
				waiters.set(id, (m) => {
					clearTimeout(t);
					resolve(m);
				});
			});
		},
		kill(): void {
			child.kill("SIGTERM");
		},
	};
}
