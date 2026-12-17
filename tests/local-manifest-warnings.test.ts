/**
 * The four design-system manifest tools when the component scan or the
 * variable read fails (#52 item 4): a tool whose answer needs the load that
 * failed answers with an error, not with empty data, and a tool that doesn't
 * need it succeeds with a warning. The replies come from
 * tests/helpers/manifest-warnings.ts, one fresh server per call. Tests that
 * pass before the change are labelled as regression controls.
 */
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { PLUGIN_NAME_WITH_OLD } from "../src/core/plugin-name";
import { childEnv, testRunMarker } from "./helpers/raw-stdio";

const REPO_ROOT = join(__dirname, "..");

type Call = { body: Record<string, any>; isError: boolean };
type Scenario = { search: Call; details: Call; tokens: Call; summary: Call; sent: string[] } & Record<string, any>;

const COMPONENTS_WARNING = /^Components fetch failed \(.*scan broke/;
const VARIABLES_WARNING = /^Variables fetch failed \(.*vars broke/;

describe("local.ts manifest tools when a load fails", () => {
	const run = (): Record<string, Scenario> =>
		JSON.parse(
			execFileSync(
				process.execPath,
				["--import", "tsx", "tests/helpers/manifest-warnings.ts", testRunMarker()],
				{ cwd: REPO_ROOT, env: childEnv(), encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] },
			),
		);
	let out: Record<string, Scenario>;
	beforeAll(() => {
		out = run();
	});

	describe("the component scan failed", () => {
		it("search is an error that says the search didn't run", () => {
			const { search } = out.componentsFail;
			expect(search.isError).toBe(true);
			expect(search.body.searched).toBe(false);
			expect(search.body.error).toMatch(/^Component search could not run: /);
			expect(search.body.error).toContain("scan broke");
			expect(search.body.fileKey).toBe("A");
			expect(search.body.hint).toContain(PLUGIN_NAME_WITH_OLD);
			expect(search.body.hint).toContain('not a "no matches" answer');
			expect("results" in search.body).toBe(false);
		});

		it("component details is an error that doesn't say the component wasn't found", () => {
			const { details } = out.componentsFail;
			expect(details.isError).toBe(true);
			expect(details.body.error).toContain("scan broke");
			expect(details.body.error).not.toContain("not found");
			expect(details.body.fileKey).toBe("A");
			expect(details.body.hint).toContain(PLUGIN_NAME_WITH_OLD);
			expect(details.body.hint).toContain('not a "not found" answer');
		});

		it("the summary is an error, with the component fields null and the tokens kept", () => {
			const { summary } = out.componentsFail;
			expect(summary.isError).toBe(true);
			expect(summary.body.success).toBe(false);
			expect(summary.body.error).toContain("scan broke");
			expect(summary.body.fileKey).toBe("A");
			expect(summary.body.categories).toBeNull();
			expect(summary.body.totals.components).toBeNull();
			expect(summary.body.totals.componentSets).toBeNull();
			expect(summary.body.totals.tokens).toBe(1);
			expect(summary.body.tokens.spacing.count).toBe(1);
			expect(summary.body.hint).toContain(PLUGIN_NAME_WITH_OLD);
			expect(summary.body.hint).not.toContain("figma_search_components");
		});

		it("token values succeeds with the components warning (regression control)", () => {
			const { tokens } = out.componentsFail;
			expect(tokens.isError).toBe(false);
			expect(tokens.body.success).toBe(true);
			expect(tokens.body.tokens.spacing["spacing/sm"].value).toBe(8);
			expect(tokens.body.warnings).toHaveLength(1);
			expect(tokens.body.warnings[0]).toMatch(COMPONENTS_WARNING);
		});
	});

	describe("the variable read failed", () => {
		it("token values is an error, with no tokens", () => {
			const { tokens } = out.variablesFail;
			expect(tokens.isError).toBe(true);
			expect(tokens.body.error).toContain("vars broke");
			expect(tokens.body.fileKey).toBe("A");
			expect(tokens.body.hint).toContain(PLUGIN_NAME_WITH_OLD);
			expect(tokens.body.hint).toContain('not a "no tokens" answer');
			expect("tokens" in tokens.body).toBe(false);
		});

		it("the summary succeeds with the variables warning, its component fields kept and its token fields null (Review Focus 4)", () => {
			const { summary } = out.variablesFail;
			expect(summary.isError).toBe(false);
			expect(summary.body.success).toBe(true);
			expect(summary.body.tokens).toBeNull();
			expect(summary.body.totals.tokens).toBeNull();
			expect(summary.body.totals.components).toBe(1);
			expect(summary.body.totals.componentSets).toBe(0);
			expect(summary.body.categories).toEqual([{ name: "Button", componentCount: 1, componentSetCount: 0 }]);
			expect(summary.body.warnings).toHaveLength(1);
			expect(summary.body.warnings[0]).toMatch(VARIABLES_WARNING);
			expect("error" in summary.body).toBe(false);
			// Only a failed component scan swaps the summary's hint.
			expect(summary.body.hint).toContain("figma_search_components");
		});

		it("search and component details succeed with the variables warning (regression controls)", () => {
			const { search, details } = out.variablesFail;
			expect(search.isError).toBe(false);
			expect(search.body.success).toBe(true);
			expect(search.body.results).toHaveLength(1);
			expect(search.body.warnings).toHaveLength(1);
			expect(search.body.warnings[0]).toMatch(VARIABLES_WARNING);
			expect(details.isError).toBe(false);
			expect(details.body.success).toBe(true);
			expect(details.body.component.name).toBe("Button");
			expect(details.body.warnings).toHaveLength(1);
			expect(details.body.warnings[0]).toMatch(VARIABLES_WARNING);
		});
	});

	describe("both loads failed", () => {
		it("search, component details, token values and the summary are all errors", () => {
			const { search, details, tokens, summary } = out.bothFail;
			expect([search.isError, details.isError, tokens.isError, summary.isError]).toEqual([true, true, true, true]);
			expect(search.body.searched).toBe(false);
			expect(search.body.error).toContain("scan broke");
			expect(details.body.error).toContain("scan broke");
			expect(tokens.body.error).toContain("vars broke");
		});

		it("the summary's error names both loads, and every component and token field is null", () => {
			const { summary } = out.bothFail;
			expect(summary.body.success).toBe(false);
			expect(summary.body.error).toContain("scan broke");
			expect(summary.body.error).toContain("vars broke");
			expect(summary.body.categories).toBeNull();
			expect(summary.body.totals.components).toBeNull();
			expect(summary.body.totals.componentSets).toBeNull();
			expect(summary.body.tokens).toBeNull();
			expect(summary.body.totals.tokens).toBeNull();
			expect(summary.body.hint).toContain(PLUGIN_NAME_WITH_OLD);
			expect(summary.body.hint).not.toContain("figma_search_components");
		});
	});

	describe("both loads succeeded", () => {
		it("all four succeed, with no warnings and no error", () => {
			const { search, details, tokens, summary } = out.ok;
			for (const [tool, reply] of Object.entries({ search, details, tokens, summary })) {
				expect({ tool, isError: reply.isError, success: reply.body.success }).toEqual({ tool, isError: false, success: true });
				expect({ tool, warnings: "warnings" in reply.body, error: "error" in reply.body }).toEqual({ tool, warnings: false, error: false });
			}
			expect(search.body.results).toHaveLength(1);
			expect(details.body.component.name).toBe("Button");
			expect(tokens.body.tokens.spacing["spacing/sm"].value).toBe(8);
			expect(summary.body.cached).toBe(false);
			expect(summary.body.totals.tokens).toBe(1);
			expect(summary.body.totals.components).toBe(1);
		});

		it("a search that matches nothing still succeeds with no results (regression control)", () => {
			const { searchNope } = out.ok;
			expect(searchNope.isError).toBe(false);
			expect(searchNope.body.success).toBe(true);
			expect(searchNope.body.results).toEqual([]);
			expect("searched" in searchNope.body).toBe(false);
		});

		it("a component that isn't in the file is still not found (regression control)", () => {
			const { detailsNope } = out.ok;
			expect(detailsNope.isError).toBe(true);
			expect(detailsNope.body.error).toContain("Component not found");
		});
	});

	it("an empty file's search and summary succeed, with nothing in them (regression control)", () => {
		const { search, summary } = out.emptyScan;
		expect(search.isError).toBe(false);
		expect(search.body.success).toBe(true);
		expect(search.body.results).toEqual([]);
		expect(summary.isError).toBe(false);
		expect(summary.body.success).toBe(true);
		expect(summary.body.totals.components).toBe(0);
	});

	it("a FigJam board sends no variable read, and token values and the summary succeed with no tokens and no warning (regression control)", () => {
		const { tokens, summary, sent } = out.figjam;
		expect(sent).not.toContain("REFRESH_VARIABLES");
		expect(sent).toContain("GET_LOCAL_COMPONENTS");
		expect(tokens.isError).toBe(false);
		expect(tokens.body.success).toBe(true);
		expect(tokens.body.tokens).toEqual({ colors: {}, spacing: {} });
		expect("warnings" in tokens.body).toBe(false);
		expect(summary.isError).toBe(false);
		expect(summary.body.success).toBe(true);
		expect(summary.body.totals.tokens).toBe(0);
		expect("warnings" in summary.body).toBe(false);
	});
});
