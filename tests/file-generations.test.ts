/**
 * FileGenerations: a per-file counter that never repeats a value for a file.
 */
import { FileGenerations } from "../src/core/file-generations";

describe("FileGenerations", () => {
	it("bump moves only that file", () => {
		const g = new FileGenerations();
		const a = g.get("A");
		const b = g.get("B");
		g.bump("A");
		expect(g.get("A")).not.toBe(a);
		expect(g.get("B")).toBe(b);
	});

	it("bumpAll moves every file, including ones never bumped", () => {
		const g = new FileGenerations();
		g.bump("A");
		const a = g.get("A");
		const never = g.get("Z");
		g.bumpAll();
		expect(g.get("A")).not.toBe(a);
		expect(g.get("Z")).not.toBe(never);
	});

	it("a bump after bumpAll moves that file past the bumpAll value", () => {
		const g = new FileGenerations();
		g.bumpAll();
		const afterAll = g.get("A");
		g.bump("A");
		expect(g.get("A")).toBeGreaterThan(afterAll);
		expect(g.get("B")).toBe(afterAll);
	});

	it("get never returns a value seen before for that file after any bump or bumpAll", () => {
		const g = new FileGenerations();
		const seen: number[] = [g.get("A")];
		const steps = [
			() => g.bump("A"),
			() => g.bumpAll(),
			() => g.bump("B"), // does not affect A
			() => g.bump("A"),
			() => g.bumpAll(),
			() => g.bump("A"),
		];
		const affectsA = [true, true, false, true, true, true];
		steps.forEach((step, i) => {
			const before = g.get("A");
			step();
			const after = g.get("A");
			if (affectsA[i]) {
				expect(after).toBeGreaterThan(before);
				expect(seen).not.toContain(after);
			} else {
				expect(after).toBe(before);
			}
			seen.push(after);
		});
	});
});
