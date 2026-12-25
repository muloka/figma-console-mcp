import {
	callFileKey,
	currentCallApp,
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

	it("currentCallApp is the call's own app inside it, across awaits, and undefined outside", async () => {
		await Promise.all(
			["Codex", "Claude Code", undefined].map((app) =>
				runInToolCall(newToolCallRecord(app), async () => {
					expect(currentCallApp()).toBe(app);
					await tick();
					expect(currentCallApp()).toBe(app);
				}),
			),
		);
		expect(currentCallApp()).toBeUndefined();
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

describe("callFileKey", () => {
	it("inside a call, binds the first key and keeps it across awaits without resolving again", async () => {
		const resolveD = jest.fn(() => "D");
		await runInToolCall(newToolCallRecord(), async () => {
			expect(callFileKey(() => "A")).toBe("A");
			await tick();
			expect(callFileKey(resolveD)).toBe("A");
		});
		expect(resolveD).not.toHaveBeenCalled();
	});

	it("a resolve that returns undefined binds nothing", () => {
		runInToolCall(newToolCallRecord(), () => {
			expect(callFileKey(() => undefined)).toBeUndefined();
			expect(callFileKey(() => "D")).toBe("D");
		});
	});

	it("an empty key binds nothing", () => {
		runInToolCall(newToolCallRecord(), () => {
			expect(callFileKey(() => "")).toBeUndefined();
			expect(callFileKey(() => "D")).toBe("D");
		});
	});

	it("outside a call returns undefined without calling resolve", () => {
		const resolve = jest.fn(() => "A");
		expect(callFileKey(resolve)).toBeUndefined();
		expect(resolve).not.toHaveBeenCalled();
	});

	it("parallel calls each keep their own file across awaits", async () => {
		const seen: Record<string, Array<string | undefined>> = { one: [], two: [] };
		const call1 = runInToolCall(newToolCallRecord(), async () => {
			await tick();
			seen.one.push(callFileKey(() => "A"));
			await tick();
			seen.one.push(callFileKey(() => "X"));
		});
		const call2 = runInToolCall(newToolCallRecord(), async () => {
			seen.two.push(callFileKey(() => "B"));
			await tick();
			seen.two.push(callFileKey(() => "Y"));
		});
		await Promise.all([call1, call2]);
		expect(seen).toEqual({ one: ["A", "A"], two: ["B", "B"] });
	});
});
