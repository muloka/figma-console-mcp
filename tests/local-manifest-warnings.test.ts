import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { childEnv, testRunMarker } from "./helpers/raw-stdio";

const REPO_ROOT = join(__dirname, "..");

describe("local.ts manifest tool warnings", () => {
	const run = (): Record<string, any> =>
		JSON.parse(
			execFileSync(
				process.execPath,
				["--import", "tsx", "tests/helpers/manifest-warnings.ts", testRunMarker()],
				{ cwd: REPO_ROOT, env: childEnv(), encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] },
			),
		);
	let out: Record<string, any>;
	beforeAll(() => {
		out = run();
	});

	it("a failed component scan is reported on the not-found reply", () => {
		const { details, detailsIsError } = out.componentsFail;
		expect(detailsIsError).toBe(true);
		expect(details.warnings).toHaveLength(1);
		expect(details.warnings[0]).toMatch(/^Components fetch failed \(.*scan broke/);
	});

	it("a failed variables read is reported on component details and token values", () => {
		const { details, detailsIsError, tokens } = out.variablesFail;
		expect(detailsIsError).toBe(false);
		expect(details.success).toBe(true);
		expect(details.warnings).toHaveLength(1);
		expect(details.warnings[0]).toMatch(/^Variables fetch failed \(.*vars broke/);
		expect(tokens.success).toBe(true);
		expect(tokens.warnings).toEqual(details.warnings);
	});

	it("without a failure the replies carry no warnings key", () => {
		const { details, tokens } = out.ok;
		expect(details.success).toBe(true);
		expect("warnings" in details).toBe(false);
		expect("warnings" in tokens).toBe(false);
	});
});
