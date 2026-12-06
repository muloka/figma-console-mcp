/**
 * The terminal start screen end to end: a real server started in a child
 * process with and without a terminal. The text itself is covered in
 * start-screen-text.test.ts.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLUGIN_NAME as N } from "../src/core/plugin-name";
import { readRelayRecord, relayRecordPath } from "../src/core/relay-record";
import { getBundledPluginVersion, getBundledForkPluginRevision } from "../src/core/websocket-server";
import { childEnv, testRunMarker } from "./helpers/raw-stdio";

function freePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const s = createServer();
		s.once("error", reject);
		s.listen(0, "127.0.0.1", () => {
			const { port } = s.address() as AddressInfo;
			s.close(() => resolve(port));
		});
	});
}

const REPO_ROOT = join(__dirname, "..");
const HELPER = join(__dirname, "helpers", "startup-banner-run.ts");
const version: string = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf-8")).version;

async function runHelper(mode: "--tty" | "--no-tty", home?: string) {
	const dir = home ?? mkdtempSync(join(tmpdir(), "fcm-banner-"));
	const httpPort = await freePort();
	const env = childEnv({
		HOME: dir,
		USERPROFILE: dir,
		TMPDIR: dir,
		FIGMA_WS_PORT: String(await freePort()),
		MCP_HTTP_PORT: String(httpPort),
	});
	delete env.LOG_LEVEL;
	const child = spawn(process.execPath, ["--import", "tsx", HELPER, mode, testRunMarker()], {
		cwd: REPO_ROOT,
		env,
		stdio: ["pipe", "pipe", "pipe"],
	});
	let stdout = "";
	let stderr = "";
	child.stdout.on("data", (d) => (stdout += d));
	child.stderr.on("data", (d) => (stderr += d));
	const code = await new Promise<number | null>((resolve, reject) => {
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			reject(new Error(`helper timed out\nstderr: ${stderr}`));
		}, 20_000);
		child.once("exit", (c) => {
			clearTimeout(timer);
			resolve(c);
		});
	});
	return { dir, httpPort, stdout, stderr, code };
}

describe("a started server", () => {
	jest.setTimeout(60_000);

	const bundled = () => ({ pluginVersion: getBundledPluginVersion(), forkPluginRevision: getBundledForkPluginRevision() });

	it("in a terminal, the first start: the setup steps, connection lines, no colors on a pipe, and the record", async () => {
		const { dir, httpPort, stdout, stderr, code } = await runHelper("--tty");
		expect(code).toBe(0);
		expect(stderr).toContain(`Figma Console is running  ${version}`);
		expect(stderr).toContain(`New to ${N}? Set it up once, in Figma Desktop:`);
		expect(stderr).toContain(join(dir, ".figma-console-mcp", "toko-relay", "manifest.json"));
		expect(stderr).toContain(`AI apps connect at http://localhost:${httpPort}/mcp`);
		expect(stderr.includes("Command+Shift+G")).toBe(process.platform === "darwin");
		expect(stderr).toContain("● Connected: Brand Library");
		expect(stderr).toContain("○ Disconnected: Brand Library");
		expect(stderr).not.toContain("\x1b["); // stderr is a pipe here
		expect(stderr).not.toContain("Starting Figma Console MCP");
		expect(stderr).not.toContain("WebSocket transport not available yet");
		expect(stdout).not.toContain("is running");
		expect(readRelayRecord(dir)).toEqual(bundled());
	});

	it("in a terminal, the next start: the everyday screen", async () => {
		const { dir } = await runHelper("--tty");
		const { stderr, code } = await runHelper("--tty", dir);
		expect(code).toBe(0);
		expect(stderr).not.toContain(`New to ${N}?`);
		expect(stderr).toContain(`In each file you want to use, choose`);
	});

	it("in a terminal, after a Toko Relay update: the update steps", async () => {
		const dir = mkdtempSync(join(tmpdir(), "fcm-banner-"));
		mkdirSync(join(dir, ".figma-console-mcp"), { recursive: true });
		writeFileSync(relayRecordPath(dir), JSON.stringify({ ...bundled(), forkPluginRevision: getBundledForkPluginRevision() - 1 }));
		const { stderr, code } = await runHelper("--tty", dir);
		expect(code).toBe(0);
		expect(stderr).toContain(`▲ ${N} has an update. Import it again, once, in Figma Desktop:`);
	});

	it("not in a terminal: no start screen, the log as before, and the record is still written", async () => {
		const { dir, stderr, code } = await runHelper("--no-tty");
		expect(code).toBe(0);
		expect(stderr).not.toContain("Figma Console is running");
		expect(stderr).not.toContain("Connected: Brand Library");
		expect(stderr).toContain("Starting Figma Console MCP");
		expect(stderr).toContain("WebSocket transport not available yet");
		expect(readRelayRecord(dir)).toEqual(bundled());
	});
});
