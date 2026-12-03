import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = readFileSync(join(__dirname, "..", "src", "local.ts"), "utf8");

describe("src/local.ts source guards", () => {
	it("src/local.ts has no dynamic imports", () => {
		expect(source).not.toMatch(/await import\(/);
	});

	it("src/local.ts has no unreachable cacheEntry replies", () => {
		expect(source).not.toMatch(/if \(!cacheEntry\)/);
	});
});
