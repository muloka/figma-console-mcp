/**
 * Design System Manifest Types
 *
 * A structured representation of a Figma design system that enables
 * high-fidelity AI-assisted design generation.
 */
import { FileGenerations } from "./file-generations.js";
import { buildResolveContext, defaultModeIdOf, resolveVariableValue } from "./variable-resolution.js";

// ============================================================================
// TOKEN TYPES
// ============================================================================

export interface ColorToken {
	name: string;
	/** Hex color like "#3B82F6"; null for an alias whose target isn't in the file (e.g. a library variable) or that loops. */
	value: string | null;
	/** For an alias: the target variable's name, or its id when the target isn't in the file. */
	aliasOf?: string;
	variableId?: string;
	description?: string;
	scopes?: string[];  // e.g., ["FRAME_FILL", "TEXT_FILL"]
}

export interface SpacingToken {
	name: string;
	/** Pixel value; null for an alias whose target isn't in the file or that loops. */
	value: number | null;
	/** For an alias: the target variable's name, or its id when the target isn't in the file. */
	aliasOf?: string;
	variableId?: string;
	description?: string;
}

export interface TypographyToken {
	name: string;
	fontFamily: string;
	fontSize: number;
	fontWeight: number;
	lineHeight: number | { value: number; unit: 'PIXELS' | 'PERCENT' | 'AUTO' };
	letterSpacing?: number;
	textCase?: 'ORIGINAL' | 'UPPER' | 'LOWER' | 'TITLE';
	textDecoration?: 'NONE' | 'UNDERLINE' | 'STRIKETHROUGH';
	styleId?: string;
	description?: string;
}

export interface EffectToken {
	name: string;
	type: 'DROP_SHADOW' | 'INNER_SHADOW' | 'LAYER_BLUR' | 'BACKGROUND_BLUR';
	effects: Array<{
		type: string;
		color?: { r: number; g: number; b: number; a: number };
		offset?: { x: number; y: number };
		radius?: number;
		spread?: number;
		visible?: boolean;
	}>;
	styleId?: string;
	description?: string;
}

export interface TokenCollection {
	id: string;
	name: string;
	modes: Array<{
		modeId: string;
		name: string;
	}>;
	defaultModeId: string;
}

// ============================================================================
// COMPONENT TYPES
// ============================================================================

export interface ComponentVariant {
	name: string;
	values: string[];
	defaultValue?: string;
}

export interface ComponentProperty {
	name: string;
	type: 'TEXT' | 'BOOLEAN' | 'INSTANCE_SWAP' | 'VARIANT' | 'SLOT';
	defaultValue?: string | boolean;
	options?: string[];  // For INSTANCE_SWAP, available component keys
}

export interface ComponentSpec {
	key: string;  // For figma.importComponentByKeyAsync()
	nodeId: string;
	name: string;
	description?: string;
	variants?: ComponentVariant[];
	properties?: ComponentProperty[];
	defaultSize?: { width: number; height: number };
	boundVariables?: Record<string, string>;  // Property -> Variable ID
	usage?: string;  // AI guidance on when to use this component
	category?: string;  // e.g., "Buttons", "Inputs", "Cards"
}

export interface ComponentSet {
	key: string;
	nodeId: string;
	name: string;
	description?: string;
	variants: ComponentSpec[];
	variantAxes: ComponentVariant[];
}

// ============================================================================
// PATTERN TYPES
// ============================================================================

export interface LayoutPattern {
	name: string;
	description: string;
	properties: {
		padding?: string | number;  // Token name or pixel value
		gap?: string | number;
		borderRadius?: number;
		background?: string;  // Token name
		shadow?: string;  // Token name
		layoutMode?: 'HORIZONTAL' | 'VERTICAL' | 'NONE';
		primaryAxisAlign?: 'MIN' | 'CENTER' | 'MAX' | 'SPACE_BETWEEN';
		counterAxisAlign?: 'MIN' | 'CENTER' | 'MAX' | 'BASELINE';
	};
	usage?: string;
}

// ============================================================================
// DESIGN RULES
// ============================================================================

export interface DesignRule {
	category: 'spacing' | 'color' | 'typography' | 'component' | 'layout';
	rule: string;
	priority: 'required' | 'recommended' | 'optional';
	examples?: string[];
}

// ============================================================================
// MAIN MANIFEST TYPE
// ============================================================================

export interface DesignSystemManifest {
	// Metadata
	version: string;
	generatedAt: number;
	fileKey: string;
	fileName?: string;
	fileUrl?: string;

	// Token Collections
	collections: TokenCollection[];

	// Tokens by Type
	tokens: {
		colors: Record<string, ColorToken>;
		spacing: Record<string, SpacingToken>;
		typography: Record<string, TypographyToken>;
		effects: Record<string, EffectToken>;
		other: Record<string, {
			name: string;
			type: string;
			value: any;
			variableId?: string;
		}>;
	};

	// Components
	components: Record<string, ComponentSpec>;
	componentSets: Record<string, ComponentSet>;

	// Patterns (detected or manually defined)
	patterns: Record<string, LayoutPattern>;

	// Design Rules
	rules: DesignRule[];

	// Summary for AI context
	summary: {
		totalTokens: number;
		totalComponents: number;
		totalComponentSets: number;
		colorPalette: string[];  // Main color tokens
		spacingScale: number[];  // Available spacing values
		typographyScale: string[];  // Typography style names
		componentCategories: string[];
	};
}

// ============================================================================
// MANIFEST GENERATION OPTIONS
// ============================================================================

export interface ManifestGenerationOptions {
	includeTokens?: boolean;
	includeComponents?: boolean;
	includeStyles?: boolean;
	includePatterns?: boolean;
	componentCategories?: string[];  // Filter to specific categories
	tokenCollections?: string[];  // Filter to specific collections
	inferPatterns?: boolean;  // Auto-detect common patterns
	verbose?: boolean;  // Include all details vs summary
}

// ============================================================================
// DESIGN SYSTEM CACHE
// ============================================================================

export interface ManifestCacheEntry {
	manifest: DesignSystemManifest;
	timestamp: number;
	fileKey: string;
	rawComponents?: {
		components: any[];
		componentSets: any[];
	};
}

/**
 * The server's design-system manifests, one per file, with a generation per
 * file that moves on every invalidation of that file.
 *
 * A manifest build reads variables and scans components live, so it can still
 * be in flight when an edit, a disconnect or a variable write invalidates its
 * file. Its result then describes the file as it was before that change. A
 * build takes its file's generation before it starts (`generation`) and stores
 * through `setIfCurrent`, which refuses once that file's generation has moved:
 * the caller still returns what it built, but it never becomes the cached
 * state. There is no other way to store. Each server has its own instance, so
 * the hook reaches that server's bridge.
 */
export class DesignSystemManifestCache {
	readonly #cache = new Map<string, ManifestCacheEntry>();
	private readonly TTL_MS = 5 * 60 * 1000; // 5 minutes
	readonly #generations = new FileGenerations();
	readonly #onInvalidate?: (fileKey?: string) => void;

	/**
	 * `onInvalidate` runs on every invalidation: with the file key for
	 * invalidate(), with none for invalidateAll().
	 */
	constructor(onInvalidate?: (fileKey?: string) => void) {
		this.#onInvalidate = onInvalidate;
	}

	/** A TTL expiry drops the entry but isn't an invalidation: the generation stays. */
	get(fileKey: string): ManifestCacheEntry | null {
		const entry = this.#cache.get(fileKey);
		if (!entry) return null;
		if (!this.isValid(entry)) {
			this.#cache.delete(fileKey);
			return null;
		}
		return entry;
	}

	/** The file's generation; moves on every invalidation of that file. */
	generation(fileKey: string): number {
		return this.#generations.get(fileKey);
	}

	/** Stores only if nothing invalidated the file since `startedAt` was taken. Returns whether it stored. */
	setIfCurrent(
		fileKey: string,
		manifest: DesignSystemManifest,
		rawComponents: { components: any[]; componentSets: any[] } | undefined,
		startedAt: number,
	): boolean {
		if (this.generation(fileKey) !== startedAt) return false;
		this.#cache.set(fileKey, {
			manifest,
			timestamp: Date.now(),
			fileKey,
			rawComponents,
		});
		return true;
	}

	/**
	 * Drops the file's manifest and invalidates the file even when it has no
	 * entry: a build of that file may be in flight, and it must not store.
	 */
	invalidate(fileKey: string): void {
		this.#cache.delete(fileKey);
		this.#generations.bump(fileKey);
		this.#onInvalidate?.(fileKey);
	}

	/** Drops every manifest and invalidates every file. */
	invalidateAll(): void {
		this.#cache.clear();
		this.#generations.bumpAll();
		this.#onInvalidate?.();
	}

	isValid(entry: ManifestCacheEntry): boolean {
		return Date.now() - entry.timestamp < this.TTL_MS;
	}

	getStats(): { fileKey: string; age: number; componentCount: number; tokenCount: number }[] {
		const stats: { fileKey: string; age: number; componentCount: number; tokenCount: number }[] = [];
		for (const [fileKey, entry] of this.#cache) {
			stats.push({
				fileKey,
				age: Math.round((Date.now() - entry.timestamp) / 1000),
				componentCount: entry.manifest.summary.totalComponents + entry.manifest.summary.totalComponentSets,
				tokenCount: entry.manifest.summary.totalTokens,
			});
		}
		return stats;
	}
}

// ============================================================================
// COMPONENT SEARCH UTILITIES
// ============================================================================

export interface ComponentSearchResult {
	name: string;
	key: string;
	nodeId: string;
	type: 'component' | 'componentSet';
	description?: string;
	descriptionTruncated?: boolean;
	category?: string;
	variantCount?: number;
	defaultSize?: { width: number; height: number };
}

/**
 * Search components by name, category, or description
 */
export function searchComponents(
	manifest: DesignSystemManifest,
	query: string,
	options?: { category?: string; limit?: number; offset?: number }
): { results: ComponentSearchResult[]; total: number; hasMore: boolean } {
	const limit = options?.limit ?? 10;
	const offset = options?.offset ?? 0;
	const queryLower = query.toLowerCase();
	const categoryLower = options?.category?.toLowerCase();

	const allResults: ComponentSearchResult[] = [];

	// Search component sets first (they're typically the main design system components).
	// Manifest maps are keyed by component key — always read names from the entry.
	for (const compSet of Object.values(manifest.componentSets)) {
		const nameLower = compSet.name.toLowerCase();
		const descLower = compSet.description?.toLowerCase() || '';

		const matchesQuery = !query || nameLower.includes(queryLower) || descLower.includes(queryLower);
		const matchesCategory = !categoryLower || inferCategory(compSet.name).toLowerCase().includes(categoryLower);

		if (matchesQuery && matchesCategory) {
			allResults.push({
				name: compSet.name,
				key: compSet.key,
				nodeId: compSet.nodeId,
				type: 'componentSet',
				description: compSet.description,
				category: inferCategory(compSet.name),
				variantCount: compSet.variants?.length || 0,
			});
		}
	}

	// Then search standalone components
	for (const comp of Object.values(manifest.components)) {
		const nameLower = comp.name.toLowerCase();
		const descLower = comp.description?.toLowerCase() || '';

		const matchesQuery = !query || nameLower.includes(queryLower) || descLower.includes(queryLower);
		const matchesCategory = !categoryLower || inferCategory(comp.name).toLowerCase().includes(categoryLower);

		if (matchesQuery && matchesCategory) {
			allResults.push({
				name: comp.name,
				key: comp.key,
				nodeId: comp.nodeId,
				type: 'component',
				description: comp.description,
				category: inferCategory(comp.name),
				defaultSize: comp.defaultSize,
			});
		}
	}

	const total = allResults.length;
	// Truncate long doc blocks in search hits — full text is available via
	// figma_get_component_details.
	const paginatedResults = allResults.slice(offset, offset + limit).map((r) =>
		r.description && r.description.length > 200
			? { ...r, description: `${r.description.slice(0, 200)}…`, descriptionTruncated: true }
			: r,
	);
	const hasMore = offset + limit < total;

	return { results: paginatedResults, total, hasMore };
}

/**
 * Infer category from component name (e.g., "Button/Primary" -> "Button")
 */
function inferCategory(name: string): string {
	const parts = name.split('/');
	return parts[0] || 'Uncategorized';
}

/**
 * Get unique categories from manifest
 */
export function getCategories(manifest: DesignSystemManifest): { name: string; componentCount: number; componentSetCount: number }[] {
	const categories = new Map<string, { componentCount: number; componentSetCount: number }>();

	for (const compSet of Object.values(manifest.componentSets)) {
		const cat = inferCategory(compSet.name);
		const existing = categories.get(cat) || { componentCount: 0, componentSetCount: 0 };
		existing.componentSetCount++;
		categories.set(cat, existing);
	}

	for (const comp of Object.values(manifest.components)) {
		const cat = inferCategory(comp.name);
		const existing = categories.get(cat) || { componentCount: 0, componentSetCount: 0 };
		existing.componentCount++;
		categories.set(cat, existing);
	}

	return Array.from(categories.entries())
		.map(([name, counts]) => ({ name, ...counts }))
		.sort((a, b) => (b.componentCount + b.componentSetCount) - (a.componentCount + a.componentSetCount));
}

/**
 * Get token categories and counts for summary
 */
export function getTokenSummary(manifest: DesignSystemManifest): {
	colors: { count: number; groups: string[] };
	spacing: { count: number; scale: number[] };
	typography: { count: number; groups: string[] };
	effects: { count: number };
	collections: string[];
} {
	// Group colors by prefix (e.g., "primary/500" -> "primary")
	const colorGroups = new Set<string>();
	for (const name of Object.keys(manifest.tokens.colors)) {
		const group = name.split('/')[0];
		colorGroups.add(group);
	}

	// Group typography by prefix
	const typographyGroups = new Set<string>();
	for (const name of Object.keys(manifest.tokens.typography)) {
		const group = name.split('/')[0];
		typographyGroups.add(group);
	}

	// Get spacing scale values
	const spacingValues = Object.values(manifest.tokens.spacing)
		.map(t => t.value)
		.filter((v): v is number => typeof v === 'number')
		.filter((v, i, arr) => arr.indexOf(v) === i)
		.sort((a, b) => a - b);

	return {
		colors: {
			count: Object.keys(manifest.tokens.colors).length,
			groups: Array.from(colorGroups).slice(0, 10),
		},
		spacing: {
			count: Object.keys(manifest.tokens.spacing).length,
			scale: spacingValues.slice(0, 15),
		},
		typography: {
			count: Object.keys(manifest.tokens.typography).length,
			groups: Array.from(typographyGroups).slice(0, 10),
		},
		effects: {
			count: Object.keys(manifest.tokens.effects).length,
		},
		collections: manifest.collections.map(c => c.name),
	};
}

// ============================================================================
// HELPER FUNCTIONS
// ============================================================================

/**
 * Convert RGB color object to hex string
 */
export function rgbToHex(color: { r: number; g: number; b: number }): string {
	const toHex = (n: number) => Math.round(n * 255).toString(16).padStart(2, '0');
	return `#${toHex(color.r)}${toHex(color.g)}${toHex(color.b)}`.toUpperCase();
}

/**
 * Parse a Figma color value to hex
 */
export function figmaColorToHex(value: any): string {
	if (typeof value === 'string') return value;
	if (value && typeof value === 'object' && 'r' in value) {
		return rgbToHex(value);
	}
	return '#000000';
}

/**
 * Generate a human-readable summary of the manifest
 */
export function generateManifestSummary(manifest: DesignSystemManifest): string {
	const lines: string[] = [
		`# Design System Manifest`,
		``,
		`**File:** ${manifest.fileName || manifest.fileKey}`,
		`**Generated:** ${new Date(manifest.generatedAt).toISOString()}`,
		``,
		`## Summary`,
		`- **${manifest.summary.totalTokens}** design tokens`,
		`- **${manifest.summary.totalComponents}** components`,
		`- **${manifest.summary.totalComponentSets}** component sets`,
		``,
		`## Color Palette`,
		manifest.summary.colorPalette.slice(0, 10).map(c => `- ${c}`).join('\n'),
		``,
		`## Spacing Scale`,
		`${manifest.summary.spacingScale.join('px, ')}px`,
		``,
		`## Typography`,
		manifest.summary.typographyScale.slice(0, 10).map(t => `- ${t}`).join('\n'),
		``,
		`## Component Categories`,
		manifest.summary.componentCategories.map(c => `- ${c}`).join('\n'),
	];

	return lines.join('\n');
}

/**
 * Create an empty manifest template
 */
export function createEmptyManifest(fileKey: string): DesignSystemManifest {
	return {
		version: '1.0.0',
		generatedAt: Date.now(),
		fileKey,
		collections: [],
		tokens: {
			colors: {},
			spacing: {},
			typography: {},
			effects: {},
			other: {},
		},
		components: {},
		componentSets: {},
		patterns: {},
		rules: [],
		summary: {
			totalTokens: 0,
			totalComponents: 0,
			totalComponentSets: 0,
			colorPalette: [],
			spacingScale: [],
			typographyScale: [],
			componentCategories: [],
		},
	};
}

// ============================================================================
// Variables → manifest (0.6.1)
// ============================================================================

/** A file's variables as the Desktop Bridge returns them (see IFigmaConnector.readVariables). */
export interface ManifestVariablesSource {
	variables?: any[];
	variableCollections?: any[];
}

const isAlias = (value: any): value is { type: 'VARIABLE_ALIAS'; id: string } =>
	!!value && typeof value === 'object' && value.type === 'VARIABLE_ALIAS' && typeof value.id === 'string';

/**
 * Add a file's collections and its COLOR / FLOAT variables to the manifest.
 *
 * Each token takes its collection's default-mode value, resolved by the shared
 * resolver (`variable-resolution.ts`). An alias is followed to its target,
 * through chains, and a composed colour gets the colour Figma draws. A COLOR
 * is `#RRGGBB`, or `#RRGGBBAA` when translucent. An alias whose target isn't
 * in the file (a library variable) or that loops reports `value: null`; every
 * alias names its direct target in `aliasOf`.
 */
export function addVariablesToManifest(manifest: DesignSystemManifest, source: ManifestVariablesSource): void {
	const collections = source.variableCollections || [];
	const variables = source.variables || [];

	for (const collection of collections) {
		manifest.collections.push({
			id: collection.id,
			name: collection.name,
			modes: (collection.modes || []).map((m: any) => ({ modeId: m.modeId, name: m.name })),
			defaultModeId: collection.defaultModeId,
		});
	}

	const byId = new Map<string, any>(variables.map((v: any) => [v.id, v]));
	const collectionsById = new Map<string, any>(collections.map((c: any) => [c.id, c]));
	const ctx = buildResolveContext(variables, collections);

	for (const variable of variables) {
		if (variable.resolvedType !== 'COLOR' && variable.resolvedType !== 'FLOAT') continue;

		const modeId = defaultModeIdOf(collectionsById.get(variable.variableCollectionId), variable);
		const raw = modeId === null ? undefined : variable.valuesByMode?.[modeId];
		const aliasOf = isAlias(raw) ? (byId.get(raw.id)?.name ?? raw.id) : undefined;
		const resolved = modeId === null ? null : resolveVariableValue(variable, modeId, ctx);

		if (variable.resolvedType === 'COLOR') {
			manifest.tokens.colors[variable.name] = {
				name: variable.name,
				value: typeof resolved?.value === 'string' ? resolved.value : null,
				...(aliasOf ? { aliasOf } : {}),
				variableId: variable.id,
				scopes: variable.scopes,
			};
		} else {
			// A number; 0 for a literal that isn't one; null when there is no mode or an alias doesn't resolve.
			const unresolved = resolved === null || (isAlias(raw) && resolved.value === null);
			manifest.tokens.spacing[variable.name] = {
				name: variable.name,
				value: unresolved ? null : typeof resolved.value === 'number' ? resolved.value : 0,
				...(aliasOf ? { aliasOf } : {}),
				variableId: variable.id,
			};
		}
	}
}

/**
 * Read a file's variables into the manifest. Returns null on success, or the
 * error message when the read failed, so the caller can skip caching a
 * manifest that would otherwise report "0 tokens" for the full TTL. A failed
 * read always has a message: an empty one would read as no error.
 */
export async function loadManifestVariables(
	manifest: DesignSystemManifest,
	read: () => Promise<ManifestVariablesSource>,
): Promise<string | null> {
	try {
		addVariablesToManifest(manifest, await read());
		return null;
	} catch (error) {
		return (
			(error instanceof Error ? error.message : String(error)) ||
			"the variable read failed without a message"
		);
	}
}

/**
 * After this server writes a variable: drop the cached variables and the
 * cached design-system manifests, so the next summary or token read is current.
 * A write that touches no node fires no documentChange, so nothing else would.
 * `files` names the files the write reached: exactly those are cleared (an
 * empty set clears nothing). Without it, every file is.
 */
export function invalidateAfterVariableWrite(
	variablesCache: { clear(): void; invalidateFile(fileKey: string): void },
	manifestCache: { invalidateAll(): void; invalidate(fileKey: string): void },
	files?: ReadonlySet<string>,
): void {
	if (!files) {
		variablesCache.clear();
		manifestCache.invalidateAll();
		return;
	}
	for (const file of files) {
		variablesCache.invalidateFile(file);
		manifestCache.invalidate(file);
	}
}
