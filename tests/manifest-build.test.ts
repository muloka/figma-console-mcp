/**
 * ensureManifest: the one design-system manifest build the four manifest tools share.
 *
 * A build is pinned when it starts to the file it's given, or else to the active
 * file's key. It stores through the manifest cache's generation guard, so a
 * build that an invalidation of its file overtook still returns its manifest
 * but never becomes the cached state.
 * Every connector here is a fake whose replies the test settles by hand, except
 * in the last test, which runs a real WebSocketConnector over a server that is
 * never started.
 */
import { DesignSystemManifestCache } from "../src/core/design-system-manifest";
import { ensureManifest, manifestLoadError, type ManifestBuildDeps } from "../src/core/manifest-build";
import type { IFigmaConnector } from "../src/core/figma-connector";
import { FigmaWebSocketServer } from "../src/core/websocket-server";
import { WebSocketConnector } from "../src/core/websocket-connector";

jest.mock("../src/core/logger", () => {
	const quiet = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
	return { createChildLogger: () => quiet, logger: quiet };
});

interface Deferred<T> {
	promise: Promise<T>;
	resolve: (value: T) => void;
	reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	let reject!: (reason: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

/** Lets settled promises run their handlers. */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

const urlOf = (fileKey: string) => `https://www.figma.com/design/${fileKey}/Test-file`;

const variables = (fileKey: string | null = "A") => ({
	success: true as const,
	timestamp: 1,
	fileKey,
	variables: [
		{ id: "V1", name: "color/blue", resolvedType: "COLOR", variableCollectionId: "C1", valuesByMode: { m1: { r: 0, g: 0, b: 1, a: 1 } } },
	],
	variableCollections: [{ id: "C1", name: "primitives", modes: [{ modeId: "m1", name: "Default" }], defaultModeId: "m1" }],
});

const components = () => ({
	success: true,
	data: {
		components: [{ key: "c1", nodeId: "1:1", name: "Button", width: 80, height: 32 }],
		componentSets: [],
	},
});

/** One getConnector call: the connector it returned, with its read and scan settled by hand. */
interface ConnectorCall {
	boundTo: string | undefined;
	readArgs: Array<string | undefined>;
	read: Deferred<any>;
	scan: Deferred<any>;
}

function setup(url: string | null = urlOf("A")) {
	const onInvalidate = jest.fn();
	const manifestCache = new DesignSystemManifestCache(onInvalidate);
	const calls: ConnectorCall[] = [];
	const getConnector = jest.fn(async (fileKey?: string): Promise<IFigmaConnector> => {
		const call: ConnectorCall = { boundTo: fileKey, readArgs: [], read: deferred(), scan: deferred() };
		calls.push(call);
		const connector = {
			readVariables: jest.fn((key: string | undefined) => {
				call.readArgs.push(key);
				return call.read.promise;
			}),
			getLocalComponents: jest.fn(() => call.scan.promise),
		};
		return connector as unknown as IFigmaConnector;
	});
	const deps: ManifestBuildDeps = { manifestCache, getConnector, getFileUrl: (k) => (k ? urlOf(k) : url) };
	return { deps, manifestCache, onInvalidate, getConnector, calls };
}

/** Answers a build's variable read and component scan successfully. */
function answer(call: ConnectorCall) {
	call.read.resolve(variables(call.boundTo ?? null));
	call.scan.resolve(components());
}

describe("ensureManifest", () => {
	it("a build overtaken by invalidate(fileKey) returns its manifest uncached, and the next call rebuilds", async () => {
		const { deps, manifestCache, getConnector, calls } = setup();

		const build = ensureManifest(deps);
		await flush(); // the variable read is in flight
		manifestCache.invalidate("A");
		answer(calls[0]);
		const result = await build;

		expect(result.wasLoaded).toBe(true);
		expect(result.componentsError).toBeNull();
		expect(result.variablesError).toBeNull();
		expect(result.cacheEntry.manifest.summary.totalComponents).toBe(1);
		expect(result.cacheEntry.manifest.summary.totalTokens).toBe(1);
		expect(manifestCache.get("A")).toBeNull();

		const next = ensureManifest(deps);
		expect(getConnector).toHaveBeenCalledTimes(2);
		answer(calls[1]);
		const rebuilt = await next;
		expect(rebuilt.wasLoaded).toBe(true);
		expect(manifestCache.get("A")).toBe(rebuilt.cacheEntry);
	});

	it("a build overtaken by invalidateAll() returns its manifest uncached, and the next call rebuilds", async () => {
		const { deps, manifestCache, getConnector, calls } = setup();

		const build = ensureManifest(deps);
		await flush();
		manifestCache.invalidateAll();
		answer(calls[0]);
		const result = await build;

		expect(result.wasLoaded).toBe(true);
		expect(result.cacheEntry.manifest.summary.totalComponents).toBe(1);
		expect(manifestCache.get("A")).toBeNull();

		const next = ensureManifest(deps);
		expect(getConnector).toHaveBeenCalledTimes(2);
		answer(calls[1]);
		const rebuilt = await next;
		expect(manifestCache.get("A")).toBe(rebuilt.cacheEntry);
	});

	it("an invalidation of another file doesn't stop it caching", async () => {
		const { deps, manifestCache, calls } = setup();

		const build = ensureManifest(deps);
		await flush();
		manifestCache.invalidate("B");
		answer(calls[0]);
		const result = await build;

		expect(manifestCache.get("A")).toBe(result.cacheEntry);
		expect(result.cacheEntry.fileKey).toBe("A");
	});

	it("a cache hit returns wasLoaded false without calling getConnector", async () => {
		const { deps, getConnector, calls } = setup();

		const first = ensureManifest(deps);
		answer(calls[0]);
		const loaded = await first;
		expect(loaded.wasLoaded).toBe(true);
		getConnector.mockClear();

		const hit = await ensureManifest(deps);
		expect(hit.wasLoaded).toBe(false);
		expect(hit.fileKey).toBe("A");
		expect(hit.cacheEntry).toBe(loaded.cacheEntry);
		expect(hit.componentsError).toBeNull();
		expect(hit.variablesError).toBeNull();
		expect(getConnector).not.toHaveBeenCalled();
	});

	it("a components failure and a variables failure are each returned, and nothing is cached", async () => {
		const { deps, manifestCache, calls } = setup();

		// Variables fail, components succeed.
		const varsFail = ensureManifest(deps);
		await flush();
		calls[0].read.reject(new Error("variables refused"));
		calls[0].scan.resolve(components());
		const first = await varsFail;
		expect(first.variablesError).toBe("variables refused");
		expect(first.componentsError).toBeNull();
		expect(first.cacheEntry.manifest.summary.totalComponents).toBe(1);
		expect(manifestCache.get("A")).toBeNull();

		// Components fail (a plugin-side failure), variables succeed.
		const scanFail = ensureManifest(deps);
		await flush();
		calls[1].read.resolve(variables("A"));
		calls[1].scan.resolve({ success: false, error: "scan failed" });
		const second = await scanFail;
		expect(second.componentsError).toBe("scan failed");
		expect(second.variablesError).toBeNull();
		expect(second.cacheEntry.manifest.summary.totalTokens).toBe(1);
		expect(manifestCache.get("A")).toBeNull();

		// Components fail by rejecting.
		const scanThrows = ensureManifest(deps);
		await flush();
		calls[2].read.resolve(variables("A"));
		calls[2].scan.reject(new Error("timed out"));
		const third = await scanThrows;
		expect(third.componentsError).toBe("timed out");
		expect(manifestCache.get("A")).toBeNull();
	});

	it("a load that fails with an empty message is still a failure, and isn't cached", async () => {
		const { deps, manifestCache, getConnector, calls } = setup();

		// The scan rejects with an empty message.
		const scanFails = ensureManifest(deps);
		await flush();
		calls[0].read.resolve(variables("A"));
		calls[0].scan.reject(new Error(""));
		const first = await scanFails;
		expect(first.componentsError).toBe("the component scan failed without a message");
		expect(first.variablesError).toBeNull();
		expect(manifestCache.get("A")).toBeNull();

		// The next call rebuilds, and its variable read rejects with an empty message.
		const readFails = ensureManifest(deps);
		expect(getConnector).toHaveBeenCalledTimes(2);
		await flush();
		calls[1].read.reject(new Error(""));
		calls[1].scan.resolve(components());
		const second = await readFails;
		expect(second.wasLoaded).toBe(true);
		expect(second.variablesError).toBe("the variable read failed without a message");
		expect(second.componentsError).toBeNull();
		expect(manifestCache.get("A")).toBeNull();

		// And the next call rebuilds again.
		const next = ensureManifest(deps);
		expect(getConnector).toHaveBeenCalledTimes(3);
		answer(calls[2]);
		const rebuilt = await next;
		expect(rebuilt.wasLoaded).toBe(true);
		expect(manifestCache.get("A")).toBe(rebuilt.cacheEntry);
	});

	it("with a real key, the connector is bound to it and readVariables gets it", async () => {
		const { deps, getConnector, calls } = setup();

		const build = ensureManifest(deps);
		answer(calls[0]);
		const result = await build;

		expect(getConnector).toHaveBeenCalledWith("A");
		expect(calls[0].readArgs).toEqual(["A"]);
		expect(result.fileKey).toBe("A");
		expect(result.cacheEntry.manifest.fileKey).toBe("A");
	});

	it("with no active file, nothing is bound and nothing is cached", async () => {
		const { deps, manifestCache, getConnector, calls } = setup(null);

		const build = ensureManifest(deps);
		answer(calls[0]);
		const result = await build;

		expect(getConnector).toHaveBeenCalledWith(undefined);
		expect(calls[0].readArgs).toEqual([undefined]);
		expect(result.fileKey).toBe("unknown");
		expect(result.wasLoaded).toBe(true);
		expect(result.componentsError).toBeNull();
		expect(result.variablesError).toBeNull();
		expect(result.cacheEntry.manifest.summary.totalComponents).toBe(1);
		expect(manifestCache.get("unknown")).toBeNull();
	});

	it("forceRefresh invalidates the file first, and an older build in flight can't store over it", async () => {
		const { deps, manifestCache, onInvalidate, getConnector, calls } = setup();

		// Build 1 starts and stays pending.
		const build1 = ensureManifest(deps);
		await flush();
		expect(calls[0].readArgs).toEqual(["A"]);

		// A forced build 2 starts: it invalidates A (ending A's shared reads)
		// before it reads anything.
		const build2 = ensureManifest(deps, { forceRefresh: true });
		expect(onInvalidate).toHaveBeenCalledTimes(1);
		expect(onInvalidate).toHaveBeenCalledWith("A");
		expect(getConnector).toHaveBeenCalledTimes(2);

		// Build 2 resolves first: it is cached.
		answer(calls[1]);
		const second = await build2;
		expect(second.wasLoaded).toBe(true);
		expect(manifestCache.get("A")?.manifest).toBe(second.cacheEntry.manifest);

		// Build 1 resolves: it is refused, and the cache still holds build 2's manifest.
		answer(calls[0]);
		const first = await build1;
		expect(first.wasLoaded).toBe(true);
		expect(first.cacheEntry.manifest).not.toBe(second.cacheEntry.manifest);
		expect(manifestCache.get("A")?.manifest).toBe(second.cacheEntry.manifest);

		// A forced build over a cached entry rebuilds instead of returning it.
		const build3 = ensureManifest(deps, { forceRefresh: true });
		expect(getConnector).toHaveBeenCalledTimes(3);
		answer(calls[2]);
		const third = await build3;
		expect(third.wasLoaded).toBe(true);
		expect(manifestCache.get("A")?.manifest).toBe(third.cacheEntry.manifest);
	});

	it("builds and caches the file it's given, apart from the active file's", async () => {
		const { deps, manifestCache, onInvalidate, getConnector, calls } = setup();

		// D, while A is active: the connector, the read, the key and the URL are D's.
		const buildD = ensureManifest(deps, { fileKey: "D" });
		expect(getConnector).toHaveBeenCalledTimes(1);
		expect(getConnector).toHaveBeenLastCalledWith("D");
		answer(calls[0]);
		const d = await buildD;
		expect(calls[0].readArgs).toEqual(["D"]);
		expect(d.wasLoaded).toBe(true);
		expect(d.fileKey).toBe("D");
		expect(d.cacheEntry.manifest.fileKey).toBe("D");
		expect(d.cacheEntry.manifest.fileUrl).toBe(urlOf("D"));
		expect(manifestCache.get("D")).toBe(d.cacheEntry);
		expect(manifestCache.get("A")).toBeNull();

		// D again: a cache hit.
		const hit = await ensureManifest(deps, { fileKey: "D" });
		expect(hit.wasLoaded).toBe(false);
		expect(hit.fileKey).toBe("D");
		expect(hit.cacheEntry).toBe(d.cacheEntry);
		expect(getConnector).toHaveBeenCalledTimes(1);

		// No key: the active file A is built, not answered from D's entry.
		const buildA = ensureManifest(deps);
		expect(getConnector).toHaveBeenCalledTimes(2);
		expect(getConnector).toHaveBeenLastCalledWith("A");
		answer(calls[1]);
		const a = await buildA;
		expect(calls[1].readArgs).toEqual(["A"]);
		expect(a.wasLoaded).toBe(true);
		expect(a.fileKey).toBe("A");
		expect(a.cacheEntry.manifest.fileUrl).toBe(urlOf("A"));
		expect(manifestCache.get("A")).toBe(a.cacheEntry);
		expect(manifestCache.get("D")).toBe(d.cacheEntry);

		// A forced refresh of D invalidates and rebuilds D only: A's entry stays.
		const rebuildD = ensureManifest(deps, { fileKey: "D", forceRefresh: true });
		expect(onInvalidate.mock.calls).toEqual([["D"]]);
		expect(getConnector).toHaveBeenCalledTimes(3);
		expect(getConnector).toHaveBeenLastCalledWith("D");
		expect(manifestCache.get("A")).toBe(a.cacheEntry);
		answer(calls[2]);
		const d2 = await rebuildD;
		expect(calls[2].readArgs).toEqual(["D"]);
		expect(d2.wasLoaded).toBe(true);
		expect(d2.fileKey).toBe("D");
		expect(d2.cacheEntry).not.toBe(d.cacheEntry);
		expect(manifestCache.get("D")).toBe(d2.cacheEntry);
		expect(manifestCache.get("A")).toBe(a.cacheEntry);
	});

	it("forceRefresh with no real key invalidates nothing", async () => {
		const { deps, manifestCache, onInvalidate, calls } = setup(null);

		const build = ensureManifest(deps, { forceRefresh: true });
		answer(calls[0]);
		const result = await build;

		expect(onInvalidate).not.toHaveBeenCalled();
		expect(result.fileKey).toBe("unknown");
		expect(result.wasLoaded).toBe(true);
		expect(manifestCache.get("unknown")).toBeNull();
	});
});

describe("manifestLoadError", () => {
	it("names what couldn't be loaded, the file by its key, and the load's own error", () => {
		expect(manifestLoadError("components", "D", "scan broke")).toBe(
			"The components of file D could not be loaded (scan broke).",
		);
		expect(manifestLoadError("variables", "D", "vars broke")).toBe(
			"The variables of file D could not be loaded (vars broke).",
		);
	});

	it("names the active file when the build had no file key", () => {
		expect(manifestLoadError("components", "unknown", "timed out")).toBe(
			"The components of the active file could not be loaded (timed out).",
		);
	});
});

describe("ensureManifest over the real bridge connector", () => {
	it("two concurrent cold builds of one file send one REFRESH_VARIABLES and one GET_LOCAL_COMPONENTS, both to that file, even if the active file changes mid-build", async () => {
		const server = new FigmaWebSocketServer({ port: 0 });
		let activeFile = "A";
		jest.spyOn(server, "getActiveFileKey").mockImplementation(() => activeFile);
		const sends: Array<{ method: string; targetFileKey?: string; reply: Deferred<any> }> = [];
		jest.spyOn(server, "sendCommand").mockImplementation((method, _params, _timeoutMs, targetFileKey) => {
			const reply = deferred<any>();
			sends.push({ method, targetFileKey, reply });
			// The user switches to another file once the first command is out.
			activeFile = "B";
			return reply.promise;
		});
		const manifestCache = new DesignSystemManifestCache((fileKey) => server.forgetSharedReads(fileKey));
		const deps: ManifestBuildDeps = {
			manifestCache,
			getConnector: async (fileKey) => new WebSocketConnector(server, fileKey),
			getFileUrl: (k) => urlOf(k ?? activeFile),
		};

		const build1 = ensureManifest(deps);
		const build2 = ensureManifest(deps);
		await flush();
		expect(sends.map((s) => s.method)).toEqual(["REFRESH_VARIABLES"]);
		expect(activeFile).toBe("B");

		sends[0].reply.resolve({ success: true, data: { variables: variables().variables, variableCollections: variables().variableCollections } });
		await flush();
		expect(sends.map((s) => s.method)).toEqual(["REFRESH_VARIABLES", "GET_LOCAL_COMPONENTS"]);

		sends[1].reply.resolve(components());
		const [first, second] = await Promise.all([build1, build2]);

		expect(sends.map((s) => [s.method, s.targetFileKey])).toEqual([
			["REFRESH_VARIABLES", "A"],
			["GET_LOCAL_COMPONENTS", "A"],
		]);
		for (const result of [first, second]) {
			expect(result.fileKey).toBe("A");
			expect(result.componentsError).toBeNull();
			expect(result.variablesError).toBeNull();
			expect(result.cacheEntry.manifest.summary.totalComponents).toBe(1);
			expect(result.cacheEntry.manifest.summary.totalTokens).toBe(1);
		}
		expect(manifestCache.get("A")).not.toBeNull();
		expect(manifestCache.get("B")).toBeNull();
	});
});
