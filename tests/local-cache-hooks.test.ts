import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { childEnv, testRunMarker } from "./helpers/raw-stdio";

const REPO_ROOT = join(__dirname, "..");

describe("local.ts cache wiring", () => {
	it("the server's caches end that server's shared reads", () => {
		const out = execFileSync(
			process.execPath,
			["--import", "tsx", "tests/helpers/cache-hooks.ts", testRunMarker()],
			{ cwd: REPO_ROOT, env: childEnv(), encoding: "utf8", timeout: 30_000 },
		);
		expect(JSON.parse(out)).toEqual({ first: ["A", "B", null, null], second: [] });
	});

	it("local.ts attaches the invalidation wiring and keeps no cache code in its handlers", () => {
		const src = readFileSync(join(REPO_ROOT, "src", "local.ts"), "utf8");
		expect(src.match(/attachCacheInvalidation\(this\.wsServer/g)).toHaveLength(1);
		expect(src).not.toMatch(/variablesCache\.delete\(/);
		expect(src).not.toMatch(/manifestCache\.invalidate\(/);
	});

	it("REST variables are cached only through restVariablesCacheData", () => {
		const read = (...parts: string[]) => readFileSync(join(REPO_ROOT, ...parts), "utf8");
		const count = (src: string, re: RegExp) => (src.match(re) || []).length;
		const local = read("src", "local.ts");
		expect(count(local, /restVariablesCacheData\(/g)).toBe(2);
		expect(count(read("src", "core", "figma-tools.ts"), /restVariablesCacheData\(/g)).toBe(2);
		expect(count(local, /formatVariables\(cached\)/g)).toBe(0);
	});
});
