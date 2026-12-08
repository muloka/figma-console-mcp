/**
 * Whole-script checks on the plugin sources (#31): parse errors, method-table
 * and onclick calls to functions that don't exist, and names nothing
 * declares.
 */
import * as ts from "typescript";
import { Script } from "node:vm";

/** The globals Figma gives code.js, for undeclaredNames. */
export const PLUGIN_GLOBALS =
	"declare var figma: any; declare var __html__: string; declare var __uiFiles__: any; declare var console: any; " +
	"declare function setTimeout(...args: any[]): any; declare function clearTimeout(...args: any[]): any;";

/** The body of the one inline `<script>` (no `src`) in `html`. */
export function inlineScript(html: string): string {
	const scripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)];
	if (scripts.length !== 1) {
		throw new Error(`expected one inline <script>, found ${scripts.length}`);
	}
	return scripts[0][1];
}

/** null when `source` compiles as a script, or the parse error's message. */
export function syntaxError(source: string, filename: string): string | null {
	try {
		new Script(source, { filename });
		return null;
	} catch (e) {
		return e instanceof Error ? e.message : String(e);
	}
}

const IDENT = "[A-Za-z_$][\\w$]*";

function escapeName(name: string): string {
	return name.replace(/\$/g, "\\$");
}

function defines(script: string, name: string): boolean {
	const n = escapeName(name);
	return new RegExp(
		`window\\.${n}\\s*=(?!=)|\\bfunction\\s+${n}\\s*\\(|\\b(?:var|let|const)\\s+${n}\\s*=(?!=)`,
	).test(script);
}

function undefinedOf(names: string[], script: string): string[] {
	return [...new Set(names)].filter((name) => !defines(script, name)).sort();
}

/** The name in each `window.<name>(` call in `table`, in order, repeats included. */
export function windowCalls(table: string): string[] {
	return [...table.matchAll(new RegExp(`window\\.(${IDENT})\\s*\\(`, "g"))].map((m) => m[1]);
}

/**
 * The function each inline `onclick` in the markup (before the first
 * `<script`) calls, in order. Throws on an onclick that doesn't start with
 * `<name>(`, so a form the check can't read fails instead of going unchecked.
 */
export function onclickTargets(html: string): string[] {
	const scriptAt = html.indexOf("<script");
	const markup = scriptAt < 0 ? html : html.slice(0, scriptAt);
	const call = new RegExp(`^\\s*(${IDENT})\\s*\\(`);
	return [...markup.matchAll(/\bonclick\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)].map((m) => {
		const value = m[1] ?? m[2];
		const name = call.exec(value)?.[1];
		if (!name) {
			throw new Error(`onclick ${JSON.stringify(value)} doesn't start with a call to a named function`);
		}
		return name;
	});
}

/** Names called as `window.<name>(` in `table` that `script` never defines. */
export function undefinedWindowCalls(script: string, table: string): string[] {
	return undefinedOf(windowCalls(table), script);
}

/** Functions inline `onclick`s in the markup call that `script` never defines. */
export function undefinedOnclickTargets(html: string, script: string): string[] {
	return undefinedOf(onclickTargets(html), script);
}

/**
 * TypeScript's "Cannot find name" diagnostics for `source`, checked as
 * JavaScript with only `opts.lib` and the declarations in `opts.globals`
 * (`types: []`, so no @types package leaks in). Each entry reads
 * "line N: <message>".
 */
export function undeclaredNames(source: string, opts: { lib: string[]; globals: string }): string[] {
	const files: Record<string, string> = { "/source.js": source, "/globals.d.ts": opts.globals };
	const options: ts.CompilerOptions = {
		allowJs: true,
		checkJs: true,
		noEmit: true,
		types: [],
		target: ts.ScriptTarget.ES2020,
		lib: opts.lib,
	};
	const host = ts.createCompilerHost(options);
	const getSourceFile = host.getSourceFile.bind(host);
	host.getSourceFile = (fileName, languageVersion, ...rest) =>
		files[fileName] !== undefined
			? ts.createSourceFile(fileName, files[fileName], languageVersion)
			: getSourceFile(fileName, languageVersion, ...rest);
	const fileExists = host.fileExists.bind(host);
	host.fileExists = (fileName) => files[fileName] !== undefined || fileExists(fileName);
	const readFile = host.readFile.bind(host);
	host.readFile = (fileName) => files[fileName] ?? readFile(fileName);

	const program = ts.createProgram(Object.keys(files), options, host);
	const sourceFile = program.getSourceFile("/source.js");
	if (!sourceFile) throw new Error("TypeScript didn't load the source");
	return ts
		.getPreEmitDiagnostics(program, sourceFile)
		.map((d) => ({ d, message: ts.flattenDiagnosticMessageText(d.messageText, " ") }))
		.filter(({ message }) => message.startsWith("Cannot find name"))
		.map(({ d, message }) => `line ${sourceFile.getLineAndCharacterOfPosition(d.start ?? 0).line + 1}: ${message}`);
}
