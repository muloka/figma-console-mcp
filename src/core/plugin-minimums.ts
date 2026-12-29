/**
 * The commands an older plugin can't carry out, and the refusal sendCommand
 * gives instead of sending one (#126).
 *
 * People update the server first, and re-import the plugin when they get to
 * it, so a new server talks to an old plugin for a while. An old plugin runs
 * what it knows of a command and says nothing about the rest.
 *
 * Imports only plugin-name.ts and lint-rules.ts, so the tool wrappers can use
 * it without the WebSocket server.
 */

import { OPT_IN_LINT_RULES } from "./lint-rules.js";
import { PLUGIN_NAME, pluginUpdateHint } from "./plugin-name.js";

export interface PluginMinimum {
	method: string;
	/** The first FORK_PLUGIN_REVISION that carries it out. */
	needs: number;
	/** Starts the refusal, verb included, as in "Setting a variable's scopes needs". */
	what: string;
	/** True for the calls that need it, from the command's params. Left out: every call does. */
	when?: (params: Record<string, unknown>) => boolean;
}

/**
 * A row is for a command that an older plugin would answer with success while
 * it destroys something, leaves something behind or ignores an input. A
 * warning or a reply field the older plugin lacks doesn't earn one: every row
 * stops people from working until they re-import.
 */
export const PLUGIN_MINIMUMS: readonly PluginMinimum[] = [
	{
		// Before the row for tokenRoles, which would name the lower revision.
		method: "LINT_DESIGN",
		needs: 5,
		// An older one skips a rule it doesn't know, so the lint reads as clean.
		what: `The lint rules ${OPT_IN_LINT_RULES.join(" and ")} need`,
		when: (params) => Array.isArray(params.rules) && OPT_IN_LINT_RULES.some((rule) => (params.rules as unknown[]).includes(rule)),
	},
	{
		method: "LINT_DESIGN",
		needs: 4,
		what: "Your own word lists (tokenRoles) need",
		// The default lists go with every lint, so the tool says when the caller gave some.
		when: (params) => params.tokenRolesGiven === true,
	},
	{
		method: "UPDATE_VARIABLE",
		needs: 4,
		what: "Setting a variable's scopes needs",
		when: (params) => params.scopes !== undefined,
	},
	{
		method: "CREATE_SLOT",
		needs: 5,
		// An older one gives every variant's slot its own property, and ignores shareWith.
		what: "Making a slot needs",
	},
	{
		method: "APPEND_TO_SLOT",
		needs: 5,
		// An older one empties the slot before Figma refuses the content, and
		// takes a slot that lost its property for one, and clears it.
		what: "Putting content in a slot needs",
	},
	{
		method: "RESET_SLOT",
		needs: 5,
		// An older one can take a nested instance's slot of that name, and drop
		// what was in it. An ID can only mean one slot.
		what: "Resetting a slot by its name, not its slotId, needs",
		when: (params) => !params.slotId,
	},
	{
		method: "CREATE_COMPONENT_SET",
		needs: 5,
		// When it fails, an older one leaves components renamed and copies on the
		// page. It also calls a set with names Figma can't read a success.
		what: "Making a component set needs",
	},
	{
		method: "DELETE_NODE",
		needs: 5,
		// An older one turns the instances of a component inside into plain
		// frames, without a word. The server can't tell which nodes hold one.
		what: "Deleting a node needs",
	},
	{
		method: "CLONE_NODE",
		needs: 5,
		// An older one ignores the name, and leaves a copy outside the set.
		what: "Copying a variant into its set (variantName) needs",
		when: (params) => params.variantName !== undefined,
	},
	{
		method: "SET_TEXT_CONTENT",
		needs: 5,
		// An older one writes the text first, also when it's the same, which
		// takes the formatting off parts of it. It uses Regular for a style it
		// can't find, and calls all of it a success.
		what: "Setting a font or a size needs",
		when: (params) => params.fontFamily !== undefined || params.fontStyle !== undefined || params.fontSize !== undefined,
	},
	{
		method: "RESIZE_NODE",
		needs: 5,
		// An older one passes the missing height on, and Figma's error about it
		// doesn't say what to do.
		what: "Resizing without a height needs",
		when: (params) => params.height === undefined,
	},
];

/** Every refusal has this just before the file's name, so nothing in the name can hide it. */
const RUNNING_ONE = `of the ${PLUGIN_NAME} plugin, and the one running in "`;

/**
 * Why `file`'s plugin can't carry out this command, and how to re-import it;
 * undefined when it can. A plugin that reports no revision counts as 0.
 * `manifestPath` is the file to import, or null when the server can't name one.
 */
export function pluginTooOldMessage(
	method: string,
	params: Record<string, unknown>,
	file: { fileName: string; forkPluginRevision?: number | null },
	manifestPath: string | null,
): string | undefined {
	const revision = file.forkPluginRevision ?? 0;
	const row = PLUGIN_MINIMUMS.find((r) => r.method === method && revision < r.needs && (r.when?.(params) ?? true));
	if (!row) return undefined;
	const running = file.forkPluginRevision == null ? "revision 0 (it reports none)" : `revision ${revision}`;
	return `${row.what} revision ${row.needs} ${RUNNING_ONE}${file.fileName}" is ${running}, so nothing was sent. ${pluginUpdateHint(file.forkPluginRevision, manifestPath)}`;
}

/** True when `text` contains such a refusal, as a tool's error text does when it wraps one. */
export function isPluginTooOldMessage(text: string): boolean {
	return text.includes(RUNNING_ONE);
}
