/**
 * Each command carries the name of the app whose request sent it (#56). A name
 * is never borrowed: not from another client, and not from an earlier request
 * on the same connection.
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { CLIENT_INFO_META_KEY } from "@modelcontextprotocol/server";
import { clientAppName } from "../src/core/client-app";
import { childEnv, testRunMarker } from "./helpers/raw-stdio";

describe("the app a command is sent under", () => {
	let seen: Record<string, string | null>;

	beforeAll(() => {
		const out = execFileSync(
			process.execPath,
			["--import", "tsx", "tests/helpers/app-names.ts", testRunMarker()],
			{ cwd: join(__dirname, ".."), env: childEnv(), encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"] },
		);
		seen = JSON.parse(out.trim().split("\n").at(-1)!);
	});

	it.each([
		["a 2025-era HTTP call has none, though another request gave one", "http-2025", null],
		["the title, when a request gives one", "http-title", "Codex"],
		["the name, without a title", "http-name", "claude-ai"],
		["none, when a request gives none, whoever called before", "http-none", null],
		["the name, when the title is blank", "http-blank-title", "cursor"],
		["its own, with another call in flight: the first", "at-once-first", "first"],
		["its own, with another call in flight: the second", "at-once-second", "second"],
		["over stdio, what initialize gave", "stdio", "Claude Code"],
		["over stdio, none for a request that carries an identity without a name", "stdio-nameless-request", null],
		["over stdio, what initialize gave, when a handler gets no context", "stdio-no-context", "Claude Code"],
	])("%s", (_what, call, name) => {
		expect(seen[call]).toBe(name);
	});
});

describe("clientAppName", () => {
	const server = (info: unknown) => ({ server: { getClientVersion: () => info } });

	it.each([
		["nothing at all", undefined, undefined],
		["a server that isn't one", {}, {}],
		["a server that throws", {}, { server: { getClientVersion: () => { throw new Error("not connected"); } } }],
		["a client info that isn't an object", { mcpReq: { envelope: { [CLIENT_INFO_META_KEY]: "Codex" } } }, undefined],
		["names that aren't strings", { mcpReq: { envelope: { [CLIENT_INFO_META_KEY]: { name: 7, title: {} } } } }, undefined],
		["an empty name", {}, server({ name: "" })],
	])("gives no name and doesn't throw for %s", (_what, ctx, from) => {
		expect(clientAppName(ctx, from)).toBeUndefined();
	});

	it("cuts a name to 200 characters, between characters", () => {
		expect(clientAppName({}, server({ name: "🦊".repeat(5000) }))).toBe("🦊".repeat(200));
		expect(clientAppName({}, server({ title: "x".repeat(200) }))).toBe("x".repeat(200));
	});

	it("trims the name", () => {
		expect(clientAppName({}, server({ name: " cursor\n" }))).toBe("cursor");
	});
});
