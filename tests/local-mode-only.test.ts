/**
 * Local Mode is the only mode this fork ships (Cloud Mode was removed in
 * 0.6.0), so nothing an agent reads may point it at Cloud Mode or the cloud
 * relay: not a tool's description or parameter text, and not the
 * figma_diagnose report.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { registerDiagnoseTool } from "../src/core/diagnose-tool";

const CLOUD_WORDING = /cloud mode|cloud relay|cloudflare|bridge\/relay|\bpaired\b/i;

describe("Local Mode only", () => {
	it("no tool description or parameter text mentions Cloud Mode or the cloud relay", () => {
		// tools-list-snapshot.test.ts pins the live tools/list to this baseline.
		const tools: Array<{ name: string }> = JSON.parse(
			readFileSync(join(__dirname, "snapshots", "tools-list.baseline.json"), "utf-8"),
		);
		const offenders = tools.filter((t) => CLOUD_WORDING.test(JSON.stringify(t))).map((t) => t.name);
		expect(offenders).toEqual([]);
	});

	it("figma_diagnose reports no Cloud Mode wording when no WebSocket server is running", async () => {
		let handler: ((args: { verbose: boolean }) => Promise<any>) | undefined;
		const capture = (...args: any[]) => {
			handler = args[args.length - 1];
		};
		// Either registration API: the last argument is the handler.
		const server = { tool: capture, registerTool: capture } as any;
		registerDiagnoseTool(server, {
			mode: "local",
			getServerVersion: () => "0.0.0-test",
			getPluginState: () => null,
			getTokenState: () => ({ hasToken: false }),
		});

		const result = await handler!({ verbose: false });
		const text: string = result.content[0].text;
		expect(text).toContain("FIGMA_ACCESS_TOKEN");
		expect(text).not.toMatch(/cloud/i);
	});
});
