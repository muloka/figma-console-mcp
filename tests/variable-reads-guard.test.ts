/**
 * #14: every variable read goes through IFigmaConnector.readVariables, which
 * reads the Plugin API live (REFRESH_VARIABLES). The old reads either served
 * the plugin's connect-time copy (getVariablesFromPluginUI) or dropped
 * codeSyntax (getVariables, via EXECUTE_CODE); neither may come back.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const SRC = join(__dirname, "..", "src");

function sourceFiles(dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return sourceFiles(path);
		return path.endsWith(".ts") ? [path] : [];
	});
}

describe("variable reads", () => {
	it("no source file reads variables any other way", () => {
		const offenders = sourceFiles(SRC).flatMap((file) =>
			readFileSync(file, "utf-8")
				.split("\n")
				.map((line, i) => ({ line, at: `${file.slice(SRC.length + 1)}:${i + 1}` }))
				.filter(({ line }) => /getVariablesFromPluginUI|\.getVariables\(|\.refreshVariables\(/.test(line))
				.map(({ at, line }) => `${at}: ${line.trim()}`),
		);
		expect(offenders).toEqual([]);
	});
});
