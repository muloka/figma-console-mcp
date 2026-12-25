/**
 * The word lists the token-misuse lint rule reads a color variable's role
 * from. The server owns them and sends them with every lint call, so the
 * plugin keeps no copy.
 */

export interface TokenRoles {
	background: string[];
	foreground: string[];
	neither: string[];
}

export const DEFAULT_TOKEN_ROLES: Readonly<TokenRoles> = Object.freeze({
	background: Object.freeze(["bg", "background", "surface", "container"]) as string[],
	foreground: Object.freeze(["text", "fg", "foreground", "font"]) as string[],
	neither: Object.freeze(["stroke", "border", "outline", "divider", "ring", "shadow"]) as string[],
});

/** One word as the plugin splits names: `Surface`, `BG` and `bg2` pass; `on-surface`, `onSurface`, `bg_x` and `two words` don't. */
export const TOKEN_ROLE_WORD = /^(?:[A-Z0-9]+|[A-Z]?[a-z0-9]+)$/;

const ROLE_KEYS = ["background", "foreground", "neither"] as const;

function normalize(words: string[]): string[] {
	return [...new Set(words.map((word) => word.toLowerCase()))];
}

/** True when the caller gave at least one list, an empty one included. `{}` asks for the defaults. */
export function hasOwnTokenRoles(custom?: Partial<TokenRoles>): boolean {
	return ROLE_KEYS.some((key) => custom?.[key] !== undefined);
}

/**
 * Merge the given lists over the defaults. A given list replaces its default;
 * a list not given is its default minus every word in the given lists. A word
 * in two given lists throws.
 */
export function resolveTokenRoles(custom?: Partial<TokenRoles>): TokenRoles {
	const given: Partial<TokenRoles> = {};
	for (const key of ROLE_KEYS) {
		const list = custom?.[key];
		if (list) given[key] = normalize(list);
	}
	const owner = new Map<string, (typeof ROLE_KEYS)[number]>();
	for (const key of ROLE_KEYS) {
		for (const word of given[key] ?? []) {
			const first = owner.get(word);
			if (first) {
				throw new Error(`"${word}" is in both tokenRoles.${first} and tokenRoles.${key}. Give each word one role.`);
			}
			owner.set(word, key);
		}
	}
	const resolved = {} as TokenRoles;
	for (const key of ROLE_KEYS) {
		resolved[key] = given[key] ?? DEFAULT_TOKEN_ROLES[key].filter((word) => !owner.has(word));
	}
	return resolved;
}
