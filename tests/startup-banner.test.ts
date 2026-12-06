/**
 * The terminal start banner and connection lines: the text itself, and a real
 * server started in a child process with and without a terminal.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectionLine, startupBanner } from "../src/core/startup-banner";
import { childEnv, testRunMarker } from "./helpers/raw-stdio";

const PATH = "/Users/you/.figma-console-mcp/toko-relay/manifest.json";

describe("startupBanner", () => {
	it("macOS with HTTP: the full banner", () => {
		expect(startupBanner({ version: "0.6.8", manifestPath: PATH, platform: "darwin", httpPort: 3333 })).toBe(
			"\n" +
			"Figma Console MCP 0.6.8 is running.\n" +
			"\n" +
			"First time? In Figma Desktop, choose Plugins → Development → Import plugin from manifest…\n" +
			"and pick this file:\n" +
			`  ${PATH}\n` +
			"The folder is hidden on a Mac: in the file dialog, press Command+Shift+G and paste the path.\n" +
			"\n" +
			"Then run Toko Relay in each file you want to work on: Plugins → Development → Toko Relay.\n" +
			"AI apps can connect at http://localhost:3333/mcp. Leave this window open.\n" +
			"\n",
		);
	});
	it("not macOS: no Command+Shift+G line", () => {
		for (const platform of ["win32", "linux"] as const)
			expect(startupBanner({ version: "0.6.8", manifestPath: PATH, platform, httpPort: 3333 })).not.toContain("Command+Shift+G");
	});
	it("without HTTP: no AI-apps line and no 'Leave this window open'", () => {
		const text = startupBanner({ version: "0.6.8", manifestPath: PATH, platform: "darwin", httpPort: null });
		expect(text).not.toContain("AI apps can connect");
		expect(text).not.toContain("Leave this window open");
		expect(text).toContain("Then run Toko Relay in each file you want to work on: Plugins → Development → Toko Relay.\n\n");
	});
	it("no manifest path: no import block and no Mac line", () => {
		const text = startupBanner({ version: "0.6.8", manifestPath: null, platform: "darwin", httpPort: null });
		expect(text).not.toContain("First time?");
		expect(text).not.toContain("Command+Shift+G");
		expect(text).toContain("Then run Toko Relay");
	});
	it("connection lines name the file", () => {
		expect(connectionLine("connected", { fileKey: "K1", fileName: "Brand Library" })).toBe("✓ Toko Relay connected: Brand Library\n");
		expect(connectionLine("disconnected", { fileKey: "K1", fileName: "Brand Library" })).toBe("✗ Toko Relay disconnected: Brand Library\n");
	});
	it("a file with no name falls back to its key", () => {
		expect(connectionLine("connected", { fileKey: "K1", fileName: "" })).toBe("✓ Toko Relay connected: K1\n");
		expect(connectionLine("connected", { fileKey: "K1" })).toBe("✓ Toko Relay connected: K1\n");
	});
});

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

async function runHelper(mode: "--tty" | "--no-tty") {
	const dir = mkdtempSync(join(tmpdir(), "fcm-banner-"));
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

	it("in a terminal: the banner and connection lines go to stderr, the info line is hidden", async () => {
		const { dir, httpPort, stdout, stderr, code } = await runHelper("--tty");
		expect(code).toBe(0);
		expect(stderr).toContain(`Figma Console MCP ${version} is running.`);
		expect(stderr).toContain(join(dir, ".figma-console-mcp", "toko-relay", "manifest.json"));
		expect(stderr).toContain(`AI apps can connect at http://localhost:${httpPort}/mcp.`);
		expect(stderr.includes("Command+Shift+G")).toBe(process.platform === "darwin");
		expect(stderr).toContain("✓ Toko Relay connected: Brand Library");
		expect(stderr).toContain("✗ Toko Relay disconnected: Brand Library");
		expect(stderr).not.toContain("Starting Figma Console MCP");
		// No plugin can reach this server's port, so this warning would always fire;
		// in a terminal the banner already says to run the plugin.
		expect(stderr).not.toContain("WebSocket transport not available yet");
		expect(stdout).not.toContain("is running");
	});

	it("not in a terminal: no banner or connection lines, the info line is still logged", async () => {
		const { stderr, code } = await runHelper("--no-tty");
		expect(code).toBe(0);
		expect(stderr).not.toContain("is running.");
		expect(stderr).not.toContain("✓ Toko Relay");
		expect(stderr).not.toContain("✗ Toko Relay");
		expect(stderr).toContain("Starting Figma Console MCP");
		expect(stderr).toContain("WebSocket transport not available yet");
	});
});
