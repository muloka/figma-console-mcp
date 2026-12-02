import { spawn } from "node:child_process";
import { killAndWait } from "./helpers/kill-and-wait";
import { testRunMarker } from "./helpers/raw-stdio";

describe("killAndWait", () => {
	it("sends SIGKILL to a child that ignores SIGTERM", async () => {
		const child = spawn(
			process.execPath,
			["-e", "process.on('SIGTERM',()=>{}); console.log('ready'); setInterval(()=>{},1000)", "--", testRunMarker()],
			{ stdio: ["ignore", "pipe", "ignore"] },
		);
		await new Promise<void>((resolve, reject) => {
			child.once("error", reject);
			child.stdout!.on("data", (d) => d.toString().includes("ready") && resolve());
		});
		const result = await killAndWait(child, 500);
		expect(result).toMatchObject({ signal: "SIGKILL", forced: true });
	});

	it("returns at once for a child that already exited", async () => {
		const child = spawn(process.execPath, ["-e", "", "--", testRunMarker()], { stdio: "ignore" });
		await new Promise((r) => child.once("exit", r));
		const result = await killAndWait(child, 500);
		expect(result.forced).toBe(false);
		expect(result.code).toBe(0);
	});

	it("tolerates undefined", async () => {
		expect((await killAndWait(undefined)).forced).toBe(false);
	});
});
