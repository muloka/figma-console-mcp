/**
 * The names figma_lint_design takes in `rules`. The plugin skips a name it
 * doesn't know, and the lint then reads as clean, so the tool's schema refuses
 * one. `code.js` has the same lists, and a test compares them.
 */

/** Rules that plugin revision 5 added. An older plugin skips them. */
export const OPT_IN_LINT_RULES = ["hardcoded-stroke-color", "unbound-dimension"] as const;

export const LINT_GROUPS = ["all", "wcag", "best-practice", "design-system", "layout"] as const;

export const LINT_RULES = [
	"wcag-contrast",
	"wcag-text-size",
	"wcag-target-size",
	"wcag-line-height",
	"wcag-non-text-contrast",
	"wcag-color-only",
	"wcag-focus-indicator",
	"wcag-letter-spacing",
	"wcag-paragraph-spacing",
	"wcag-image-alt",
	"wcag-heading-hierarchy",
	"wcag-reflow",
	"wcag-reading-order",
	"wcag-disabled-no-context",
	"token-misuse",
	"hardcoded-color",
	"no-text-style",
	"default-name",
	"detached-component",
	"no-autolayout",
	"empty-container",
	...OPT_IN_LINT_RULES,
] as const;
