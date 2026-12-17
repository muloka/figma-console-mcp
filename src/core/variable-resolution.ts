/**
 * Alias resolution for variables, shared by `figma_get_variables`, the
 * design-system manifest and the token exporter.
 *
 * It works on the variables-cache shape. A row is a variable in mode M of its
 * own collection R, and stands for "a frame set to M for R". Each hop of an
 * alias chain reads its target in:
 *   - M, when the target is in R (a pin never overrides a row's own mode);
 *   - the pinned mode, when `pins` has the target's collection;
 *   - otherwise the collection's default mode. That read is "defaulted" when
 *     the collection has more than one mode.
 */

export interface ResolvableVariable {
	id: string;
	name: string;
	resolvedType: string;
	variableCollectionId: string;
	valuesByMode?: Record<string, unknown>;
}
export interface ResolvableCollection {
	id: string;
	name: string;
	defaultModeId?: string;
	modes?: Array<{ modeId?: string; id?: string; name?: string }>;
}
export interface ResolveContext {
	variablesById: Map<string, ResolvableVariable>;
	collectionsById: Map<string, ResolvableCollection>;
	pins: Map<string, string>; // collectionId -> modeId
	/** collectionId -> its key in `AliasModes`: its name, or its ID when another collection here has the same name. */
	aliasModeKeys: Map<string, string>;
}
/** One hop of an alias chain, by names. */
export interface AliasHop {
	variable: string;
	collection: string;
	mode: string;
}
export interface ResolvedValue {
	value: string | number | boolean | null; // COLOR as hex
	rgba?: { r: number; g: number; b: number; a: number }; // COLOR only, full precision
	aliasTo?: string; // first hop's variable name
	defaulted?: true;
	aliasChain: AliasHop[];
	reason?: string; // only when value is null
}
export interface ResolvedModeEntry {
	value: ResolvedValue["value"];
	aliasTo?: string;
	defaulted?: true;
	reason?: string;
	aliasChain?: AliasHop[];
}
/**
 * The mode each foreign multi-mode collection was read in. Keyed by collection
 * name, or by collection ID when another collection in the context has exactly
 * the same name, so neither entry overwrites the other.
 */
export type AliasModes = Record<string, { mode: string; source: "default" | "resolveModes"; collectionId: string }>;

const MAX_HOPS = 10;

const modeIdOf = (m: { modeId?: string; id?: string } | undefined): string | null => m?.modeId || m?.id || null;

export function buildResolveContext(
	variables: ResolvableVariable[],
	collections: ResolvableCollection[],
	pins: Map<string, string> = new Map(),
): ResolveContext {
	const collectionsById = new Map(collections.map((c) => [c.id, c]));
	// Each collection's aliasModes key, worked out once over the context's
	// collections (one per ID), so it doesn't change with the rows a page or
	// filter leaves, and a name two collections share is never a key.
	const nameCounts = new Map<string, number>();
	for (const c of collectionsById.values()) nameCounts.set(c.name, (nameCounts.get(c.name) ?? 0) + 1);
	const aliasModeKeys = new Map<string, string>();
	for (const c of collectionsById.values()) aliasModeKeys.set(c.id, nameCounts.get(c.name)! > 1 ? c.id : c.name);
	return {
		variablesById: new Map(variables.map((x) => [x.id, x])),
		collectionsById,
		pins,
		aliasModeKeys,
	};
}

/** `defaultModeId`, then the first mode, then the variable's first `valuesByMode` key. */
export function defaultModeIdOf(collection: ResolvableCollection | undefined, variable?: ResolvableVariable): string | null {
	if (collection?.defaultModeId) return collection.defaultModeId;
	const first = modeIdOf(collection?.modes?.[0]);
	if (first) return first;
	return Object.keys(variable?.valuesByMode ?? {})[0] ?? null;
}

const modeName = (collection: ResolvableCollection | undefined, modeId: string): string =>
	collection?.modes?.find((m) => modeIdOf(m) === modeId)?.name || modeId;

/** Hex, uppercase: six digits when opaque, eight when translucent. */
export function formatColorHex(c: { r: number; g: number; b: number; a?: number }): string {
	const byte = (x: number) => Math.round(x * 255).toString(16).padStart(2, "0");
	const a = typeof c.a === "number" ? c.a : 1;
	return `#${byte(c.r)}${byte(c.g)}${byte(c.b)}${a < 1 ? byte(a) : ""}`.toUpperCase();
}

/** A composed colour: `{ color, opacity }` with no `r`, each part a literal or an alias. */
export function isComposedColor(value: unknown): value is { color: unknown; opacity: unknown } {
	return !!value && typeof value === "object" && "color" in value && "opacity" in value && !("r" in value);
}

/** Figma applies a composed colour's opacity only when the colour is fully opaque. */
export function composedAlpha(colorAlpha: number, opacityPercent: number): number {
	if (colorAlpha < 1) return colorAlpha;
	// Untested in Figma: an opacity outside 0–100. The alpha is clamped to 0–1.
	return Math.min(1, Math.max(0, opacityPercent / 100));
}

const isAlias = (value: unknown): value is { type: "VARIABLE_ALIAS"; id: string } =>
	!!value && typeof value === "object" && (value as { type?: unknown }).type === "VARIABLE_ALIAS";

const isRgb = (value: unknown): value is { r: number; g: number; b: number; a?: number } => {
	const c = value as { r?: unknown; g?: unknown; b?: unknown } | null;
	return !!c && typeof c === "object" && typeof c.r === "number" && typeof c.g === "number" && typeof c.b === "number";
};

type Step<T> = { ok: true; value: T } | { ok: false; reason: string };
type Rgba = { r: number; g: number; b: number; a: number };

/** Resolve one variable in one mode of its own collection. */
export function resolveVariableValue(
	variable: ResolvableVariable,
	modeId: string,
	ctx: ResolveContext,
	aliasModes?: AliasModes,
): ResolvedValue {
	const rowCollectionId = variable.variableCollectionId;
	const aliasChain: AliasHop[] = []; // a composed colour's parts share it: the colour part's hops, then the opacity part's
	let defaulted = false;

	const result = (partial: Pick<ResolvedValue, "value" | "rgba" | "reason">): ResolvedValue => ({
		...partial,
		...(aliasChain.length > 0 && { aliasTo: aliasChain[0].variable }),
		...(defaulted && { defaulted: true as const }),
		aliasChain,
	});
	const fail = (reason: string) => result({ value: null, reason });

	/**
	 * Follow alias hops from `raw`, a value held by `owner`, until it isn't an alias.
	 * `visited` is the path so far and grows in place, so a part that needs a path of
	 * its own passes a copy.
	 */
	const follow = (
		owner: ResolvableVariable,
		raw: unknown,
		visited: ResolvableVariable[],
	): Step<{ current: ResolvableVariable; raw: unknown }> => {
		let current = owner;
		while (isAlias(raw)) {
			const target = ctx.variablesById.get(raw.id);
			if (!target) {
				return { ok: false, reason: `alias target \`${raw.id}\` isn't in this file (a library variable that hasn't been imported?)` };
			}
			if (visited.some((x) => x.id === target.id)) {
				return { ok: false, reason: `alias cycle: ${[...visited, target].map((x) => x.name).join(" → ")}` };
			}
			if (aliasChain.length >= MAX_HOPS) return { ok: false, reason: `alias chain longer than ${MAX_HOPS}` };
			visited.push(target);

			const collection = ctx.collectionsById.get(target.variableCollectionId);
			let readMode: string | null;
			let source: "row" | "pin" | "default";
			if (target.variableCollectionId === rowCollectionId) {
				readMode = modeId;
				source = "row";
			} else if (ctx.pins.has(target.variableCollectionId)) {
				readMode = ctx.pins.get(target.variableCollectionId)!;
				source = "pin";
			} else {
				readMode = defaultModeIdOf(collection, target);
				source = "default";
			}
			if (readMode === null) return { ok: false, reason: `\`${target.name}\` has no value for any mode` };

			const readModeName = modeName(collection, readMode);
			aliasChain.push({ variable: target.name, collection: collection?.name ?? target.variableCollectionId, mode: readModeName });
			if (source !== "row" && (collection?.modes?.length ?? 0) > 1) {
				if (source === "default") defaulted = true;
				if (aliasModes && collection) {
					aliasModes[ctx.aliasModeKeys.get(target.variableCollectionId) ?? collection.name] = {
						mode: readModeName,
						source: source === "pin" ? "resolveModes" : "default",
						collectionId: target.variableCollectionId,
					};
				}
			}

			current = target;
			raw = target.valuesByMode?.[readMode];
			if (raw === undefined) return { ok: false, reason: `\`${target.name}\` has no value for mode \`${readModeName}\`` };
		}
		return { ok: true, value: { current, raw } };
	};

	/** A colour value held by `owner`: a literal, or a composed colour whose parts resolve through `follow`. */
	const colorOf = (owner: ResolvableVariable, raw: unknown, visited: ResolvableVariable[]): Step<Rgba> => {
		if (isRgb(raw)) return { ok: true, value: { r: raw.r, g: raw.g, b: raw.b, a: typeof raw.a === "number" ? raw.a : 1 } };
		if (!isComposedColor(raw)) return { ok: false, reason: `\`${owner.name}\` doesn't hold a colour value` };

		// Untested in Figma: both parts aliases. Each part follows the same hop rules, with no special case.
		const colorPath = [...visited];
		const colorHop = follow(owner, raw.color, colorPath);
		if (!colorHop.ok) return colorHop;
		// Untested in Figma: a colour part that aliases another composed colour. colorOf recurses, then the alpha rule applies again.
		const color = colorOf(colorHop.value.current, colorHop.value.raw, colorPath);
		if (!color.ok) return color;

		// Untested in Figma: an opacity alias whose value differs between modes. It follows the row's mode, pins and defaults like any alias.
		const opacityHop = follow(owner, raw.opacity, [...visited]);
		if (!opacityHop.ok) return opacityHop;
		const opacity = opacityHop.value.raw;
		if (typeof opacity !== "number") return { ok: false, reason: "opacity part didn't resolve to a number" };

		return { ok: true, value: { ...color.value, a: composedAlpha(color.value.a, opacity) } };
	};

	const start = variable.valuesByMode?.[modeId];
	if (start === undefined) {
		return fail(`\`${variable.name}\` has no value for mode \`${modeName(ctx.collectionsById.get(rowCollectionId), modeId)}\``);
	}
	const visited = [variable];
	const end = follow(variable, start, visited);
	if (!end.ok) return fail(end.reason);
	const { current, raw } = end.value;

	if (current.resolvedType === "COLOR") {
		const color = colorOf(current, raw, visited);
		if (!color.ok) return fail(color.reason);
		return result({ value: formatColorHex(color.value), rgba: color.value });
	}
	if (typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") return result({ value: raw });
	return fail(`\`${current.name}\` doesn't hold a ${current.resolvedType} value`);
}

/**
 * Resolve every row of a response in every mode of its collection. The context
 * must hold all the file's variables: a row may be stripped by verbosity (an
 * `inventory` row is only `{ id, name, collectionId }`), so its type, collection
 * and values come from the context's full variable. A row's own `valuesByMode`
 * (narrowed by a mode filter) wins when it has one.
 */
export function resolveVariablesForResponse<T extends { id: string } & Partial<ResolvableVariable>>(
	variables: T[],
	ctx: ResolveContext,
	opts: { includeChain: boolean },
): { variables: Array<T & { resolvedValuesByMode: Record<string, ResolvedModeEntry> }>; aliasModes?: AliasModes } {
	// No prototype, so a collection named "__proto__" is an ordinary key.
	const aliasModes: AliasModes = Object.create(null);
	const out = variables.map((row) => {
		const full = ctx.variablesById.get(row.id);
		const collectionId = full?.variableCollectionId ?? row.variableCollectionId ?? "";
		const subject: ResolvableVariable = {
			id: row.id,
			name: row.name ?? full?.name ?? row.id,
			resolvedType: full?.resolvedType ?? row.resolvedType ?? "",
			variableCollectionId: collectionId,
			valuesByMode: row.valuesByMode ?? full?.valuesByMode,
		};
		const resolvedValuesByMode: Record<string, ResolvedModeEntry> = {};
		for (const mode of ctx.collectionsById.get(collectionId)?.modes ?? []) {
			const id = modeIdOf(mode);
			if (!id || subject.valuesByMode?.[id] === undefined) continue;
			const r = resolveVariableValue(subject, id, ctx, aliasModes);
			resolvedValuesByMode[mode.name || id] = {
				value: r.value,
				...(r.aliasTo !== undefined && { aliasTo: r.aliasTo }),
				...(r.defaulted && { defaulted: true as const }),
				...(r.reason !== undefined && { reason: r.reason }),
				...(opts.includeChain && { aliasChain: r.aliasChain }),
			};
		}
		return { ...row, resolvedValuesByMode };
	});
	return { variables: out, ...(Object.keys(aliasModes).length > 0 && { aliasModes }) };
}

/** What `resolveModes` can't be matched to, with the collections a caller could pin. */
function modeHelp(collections: ResolvableCollection[]): string {
	const multi = collections
		.filter((c) => (c.modes?.length ?? 0) > 1)
		.map((c) => `${c.name} (${c.modes!.map((m) => m.name || modeIdOf(m)).join(", ")})`);
	return `Collections with more than one mode: ${multi.length > 0 ? multi.join(", ") : "none"}.`;
}

/**
 * Match `resolveModes` ({ collection: mode }) to pins. A key matches a collection
 * ID, then an exact name, then a name ignoring case; a value matches that
 * collection's mode ID or name the same way.
 */
export function parseResolveModes(
	input: Record<string, string> | undefined,
	collections: ResolvableCollection[],
): { pins: Map<string, string> } | { error: string } {
	const pins = new Map<string, string>();
	for (const [key, value] of Object.entries(input ?? {})) {
		const lower = key.toLowerCase();
		const tiers = [
			collections.filter((c) => c.id === key),
			collections.filter((c) => c.name === key),
			collections.filter((c) => c.name.toLowerCase() === lower),
		];
		const matches = tiers.find((t) => t.length > 0) ?? [];
		if (matches.length === 0) return { error: `resolveModes: no collection named "${key}". ${modeHelp(collections)}` };
		if (matches.length > 1) {
			return { error: `resolveModes: "${key}" matches more than one collection (${matches.map((c) => c.id).join(", ")}). Use a collection ID.` };
		}
		const collection = matches[0];

		const modes = (collection.modes ?? []).map((m) => ({ id: modeIdOf(m), name: m.name }));
		const lowerValue = value.toLowerCase();
		const mode =
			modes.find((m) => m.id === value) ??
			modes.find((m) => m.name === value) ??
			modes.find((m) => m.name?.toLowerCase() === lowerValue);
		if (!mode?.id) return { error: `resolveModes: no mode "${value}" in "${collection.name}". ${modeHelp(collections)}` };
		pins.set(collection.id, mode.id);
	}
	return { pins };
}
