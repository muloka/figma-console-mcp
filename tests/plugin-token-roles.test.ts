/**
 * The plugin reads a color variable's role (background or foreground) from
 * the words in its name. The server owns the word lists; the plugin owns
 * only the matching.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_TOKEN_ROLES } from "../src/core/token-roles";
import { sliceSection } from "./helpers/plugin-sections";

const CODE = readFileSync(join(__dirname, "..", "figma-desktop-bridge", "code.js"), "utf8");

type Roles = { background: string[]; foreground: string[]; neither: string[] };
type Role = "background" | "foreground" | null;

function load() {
	const section = sliceSection(CODE, "token-roles", "code.js");
	return new Function(section + "\nreturn { tokenRoleOf, tokenNameSegments };")() as {
		tokenRoleOf: (name: unknown, roles: Roles) => Role;
		tokenNameSegments: (name: string) => string[][];
	};
}

describe("token roles in the plugin", () => {
	it.each<[string, Role]>([
		["color/button/primary/bg", "background"],
		["color/surface/text", "foreground"],
		["bg/text-input", "background"],
		["switch/on/bg", "background"],
		["primary-foreground", "foreground"],
		["surface-container-high", "background"],
		["bg-primary", "background"],
		["text-muted", "foreground"],
		["gray/900", null],
		["container/stroke-subtle", null],
		["border/on-surface", null],
		["outline-variant", null],
		["on-primary", "foreground"],
		["on-primary-container", "foreground"],
		["onSurface", "foreground"],
		["Color / Surface / Primary", "background"],
		["bg_primary", "background"],
		["color.background.neutral", "background"],
		["color.text.subtle", "foreground"],
		["surfaceContainerHigh", "background"],
		["bg/text-selection", "background"],
		["surface/text-field", "background"],
		["text/fill", "foreground"],
		["icon/fill", null],
		["stroke/text", null],
		["toggle/on-surface", "foreground"],
		["bg/surface", "background"],
		["Text/Default/Secondary", "foreground"],
	])("%s is %s", (name, role) => {
		expect(load().tokenRoleOf(name, DEFAULT_TOKEN_ROLES)).toBe(role);
	});

	it("tokenNameSegments splits segments and words", () => {
		expect(load().tokenNameSegments(" Color / onSurface_Variant.x-y ")).toEqual([
			["color"],
			["on", "surface", "variant"],
			["x", "y"],
		]);
	});

	it("custom lists change the answer", () => {
		const { tokenRoleOf } = load();
		expect(
			tokenRoleOf("text/fill", {
				...DEFAULT_TOKEN_ROLES,
				background: [...DEFAULT_TOKEN_ROLES.background, "fill"],
			}),
		).toBe("background");
		expect(
			tokenRoleOf("surface-container-high", {
				background: ["bg", "background", "surface"],
				foreground: DEFAULT_TOKEN_ROLES.foreground,
				neither: ["container"],
			}),
		).toBeNull();
	});

	it("a name that isn't a string has no role", () => {
		const { tokenRoleOf } = load();
		expect(tokenRoleOf(undefined, DEFAULT_TOKEN_ROLES)).toBeNull();
		expect(tokenRoleOf(42, DEFAULT_TOKEN_ROLES)).toBeNull();
	});
});
