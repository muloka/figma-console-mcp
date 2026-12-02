import {
	currentCallFiles,
	newToolCallRecord,
	recordCommandTarget,
	runInToolCall,
} from "../src/core/call-context";

const tick = () => new Promise<void>((r) => setImmediate(r));

describe("call context", () => {
	it("parallel calls keep separate records across awaits", async () => {
		const r1 = newToolCallRecord();
		const r2 = newToolCallRecord();
		const call1 = runInToolCall(r1, async () => {
			await tick();
			recordCommandTarget("A");
			await tick();
		});
		const call2 = runInToolCall(r2, async () => {
			recordCommandTarget("B");
			await tick();
			recordCommandTarget("C");
		});
		await Promise.all([call1, call2]);
		expect([...r1.files]).toEqual(["A"]);
		expect([...r2.files].sort()).toEqual(["B", "C"]);
	});

	it("currentCallFiles is the call's own set inside a call and undefined outside", () => {
		const r = newToolCallRecord();
		expect(currentCallFiles()).toBeUndefined();
		runInToolCall(r, () => {
			expect(currentCallFiles()).toBe(r.files);
		});
		expect(currentCallFiles()).toBeUndefined();
	});

	it("recordCommandTarget outside a call does nothing and doesn't throw", () => {
		expect(() => recordCommandTarget("A")).not.toThrow();
		expect(currentCallFiles()).toBeUndefined();
	});

	it("a synchronous throw propagates and the record keeps what was recorded before it", () => {
		const r = newToolCallRecord();
		const err = new Error("boom");
		expect(() =>
			runInToolCall(r, () => {
				recordCommandTarget("A");
				throw err;
			}),
		).toThrow(err);
		expect([...r.files]).toEqual(["A"]);
	});
});
