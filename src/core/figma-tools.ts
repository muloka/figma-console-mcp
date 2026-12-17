/**
 * Figma API MCP Tools
 * MCP tool definitions for Figma REST API data extraction
 */

import { hintUnlessDeleted } from "./deleted-node-hint.js";
import { PLUGIN_NAME, PLUGIN_NAME_WITH_OLD, PLUGIN_MENU_PATH } from "./plugin-name.js";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import * as fs from "fs";
import * as path from "path";
import type { FigmaAPI, FigmaUrlInfo } from "./figma-api.js";
import { extractFileKey, extractFigmaUrlInfo, formatVariables, restVariablesCacheData, desktopVariablesCacheData, formatComponentData, withTimeout } from "./figma-api.js";
import { createChildLogger } from "./logger.js";
import { cacheGeneration, evictCacheEntry, isVariablesCacheData, setCacheIfCurrent, type VariablesCacheData, type VariablesCacheEntry } from "./variables-cache.js";
import { buildResolveContext, parseResolveModes, resolveVariablesForResponse, type AliasModes } from "./variable-resolution.js";
import { identifiedError, withIdentity } from "./identity.js";
import { fileKeyArg } from "./write-tools.js";
import { isNodeNotInFileError, nodeNotInFileMessage } from "./screenshot-errors.js";
import { isFigmaTimeoutError } from "./figma-timeout-error.js";
import { EnrichmentService } from "./enrichment/index.js";
import type { EnrichmentOptions } from "./types/enriched.js";
import { extractNodeSpec, validateReconstructionSpec, listVariants } from "./figma-reconstruction-spec.js";

const logger = createChildLogger({ component: "figma-tools" });

// Initialize enrichment service
const enrichmentService = new EnrichmentService(logger);

/**
 * Scan a codebase components directory to discover existing components.
 * Returns a registry of component names, paths, and exports.
 * Works with any framework — looks for index.ts/tsx/js barrel exports.
 */
function scanCodebaseComponents(componentsDir: string): { name: string; path: string; exports: string[] }[] {
	const registry: { name: string; path: string; exports: string[] }[] = [];
	try {
		if (!fs.existsSync(componentsDir)) return registry;
		const dirs = fs.readdirSync(componentsDir, { withFileTypes: true });
		for (const dir of dirs) {
			if (!dir.isDirectory()) continue;
			const compDir = path.join(componentsDir, dir.name);
			// Look for barrel export (index.ts, index.tsx, index.js)
			const barrelFiles = ["index.ts", "index.tsx", "index.js"];
			let barrelPath = "";
			for (const bf of barrelFiles) {
				const candidate = path.join(compDir, bf);
				if (fs.existsSync(candidate)) { barrelPath = candidate; break; }
			}
			if (!barrelPath) {
				// No barrel — check for a main component file matching the directory name
				const mainFiles = [`${dir.name}.tsx`, `${dir.name}.ts`, `${dir.name}.jsx`, `${dir.name}.js`];
				for (const mf of mainFiles) {
					if (fs.existsSync(path.join(compDir, mf))) {
						registry.push({ name: dir.name, path: `src/components/${dir.name}`, exports: [dir.name] });
						break;
					}
				}
				continue;
			}
			// Parse exports from barrel file
			try {
				const content = fs.readFileSync(barrelPath, "utf-8");
				const exportNames: string[] = [];
				// Match: export { Foo, Bar } from ...
				const namedExports = content.matchAll(/export\s*\{([^}]+)\}/g);
				for (const match of namedExports) {
					const names = match[1].split(",").map(n => n.trim().split(/\s+as\s+/).pop()?.trim() || "").filter(Boolean);
					exportNames.push(...names.filter(n => !n.startsWith("type ")));
				}
				// Match: export default ...
				if (content.includes("export default")) {
					exportNames.push("default");
				}
				// Filter out type-only exports
				const cleanExports = exportNames.filter(n => !n.startsWith("type") || n[4] !== " ");
				registry.push({
					name: dir.name,
					path: `src/components/${dir.name}`,
					exports: cleanExports.length > 0 ? cleanExports : [dir.name],
				});
			} catch {
				registry.push({ name: dir.name, path: `src/components/${dir.name}`, exports: [dir.name] });
			}
		}
	} catch (err) {
		logger.debug({ err, componentsDir }, "Could not scan codebase components directory");
	}
	return registry;
}

// ============================================================================
// Cache Management & Data Processing Helpers
// ============================================================================

/**
 * Cache configuration
 */
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const MAX_CACHE_ENTRIES = 10; // LRU eviction

/**
 * Check if cache entry is still valid based on TTL
 */
function isCacheValid(timestamp: number, ttlMs: number = CACHE_TTL_MS): boolean {
	return Date.now() - timestamp < ttlMs;
}

/**
 * Rough token estimation for response size checking
 * Approximation: 1 token ≈ 4 characters for JSON
 */
function estimateTokens(data: any): number {
	const jsonString = JSON.stringify(data);
	return Math.ceil(jsonString.length / 4);
}

/**
 * Response size thresholds for adaptive verbosity
 * Based on typical Claude Desktop context window limits
 */
const RESPONSE_SIZE_THRESHOLDS = {
	// Conservative thresholds to leave room for conversation context
	IDEAL_SIZE_KB: 100,        // Target size for optimal performance
	WARNING_SIZE_KB: 200,      // Start considering compression
	CRITICAL_SIZE_KB: 500,     // Must compress to avoid context exhaustion
	MAX_SIZE_KB: 1000,         // Absolute maximum before emergency compression
} as const;

/**
 * Calculate JSON string size in KB
 */
function calculateSizeKB(data: any): number {
	const jsonString = JSON.stringify(data);
	return jsonString.length / 1024;
}

/**
 * Generic adaptive response wrapper - automatically compresses responses that exceed size thresholds
 * Can be used by any tool to prevent context window exhaustion
 *
 * @param responseData - The response data to potentially compress
 * @param options - Configuration options for compression behavior
 * @returns Response content array with optional AI instruction
 */
function adaptiveResponse(
	responseData: any,
	options: {
		toolName: string;
		compressionCallback?: (adjustedLevel: string) => any;
		suggestedActions?: string[];
	}
): { content: any[] } {
	// Tag every response with our MCP identity so LLMs can attribute it
	// unambiguously when other Figma-related MCPs are also connected.
	const tagged = responseData && typeof responseData === "object" && !Array.isArray(responseData)
		? withIdentity(responseData as Record<string, unknown>)
		: { _mcp: "figma-console-mcp", data: responseData };

	const sizeKB = calculateSizeKB(tagged);

	// No compression needed
	if (sizeKB <= RESPONSE_SIZE_THRESHOLDS.IDEAL_SIZE_KB) {
		return {
			content: [
				{
					type: "text",
					text: JSON.stringify(tagged),
				},
			],
		};
	}

	// Determine compression level and message. The "AUTO-COMPRESSED" wording is
	// only truthful when a compressionCallback actually runs — without one the
	// full payload is returned and the banner must say so instead of claiming
	// a reduction that never happened.
	let compressionLevel: "info" | "warning" | "critical" | "emergency" = "info";
	let aiInstruction = "";
	let shouldCompress = false;
	const canCompress = !!options.compressionCallback;

	if (sizeKB > RESPONSE_SIZE_THRESHOLDS.MAX_SIZE_KB) {
		compressionLevel = "emergency";
		shouldCompress = true;
		aiInstruction = canCompress
			? `⚠️ RESPONSE AUTO-COMPRESSED: The ${options.toolName} response was automatically reduced because the full response would be ${sizeKB.toFixed(0)}KB, which would exhaust Claude Desktop's context window.\n\n`
			: `⚠️ LARGE RESPONSE: The ${options.toolName} response is ${sizeKB.toFixed(0)}KB and may exhaust the context window. Retry with filters or pagination to reduce it.\n\n`;
	} else if (sizeKB > RESPONSE_SIZE_THRESHOLDS.CRITICAL_SIZE_KB) {
		compressionLevel = "critical";
		shouldCompress = true;
		aiInstruction = canCompress
			? `⚠️ RESPONSE AUTO-COMPRESSED: The ${options.toolName} response was automatically reduced because it would be ${sizeKB.toFixed(0)}KB, risking context window exhaustion.\n\n`
			: `⚠️ LARGE RESPONSE: The ${options.toolName} response is ${sizeKB.toFixed(0)}KB, risking context window exhaustion. Retry with filters or pagination to reduce it.\n\n`;
	} else if (sizeKB > RESPONSE_SIZE_THRESHOLDS.WARNING_SIZE_KB) {
		compressionLevel = "warning";
		shouldCompress = true;
		aiInstruction = canCompress
			? `ℹ️ RESPONSE OPTIMIZED: The ${options.toolName} response was automatically reduced because it would be ${sizeKB.toFixed(0)}KB.\n\n`
			: `ℹ️ LARGE RESPONSE: The ${options.toolName} response is ${sizeKB.toFixed(0)}KB. Filters or pagination can reduce it.\n\n`;
	}

	// Map compression level to verbosity level
	const verbosityMap: Record<string, string> = {
		"info": "standard",
		"warning": "summary",
		"critical": "summary",
		"emergency": "inventory"
	};

	// If compression needed, apply callback to reduce data
	let finalData = responseData;
	if (shouldCompress && options.compressionCallback) {
		const targetVerbosity = verbosityMap[compressionLevel] || "summary";
		finalData = options.compressionCallback(targetVerbosity);

		// Add compression metadata
		finalData.compression = {
			originalSizeKB: Math.round(sizeKB),
			finalSizeKB: Math.round(calculateSizeKB(finalData)),
			compressionLevel,
		};

		logger.info(
			{
				tool: options.toolName,
				originalSizeKB: sizeKB.toFixed(2),
				finalSizeKB: calculateSizeKB(finalData).toFixed(2),
				compressionLevel,
			},
			"Response compressed to prevent context exhaustion"
		);
	}

	// Build AI instruction with suggested actions
	if (shouldCompress) {
		if (options.suggestedActions && options.suggestedActions.length > 0) {
			aiInstruction += `To get more detail:\n`;
			options.suggestedActions.forEach(action => {
				aiInstruction += `• ${action}\n`;
			});
		}
	}

	// Build response content (tagged with identity so cross-MCP attribution is clear)
	const taggedFinal = finalData && typeof finalData === "object" && !Array.isArray(finalData)
		? withIdentity(finalData as Record<string, unknown>)
		: { _mcp: "figma-console-mcp", data: finalData };

	const content: any[] = [
		{
			type: "text",
			text: JSON.stringify(taggedFinal),
		},
	];

	// Add AI instruction as separate content block if needed
	if (aiInstruction) {
		content.unshift({
			type: "text",
			text: aiInstruction.trim(),
		});
	}

	return { content };
}

/**
 * Adaptive verbosity system - automatically downgrades verbosity based on response size
 * Returns adjusted verbosity level and compression info for AI instructions
 *
 * @deprecated Use adaptiveResponse instead for more flexible compression
 */
function adaptiveVerbosity(
	data: any,
	requestedVerbosity: "inventory" | "summary" | "standard" | "full"
): {
	adjustedVerbosity: "inventory" | "summary" | "standard" | "full";
	sizeKB: number;
	wasCompressed: boolean;
	compressionReason?: string;
	aiInstruction?: string;
} {
	const sizeKB = calculateSizeKB(data);

	// No adjustment needed - response is within ideal size
	if (sizeKB <= RESPONSE_SIZE_THRESHOLDS.IDEAL_SIZE_KB) {
		return {
			adjustedVerbosity: requestedVerbosity,
			sizeKB,
			wasCompressed: false,
		};
	}

	// Determine appropriate verbosity based on size
	let adjustedVerbosity = requestedVerbosity;
	let compressionReason = "";
	let aiInstruction = "";

	if (sizeKB > RESPONSE_SIZE_THRESHOLDS.MAX_SIZE_KB) {
		// Emergency: Force inventory mode
		adjustedVerbosity = "inventory";
		compressionReason = `Response size (${sizeKB.toFixed(0)}KB) exceeds maximum threshold (${RESPONSE_SIZE_THRESHOLDS.MAX_SIZE_KB}KB)`;
		aiInstruction =
			`⚠️ RESPONSE AUTO-COMPRESSED: The response was automatically reduced to 'inventory' verbosity (names/IDs only) because the full response would be ${sizeKB.toFixed(0)}KB, which would exhaust Claude Desktop's context window.\n\n` +
			`To get more detail:\n` +
			`• Use format='filtered' with collection/namePattern/mode filters to narrow the scope\n` +
			`• Use pagination (page=1, pageSize=20) to retrieve data in smaller chunks\n` +
			`• Use returnAsLinks=true to get resource_link references instead of full data\n\n` +
			`Current response contains variable/collection names and IDs only.`;
	} else if (sizeKB > RESPONSE_SIZE_THRESHOLDS.CRITICAL_SIZE_KB) {
		// Critical: Downgrade to summary if higher was requested
		if (requestedVerbosity === "full" || requestedVerbosity === "standard") {
			adjustedVerbosity = "summary";
			compressionReason = `Response size (${sizeKB.toFixed(0)}KB) exceeds critical threshold (${RESPONSE_SIZE_THRESHOLDS.CRITICAL_SIZE_KB}KB)`;
			aiInstruction =
				`⚠️ RESPONSE AUTO-COMPRESSED: The response was automatically reduced to 'summary' verbosity because the ${requestedVerbosity} response would be ${sizeKB.toFixed(0)}KB, risking context window exhaustion.\n\n` +
				`To get more detail, use filtering options:\n` +
				`• format='filtered' with collection='CollectionName' to focus on specific collections\n` +
				`• namePattern='color' to filter by variable name\n` +
				`• mode='Light' to filter by mode\n` +
				`• pagination with smaller pageSize values\n\n` +
				`Current response includes variable names, types, and mode information.`;
		}
	} else if (sizeKB > RESPONSE_SIZE_THRESHOLDS.WARNING_SIZE_KB) {
		// Warning: Downgrade full to standard
		if (requestedVerbosity === "full") {
			adjustedVerbosity = "standard";
			compressionReason = `Response size (${sizeKB.toFixed(0)}KB) exceeds warning threshold (${RESPONSE_SIZE_THRESHOLDS.WARNING_SIZE_KB}KB)`;
			aiInstruction =
				`ℹ️ RESPONSE OPTIMIZED: The response was automatically reduced to 'standard' verbosity because the full response would be ${sizeKB.toFixed(0)}KB.\n\n` +
				`This response includes essential variable properties. For specific details, use filtering:\n` +
				`• format='filtered' with collection/namePattern/mode filters\n` +
				`• Request verbosity='full' with specific filters to get complete data for a subset`;
		}
	}

	const wasCompressed = adjustedVerbosity !== requestedVerbosity;

	if (wasCompressed) {
		logger.info(
			{
				originalVerbosity: requestedVerbosity,
				adjustedVerbosity,
				sizeKB: sizeKB.toFixed(2),
				threshold: compressionReason,
			},
			"Adaptive compression applied"
		);
	}

	return {
		adjustedVerbosity,
		sizeKB,
		wasCompressed,
		compressionReason: wasCompressed ? compressionReason : undefined,
		aiInstruction: wasCompressed ? aiInstruction : undefined,
	};
}

/**
 * Generate compact summary of variables data (~2K tokens)
 * Returns high-level overview with counts and names
 */
function generateSummary(data: any): any {
	const summary = {
		fileKey: data.fileKey,
		timestamp: data.timestamp,
		source: data.source || 'cache',
		overview: {
			total_variables: data.variables?.length || 0,
			total_collections: data.variableCollections?.length || 0,
		},
		collections: data.variableCollections?.map((c: any) => ({
			id: c.id,
			name: c.name,
			modes: c.modes?.map((m: any) => ({ id: m.modeId, name: m.name })),
			variable_count: c.variableIds?.length || 0,
		})) || [],
		variables_by_type: {} as Record<string, number>,
		variable_names: [] as string[],
	};

	// Count variables by type
	const typeCount: Record<string, number> = {};
	const names: string[] = [];

	data.variables?.forEach((v: any) => {
		typeCount[v.resolvedType] = (typeCount[v.resolvedType] || 0) + 1;
		names.push(v.name);
	});

	summary.variables_by_type = typeCount;
	summary.variable_names = names;

	return summary;
}

/**
 * Whether a variable has a value in a mode: the key is present and its value
 * isn't `undefined`. `0`, `false`, `""` and `null` are values (upstream's
 * `hasModeValue`, 584b3871).
 */
export function hasModeValue(
	valuesByMode: Record<string, unknown> | undefined,
	modeId: string | null | undefined,
): boolean {
	return (
		!!valuesByMode &&
		!!modeId &&
		Object.prototype.hasOwnProperty.call(valuesByMode, modeId) &&
		valuesByMode[modeId] !== undefined
	);
}

/**
 * A collection's mode for a mode filter, or `null`. By ID, only the mode with
 * exactly that ID. By name: the exact name, then the name ignoring case, then a
 * name that contains it ignoring case; each tier keeps the collection's mode order.
 */
export function findMode(
	collection: { modes?: Array<{ modeId: string; name?: string }> } | undefined,
	mode: string,
	byId: boolean,
): { modeId: string; name?: string } | null {
	const modes = collection?.modes ?? [];
	if (byId) return modes.find((m) => m.modeId === mode) ?? null;
	const lower = mode.toLowerCase();
	return (
		modes.find((m) => m.name === mode) ??
		modes.find((m) => m.name?.toLowerCase() === lower) ??
		modes.find((m) => m.name?.toLowerCase().includes(lower)) ??
		null
	);
}

/** A mode filter is an ID when some collection has a mode with exactly that ID; otherwise it is a name. */
function isModeId(collections: any[], mode: string): boolean {
	return collections.some((c: any) => c.modes?.some((m: any) => m.modeId === mode));
}

/**
 * Apply filters to variables data
 */
function applyFilters(
	data: any,
	filters: {
		collection?: string;
		namePattern?: string;
		mode?: string;
	},
	verbosity: "inventory" | "summary" | "standard" | "full" = "standard"
): any {
	let filteredVariables = [...(data.variables || [])];
	let filteredCollections = [...(data.variableCollections || [])];

	// Filter by collection name or ID
	if (filters.collection) {
		const collectionFilter = filters.collection.toLowerCase();
		filteredCollections = filteredCollections.filter((c: any) =>
			c.name?.toLowerCase().includes(collectionFilter) ||
			c.id === filters.collection
		);

		const collectionIds = new Set(filteredCollections.map((c: any) => c.id));
		filteredVariables = filteredVariables.filter((v: any) =>
			collectionIds.has(v.variableCollectionId)
		);
	}

	// Filter by variable name pattern (regex or substring)
	if (filters.namePattern) {
		try {
			const regex = new RegExp(filters.namePattern, 'i');
			filteredVariables = filteredVariables.filter((v: any) =>
				regex.test(v.name)
			);
		} catch (e) {
			// If regex fails, fall back to substring match
			const pattern = filters.namePattern.toLowerCase();
			filteredVariables = filteredVariables.filter((v: any) =>
				v.name?.toLowerCase().includes(pattern)
			);
		}
	}

	// The file's full collection list, not the collection-filtered one: a mode is
	// looked up in each variable's own collection, and the transform below needs
	// mode metadata. Handles both variableCollections and collections.
	const allCollections: any[] = data.variableCollections || data.collections || [];
	const collectionOf = (v: any) => allCollections.find((c: any) => c.id === v.variableCollectionId);

	// Filter by mode name or ID, in each variable's own collection (#52 item 1).
	// The mode each kept variable matched, for the standard transform.
	const selectedModes = new Map<any, { modeId: string; modeName: string | null }>();
	if (filters.mode) {
		const mode = filters.mode;
		const byId = isModeId(allCollections, mode);
		filteredVariables = filteredVariables.filter((v: any) => {
			const collection = collectionOf(v);
			if (collection?.modes?.length) {
				const match = findMode(collection, mode, byId);
				if (!match || !hasModeValue(v.valuesByMode, match.modeId)) return false;
				selectedModes.set(v, { modeId: match.modeId, modeName: match.name ?? null });
				return true;
			}
			// Its collection isn't in the list, or has no modes: match the
			// filter as a mode ID in the variable's own values.
			if (!hasModeValue(v.valuesByMode, mode)) return false;
			selectedModes.set(v, { modeId: mode, modeName: null });
			return true;
		});
	}


	// Transform valuesByMode based on verbosity level
	// This is critical for reducing response size with multi-mode variables
	if (verbosity !== "full") {
		filteredVariables = filteredVariables.map((v: any) => {
			const variable = { ...v };
			const collection = collectionOf(v);

			if (verbosity === "inventory") {
				// Inventory: Remove valuesByMode entirely, add mode count
				delete variable.valuesByMode;
				if (collection?.modes) {
					variable.modeCount = collection.modes.length;
				}
			} else if (verbosity === "summary") {
				// Summary: Replace valuesByMode with mode names array
				if (variable.valuesByMode && collection?.modes) {
					variable.modeNames = collection.modes.map((m: any) => m.name);
					variable.modeCount = collection.modes.length;
				}
				delete variable.valuesByMode;
			} else if (verbosity === "standard") {
				// Standard: with a mode filter, narrow to the mode this variable matched
				const selected = selectedModes.get(v);
				if (selected && variable.valuesByMode) {
					variable.valuesByMode = { [selected.modeId]: variable.valuesByMode[selected.modeId] };
					variable.selectedMode = selected;
				}
				// If no mode specified, keep all valuesByMode but add metadata for context
				else if (variable.valuesByMode && collection?.modes) {
					variable.modeMetadata = collection.modes.map((m: any) => ({
						modeId: m.modeId,
						modeName: m.name,
					}));
				}
			}

			return variable;
		});

		// Apply field-level filtering based on verbosity
		if (verbosity === "inventory") {
			filteredVariables = filteredVariables.map((v: any) => ({
				id: v.id,
				name: v.name,
				resolvedType: v.resolvedType,
				variableCollectionId: v.variableCollectionId,
				...(v.modeCount && { modeCount: v.modeCount }),
			}));
		} else if (verbosity === "summary") {
			filteredVariables = filteredVariables.map((v: any) => ({
				id: v.id,
				name: v.name,
				resolvedType: v.resolvedType,
				variableCollectionId: v.variableCollectionId,
				...(v.modeNames && { modeNames: v.modeNames }),
				...(v.modeCount && { modeCount: v.modeCount }),
			}));
		} else if (verbosity === "standard") {
			filteredVariables = filteredVariables.map((v: any) => ({
				id: v.id,
				name: v.name,
				resolvedType: v.resolvedType,
				valuesByMode: v.valuesByMode,
				description: v.description,
				variableCollectionId: v.variableCollectionId,
				...(v.scopes && { scopes: v.scopes }),
				...(v.selectedMode && { selectedMode: v.selectedMode }),
				...(v.modeMetadata && { modeMetadata: v.modeMetadata }),
			}));
		}
		// For "full" verbosity, return all fields (no filtering)
	}

	// IMPORTANT: Only return filtered data, not the entire original data object
	// The ...data spread was including massive metadata that bloated responses
	return {
		variables: filteredVariables,
		variableCollections: filteredCollections,
	};
}

/**
 * Apply pagination to variables
 */
function paginateVariables(
	data: any,
	page: number = 1,
	pageSize: number = 50
): {
	data: any;
	pagination: {
		currentPage: number;
		pageSize: number;
		totalVariables: number;
		totalPages: number;
		hasNextPage: boolean;
		hasPrevPage: boolean;
	};
} {
	const variables = data.variables || [];
	const totalVariables = variables.length;
	const totalPages = Math.ceil(totalVariables / pageSize);

	// Validate page number
	const currentPage = Math.max(1, Math.min(page, totalPages || 1));

	// Calculate pagination
	const startIndex = (currentPage - 1) * pageSize;
	const endIndex = startIndex + pageSize;
	const paginatedVariables = variables.slice(startIndex, endIndex);

	return {
		data: {
			...data,
			variables: paginatedVariables,
		},
		pagination: {
			currentPage,
			pageSize,
			totalVariables,
			totalPages,
			hasNextPage: currentPage < totalPages,
			hasPrevPage: currentPage > 1,
		},
	};
}

/**
 * Manage LRU cache eviction
 */
function evictOldestCacheEntry(
	cache: Map<string, VariablesCacheEntry>
): void {
	if (cache.size >= MAX_CACHE_ENTRIES) {
		// Find oldest entry
		let oldestKey: string | null = null;
		let oldestTime = Infinity;

		for (const [key, entry] of cache.entries()) {
			if (entry.timestamp < oldestTime) {
				oldestTime = entry.timestamp;
				oldestKey = key;
			}
		}

		if (oldestKey) {
			// Evict, not delete: making room isn't an invalidation. A delete would
			// invalidate the evicted key's file: its reads still in flight could
			// no longer store, and its shared reads would end. The store that
			// called this has already passed its own check, so it stores either way.
			evictCacheEntry(cache, oldestKey);
			logger.info({ evictedKey: oldestKey }, 'Evicted oldest cache entry (LRU)');
		}
	}
}

/**
 * Thrown when every variables read method failed. Carries each method's own
 * failure text so the handler's catch can answer it before the text-based
 * routing (a "403" inside a file name or REST error must not trigger the
 * Styles fallback).
 */
class VariablesReadFailedError extends Error {
	constructor(
		message: string,
		readonly causes: { desktopBridge: string; restApi?: string },
	) {
		super(message);
		this.name = "VariablesReadFailedError";
	}
}

/** `formatVariables()` output, plus the `aliasModes` alias resolution can add. */
type FormattedVariables = ReturnType<typeof formatVariables> & { aliasModes?: AliasModes };

/**
 * Local rows, then the published rows whose ID isn't local. A published
 * variable or collection has no values or modes to resolve with, so it never
 * replaces the local one with the same ID.
 */
function mergeById<T extends { id: string }>(local: T[], published: T[] | undefined): T[] {
	const localIds = new Set(local.map((x) => x.id));
	return [...local, ...(published ?? []).filter((x) => !localIds.has(x.id))];
}

/** The tool result for a `resolveModes` that names an unknown or ambiguous collection or mode. */
function resolveModesErrorResult(error: string) {
	return {
		content: [
			{
				type: "text" as const,
				text: JSON.stringify({ error, hint: "Fix resolveModes, or leave it out to use each collection's default mode." }),
			},
		],
		isError: true,
	};
}

/**
 * Refuse a bad `resolveModes` as soon as a path has the file's collections,
 * before a summary or an empty filter result could answer without resolving.
 */
function checkResolveModes(
	resolveModes: Record<string, string> | undefined,
	allCollections: any[],
): ReturnType<typeof resolveModesErrorResult> | null {
	if (!resolveModes) return null;
	const parsed = parseResolveModes(resolveModes, allCollections);
	return "error" in parsed ? resolveModesErrorResult(parsed.error) : null;
}

/**
 * Replace `target.variables` with rows that carry `resolvedValuesByMode`, and
 * set `target.aliasModes` when an alias read another multi-mode collection.
 * The context comes from the file's full lists, never the filtered, paginated
 * or verbosity-reduced rows, because an alias target can be anywhere.
 * `aliasChain` is included only with verbosity "full".
 */
function applyAliasResolution(
	target: { variables: any[]; aliasModes?: AliasModes },
	allVariables: any[],
	allCollections: any[],
	resolveModes: Record<string, string> | undefined,
	verbosity: string | undefined,
): { error: string } | null {
	const parsed = parseResolveModes(resolveModes, allCollections);
	if ("error" in parsed) return parsed;
	const ctx = buildResolveContext(allVariables, allCollections, parsed.pins);
	const resolved = resolveVariablesForResponse(target.variables, ctx, { includeChain: verbosity === "full" });
	target.variables = resolved.variables;
	if (resolved.aliasModes) target.aliasModes = resolved.aliasModes;
	return null;
}

/**
 * Options for registering Figma API tools
 */
interface FigmaAPIToolsOptions {
	/** When true, suppresses Desktop Bridge mentions in tool descriptions (for remote/cloud mode) */
	isRemoteMode?: boolean;
}

/**
 * Register Figma API tools with the MCP server
 */
export function registerFigmaAPITools(
	server: McpServer,
	getFigmaAPI: () => Promise<FigmaAPI>,
	getCurrentUrl: () => string | null,
	variablesCache?: Map<string, VariablesCacheEntry>,
	options?: FigmaAPIToolsOptions,
	getDesktopConnector?: (fileKey?: string) => Promise<any>,
) {
	const isRemoteMode = options?.isRemoteMode ?? false;

	/**
	 * Build a designer-readable REST-auth error tagged with our MCP identity.
	 * Shows only the remediation path that applies to the caller's mode — local
	 * users never see OAuth instructions, cloud users never see env-var
	 * instructions. Identity prefix lets LLMs disambiguate this error from
	 * errors thrown by other Figma-related MCP servers running in parallel.
	 */
	function restAuthError(context: string, originalError: string, extra?: string): Error {
		const remediation = isRemoteMode
			? "Re-authenticate via the OAuth flow in your MCP client, or pass a Figma personal access token (figd_...) as a Bearer token."
			: "Set FIGMA_ACCESS_TOKEN in your MCP client config to a Figma personal access token. Generate one at https://www.figma.com/developers/api#access-tokens.";

		return identifiedError(
			`${context}\nError: ${originalError}\n\nTo fix: ${remediation}${extra ? `\n\n${extra}` : ""}`,
		);
	}

	// Tool 8: Get File Data (General Purpose)
	// NOTE: For specific use cases, consider using specialized tools:
	// - figma_get_component_for_development: For UI component implementation
	// - figma_get_file_for_plugin: For plugin development
	server.registerTool(
		"figma_get_file_data",
		{
			description: "Get full file structure and document tree. WARNING: Can consume large amounts of tokens. NOT recommended for component descriptions (use figma_get_component instead). Best for understanding file structure or finding component nodeIds. Start with verbosity='summary' and depth=1 for initial exploration.",
			inputSchema: z.object({
				fileUrl: z
					.string()
					.url()
					.optional()
					.describe(
						"Figma file URL (e.g., https://figma.com/design/abc123). Auto-detected from the WebSocket connection to the " + PLUGIN_NAME + " plugin. Only required if not connected."
					),
				depth: z
					.number()
					.min(0)
					.max(3)
					.optional()
					.default(1)
					.describe(
						"How many levels of children to include (default: 1, max: 3). Start with 1 to prevent context exhaustion. Use 0 for full tree only when absolutely necessary."
					),
				verbosity: z
					.enum(["summary", "standard", "full"])
					.optional()
					.default("summary")
					.describe(
						"Controls payload size: 'summary' (IDs/names/types only, ~90% smaller - RECOMMENDED), 'standard' (essential properties, ~50% smaller), 'full' (everything). Default: summary for token efficiency."
					),
				nodeIds: z
					.array(z.string())
					.optional()
					.describe("Specific node IDs to retrieve (optional)"),
				enrich: z
					.boolean()
					.optional()
					.describe(
						"Set to true when user asks for: file statistics, health metrics, design system audit, or quality analysis. Adds statistics, health scores, and audit summaries. Default: false"
					),
			}),
		},
		async ({ fileUrl, depth, nodeIds, enrich, verbosity }) => {
			try {
				// Initialize API client (required for file data - no Desktop Bridge alternative)
				let api;
				try {
					api = await getFigmaAPI();
				} catch (apiError) {
					const errorMessage = apiError instanceof Error ? apiError.message : String(apiError);
					throw restAuthError(
						"Cannot retrieve file data. REST API authentication required.",
						errorMessage,
						"Note: figma_get_file_data requires REST API access. For component-specific data, use figma_get_component which has a fallback through the " + PLUGIN_NAME + " plugin.",
					);
				}

				// Use provided URL or current URL from browser
				const url = fileUrl || getCurrentUrl();
				if (!url) {
					throw new Error(
						"No Figma file URL available. Pass the fileUrl parameter or ensure the " + PLUGIN_NAME_WITH_OLD + " plugin is open in Figma."
					);
				}

				const fileKey = extractFileKey(url);
				if (!fileKey) {
					throw new Error(`Invalid Figma URL: ${url}`);
				}

				logger.info({ fileKey, depth, nodeIds, enrich, verbosity }, "Fetching file data");

				const fileData = await api.getFile(fileKey, {
					depth,
					ids: nodeIds,
				});

				// Apply verbosity filtering to reduce payload size
				const filterNode = (node: any, level: "summary" | "standard" | "full"): any => {
					if (!node) return node;

					if (level === "summary") {
						// Summary: Only IDs, names, types (~90% reduction)
						return {
							id: node.id,
							name: node.name,
							type: node.type,
							...(node.children && {
								children: node.children.map((child: any) => filterNode(child, level))
							}),
						};
					}

					if (level === "standard") {
						// Standard: Essential properties for plugin development (~50% reduction)
						const filtered: any = {
							id: node.id,
							name: node.name,
							type: node.type,
							visible: node.visible,
							locked: node.locked,
						};

						// Include bounds for layout calculations
						if (node.absoluteBoundingBox) filtered.absoluteBoundingBox = node.absoluteBoundingBox;
						if (node.size) filtered.size = node.size;

						// Include component/instance info for plugin work
						if (node.componentId) filtered.componentId = node.componentId;
						if (node.componentPropertyReferences) filtered.componentPropertyReferences = node.componentPropertyReferences;

						// Include basic styling (but not full details)
						if (node.fills && node.fills.length > 0) {
							filtered.fills = node.fills.map((fill: any) => ({
								type: fill.type,
								visible: fill.visible,
								...(fill.color && { color: fill.color }),
							}));
						}

						// Include plugin data if present
						if (node.pluginData) filtered.pluginData = node.pluginData;
						if (node.sharedPluginData) filtered.sharedPluginData = node.sharedPluginData;

						// Recursively filter children
						if (node.children) {
							filtered.children = node.children.map((child: any) => filterNode(child, level));
						}

						return filtered;
					}

					// Full: Return everything
					return node;
				};

				const filteredDocument = verbosity !== "full"
					? filterNode(fileData.document, verbosity || "standard")
					: fileData.document;

				let response: any = {
					fileKey,
					name: fileData.name,
					lastModified: fileData.lastModified,
					version: fileData.version,
					document: filteredDocument,
					components: fileData.components
						? Object.keys(fileData.components).length
						: 0,
					styles: fileData.styles
						? Object.keys(fileData.styles).length
						: 0,
					verbosity: verbosity || "standard",
					...(nodeIds && {
						requestedNodes: nodeIds,
						nodes: fileData.nodes,
					}),
				};

				// Apply enrichment if requested
				if (enrich) {
					const enrichmentOptions: EnrichmentOptions = {
						enrich: true,
						include_usage: true,
					};

					response = await enrichmentService.enrichFileData(
						{ ...response, ...fileData },
						enrichmentOptions
					);
				}

				const finalResponse = {
					...response,
					enriched: enrich || false,
				};

				// Use adaptive response to prevent context exhaustion
				return adaptiveResponse(finalResponse, {
					toolName: "figma_get_file_data",
					compressionCallback: (adjustedLevel: string) => {
						// Re-apply node filtering with lower verbosity. "inventory"
						// (the emergency tier) isn't a filterNode level — clamp it to
						// "summary", the strongest filter, instead of letting it fall
						// through filterNode's default branch which returns the RAW
						// node (that ballooned "compressed" responses). Always
						// re-filter, even when the caller asked for verbosity='full' —
						// an emergency downgrade must never echo the raw document.
						const level = (
							adjustedLevel === "standard" ? "standard" : "summary"
						) as "summary" | "standard";
						const refiltered = {
							...finalResponse,
							document: filterNode(fileData.document, level),
							verbosity: level,
						};
						return refiltered;
					},
					suggestedActions: [
						"Use verbosity='summary' with depth=1 for initial exploration",
						"Use verbosity='standard' for essential properties",
						"Request specific nodeIds to narrow the scope",
						"Reduce depth parameter (max 3, recommend 1-2)",
					],
				});
			} catch (error) {
				logger.error({ error }, "Failed to get file data");
				const errorMessage =
					error instanceof Error ? error.message : String(error);
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(
								{
									error: errorMessage,
									message: "Failed to retrieve Figma file data",
									hint: "Make sure FIGMA_ACCESS_TOKEN is configured and the file is accessible",
								}
							),
						},
					],
					isError: true,
				};
			}
		}
	);

	/**
	 * Tool 9: Get Variables (Design Tokens)
	 *
	 * RESOLUTION ORDER (in order, first success wins):
	 *   1. Cache hit (if fresh and refreshCache=false)
	 *   2. Desktop Bridge plugin via WebSocket — works on any Figma plan
	 *   3. REST API — requires Enterprise plan (returns 403 otherwise)
	 *   4. Styles API — partial fallback for non-Enterprise (styles, not variables)
	 *
	 * The legacy `parseFromConsole` two-call console-snippet workflow was
	 * removed in the Phase 3 cleanup. Setting parseFromConsole=true now
	 * throws an identified error pointing the caller at the bridge.
	 */
	server.registerTool(
		"figma_get_variables",
		{
			description: "Extract design tokens and variables from a Figma file with code export support (CSS, Tailwind, TypeScript, Sass). Use when user asks for: design system tokens, variables, color/spacing values, theme data, or code exports. Handles multi-mode variables (Light/Dark themes). NOT for component metadata (use figma_get_component). Returns a compact summary by default — pass format='full' for the complete dataset or format='filtered' with collection/namePattern/mode filters for specific variables. Supports verbosity control to prevent token exhaustion. Resolution order: the " + PLUGIN_NAME + " plugin (works on any plan) → Variables REST API (Enterprise only) → Styles API as a partial fallback. TIP: For full design system extraction (tokens + components + styles combined), prefer figma_get_design_system_kit instead — it returns everything in one optimized call.",
			inputSchema: z.object({
				fileUrl: z
					.string()
					.url()
					.optional()
					.describe(
						"Figma file URL (e.g., https://figma.com/design/abc123). Auto-detected from the WebSocket connection to the " + PLUGIN_NAME + " plugin. Only required if not connected."
					),
				includePublished: z
					.boolean()
					.optional()
					.default(true)
					.describe("Include published variables from libraries"),
				verbosity: z
					.enum(["inventory", "summary", "standard", "full"])
					.optional()
					.default("standard")
					.describe(
						"Controls payload size: 'inventory' (names/IDs only, ~95% smaller, use with filtered), 'summary' (names/values only, ~80% smaller), 'standard' (essential properties, ~45% smaller), 'full' (everything). Default: standard"
					),
				enrich: z
					.boolean()
					.optional()
					.describe(
						"Set to true when user asks for: CSS/Sass/Tailwind exports, code examples, design tokens, usage information, dependencies, or any export format. Adds resolved values, dependency graphs, and usage analysis. Default: false"
					),
				include_usage: z
					.boolean()
					.optional()
					.describe("Include usage in styles and components (requires enrich=true)"),
				include_dependencies: z
					.boolean()
					.optional()
					.describe("Include variable dependency graph (requires enrich=true)"),
				include_exports: z
					.boolean()
					.optional()
					.describe("Include export format examples (requires enrich=true)"),
					export_formats: z
					.array(z.enum(["css", "sass", "tailwind", "typescript", "json"]))
					.optional()
					.describe("Which code formats to generate examples for. Use when user mentions specific formats like 'CSS', 'Tailwind', 'SCSS', 'TypeScript', etc. Automatically enables enrichment."),
				format: z
					.enum(["summary", "filtered", "full"])
					.optional()
					.describe(
						"Response format: 'summary' (~2K tokens with overview and names only), 'filtered' (apply collection/name/mode filters), 'full' (complete dataset from cache or fetch). " +
						"Default: summary (token-efficient). When format is omitted, filter params (collection/namePattern/mode) auto-select 'filtered', and enrichment/export/resolveAliases/returnAsLinks params auto-select 'full'. " +
						"Full format returns all data but may be auto-summarized if >25K tokens."
					),
				collection: z
					.string()
					.optional()
					.describe("Filter variables by collection name or ID. Case-insensitive substring match. Only applies when format='filtered'. Example: 'Primitives' or 'VariableCollectionId:123'"),
				namePattern: z
					.string()
					.optional()
					.describe("Filter variables by name using regex pattern or substring. Case-insensitive. Only applies when format='filtered'. Example: 'color/brand' or '^typography'"),
				mode: z
					.string()
					.optional()
					.describe("Filter variables by mode name or ID, looked up in each variable's own collection. A mode ID matches only the mode with that ID. A name matches a mode's exact name first, then its name ignoring case, then part of its name. Variables whose collection has no such mode, or no value in it, are left out. Only applies when format='filtered'. Example: 'Light' or 'Dark'"),
				returnAsLinks: z
					.boolean()
					.optional()
					.default(false)
					.describe("Return variables as resource_link references instead of full data. Drastically reduces payload size (100+ variables = ~20KB vs >1MB). Recommended for large variable sets — combine with format='filtered' + namePattern/collection/mode to fetch only the variables you need. Default: false"),
				refreshCache: z
					.boolean()
					.optional()
					.default(false)
					.describe("Force refresh cache by fetching fresh data from Figma. Use when data may have changed since last fetch. Default: false (use cached data if available and fresh)"),
				useConsoleFallback: z
					.boolean()
					.optional()
					.default(true)
					.describe(
						"DEPRECATED — has no effect. The console-snippet workflow was removed in the Phase 3 CDP cleanup; the " + PLUGIN_NAME + " plugin now handles all non-REST variable extraction automatically. Kept for parameter compatibility only — safe to ignore."
					),
				parseFromConsole: z
					.boolean()
					.optional()
					.default(false)
					.describe(
						"DEPRECATED — setting this to true now raises an explicit error. The Puppeteer-based console parser no longer exists. Open the " + PLUGIN_NAME + " plugin in Figma Desktop and call figma_get_variables() without parseFromConsole; the plugin returns full variable data through the WebSocket bridge."
					),
				// NOTE: deliberately no .default() on either param. Every consumer below
				// applies its own fallback (?? 1 / ?? 50), and leaving these undefined is
				// what lets format='full' tell "caller asked for page 2" apart from
				// "caller passed nothing" — without that distinction, honoring them would
				// silently truncate every full response to 50 variables.
				page: z
					.number()
					.int()
					.min(1)
					.optional()
					.describe("Page number for paginated results (1-based). Use when the response is too large to handle in one call. Applies to format='filtered' and format='full'. Default: 1. IMPORTANT: a page number beyond the last page is CLAMPED to the last page, not rejected — it returns that page's data again with currentPage set to the real last page. Drive iteration off pagination.hasNextPage; a loop that just increments page will repeat the final page forever."),
				pageSize: z
					.number()
					.int()
					.min(1)
					.max(100)
					.optional()
					.describe("Number of variables per page. Hard limit 100 — higher values are rejected with a validation error, not clamped. Default: 50. Applies to format='filtered' and format='full'. For format='full', pagination is applied only when page or pageSize is explicitly passed; otherwise the complete dataset is returned. SOFT LIMIT: a page that exceeds ~25K estimated tokens is auto-summarized, so the page is discarded rather than returned — measured on a 689-variable file, pageSize=100 reached ~16K tokens at standard verbosity and ~20K with verbosity='full' plus resolveAliases. 100 is safe at roughly 200 tokens/variable; prefer 50 when resolving aliases on a mode-heavy file."),
				resolveAliases: z
					.boolean()
					.optional()
					.default(false)
					.describe(
						"Resolve variable aliases to final values (colors as hex, numbers, strings, booleans). " +
						"When true, each variable gets a 'resolvedValuesByMode' field: one { value, aliasTo } entry per mode of its own collection. " +
						"Each row resolves in its own mode, so an alias into the same collection reads that mode. " +
						"An alias into another collection reads the mode resolveModes pins, or else that collection's default mode: " +
						"the entry then has defaulted: true when the collection has more than one mode, and the response's 'aliasModes' (next to 'variables') " +
						"names the mode each such collection was read in. " +
						"'aliasModes' is keyed by collection name, or by collection ID when two collections share the name, and each entry carries the collection's collectionId. " +
						"Composed colours (a colour at an opacity) resolve with Figma's rule: the opacity applies only when the colour is fully opaque. " +
						"A null value comes with a 'reason'. Each entry's 'aliasChain' (every hop's variable, collection and mode) is included only with verbosity: 'full'. " +
						"Default: false."
					),
				resolveModes: z
					.record(z.string(), z.string())
					.optional()
					.describe(
						"The mode to use for aliases into other collections, e.g. { \"Brands\": \"brand-b\" }. " +
						"Keys are collection names or IDs, and values are mode names or IDs (an exact match first, then one ignoring case). " +
						"It pins the mode an alias reads when it reaches that collection from another one. It never changes a row's own mode. " +
						"An unknown or ambiguous collection or mode is refused. Implies resolveAliases: true."
					),
			}),
		},
		async ({
			fileUrl,
			includePublished,
			verbosity,
			enrich,
			include_usage,
			include_dependencies,
			include_exports,
			export_formats,
			format,
			collection,
			namePattern,
			mode,
			returnAsLinks,
			refreshCache,
			useConsoleFallback,
			parseFromConsole,
			page,
			pageSize,
			resolveAliases,
			resolveModes
		}) => {
			// resolveModes implies resolveAliases, in the format choice below too.
			resolveAliases = resolveAliases || !!resolveModes;

			// Smart format default (token efficiency): when the caller doesn't pick a
			// format, use the cheapest one their other parameters allow. Explicit
			// format callers are unaffected. Only parameters without schema defaults
			// (or defaulting to false) can signal intent — verbosity, includePublished,
			// and page/pageSize are always populated by their defaults.
			if (!format) {
				if (collection || namePattern || mode) {
					format = "filtered";
				} else if (
					enrich ||
					include_usage ||
					include_dependencies ||
					include_exports ||
					(export_formats && export_formats.length > 0) ||
					resolveAliases ||
					returnAsLinks
				) {
					format = "full";
				} else {
					format = "summary";
				}
			}

			// Extract fileKey and optional branchId outside try block so they're available in catch block
			const url = fileUrl || getCurrentUrl();
			if (!url) {
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(
								{
									error: "No Figma file URL available",
									message: "Pass the fileUrl parameter or ensure the " + PLUGIN_NAME_WITH_OLD + " plugin is open in Figma."
								}
							),
						},
					],
					isError: true,
				};
			}

			// Use extractFigmaUrlInfo to get fileKey, branchId, and nodeId
			const urlInfo = extractFigmaUrlInfo(url);
			if (!urlInfo) {
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(
								{
									error: `Invalid Figma URL: ${url}`,
									message: "Could not extract file key from URL"
								}
							),
						},
					],
					isError: true,
				};
			}

			// For branch URLs, the branchId IS the file key to use for API calls
			// Figma branch URLs contain the branch key directly in the path
			const fileKey = urlInfo.branchId || urlInfo.fileKey;
			const mainFileKey = urlInfo.fileKey;
			const branchId = urlInfo.branchId;

			if (branchId) {
				logger.info({ mainFileKey, branchId, effectiveFileKey: fileKey }, 'Branch URL detected, using branch key for API calls');
			}

			try {
				// =====================================================================
				// CACHE-FIRST LOGIC: Check if we have cached data before fetching
				// =====================================================================
				let cachedData: VariablesCacheData | null = null;
				let shouldFetch = true;

				if (variablesCache && !parseFromConsole) {
					const cacheEntry = variablesCache.get(fileKey);

					if (cacheEntry) {
						const isValid = isCacheValid(cacheEntry.timestamp);

						if (isValid && !refreshCache && isVariablesCacheData(cacheEntry.data)) {
							// Cache hit! Use cached data
							cachedData = cacheEntry.data;
							shouldFetch = false;

							logger.info(
								{
									fileKey,
									cacheAge: Date.now() - cacheEntry.timestamp,
									variableCount: cachedData.variables?.length,
								},
								'Using cached variables data'
							);
						} else if (!isValid) {
							logger.info({ fileKey, cacheAge: Date.now() - cacheEntry.timestamp }, 'Cache expired, will refresh');
						} else if (refreshCache) {
							logger.info({ fileKey }, 'Refresh cache requested, will fetch fresh data');
						}
					} else {
						logger.info({ fileKey }, 'No cache entry found, will fetch data');
					}
				}

				// If we have cached data, skip fetching and jump to formatting
				if (cachedData && !shouldFetch) {
					// Alias targets can be anywhere, so resolution reads the full cached lists.
					const allVariables = cachedData.variables || [];
					const allCollections = cachedData.variableCollections || [];
					const resolveModesRefusal = checkResolveModes(resolveModes, allCollections);
					if (resolveModesRefusal) return resolveModesRefusal;

					// Apply format logic based on user request. A shallow copy: alias
					// resolution replaces .variables and adds .aliasModes, and must never
					// write into the cache entry.
					let responseData = { ...cachedData };
					let paginationInfo: any = null;

					if (format === 'summary') {
						// Return compact summary
						responseData = generateSummary(cachedData);
						logger.info({ fileKey, estimatedTokens: estimateTokens(responseData) }, 'Generated summary from cache');
					} else if (format === 'filtered') {
						// Apply filters with verbosity-aware valuesByMode transformation
						responseData = applyFilters(cachedData, {
							collection,
							namePattern,
							mode,
						}, verbosity || 'standard');

						// ALWAYS apply pagination for filtered results to prevent 1MB limit
						// Default to page 1, pageSize 50 if not specified
						const paginated = paginateVariables(
							responseData,
							page || 1,
							pageSize || 50
						);
						responseData = paginated.data;
						paginationInfo = paginated.pagination;

						// Apply verbosity filtering to minimize payload size
						// For filtered results, default to "inventory" for maximum size reduction
						const effectiveVerbosity = verbosity || "inventory";
						// ID or name is decided from the full cached list, not this page's collections
						const modeIsId = !!mode && isModeId(allCollections, mode);

						// CRITICAL FIX: Only include collections referenced by paginated variables
						const referencedCollectionIds = new Set(
							responseData.variables.map((v: any) => v.variableCollectionId)
						);
						responseData.variableCollections = responseData.variableCollections.filter(
							(c: any) => referencedCollectionIds.has(c.id)
						);

						// Filter variables to minimal needed fields
						responseData.variables = responseData.variables.map((v: any) => {
							if (effectiveVerbosity === "inventory") {
								// Ultra-minimal: just names and IDs for inventory purposes
								// If mode filter is specified, include only that mode's value
								const result: any = {
									id: v.id,
									name: v.name,
									collectionId: v.variableCollectionId,
								};

								// If mode filter specified, include just that single mode's value,
								// looked up in the variable's own collection as applyFilters does
								if (mode && v.valuesByMode) {
									const collection = allCollections.find((c: any) =>
										c.id === v.variableCollectionId
									);
									const modeObj = findMode(collection, mode, modeIsId);
									if (modeObj && hasModeValue(v.valuesByMode, modeObj.modeId)) {
										result.value = v.valuesByMode[modeObj.modeId];
										result.mode = modeObj.name;
									}
								}
								return result;
							}
							if (effectiveVerbosity === "summary") {
								return {
									id: v.id,
									name: v.name,
									resolvedType: v.resolvedType,
									valuesByMode: v.valuesByMode,
									variableCollectionId: v.variableCollectionId,
									// Include modeNames and modeCount added by applyFilters
									...(v.modeNames && { modeNames: v.modeNames }),
									...(v.modeCount && { modeCount: v.modeCount }),
								};
							}
							if (effectiveVerbosity === "standard") {
								return {
									id: v.id,
									name: v.name,
									resolvedType: v.resolvedType,
									valuesByMode: v.valuesByMode,
									description: v.description,
									variableCollectionId: v.variableCollectionId,
									// The mode filter's mode, as the uncached reply has it
									...(v.selectedMode && { selectedMode: v.selectedMode }),
								};
							}
							return v; // full
						});

						// Filter collections to remove massive variableIds arrays
						responseData.variableCollections = responseData.variableCollections.map((c: any) => {
							if (effectiveVerbosity === "inventory") {
								// Ultra-minimal: just ID and name, mode names only (no full mode objects)
								return {
									id: c.id,
									name: c.name,
									modeNames: c.modes?.map((m: any) => m.name) || [],
								};
							}
							if (effectiveVerbosity === "summary") {
								return {
									id: c.id,
									name: c.name,
									modes: c.modes, // Keep modes for user to understand mode structure
								};
							}
							if (effectiveVerbosity === "standard") {
								return {
									id: c.id,
									name: c.name,
									modes: c.modes,
									defaultModeId: c.defaultModeId,
								};
							}
							// For full, remove variableIds array to reduce size
							const { variableIds, ...rest } = c;
							return rest;
						});

						logger.info(
							{
								fileKey,
								originalCount: cachedData.variables?.length,
								filteredCount: paginationInfo.totalVariables,
								returnedCount: responseData.variables?.length,
								page: paginationInfo.currentPage,
								totalPages: paginationInfo.totalPages,
								verbosity: effectiveVerbosity,
							},
							'Applied filters, pagination, and verbosity filtering to cached data'
						);

						// Apply alias resolution if requested
						if (resolveAliases && responseData.variables?.length > 0) {
							const resolveError = applyAliasResolution(responseData, allVariables, allCollections, resolveModes, verbosity);
							if (resolveError) return resolveModesErrorResult(resolveError.error);

							logger.info(
								{ fileKey, resolvedCount: responseData.variables.length },
								'Applied alias resolution to filtered variables'
							);
						}
					} else {
						// format === 'full'
						// Honor page/pageSize when the caller explicitly passed either one.
						// Previously they were accepted, silently ignored, and omitted from
						// the response, so a caller had no way to tell paging had not
						// happened (southleft/figma-console-mcp#98).
						//
						// This runs BEFORE the token estimate on purpose: slicing is exactly
						// how a caller retrieves a large dataset in pieces that fit under the
						// limit, so summarizing first would defeat the request.
						//
						// Both params are undefined unless passed (no zod .default()), so an
						// un-paginated full request still returns the complete dataset.
						if (page !== undefined || pageSize !== undefined) {
							const paginated = paginateVariables(responseData, page ?? 1, pageSize ?? 50);
							responseData = paginated.data;
							paginationInfo = paginated.pagination;
						}

						// Check if we need to auto-summarize
						const estimatedTokens = estimateTokens(responseData);
						if (estimatedTokens > 25000) {
							logger.warn(
								{ fileKey, estimatedTokens },
								'Full data exceeds MCP token limit (25K), auto-summarizing. Use format=summary or format=filtered to get specific data.'
							);
							const summary = generateSummary(responseData);
							return {
								content: [
									{
										type: "text",
										text: JSON.stringify(
											{
												fileKey,
												source: 'cache_auto_summarized',
												warning: 'Full dataset exceeds MCP token limit (25,000 tokens)',
												suggestion: 'Use format="summary" for overview or format="filtered" with collection/namePattern/mode filters to get specific variables',
												estimatedTokens,
												summary,
											}
										),
									},
								],
							};
						}
					}

					// Apply alias resolution for 'full' format if not already applied (filtered format handles it above)
					if (resolveAliases && format !== 'filtered' && responseData.variables?.length > 0) {
						const resolveError = applyAliasResolution(responseData, allVariables, allCollections, resolveModes, verbosity);
						if (resolveError) return resolveModesErrorResult(resolveError.error);

						logger.info(
							{ fileKey, resolvedCount: responseData.variables.length, format },
							'Applied alias resolution to variables (full/summary format)'
						);
					}

					// Return cached/processed data
					// If returnAsLinks=true, return resource_link references instead of full data
					if (returnAsLinks) {
						const summary = {
							fileKey,
							source: 'cache',
							totalVariables: responseData.variables?.length || 0,
							totalCollections: responseData.variableCollections?.length || 0,
							...(paginationInfo && { pagination: paginationInfo }),
						};

						// Build resource_link content for each variable
						const content: any[] = [
							{
								type: "text",
								text: JSON.stringify(summary),
							},
						];

						// Add resource_link for each variable (minimal overhead ~150 bytes each)
						responseData.variables?.forEach((v: any) => {
							content.push({
								type: "resource_link",
								uri: `figma://variable/${v.id}`,
								name: v.name || v.id,
								description: `${v.resolvedType || 'VARIABLE'} from ${fileKey}`,
							});
						});

						logger.info(
							{
								fileKey,
								format: 'resource_links',
								variableCount: responseData.variables?.length || 0,
								linkCount: content.length - 1, // -1 for summary text
								estimatedSizeKB: (content.length * 150) / 1024,
							},
							`Returning variables as resource_links`
						);

						return { content };
					}

					// Default: return full data
					const responsePayload = {
						fileKey,
						source: 'cache',
						format: format || 'full',
						timestamp: cachedData.timestamp,
						data: responseData,
						...(paginationInfo && { pagination: paginationInfo }),
					};
					// Remove pretty printing to reduce payload size by 30-40%
					const responseText = JSON.stringify(responsePayload);
					const responseSizeBytes = Buffer.byteLength(responseText, 'utf8');
					const responseSizeMB = (responseSizeBytes / (1024 * 1024)).toFixed(2);

					logger.info(
						{
							fileKey,
							format: format || 'full',
							verbosity: verbosity || 'standard',
							variableCount: responseData.variables?.length || 0,
							collectionCount: responseData.variableCollections?.length || 0,
							responseSizeBytes,
							responseSizeMB: `${responseSizeMB} MB`,
							isUnder1MB: responseSizeBytes < 1024 * 1024,
						},
						`Response size check: ${responseSizeMB} MB`
					);

					return {
						content: [
							{
								type: "text",
								text: responseText,
							},
						],
					};
				}

				// =====================================================================
				// FETCH LOGIC: No cache or cache invalid/refresh requested
				// =====================================================================

				// Check if REST API token is available
				const hasToken = !!process.env.FIGMA_ACCESS_TOKEN;
				let restApiSucceeded = false;
				let desktopBridgeFailure: string | undefined;
				let restFailure: string | undefined;
				const hasDesktopConnection = !!getDesktopConnector;

				// PRIORITY LOGIC:
				// 1. If Desktop Bridge connected → Try Desktop Bridge FIRST (instant, all plans, full Plugin API data)
				// 2. If no Desktop Bridge OR it fails → Try REST API as fallback (Enterprise users)
				// 3. If both fail → Console snippet fallback (manual user step)
				logger.info({ hasToken, hasDesktopConnection }, "Authentication method detection");

				// Try REST API only when Desktop Bridge is NOT available
				if (hasToken && !parseFromConsole && !hasDesktopConnection) {
					try {
						logger.info({ fileKey, includePublished, verbosity, enrich }, "Fetching variables via REST API (priority: token detected)");
						const startedAt = cacheGeneration(variablesCache, fileKey);
						const api = await getFigmaAPI();

						// Wrap API call with timeout to prevent indefinite hangs (30s timeout)
						const { local, published, localError, publishedError } = await withTimeout(
							api.getAllVariables(fileKey),
							30000,
							'Figma Variables API'
						);

						// If local variables failed (e.g., 403 without Enterprise), fall through to Desktop Bridge
						if (localError) {
							logger.warn({ error: localError, fileKey }, "REST API failed to get local variables, falling back to Desktop Bridge");
							throw new Error(localError);
						}

						let localFormatted: FormattedVariables = formatVariables(local);
						let publishedFormatted: FormattedVariables | null = includePublished
							? formatVariables(published)
							: null;
						// The full lists, before filters, pagination and verbosity: alias
						// resolution reads these, because an alias target can be on any page.
						const allVariables = mergeById(localFormatted.variables, publishedFormatted?.variables);
						const allCollections = mergeById(localFormatted.collections, publishedFormatted?.collections);

						// Cache the FULL dataset in the Desktop-connection shape BEFORE
						// any format/verbosity/pagination mutation. The cache reader
						// expects { variables, variableCollections }; caching the
						// stripped, paginated page (the old behavior) poisoned every
						// follow-up filtered/summary call for the whole TTL window.
						// Variable objects are shallow-copied so downstream verbosity
						// stripping can't reach into the cached entries. Not stored if a
						// write or edit invalidated the cache while this read ran.
						if (variablesCache) {
							const stored = setCacheIfCurrent(variablesCache, fileKey, {
								data: restVariablesCacheData(fileKey, local),
								timestamp: Date.now(),
							}, startedAt, () => evictOldestCacheEntry(variablesCache));
							logger.info(
								{ fileKey, variableCount: localFormatted.variables?.length },
								stored
									? "Cached full REST API variables dataset"
									: "Not caching REST API variables: the cache was invalidated during the read",
							);
						}

						const resolveModesRefusal = checkResolveModes(resolveModes, allCollections);
						if (resolveModesRefusal) return resolveModesRefusal;

						// Honor format='summary' on the REST path (historically only the
						// cache and Desktop Bridge paths summarized). Runs AFTER the
						// cache write so summary calls still populate the full dataset.
						if (format === 'summary') {
							const summary = generateSummary({
								fileKey,
								timestamp: Date.now(),
								source: 'rest_api',
								variables: localFormatted.variables,
								variableCollections: localFormatted.collections,
							});
							logger.info({ fileKey, estimatedTokens: estimateTokens(summary) }, 'Generated summary from REST API data');
							return {
								content: [
									{
										type: "text",
										text: JSON.stringify({
											fileKey,
											source: "rest_api",
											format: "summary",
											data: summary,
										}),
									},
								],
							};
						}

						// DEBUG: Check if valuesByMode exists before filtering
						if (localFormatted.variables[0]) {
							logger.info(
								{
									hasValuesByMode: !!localFormatted.variables[0].valuesByMode,
									variableKeys: Object.keys(localFormatted.variables[0]),
									collectionCount: localFormatted.collections?.length,
								},
								'Variable structure before filtering'
							);
						}

						// Apply collection/name/mode filtering if format is 'filtered'
						if (format === 'filtered') {
							// Create properly structured data for applyFilters
							const dataToFilter = {
								variables: localFormatted.variables,
								variableCollections: localFormatted.collections,
							};

							const filteredLocal = applyFilters(
								dataToFilter,
								{ collection, namePattern, mode },
								verbosity || "standard"
							);

							localFormatted = {
								summary: localFormatted.summary,
								collections: filteredLocal.variableCollections,
								variables: filteredLocal.variables,
							};

							// Also filter published if included
							if (includePublished && publishedFormatted) {
								const dataToFilterPublished = {
									variables: publishedFormatted.variables,
									variableCollections: publishedFormatted.collections,
								};

								const filteredPublished = applyFilters(
									dataToFilterPublished,
									{ collection, namePattern, mode },
									verbosity || "standard"
								);

								publishedFormatted = {
									summary: publishedFormatted.summary,
									collections: filteredPublished.variableCollections,
									variables: filteredPublished.variables,
								};
							}
						}

						// Apply verbosity filtering after collection/name/mode filters
						if (verbosity && verbosity !== 'full') {
							const verbosityFiltered = applyFilters(
								{
									variables: localFormatted.variables,
									variableCollections: localFormatted.collections,
								},
								{},
								verbosity
							);

							localFormatted = {
								...localFormatted,
								collections: verbosityFiltered.variableCollections,
								variables: verbosityFiltered.variables,
							};

							if (includePublished && publishedFormatted) {
								const verbosityFilteredPublished = applyFilters(
									{
										variables: publishedFormatted.variables,
										variableCollections: publishedFormatted.collections,
									},
									{},
									verbosity
								);

								publishedFormatted = {
									...publishedFormatted,
									collections: verbosityFilteredPublished.variableCollections,
									variables: verbosityFilteredPublished.variables,
								};
							}
						}

						// Apply pagination if requested.
						//
						// page/pageSize no longer carry zod .default() values (see the note on
						// the schema), so this branch restates the 1/50 it previously received
						// implicitly. That keeps the REST path's behavior byte-identical: it
						// has always paginated to 50 whether or not the caller asked. Reaching
						// this code requires a Figma Enterprise plan, so it cannot be exercised
						// from this fork — left deliberately unchanged rather than "fixed"
						// blind. The divergent field names here vs. paginateVariables() are
						// southleft/figma-console-mcp#99.
						const restPage = page ?? 1;
						const restPageSize = pageSize ?? 50;
						let paginationInfo;
						if (restPageSize) {
							const startIdx = (restPage - 1) * restPageSize;
							const endIdx = startIdx + restPageSize;
							const totalVars = localFormatted.variables.length;

							paginationInfo = {
								page: restPage,
								pageSize: restPageSize,
								totalItems: totalVars,
								totalPages: Math.ceil(totalVars / restPageSize),
								hasNextPage: endIdx < totalVars,
								hasPrevPage: restPage > 1,
							};

							localFormatted.variables = localFormatted.variables.slice(startIdx, endIdx);

							if (includePublished && publishedFormatted) {
								publishedFormatted.variables = publishedFormatted.variables.slice(startIdx, endIdx);
							}
						}


						// (Cache write happens above, pre-mutation — the response below
						// is built from the filtered/paginated working copies.)

						// Apply alias resolution if requested (REST API format has local.variables)
						if (resolveAliases && localFormatted.variables?.length > 0) {
							// allVariables and allCollections hold local plus published.
							const localRefusal = applyAliasResolution(localFormatted, allVariables, allCollections, resolveModes, verbosity);
							if (localRefusal) return resolveModesErrorResult(localRefusal.error);

							if (publishedFormatted?.variables) {
								const publishedRefusal = applyAliasResolution(publishedFormatted, allVariables, allCollections, resolveModes, verbosity);
								if (publishedRefusal) return resolveModesErrorResult(publishedRefusal.error);
							}

							logger.info(
								{ fileKey, resolvedCount: localFormatted.variables.length },
								'Applied alias resolution to REST API variables'
							);
						}

						// Handle resource_links format
						if (returnAsLinks) {
							const content: any[] = [
								{
									type: "text",
									text: `Variables for file ${fileKey} (${localFormatted.variables.length} variables). Call figma_get_variables again with format='filtered' and a namePattern/collection/mode filter to fetch specific variables:\n\n`,
								},
							];

							for (const variable of localFormatted.variables) {
								content.push({
									type: "resource",
									resource: {
										uri: `figma://variable/${fileKey}/${variable.id}`,
										mimeType: "application/json",
										text: `${variable.name} (${variable.resolvedType})`,
									},
								});
							}

							logger.info(
								{
									fileKey,
									format: 'resource_links',
									variableCount: localFormatted.variables.length,
									linkCount: content.length - 1,
								},
								`Returning REST API variables as resource_links`
							);

							return { content };
						}

						// Build initial response data
						const responseData = {
							fileKey,
							local: {
								summary: localFormatted.summary,
								collections: localFormatted.collections,
								variables: localFormatted.variables,
								...(localFormatted.aliasModes && { aliasModes: localFormatted.aliasModes }),
							},
							...(includePublished &&
								publishedFormatted && {
									published: {
										summary: publishedFormatted.summary,
										collections: publishedFormatted.collections,
										variables: publishedFormatted.variables,
										...(publishedFormatted.aliasModes && { aliasModes: publishedFormatted.aliasModes }),
									},
								}),
							verbosity: verbosity || "standard",
							enriched: enrich || false,
							...(paginationInfo && { pagination: paginationInfo }),
						};

						// Mark REST API as successful
						restApiSucceeded = true;
						logger.info({ fileKey }, "REST API fetch successful, skipping Desktop Bridge");

						// Use adaptive response to prevent context exhaustion
						return adaptiveResponse(responseData, {
							toolName: "figma_get_variables",
							compressionCallback: (adjustedLevel: string) => {
								// Re-apply filters with adjusted verbosity
								const level = adjustedLevel as "inventory" | "summary" | "standard" | "full";
								const refiltered = applyFilters(
									{
										variables: localFormatted.variables,
										variableCollections: localFormatted.collections,
									},
									{ collection, namePattern, mode },
									level
								);

								return {
									...responseData,
									local: {
										...responseData.local,
										variables: refiltered.variables,
										collections: refiltered.variableCollections,
									},
									verbosity: level,
								};
							},
							suggestedActions: [
								"Use verbosity='inventory' or 'summary' for large variable sets",
								"Apply filters: collection, namePattern, or mode parameters",
								"Use pagination with pageSize parameter (default 50, max 100)",
								"Use returnAsLinks=true to get resource_link references instead of full data",
							],
						});
					} catch (restError) {
						const errorMessage = restError instanceof Error ? restError.message : String(restError);
						restFailure = errorMessage;

						// Detect specific error types for better logging and handling
						const isTimeout = errorMessage.includes('timed out');
						const isRateLimit = errorMessage.includes('429') || errorMessage.toLowerCase().includes('rate limit');
						const isAuthError = errorMessage.includes('403') || errorMessage.includes('401');

						if (isTimeout) {
							logger.warn({ error: errorMessage, fileKey }, "REST API timed out after 30s, falling back to Desktop Bridge");
						} else if (isRateLimit) {
							logger.warn({ error: errorMessage, fileKey }, "REST API rate limited (429), falling back to Desktop Bridge");
						} else if (isAuthError) {
							logger.warn({ error: errorMessage, fileKey }, "REST API auth error, check FIGMA_ACCESS_TOKEN validity");
						} else {
							logger.warn({ error: errorMessage, fileKey }, "REST API failed, will try Desktop Bridge fallback");
						}
						// Don't throw - fall through to Desktop Bridge
					}
				}

				// PRIMARY: Try Desktop Bridge (instant, all plans, full Plugin API data including aliases)
				// Also used as fallback when REST API fails (403, timeout, rate limit)
				if (hasDesktopConnection && !parseFromConsole && !restApiSucceeded && getDesktopConnector) {
					try {
						logger.info({ fileKey }, "Attempting to get variables via Desktop connection");

						const startedAt = cacheGeneration(variablesCache, fileKey);
						const connector = await getDesktopConnector();
						logger.info({ transport: connector.getTransportType?.() || 'websocket' }, "Desktop connector ready");

						// Reached only on a server-cache miss or refreshCache: read the
						// Plugin API live. The plugin UI's own copy dates from when it
						// connected, so it is stale after any write or edit (#14).
						const variableData = await connector.readVariables(fileKey);

						if (variableData?.success && variableData?.variables) {
							logger.info(
								{
									variableCount: variableData.variables.length,
									collectionCount: variableData.variableCollections?.length
								},
								"Successfully retrieved variables via Desktop connection!"
							);

							// Prepare data for caching (using the raw data, not enriched)
							const dataForCache = desktopVariablesCacheData(
								fileKey,
								variableData.variables,
								variableData.variableCollections,
								variableData.timestamp || Date.now(),
							);

							// Store in cache with LRU eviction, unless a write or edit
							// invalidated the cache while this read ran.
							if (variablesCache) {
								const stored = setCacheIfCurrent(variablesCache, fileKey, {
									data: dataForCache,
									timestamp: Date.now(),
								}, startedAt, () => evictOldestCacheEntry(variablesCache));
								logger.info(
									{ fileKey, cacheSize: variablesCache.size },
									stored
										? 'Stored variables in cache'
										: 'Not caching variables: the cache was invalidated during the read'
								);
							}

							const resolveModesRefusal = checkResolveModes(resolveModes, dataForCache.variableCollections || []);
							if (resolveModesRefusal) return resolveModesRefusal;

							// Apply format logic. A shallow copy: dataForCache is the cache
							// entry itself, and alias resolution replaces .variables and adds
							// .aliasModes.
							let responseData: any = { ...dataForCache };
							// Declared out here so the response builder below can see it —
							// it was previously scoped inside the 'filtered' branch, computed,
							// and then unreachable at return time.
							let paginationInfo: any = null;

							if (format === 'summary') {
								responseData = generateSummary(dataForCache);
								logger.info({ fileKey, estimatedTokens: estimateTokens(responseData) }, 'Generated summary from fetched data');
							} else if (format === 'filtered') {
								// Apply filters with verbosity-aware valuesByMode transformation
								responseData = applyFilters(dataForCache, {
									collection,
									namePattern,
									mode,
								}, verbosity || 'standard');
								logger.info(
									{
										fileKey,
										originalCount: dataForCache.variables?.length,
										filteredCount: responseData.variables?.length,
									},
									'Applied filters to fetched data'
								);

								// Apply pagination (CRITICAL - was missing!)
								const paginated = paginateVariables(
									responseData,
									page || 1,
									pageSize || 50
								);
								responseData = paginated.data;
								paginationInfo = paginated.pagination;

								// Apply verbosity filtering (CRITICAL - was missing!)
								const effectiveVerbosity = verbosity || "inventory";

								// Only include collections referenced by paginated variables
								const referencedCollectionIds = new Set(
									responseData.variables.map((v: any) => v.variableCollectionId)
								);
								responseData.variableCollections = responseData.variableCollections.filter(
									(c: any) => referencedCollectionIds.has(c.id)
								);

								// Filter variables by verbosity
								responseData.variables = responseData.variables.map((v: any) => {
									if (effectiveVerbosity === "inventory") {
										return {
											id: v.id,
											name: v.name,
											collectionId: v.variableCollectionId,
										};
									}
									if (effectiveVerbosity === "summary") {
										return {
											id: v.id,
											name: v.name,
											resolvedType: v.resolvedType,
											valuesByMode: v.valuesByMode,
											variableCollectionId: v.variableCollectionId,
										};
									}
									return v; // standard/full
								});

								// Filter collections by verbosity
								responseData.variableCollections = responseData.variableCollections.map((c: any) => {
									if (effectiveVerbosity === "inventory") {
										return {
											id: c.id,
											name: c.name,
											modeNames: c.modes?.map((m: any) => m.name) || [],
										};
									}
									if (effectiveVerbosity === "summary") {
										return {
											id: c.id,
											name: c.name,
											modes: c.modes,
										};
									}
									return c; // standard/full
								});
							} else {
								// format === 'full'
								// Same fix as the cached path above (southleft#98): honor
								// page/pageSize when explicitly passed, before the token
								// estimate, so slicing is what keeps a large dataset under the
								// limit rather than the summarizer discarding it.
								//
								// This branch serves cache-miss requests. It is a separate code
								// path from the cached one and needed the fix independently —
								// a live check against a warm cache exercises only the other.
								if (page !== undefined || pageSize !== undefined) {
									const paginated = paginateVariables(responseData, page ?? 1, pageSize ?? 50);
									responseData = paginated.data;
									paginationInfo = paginated.pagination;
								}

								// Check if we need to auto-summarize
								const estimatedTokens = estimateTokens(responseData);
								if (estimatedTokens > 25000) {
									logger.warn(
										{ fileKey, estimatedTokens },
										'Full data exceeds MCP token limit (25K), auto-summarizing. Use format=summary or format=filtered to get specific data.'
									);
									const summary = generateSummary(responseData);
									return {
										content: [
											{
												type: "text",
												text: JSON.stringify(
													{
														fileKey,
														source: 'desktop_connection_auto_summarized',
														warning: 'Full dataset exceeds MCP token limit (25,000 tokens)',
														suggestion: 'Use format="summary" for overview or format="filtered" with collection/namePattern/mode filters to get specific variables',
														estimatedTokens,
														summary,
													}
												),
											},
										],
									};
								}
							}

							// Apply alias resolution if requested
							if (resolveAliases && responseData.variables?.length > 0) {
								// Resolve from ALL variables, not just the filtered or paginated rows
								const resolveError = applyAliasResolution(
									responseData,
									dataForCache.variables || [],
									dataForCache.variableCollections || [],
									resolveModes,
									verbosity,
								);
								if (resolveError) return resolveModesErrorResult(resolveError.error);

								logger.info(
									{ fileKey, resolvedCount: responseData.variables.length },
									'Applied alias resolution to Desktop variables'
								);
							}

							// If returnAsLinks=true, return resource_link references
							if (returnAsLinks) {
								const summary = {
									fileKey,
									source: 'desktop_connection',
									totalVariables: responseData.variables?.length || 0,
									totalCollections: responseData.variableCollections?.length || 0,
								};

								const content: any[] = [
									{
										type: "text",
										text: JSON.stringify(summary),
									},
								];

								// Add resource_link for each variable
								responseData.variables?.forEach((v: any) => {
									content.push({
										type: "resource_link",
										uri: `figma://variable/${v.id}`,
										name: v.name || v.id,
										description: `${v.resolvedType || 'VARIABLE'} from ${fileKey}`,
									});
								});

								logger.info(
									{
										fileKey,
										format: 'resource_links',
										variableCount: responseData.variables?.length || 0,
										linkCount: content.length - 1,
									},
									`Returning Desktop variables as resource_links`
								);

								return { content };
							}

							// Default: return full data (removed pretty printing)
							return {
								content: [
									{
										type: "text",
										text: JSON.stringify(
											{
												fileKey,
												source: "desktop_connection",
												format: format || 'full',
												timestamp: dataForCache.timestamp,
												data: responseData,
												cached: false,
												// paginationInfo was computed above and then dropped on the
												// floor, so a cache-miss request through the Desktop Bridge
												// received sliced data with no indication more pages existed
												// — silent truncation. Same shape the cache path returns.
												...(paginationInfo && { pagination: paginationInfo }),
											}
										),
									},
								],
							};
						}
						desktopBridgeFailure = "The " + PLUGIN_NAME + " plugin returned no variables data";
					} catch (desktopError) {
						const errorMessage = desktopError instanceof Error ? desktopError.message : String(desktopError);
						desktopBridgeFailure = errorMessage;
						const errorStack = desktopError instanceof Error ? desktopError.stack : undefined;

						logger.error({
							error: desktopError,
							message: errorMessage,
							stack: errorStack
						}, "Desktop connection failed, falling back to other methods");

						// Continue to try REST API fallback
					}
				}

				// SECONDARY FALLBACK: Try REST API if Desktop Bridge failed/unavailable and token exists
				if (hasToken && !parseFromConsole && !restApiSucceeded) {
					try {
						logger.info({ fileKey }, "Attempting REST API fallback for variables");
						const startedAt = cacheGeneration(variablesCache, fileKey);
						const api = await getFigmaAPI();

						const { local, published, localError } = await withTimeout(
							api.getAllVariables(fileKey),
							30000,
							'Figma Variables API'
						);

						if (!localError && local) {
							let localFormatted: FormattedVariables = formatVariables(local);
							let publishedFormatted = includePublished ? formatVariables(published) : null;
							// The full lists, before filters and verbosity: alias resolution reads these.
							const allVariables = localFormatted.variables;
							const allCollections = localFormatted.collections;

							// Cache the FULL dataset pre-mutation in the Desktop shape
							// (same poisoning fix as the primary REST path above), unless
							// the cache was invalidated while this read ran.
							if (variablesCache) {
								setCacheIfCurrent(variablesCache, fileKey, {
									data: restVariablesCacheData(fileKey, local),
									timestamp: Date.now(),
								}, startedAt, () => evictOldestCacheEntry(variablesCache));
							}

							const resolveModesRefusal = checkResolveModes(resolveModes, allCollections);
							if (resolveModesRefusal) return resolveModesRefusal;

							// Honor format='summary' on the REST fallback path too
							// (after the cache write, so the full dataset is retained).
							if (format === 'summary') {
								const summary = generateSummary({
									fileKey,
									timestamp: Date.now(),
									source: 'rest_api',
									variables: localFormatted.variables,
									variableCollections: localFormatted.collections,
								});
								logger.info({ fileKey, estimatedTokens: estimateTokens(summary) }, 'Generated summary from REST API fallback data');
								return {
									content: [
										{
											type: "text",
											text: JSON.stringify({
												fileKey,
												source: "rest_api",
												format: "summary",
												data: summary,
											}),
										},
									],
								};
							}

							// Apply filters
							if (format === 'filtered') {
								const filteredLocal = applyFilters(
									{ variables: localFormatted.variables, variableCollections: localFormatted.collections },
									{ collection, namePattern, mode },
									verbosity || "standard"
								);
								localFormatted = { summary: localFormatted.summary, collections: filteredLocal.variableCollections, variables: filteredLocal.variables };
							}

							// Apply verbosity
							if (verbosity && verbosity !== 'full') {
								const verbosityFiltered = applyFilters(
									{ variables: localFormatted.variables, variableCollections: localFormatted.collections },
									{},
									verbosity
								);
								localFormatted = { ...localFormatted, collections: verbosityFiltered.variableCollections, variables: verbosityFiltered.variables };
							}

							// Apply alias resolution
							if (resolveAliases && localFormatted.variables?.length > 0) {
								const resolveError = applyAliasResolution(localFormatted, allVariables, allCollections, resolveModes, verbosity);
								if (resolveError) return resolveModesErrorResult(resolveError.error);
							}

							restApiSucceeded = true;
							logger.info({ fileKey }, "REST API fallback succeeded");

							const responseData = {
								fileKey,
								local: {
									summary: localFormatted.summary,
									collections: localFormatted.collections,
									variables: localFormatted.variables,
									...(localFormatted.aliasModes && { aliasModes: localFormatted.aliasModes }),
								},
								verbosity: verbosity || "standard",
								enriched: enrich || false,
							};

							return adaptiveResponse(responseData, {
								toolName: "figma_get_variables",
								suggestedActions: [
									"Use verbosity='inventory' or 'summary' for large variable sets",
									"Apply filters: collection, namePattern, or mode parameters",
								],
							});
						} else {
							restFailure = localError || "REST API returned no variables data";
							logger.warn({ error: localError, fileKey }, "REST API fallback also failed (likely non-Enterprise plan)");
						}
					} catch (restFallbackError) {
						const msg = restFallbackError instanceof Error ? restFallbackError.message : String(restFallbackError);
						restFailure = msg;
						logger.warn({ error: msg, fileKey }, "REST API fallback failed");
					}
				}

				// LAST RESORT: parseFromConsole was a Puppeteer-era workflow that read
				// the magic-string output of a console snippet from the browser's
				// console buffer. After the Phase 3 CDP cleanup there is no longer a
				// Puppeteer-attached console for the snippet's output to land in, so
				// the flag has become a no-op. Tell the caller what to do instead.
				if (parseFromConsole) {
					throw identifiedError(
						"parseFromConsole is no longer supported.\n\n" +
						"The console-snippet workflow it relied on required a Puppeteer browser " +
						"connection to Figma Desktop, which was removed in Phase 3 of the cleanup. " +
						"To extract variables, open the " + PLUGIN_NAME_WITH_OLD + " plugin in " +
						"Figma Desktop and call figma_get_variables() without parseFromConsole — " +
						"the plugin returns full variable data through the WebSocket bridge."
					);
				}

				// No more fallback options available
				const causes = {
					desktopBridge: desktopBridgeFailure ?? "not available",
					...(restFailure && { restApi: restFailure }),
				};
				throw new VariablesReadFailedError(
					`Cannot retrieve variables. All methods failed.\n\n` +
					`Tried methods:\n` +
					`${restFailure ? `✗ REST API: ${restFailure}\n` : ''}` +
					`✗ ${PLUGIN_NAME} plugin: ${causes.desktopBridge}\n` +
					`\nTo fix:\n` +
					`1. If you have FIGMA_ACCESS_TOKEN: Check your token permissions\n` +
					`2. Install and run the ${PLUGIN_NAME_WITH_OLD} plugin and re-run this tool`,
					causes,
				);
			} catch (error) {
				logger.error({ error }, "Failed to get variables");
				const errorMessage =
					error instanceof Error ? error.message : String(error);

				// All read methods failed: answer with each method's own error before
				// the text-based routing below, which would read a "403" quoted inside
				// that text as a plan gate and return styles that look like success.
				if (error instanceof VariablesReadFailedError) {
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({
									error: error.message,
									message: "Failed to retrieve Figma variables",
									causes: error.causes,
									hint: error.causes.restApi
										? "Both reads failed; see causes for each. Open the " + PLUGIN_NAME_WITH_OLD + " plugin in the file (variables work on any plan without a REST token). The REST API read needs a FIGMA_ACCESS_TOKEN on an Enterprise plan; causes.restApi says why it failed."
										: "Open the " + PLUGIN_NAME_WITH_OLD + " plugin in the file (variables work on any plan without a REST token). On an Enterprise plan, setting FIGMA_ACCESS_TOKEN also enables the REST API fallback.",
								}),
							},
						],
						isError: true,
					};
				}

				// A 403 here has two very different causes: an expired/invalid token
				// (isAuthError, set centrally by FigmaAPI.request) or the Variables
				// API's Enterprise plan gate. Only the latter should be diagnosed as
				// "requires Enterprise" — telling a user with a dead token to buy
				// Enterprise is actively wrong.
				const isTokenError = (error as any)?.isAuthError === true;
				if (isTokenError) {
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify({
									error: errorMessage,
									message: "Failed to retrieve Figma variables — REST token is expired or invalid",
									hint: "Generate a new personal access token at figma.com → Settings → Security → Personal access tokens and update FIGMA_ACCESS_TOKEN. Or open the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma Desktop — variables work on any plan without a REST token.",
								}),
							},
						],
						isError: true,
					};
				}

				// FIXED: Jump directly to Styles API (fast) instead of full file data (slow)
				if (errorMessage.includes("403")) {
					try {
						logger.info({ fileKey }, "Variables API requires Enterprise, falling back to Styles API");

						let api;
						try {
							api = await getFigmaAPI();
						} catch (apiError) {
							const errorMessage = apiError instanceof Error ? apiError.message : String(apiError);
							throw restAuthError(
								"Cannot retrieve variables or styles. REST API authentication required for both.",
								errorMessage,
							);
						}
						// Use the Styles API directly - much faster than getFile!
						const stylesData = await api.getStyles(fileKey);

						// Format the styles data similar to variables
						const formattedStyles = {
							summary: {
								total_styles: stylesData.meta?.styles?.length || 0,
								message: "Variables API requires Enterprise. Here are your design styles instead.",
								note: "These are Figma Styles (not Variables). Styles are the traditional way to store design tokens in Figma."
							},
							styles: stylesData.meta?.styles || []
						};

						logger.info(
							{ styleCount: formattedStyles.summary.total_styles },
							"Successfully retrieved styles as fallback!"
						);

						return {
							content: [
								{
									type: "text",
									text: JSON.stringify(
										{
											fileKey,
											source: "styles_api",
											message: "Variables API requires an Enterprise plan. Retrieved your design system styles instead.",
											data: formattedStyles,
											fallback_method: true,
										}
									),
								},
							],
						};
					} catch (styleError) {
						logger.warn({ error: styleError }, "Style extraction failed");

						// Return a simple error message without the console snippet
						return {
							content: [
								{
									type: "text",
									text: JSON.stringify(
										{
											error: "Unable to extract variables or styles from this file",
											message: "The Variables API requires an Enterprise plan, and the automatic style extraction encountered an error.",
											possibleReasons: [
												"The file may be private or require additional permissions",
												"The file structure may not contain extractable styles",
												"There may be a network or authentication issue"
											],
											suggestion: "Please ensure the file is accessible and try again, or check if your token has the necessary permissions. With the " + PLUGIN_NAME_WITH_OLD + " plugin open in Figma Desktop, variables work on any plan without a REST token.",
											technical: styleError instanceof Error ? styleError.message : String(styleError)
										}
									),
								},
							],
							isError: true,
						};
					}
				}

				// Standard error response
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(
								{
									error: errorMessage,
									message: "Failed to retrieve Figma variables",
									hint: errorMessage.includes("403")
										? "The Variables REST API requires an Enterprise plan. Open the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma Desktop instead — variables work on any plan through the plugin."
										: "Make sure FIGMA_ACCESS_TOKEN is configured and has appropriate permissions, or open the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma Desktop",
								}
							),
						},
					],
					isError: true,
				};
			}
		}
	);

	// Tool 10: Get Component Data
	const componentDescription = isRemoteMode
		? "Get a SINGLE component's metadata or reconstruction specification. Two export formats: (1) 'metadata' (default) - comprehensive documentation with properties, variants, and design tokens for style guides and references, (2) 'reconstruction' - node tree specification compatible with Figma Component Reconstructor plugin for programmatic component creation. 'reconstruction' reads the whole node tree from the Figma REST API, so it needs a Figma access token: the OAuth flow in your MCP client, or a personal access token as a Bearer token. Without one, figma_get_component_for_development_deep gives structured development data (not a reconstruction spec) through the " + PLUGIN_NAME + " plugin connected to the file. TIP: To get ALL components with visual specs in one call, prefer figma_get_design_system_kit instead."
		: "Get a SINGLE component's metadata or reconstruction specification. Two export formats: (1) 'metadata' (default) - comprehensive documentation with properties, variants, and design tokens for style guides and references, (2) 'reconstruction' - node tree specification compatible with Figma Component Reconstructor plugin for programmatic component creation. 'reconstruction' reads the whole node tree from the Figma REST API, so it needs FIGMA_ACCESS_TOKEN. Without one, figma_get_component_for_development_deep gives structured development data (not a reconstruction spec) through the " + PLUGIN_NAME + " plugin connected to the file. IMPORTANT: For local/unpublished components with metadata format, ensure the " + PLUGIN_NAME + " plugin is running (Right-click in Figma → " + PLUGIN_MENU_PATH + ") to get complete description data. TIP: To get ALL components with visual specs in one call, prefer figma_get_design_system_kit instead.";
	server.registerTool(
		"figma_get_component",
		{
			description: componentDescription,
			inputSchema: z.object({
				fileUrl: z
					.string()
					.url()
					.optional()
					.describe(
						"Figma file URL (e.g., https://figma.com/design/abc123). Auto-detected from the WebSocket connection to the " + PLUGIN_NAME + " plugin. Only required if not connected."
					),
				nodeId: z
					.string()
					.describe("Component node ID (e.g., '123:456')"),
				format: z
					.enum(["metadata", "reconstruction"])
					.optional()
					.default("metadata")
					.describe(
						"Export format: 'metadata' (default) for comprehensive documentation, 'reconstruction' for node tree specification compatible with Figma Component Reconstructor plugin"
					),
				enrich: z
					.boolean()
					.optional()
					.describe(
						"Set to true when user asks for: design token coverage, hardcoded value analysis, or component quality metrics. Adds token coverage analysis and hardcoded value detection. Default: false. Only applicable for metadata format."
					),
			}),
		},
		async ({ fileUrl, nodeId, format = "metadata", enrich }) => {
			try {
				const url = fileUrl || getCurrentUrl();
				if (!url) {
					throw new Error(
						"No Figma file URL available. Pass the fileUrl parameter or ensure the " + PLUGIN_NAME_WITH_OLD + " plugin is open in Figma."
					);
				}

				const fileKey = extractFileKey(url);
				if (!fileKey) {
					throw new Error(`Invalid Figma URL: ${url}`);
				}

				logger.info({ fileKey, nodeId, format, enrich }, "Fetching component data");

				// PRIORITY 1: Try Desktop Bridge plugin UI first (has reliable description field!)
				// Metadata only. The plugin's GET_COMPONENT result carries no geometry or
				// layout, so building a reconstruction spec from it produced 50x50
				// placeholder nodes. Reconstruction always uses the REST node tree below.
				// Why the plugin path failed, for the reply when REST can't stand in:
				// "File … is not connected" names the file and the connected ones.
				let pluginError: string | null = null;
				if (getDesktopConnector && format !== "reconstruction") {
					try {
						logger.info({ nodeId }, "Attempting to get component via Desktop Bridge plugin UI");

						// Bound to the URL's file: node IDs are unique only within a file, so
						// the active file could answer with another component that shares this
						// ID. If that file isn't connected the call is refused and REST reads it.
						const connector = await getDesktopConnector(fileKey);

						const desktopResult = await connector.getComponentFromPluginUI(nodeId);

						if (desktopResult.success && desktopResult.component) {
							logger.info(
								{
									componentName: desktopResult.component.name,
									hasDescription: !!desktopResult.component.description,
									hasDescriptionMarkdown: !!desktopResult.component.descriptionMarkdown,
									annotationsCount: desktopResult.component.annotations?.length || 0
								},
								"Successfully retrieved component via Desktop Bridge plugin UI!"
							);

							// Handle metadata format (original behavior)
							let formatted = desktopResult.component;

							// Apply enrichment if requested
							if (enrich) {
								const enrichmentOptions: EnrichmentOptions = {
									enrich: true,
									include_usage: true,
								};

								formatted = await enrichmentService.enrichComponent(
									formatted,
									fileKey,
									enrichmentOptions
								);
							}

							// Surface annotation summary at top level for easy AI consumption
							const annotations = formatted.annotations || [];
							const annotationSummary = annotations.length > 0
								? {
									count: annotations.length,
									labels: annotations
										.filter((a: any) => a.label || a.labelMarkdown)
										.map((a: any) => a.label || (a.labelMarkdown ? a.labelMarkdown.substring(0, 100) : null))
										.filter(Boolean),
									pinnedProperties: annotations
										.filter((a: any) => a.properties && a.properties.length > 0)
										.flatMap((a: any) => a.properties.map((p: any) => p.type)),
									hint: "Use figma_get_annotations for full annotation details including categories and markdown content",
								}
								: { count: 0, hint: "No annotations found. Designers can add annotations in Dev Mode to communicate specs." };

							return {
								content: [
									{
										type: "text",
										text: JSON.stringify(
											{
												fileKey,
												nodeId,
												component: formatted,
												annotations: annotationSummary,
												source: "desktop_bridge_plugin",
												enriched: enrich || false,
												note: "Retrieved via the " + PLUGIN_NAME + " plugin - description fields and annotations are reliable and current"
											}
										),
									},
								],
							};
						}
					} catch (desktopError) {
						pluginError = desktopError instanceof Error ? desktopError.message : String(desktopError);
						logger.warn({ error: desktopError, nodeId }, "Desktop Bridge plugin failed, falling back to REST API");
					}
				}

				// FALLBACK: Use REST API (may have missing/outdated description)
				logger.info({ nodeId }, "Using REST API fallback");

				// Initialize API client (may throw if no token available)
				let api;
				try {
					api = await getFigmaAPI();
				} catch (apiError) {
					const errorMessage = apiError instanceof Error ? apiError.message : String(apiError);
					if (format === "reconstruction") {
						throw restAuthError(
							"Cannot build a reconstruction spec. It reads the node tree (sizes, positions, auto-layout, min/max constraints) from the Figma REST API, which needs a Figma access token.",
							`REST API: ${errorMessage}`,
							"The " + PLUGIN_NAME + " plugin can't substitute here: its component lookup returns metadata only. For token-free structured data, use figma_get_component_for_development_deep.",
						);
					}
					const dbStatus = !getDesktopConnector
						? "Not available"
						: pluginError ?? "Failed (see logs above)";
					throw restAuthError(
						"Cannot retrieve component data. Both the " + PLUGIN_NAME + " plugin and REST API are unavailable.",
						`${PLUGIN_NAME} plugin: ${dbStatus}; REST API: ${errorMessage}`,
						// The plugin's own error says what to do (which file to open it in).
						pluginError
							? undefined
							: "Alternatively: open the " + PLUGIN_NAME_WITH_OLD + " plugin in Figma Desktop to enable the plugin-based fallback.",
					);
				}

				// Reconstruction needs the whole tree: at depth 4, deeper layers came
				// back with no children key and were rebuilt as leaves.
				const componentData = await api.getComponentData(fileKey, nodeId, format === "reconstruction" ? null : 4);

				if (!componentData) {
					throw new Error(`Component not found: ${nodeId}`);
				}

				// Handle reconstruction format
				if (format === "reconstruction") {
					const reconstructionSpec = extractNodeSpec(componentData.document);
					const validation = validateReconstructionSpec(reconstructionSpec);

					if (!validation.valid) {
						logger.warn({ errors: validation.errors }, "Reconstruction spec validation warnings");
					}

					// Check if this is a COMPONENT_SET - plugin cannot create these
					if (reconstructionSpec.type === 'COMPONENT_SET') {
						const variants = listVariants(componentData.document);

						return {
							content: [
								{
									type: "text",
									text: JSON.stringify({
										error: "COMPONENT_SET_NOT_SUPPORTED",
										message: "The Figma Component Reconstructor plugin cannot create COMPONENT_SET nodes (variant containers). Please select a specific variant component instead.",
										componentName: reconstructionSpec.name,
										availableVariants: variants,
										instructions: [
											"1. In Figma, expand the component set to see individual variants",
											"2. Select the specific variant you want to reconstruct",
											"3. Copy the node ID of that variant",
											"4. Use figma_get_component with that variant's node ID"
										],
										note: "COMPONENT_SET is automatically created by Figma when you have variants. The plugin can only create individual COMPONENT nodes."
									}),
								},
							],
						};
					}

					// Return spec directly for plugin compatibility
					// Plugin expects name, type, etc. at root level
					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(reconstructionSpec),
							},
						],
					};
				}

				// Handle metadata format (original behavior)
				let formatted = formatComponentData(componentData.document);

				// Apply enrichment if requested
				if (enrich) {
					const enrichmentOptions: EnrichmentOptions = {
						enrich: true,
						include_usage: true,
					};

					formatted = await enrichmentService.enrichComponent(
						formatted,
						fileKey,
						enrichmentOptions
					);
				}

				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(
								{
									fileKey,
									nodeId,
									component: formatted,
									source: "rest_api",
									enriched: enrich || false,
									warning: "Retrieved via REST API - description field may be missing due to known Figma API bug",
									action_required: formatted.description || formatted.descriptionMarkdown ? null : "To get reliable component descriptions, run the " + PLUGIN_NAME + " plugin in Figma Desktop: Right-click → " + PLUGIN_MENU_PATH + ", then try again."
								}
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to get component");
				const errorMessage =
					error instanceof Error ? error.message : String(error);
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(
								{
									error: errorMessage,
									message: "Failed to retrieve component data",
									hint: "Make sure the node ID is correct and the file is accessible",
								}
							),
						},
					],
					isError: true,
				};
			}
		}
	);

	// Tool 11: Get Styles
	server.registerTool(
		"figma_get_styles",
		{
			description: "Get all styles (color, text, effects, grids) from a Figma file with optional code exports. Use when user asks for: text styles, color palette, design system styles, typography, or style documentation. Returns organized style definitions with resolved values. NOT for design tokens/variables (use figma_get_variables). Set enrich=true for CSS/Tailwind/Sass code examples. Supports verbosity control to manage payload size. TIP: For full design system extraction (tokens + components + styles combined), prefer figma_get_design_system_kit instead — it returns everything in one optimized call.",
			inputSchema: z.object({
				fileUrl: z
					.string()
					.url()
					.optional()
					.describe(
						"Figma file URL (e.g., https://figma.com/design/abc123). Auto-detected from the WebSocket connection to the " + PLUGIN_NAME + " plugin. Only required if not connected."
					),
				verbosity: z
					.enum(["summary", "standard", "full"])
					.optional()
					.default("standard")
					.describe(
						"Controls payload size: 'summary' (names/types only, ~85% smaller), 'standard' (essential properties, ~40% smaller), 'full' (everything). Default: standard"
					),
				enrich: z
					.boolean()
					.optional()
					.describe(
						"Set to true when user asks for: CSS/Sass/Tailwind code, export formats, usage information, code examples, or design system exports. Adds resolved values, usage analysis, and export format examples. Default: false for backward compatibility"
					),
				include_usage: z
					.boolean()
					.optional()
					.describe("Include component usage information (requires enrich=true)"),
				include_exports: z
					.boolean()
					.optional()
					.describe("Include export format examples (requires enrich=true)"),
				export_formats: z
					.array(z.enum(["css", "sass", "tailwind", "typescript", "json"]))
					.optional()
					.describe(
						"Which code formats to generate examples for. Use when user mentions specific formats like 'CSS', 'Tailwind', 'SCSS', 'TypeScript', etc. Automatically enables enrichment. Default: all formats"
					),
			}),
		},
		async ({ fileUrl, verbosity, enrich, include_usage, include_exports, export_formats }) => {
			try {
				let api;
				try {
					api = await getFigmaAPI();
				} catch (apiError) {
					const errorMessage = apiError instanceof Error ? apiError.message : String(apiError);
					throw restAuthError(
						"Cannot retrieve styles. REST API authentication required.",
						errorMessage,
					);
				}

				const url = fileUrl || getCurrentUrl();
				if (!url) {
					throw new Error(
						"No Figma file URL available. Pass the fileUrl parameter or ensure the " + PLUGIN_NAME_WITH_OLD + " plugin is open in Figma."
					);
				}

				const fileKey = extractFileKey(url);
				if (!fileKey) {
					throw new Error(`Invalid Figma URL: ${url}`);
				}

			logger.info({ fileKey, verbosity, enrich }, "Fetching styles");

			// Get styles via REST API
			const stylesData = await api.getStyles(fileKey);
			let styles = stylesData.meta?.styles || [];

			logger.info(
				{ styleCount: styles.length },
				"Successfully retrieved styles via REST API"
			);


				// Apply verbosity filtering
				const filterStyle = (style: any, level: "summary" | "standard" | "full"): any => {
					if (!style) return style;

					if (level === "summary") {
						// Summary: Only key, name, type (~85% reduction)
						return {
							key: style.key,
							name: style.name,
							style_type: style.style_type,
						};
					}

					if (level === "standard") {
						// Standard: Essential properties (~40% reduction)
						return {
							key: style.key,
							name: style.name,
							description: style.description,
							style_type: style.style_type,
							...(style.remote && { remote: style.remote }),
						};
					}

					// Full: Return everything
					return style;
				};

				if (verbosity !== "full") {
					styles = styles.map((style: any) => filterStyle(style, verbosity || "standard"));
				}

				// Apply enrichment if requested
				if (enrich) {
					const enrichmentOptions: EnrichmentOptions = {
						enrich: true,
						include_usage: include_usage !== false,
						include_exports: include_exports !== false,
						export_formats: export_formats || [
							"css",
							"sass",
							"tailwind",
							"typescript",
							"json",
						],
					};

					styles = await enrichmentService.enrichStyles(
						styles,
						fileKey,
						enrichmentOptions
					);
				}

				const finalResponse = {
					fileKey,
					styles,
					totalStyles: styles.length,
					verbosity: verbosity || "standard",
					enriched: enrich || false,
				};

				// Use adaptive response to prevent context exhaustion
				return adaptiveResponse(finalResponse, {
					toolName: "figma_get_styles",
					compressionCallback: (adjustedLevel: string) => {
						// Re-apply style filtering with lower verbosity. Clamp the
						// emergency "inventory" tier to "summary" (filterStyle has no
						// inventory branch) and always re-filter — even for
						// verbosity='full' callers — so compression can never echo
						// the unfiltered payload.
						const level = (
							adjustedLevel === "standard" ? "standard" : "summary"
						) as "summary" | "standard";
						return {
							...finalResponse,
							styles: styles.map((style: any) => filterStyle(style, level)),
							verbosity: level,
						};
					},
					suggestedActions: [
						"Use verbosity='summary' for style names and types only",
						"Use verbosity='standard' for essential style properties",
						"Filter to specific style types if needed",
					],
				});
			} catch (error) {
				logger.error({ error }, "Failed to get styles");
				const errorMessage =
					error instanceof Error ? error.message : String(error);
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(
								{
									error: errorMessage,
									message: "Failed to retrieve styles",
								}
							),
						},
					],
					isError: true,
				};
			}
		}
	);

	// Tool 12: Get Component Image (Visual Reference)
	server.registerTool(
		"figma_get_component_image",
		{
			description: "Render a specific component or node as an image (PNG, JPG, SVG, PDF). Returns image URL valid for 30 days. Use when user asks for: component screenshot, visual preview, rendered output, or 'show me'. NOT for component metadata/properties (use figma_get_component). NOT for getting code/layout data (use figma_get_component_for_development). Best for: visual references, design review, documentation.",
			inputSchema: z.object({
				fileUrl: z
					.string()
					.url()
					.optional()
					.describe(
						"Figma file URL (e.g., https://figma.com/design/abc123). Auto-detected from the WebSocket connection to the " + PLUGIN_NAME + " plugin. Only required if not connected."
					),
				nodeId: z
					.string()
					.describe("Component node ID to render as image (e.g., '695:313')"),
				scale: z
					.number()
					.min(0.01)
					.max(4)
					.optional()
					.default(2)
					.describe("Image scale factor (0.01-4, default: 2 for high quality)"),
				format: z
					.enum(["png", "jpg", "svg", "pdf"])
					.optional()
					.default("png")
					.describe("Image format (default: png)"),
			}),
		},
		async ({ fileUrl, nodeId, scale, format }) => {
			try {
				// Accept URL-format ids (123-456); the REST response maps key by
				// colon format (123:456).
				nodeId = nodeId.replace(/-/g, ":");
				let api;
				try {
					api = await getFigmaAPI();
				} catch (apiError) {
					const errorMessage = apiError instanceof Error ? apiError.message : String(apiError);
					throw restAuthError(
						"Cannot render component image. REST API authentication required.",
						errorMessage,
						"Note: For component screenshots, figma_capture_screenshot may work as an alternative if the " + PLUGIN_NAME_WITH_OLD + " plugin is connected.",
					);
				}

				const url = fileUrl || getCurrentUrl();
				if (!url) {
					throw new Error(
						"No Figma file URL available. Pass the fileUrl parameter or ensure the " + PLUGIN_NAME_WITH_OLD + " plugin is open in Figma."
					);
				}

				const fileKey = extractFileKey(url);
				if (!fileKey) {
					throw new Error(`Invalid Figma URL: ${url}`);
				}

				logger.info({ fileKey, nodeId, scale, format }, "Rendering component image");

				// First, fetch the node to check if it's a COMPONENT_SET
				const fileData = await api.getNodes(fileKey, [nodeId]);
				const node = fileData.nodes?.[nodeId]?.document;

				if (!node) {
					throw new Error(
						`Node ${nodeId} not found in file ${fileKey}. Please verify the node ID is correct.`
					);
				}

				// Check if this is a COMPONENT_SET - cannot be rendered as image
				if (node.type === 'COMPONENT_SET') {
					const variants = listVariants(node);

					return {
						content: [
							{
								type: "text",
								text: JSON.stringify(
									{
										error: "COMPONENT_SET_NOT_RENDERABLE",
										message: "Node is a COMPONENT_SET which cannot be rendered. Please use a specific variant component ID instead.",
										componentName: node.name,
										availableVariants: variants,
										instructions: [
											"1. In Figma, expand the component set to see individual variants",
											"2. Select the specific variant you want to render",
											"3. Copy the node ID of that variant",
											"4. Use figma_get_component_image with that variant's node ID"
										],
										note: "COMPONENT_SET is a container for variants. Only individual variant components can be rendered as images."
									}
								),
							},
						],
					};
				}

				// Call the new getImages method
				const result = await api.getImages(fileKey, nodeId, {
					scale,
					format,
					contents_only: true,
				});

				const imageUrl = result.images[nodeId];

				if (!imageUrl) {
					throw new Error(
						`Failed to render image for node ${nodeId}. The node may not exist or may not be renderable.`
					);
				}

				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(
								{
									fileKey,
									nodeId,
									imageUrl,
									scale,
									format,
									expiresIn: "30 days",
									note: "Use this image as visual reference for component development. Image URLs expire after 30 days.",
								}
							),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to render component image");
				const errorMessage =
					error instanceof Error ? error.message : String(error);
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(
								{
									error: errorMessage,
									message: "Failed to render component image",
									hint: "Make sure the node ID is correct and the component is renderable",
								}
							),
						},
					],
					isError: true,
				};
			}
		}
	);

	// Tool 13: Get Component for Development (UI Implementation)
	server.registerTool(
		"figma_get_component_for_development",
		{
			description: "Get component data optimized for high-fidelity UI implementation. Returns a deep component tree (depth 4) with design tokens (boundVariables), interaction states (reactions), sizing constraints (min/max/layoutSizing), text behavior (autoResize, truncation), Figma slots (named freeform-content regions on a component, with the components each accepts and any min/max limit violations), and design annotations. Automatically includes 2x rendered image. Use when user asks to: 'build this component', 'implement this in React/Vue', 'generate code for', or needs both visual reference and technical specs for production-quality, accessible, token-aware code. For just metadata/descriptions, use figma_get_component. For just image, use figma_get_component_image. For full annotation details, use figma_get_annotations. To resolve variable IDs to names/values, use figma_get_variables.",
			inputSchema: z.object({
				fileUrl: z
					.string()
					.url()
					.optional()
					.describe(
						"Figma file URL (e.g., https://figma.com/design/abc123). REQUIRED unless figma_navigate was already called."
					),
				nodeId: z
					.string()
					.describe("Component node ID to get data for (e.g., '695:313')"),
				includeImage: z
					.boolean()
					.optional()
					.default(true)
					.describe("Include rendered image for visual reference (default: true)"),
				codebasePath: z
					.string()
					.optional()
					.describe("Path to target codebase components directory (e.g., '/Users/me/project/src/components'). When provided, scans for existing components and includes a registry in the response to prevent recreating components that already exist. Strongly recommended for design-to-code workflows."),
			}),
		},
		async ({ fileUrl, nodeId, includeImage, codebasePath }) => {
			try {
				let api;
				try {
					api = await getFigmaAPI();
				} catch (apiError) {
					const errorMessage = apiError instanceof Error ? apiError.message : String(apiError);
					throw restAuthError(
						"Cannot retrieve component for development. REST API authentication required.",
						errorMessage,
						"Note: For component metadata, figma_get_component has a fallback through the " + PLUGIN_NAME + " plugin that works without a token (requires the " + PLUGIN_NAME + " plugin to be connected)."
					);
				}

				const url = fileUrl || getCurrentUrl();
				if (!url) {
					throw new Error(
						"No Figma file URL available. Pass the fileUrl parameter or ensure the " + PLUGIN_NAME_WITH_OLD + " plugin is open in Figma."
					);
				}

				const fileKey = extractFileKey(url);
				if (!fileKey) {
					throw new Error(`Invalid Figma URL: ${url}`);
				}

				logger.info({ fileKey, nodeId, includeImage }, "Fetching component for development");

				// Get node data with depth 4 for nested component structures
				// (depth 2 was too shallow for complex components like data tables, nested menus, etc.)
				const nodeData = await api.getNodes(fileKey, [nodeId], { depth: 4 });
				const node = nodeData.nodes?.[nodeId]?.document;

				if (!node) {
					throw new Error(`Component not found: ${nodeId}`);
				}

				// Filter to development-relevant properties — visual, layout, tokens, interactions
				const filterForDevelopment = (n: any): any => {
					if (!n) return n;

					const result: any = {
						id: n.id,
						name: n.name,
						type: n.type,
						description: n.description,
						descriptionMarkdown: n.descriptionMarkdown,
					};

					// Layout & positioning
					if (n.absoluteBoundingBox) result.absoluteBoundingBox = n.absoluteBoundingBox;
					if (n.relativeTransform) result.relativeTransform = n.relativeTransform;
					if (n.size) result.size = n.size;
					if (n.constraints) result.constraints = n.constraints;
					if (n.layoutAlign) result.layoutAlign = n.layoutAlign;
					if (n.layoutGrow) result.layoutGrow = n.layoutGrow;
					if (n.layoutPositioning) result.layoutPositioning = n.layoutPositioning;

					// Auto-layout
					if (n.layoutMode) result.layoutMode = n.layoutMode;
					if (n.primaryAxisSizingMode) result.primaryAxisSizingMode = n.primaryAxisSizingMode;
					if (n.counterAxisSizingMode) result.counterAxisSizingMode = n.counterAxisSizingMode;
					if (n.primaryAxisAlignItems) result.primaryAxisAlignItems = n.primaryAxisAlignItems;
					if (n.counterAxisAlignItems) result.counterAxisAlignItems = n.counterAxisAlignItems;
					if (n.paddingLeft !== undefined) result.paddingLeft = n.paddingLeft;
					if (n.paddingRight !== undefined) result.paddingRight = n.paddingRight;
					if (n.paddingTop !== undefined) result.paddingTop = n.paddingTop;
					if (n.paddingBottom !== undefined) result.paddingBottom = n.paddingBottom;
					if (n.itemSpacing !== undefined) result.itemSpacing = n.itemSpacing;
					if (n.counterAxisSpacing !== undefined) result.counterAxisSpacing = n.counterAxisSpacing;
					if (n.itemReverseZIndex) result.itemReverseZIndex = n.itemReverseZIndex;
					if (n.strokesIncludedInLayout) result.strokesIncludedInLayout = n.strokesIncludedInLayout;
					if (n.layoutWrap) result.layoutWrap = n.layoutWrap;

					// Sizing constraints (maps to CSS min/max-width/height, width: auto/100%/fixed)
					if (n.layoutSizingHorizontal) result.layoutSizingHorizontal = n.layoutSizingHorizontal;
					if (n.layoutSizingVertical) result.layoutSizingVertical = n.layoutSizingVertical;
					if (n.minWidth !== undefined) result.minWidth = n.minWidth;
					if (n.maxWidth !== undefined) result.maxWidth = n.maxWidth;
					if (n.minHeight !== undefined) result.minHeight = n.minHeight;
					if (n.maxHeight !== undefined) result.maxHeight = n.maxHeight;

					// Visual properties
					if (n.fills) result.fills = n.fills;
					if (n.strokes) result.strokes = n.strokes;
					if (n.strokeWeight !== undefined) result.strokeWeight = n.strokeWeight;
					if (n.strokeAlign) result.strokeAlign = n.strokeAlign;
					if (n.strokeCap) result.strokeCap = n.strokeCap;
					if (n.strokeJoin) result.strokeJoin = n.strokeJoin;
					if (n.dashPattern) result.dashPattern = n.dashPattern;
					if (n.cornerRadius !== undefined) result.cornerRadius = n.cornerRadius;
					if (n.rectangleCornerRadii) result.rectangleCornerRadii = n.rectangleCornerRadii;
					if (n.effects) result.effects = n.effects;
					if (n.opacity !== undefined) result.opacity = n.opacity;
					if (n.blendMode) result.blendMode = n.blendMode;
					if (n.isMask) result.isMask = n.isMask;
					if (n.clipsContent) result.clipsContent = n.clipsContent;

					// Design tokens — variable bindings (maps fills/strokes/spacing/etc. to design tokens)
					if (n.boundVariables) result.boundVariables = n.boundVariables;
					if (n.styles) result.styles = n.styles;

					// Vector geometry (SVG path data — only for vector/icon nodes, not regular frames)
					const isVectorLike = n.type === 'VECTOR' || n.type === 'BOOLEAN_OPERATION' || n.type === 'LINE' || n.type === 'REGULAR_POLYGON' || n.type === 'STAR' || n.type === 'ELLIPSE';
					if (isVectorLike) {
						if (n.fillGeometry) result.fillGeometry = n.fillGeometry;
						if (n.strokeGeometry) result.strokeGeometry = n.strokeGeometry;
					}

					// Typography
					if (n.characters) result.characters = n.characters;
					if (n.style) result.style = n.style;
					if (n.characterStyleOverrides) result.characterStyleOverrides = n.characterStyleOverrides;
					if (n.styleOverrideTable) result.styleOverrideTable = n.styleOverrideTable;

					// Text behavior (maps to CSS overflow, text-overflow, white-space, text-transform)
					if (n.textAutoResize) result.textAutoResize = n.textAutoResize;
					if (n.textTruncation) result.textTruncation = n.textTruncation;
					if (n.textCase) result.textCase = n.textCase;
					if (n.textDecoration) result.textDecoration = n.textDecoration;

					// Component properties & variants
					if (n.componentProperties) {
						// Cap componentProperties size — icon instances can have 200KB+ of swap variants
						const cpJson = JSON.stringify(n.componentProperties);
						if (cpJson.length > 10000) {
							// Extract just the property names and types, not the full value catalogs
							const summary: any = {};
							for (const [key, val] of Object.entries(n.componentProperties as Record<string, any>)) {
								summary[key] = { type: val.type, value: typeof val.value === 'string' && val.value.length > 200 ? val.value.substring(0, 200) + '...' : val.value };
							}
							result.componentProperties = summary;
							result._componentPropertiesTruncated = true;
						} else {
							result.componentProperties = n.componentProperties;
						}
					}
					if (n.componentPropertyDefinitions) result.componentPropertyDefinitions = n.componentPropertyDefinitions;
					if (n.componentPropertyReferences) result.componentPropertyReferences = n.componentPropertyReferences;
					if (n.variantProperties) result.variantProperties = n.variantProperties;
					if (n.componentId) result.componentId = n.componentId;

					// Prototype interactions (hover, click, focus states and transitions)
					if (n.reactions && n.reactions.length > 0) result.reactions = n.reactions;
					if (n.transitionNodeID) result.transitionNodeID = n.transitionNodeID;
					if (n.transitionDuration !== undefined) result.transitionDuration = n.transitionDuration;
					if (n.transitionEasing) result.transitionEasing = n.transitionEasing;

					// State
					if (n.visible !== undefined) result.visible = n.visible;
					if (n.locked) result.locked = n.locked;

					// Recursively process children
					if (n.children) {
						result.children = n.children.map((child: any) => filterForDevelopment(child));
					}

					return result;
				};

				const componentData = filterForDevelopment(node);

				// Fetch annotations and descriptions via Desktop Bridge if available
				// (REST API never has annotations; Desktop Bridge has reliable descriptions)
				let annotations: any[] = [];
				let annotationSummary: any = { count: 0 };
				if (getDesktopConnector) {
					try {
						// Bound to the URL's file: node IDs are unique only within a file.
						const connector = await getDesktopConnector(fileKey);
						// Fetch annotations with child traversal (depth matches REST traversal)
						const annotResult = await connector.getAnnotations(nodeId, true, 4);
						if (annotResult?.success !== false && annotResult?.data) {
							const data = annotResult.data;
							annotations = data.annotations || [];
							const childAnnotations = data.children || [];
							const allAnnotations = [
								...annotations,
								...childAnnotations.flatMap((c: any) => (c.annotations || []).map((a: any) => ({ ...a, nodeId: c.nodeId, nodeName: c.nodeName })))
							];
							annotationSummary = allAnnotations.length > 0
								? {
									count: allAnnotations.length,
									labels: allAnnotations
										.filter((a: any) => a.label || a.labelMarkdown)
										.map((a: any) => ({
											text: a.labelMarkdown || a.label,
											...(a.nodeId ? { onNode: a.nodeName } : {}),
										})),
									pinnedProperties: allAnnotations
										.filter((a: any) => a.properties && a.properties.length > 0)
										.flatMap((a: any) => a.properties.map((p: any) => p.type)),
								}
								: { count: 0 };
						}

						// Also fetch description from bridge if REST returned empty
						if (!componentData.description && !componentData.descriptionMarkdown) {
							const bridgeResult = await connector.getComponentFromPluginUI(nodeId);
							if (bridgeResult?.success && bridgeResult.component) {
								if (bridgeResult.component.descriptionMarkdown) {
									componentData.descriptionMarkdown = bridgeResult.component.descriptionMarkdown;
								}
								if (bridgeResult.component.description) {
									componentData.description = bridgeResult.component.description;
								}
							}
						}
					} catch {
						// Desktop Bridge unavailable — continue without annotations
						logger.debug("Desktop Bridge unavailable for annotations/description enrichment");
					}
				}

				// Get image if requested
				let imageUrl = null;
				if (includeImage) {
					try {
						const imageResult = await api.getImages(fileKey, nodeId, {
							scale: 2,
							format: "png",
							contents_only: true,
						});
						imageUrl = imageResult.images[nodeId];
					} catch (error) {
						logger.warn({ error }, "Failed to render component image, continuing without it");
					}
				}

				// Extract composition dependencies — every INSTANCE sub-component used
				// This tells the AI which sub-components must exist before building this component
				const compositionDeps = new Map<string, { name: string; componentId: string; count: number; props: string[] }>();
				const walkForInstances = (n: any) => {
					if (!n) return;
					if (n.type === "INSTANCE" && n.componentId) {
						const existing = compositionDeps.get(n.componentId);
						if (existing) {
							existing.count++;
						} else {
							compositionDeps.set(n.componentId, {
								name: n.name,
								componentId: n.componentId,
								count: 1,
								props: n.componentProperties ? Object.keys(n.componentProperties) : [],
							});
						}
					}
					if (n.children) {
						for (const child of n.children) {
							walkForInstances(child);
						}
					}
				};
				walkForInstances(componentData);

				const dependencies = Array.from(compositionDeps.values());

				// Scan codebase for existing components if path provided
				let codebaseRegistry: any = undefined;
				if (codebasePath) {
					const existingComponents = scanCodebaseComponents(codebasePath);
					if (existingComponents.length > 0) {
						// Cross-reference Figma dependencies against codebase components
						// Normalize a name to keywords for fuzzy matching
						// "Input label" → ["input", "label"], "FormLabel" → ["form", "label"], "_Helper text" → ["helper", "text"]
						const toKeywords = (name: string): string[] =>
							name.replace(/^_+/, "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_/]/g, " ").toLowerCase().split(/\s+/).filter(w => w.length > 1);

						const crossRef = dependencies.map(dep => {
							const depNameLower = dep.name.replace(/^_/, "").replace(/\s+/g, "").toLowerCase();
							const depKeywords = toKeywords(dep.name);

							const match = existingComponents.find(c => {
								const cNameLower = c.name.toLowerCase();
								const cKeywords = toKeywords(c.name);

								// Exact name match
								if (cNameLower === depNameLower) return true;
								// Export name match
								if (c.exports.some(e => e.toLowerCase() === depNameLower)) return true;
								// Substring containment
								if (depNameLower.includes(cNameLower) || cNameLower.includes(depNameLower)) return true;
								// Keyword overlap — if most keywords from either name match, it's likely the same component
								// "Input label" ∩ "FormLabel" → ["label"] overlaps, plus "input" ~ "form" (both form-related)
								const overlap = depKeywords.filter(k => cKeywords.some(ck => ck.includes(k) || k.includes(ck)));
								if (overlap.length > 0 && overlap.length >= Math.min(depKeywords.length, cKeywords.length) * 0.5) return true;
								return false;
							});
							return {
								figmaComponent: dep.name,
								componentId: dep.componentId,
								codebaseMatch: match ? { name: match.name, path: match.path, exports: match.exports } : null,
								action: match ? "IMPORT_EXISTING" : "BUILD_NEW",
							};
						});

						codebaseRegistry = {
							scannedPath: codebasePath,
							existingComponents: existingComponents.map(c => ({ name: c.name, path: c.path, exports: c.exports })),
							componentCount: existingComponents.length,
							crossReference: crossRef.length > 0 ? crossRef : undefined,
							ai_instruction: `Found ${existingComponents.length} existing components in the target codebase. Components marked IMPORT_EXISTING MUST be imported — never recreate them. Components marked BUILD_NEW need to be created as standalone components (own directory, file, CSS module, stories) before building the parent.`,
						};
					}
				}

				// Build the full response
				const response: any = {
					fileKey,
					nodeId,
					imageUrl,
					component: componentData,
					annotations: annotationSummary,
					codebaseRegistry: codebaseRegistry || undefined,
					compositionDependencies: dependencies.length > 0 ? {
						count: dependencies.length,
						components: dependencies,
						ai_instruction: codebaseRegistry
							? `MANDATORY: Cross-reference each dependency against codebaseRegistry.crossReference above. Components marked IMPORT_EXISTING must be imported from their listed path. Components marked BUILD_NEW must be created as standalone components (own directory, file, CSS module, stories) before building the parent. Never inline sub-component logic.`
							: "MANDATORY BEFORE WRITING ANY CODE: Scan the target codebase's component directory for existing implementations. If a matching component exists, IMPORT it — never recreate with inline markup. Each sub-component that does NOT exist must be built FIRST as standalone (own directory, file, CSS module, stories, barrel export) before building the parent.",
					} : undefined,
					metadata: {
						purpose: "component_development",
						treeDepth: 4,
						note: [
							imageUrl ? "Image URL provided (valid for 30 days)." : null,
							"Component data optimized for UI implementation with design tokens (boundVariables), interaction states (reactions), sizing constraints, and text behavior.",
							annotationSummary.count > 0 ? `${annotationSummary.count} design annotation(s) found — check annotations field for implementation specs.` : null,
							dependencies.length > 0 ? `COMPOSITION: ${dependencies.length} sub-component(s) detected (${dependencies.map(d => d.name).join(", ")}). Build these as standalone components first, then compose.` : null,
							"Use figma_get_annotations for full annotation details. Use figma_get_variables to resolve variable IDs to token names/values.",
						].filter(Boolean).join(" "),
					},
				};

				// Adaptive compression for large responses (depth 4 can produce large payloads)
				const responseJson = JSON.stringify(response);
				const responseSizeKB = Math.round(responseJson.length / 1024);

				if (responseSizeKB > 500) {
					// Emergency: strip children beyond depth 2 and add truncation note
					logger.warn({ responseSizeKB, nodeId }, "Component response exceeds 500KB, truncating deep children");
					const truncate = (n: any, currentDepth: number): any => {
						if (!n) return n;
						const copy = { ...n };
						if (copy.children && currentDepth >= 2) {
							copy.children = copy.children.map((c: any) => ({
								id: c.id, name: c.name, type: c.type,
								...(c.componentId ? { componentId: c.componentId } : {}),
								...(c.variantProperties ? { variantProperties: c.variantProperties } : {}),
								childCount: c.children?.length,
							}));
							copy._truncated = true;
						} else if (copy.children) {
							copy.children = copy.children.map((c: any) => truncate(c, currentDepth + 1));
						}
						return copy;
					};
					response.component = truncate(componentData, 0);
					response.metadata.truncated = true;
					response.metadata.originalSizeKB = responseSizeKB;
					response.metadata.note += " Response was truncated due to size. Use figma_execute for deeper traversal of specific subtrees.";
				}

				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(response),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to get component for development");
				const errorMessage =
					error instanceof Error ? error.message : String(error);
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(
								{
									error: errorMessage,
									message: "Failed to retrieve component development data",
								}
							),
						},
					],
					isError: true,
				};
			}
		}
	);

	// Tool 14: Get File for Plugin Development
	server.registerTool(
		"figma_get_file_for_plugin",
		{
			description: "Get file data optimized for plugin development with filtered properties (IDs, structure, plugin data, component relationships). Excludes visual properties (fills, strokes, effects) to reduce payload. Use when user asks for: plugin development, file structure for manipulation, node IDs for plugin API. NOT for component descriptions (use figma_get_component). NOT for visual/styling data (use figma_get_component_for_development). Supports deeper tree traversal (max depth=5) than figma_get_file_data.",
			inputSchema: z.object({
				fileUrl: z
					.string()
					.url()
					.optional()
					.describe(
						"Figma file URL (e.g., https://figma.com/design/abc123). REQUIRED unless figma_navigate was already called."
					),
				depth: z
					.number()
					.min(0)
					.max(5)
					.optional()
					.default(2)
					.describe(
						"How many levels of children to include (default: 2, max: 5). Higher depths are safe here due to filtering."
					),
				nodeIds: z
					.array(z.string())
					.optional()
					.describe("Specific node IDs to retrieve (optional)"),
			}),
		},
		async ({ fileUrl, depth, nodeIds }) => {
			try {
				let api;
				try {
					api = await getFigmaAPI();
				} catch (apiError) {
					const errorMessage = apiError instanceof Error ? apiError.message : String(apiError);
					throw restAuthError(
						"Cannot retrieve file data for plugin development. REST API authentication required.",
						errorMessage,
					);
				}

				const url = fileUrl || getCurrentUrl();
				if (!url) {
					throw new Error(
						"No Figma file URL available. Pass the fileUrl parameter or ensure the " + PLUGIN_NAME_WITH_OLD + " plugin is open in Figma."
					);
				}

				const fileKey = extractFileKey(url);
				if (!fileKey) {
					throw new Error(`Invalid Figma URL: ${url}`);
				}

				logger.info({ fileKey, depth, nodeIds }, "Fetching file data for plugin development");

				const fileData = await api.getFile(fileKey, {
					depth,
					ids: nodeIds,
				});

				// Filter to plugin-relevant properties only
				const filterForPlugin = (node: any): any => {
					if (!node) return node;

					const result: any = {
						id: node.id,
						name: node.name,
						type: node.type,
						description: node.description,
						descriptionMarkdown: node.descriptionMarkdown,
					};

					// Navigation & structure
					if (node.visible !== undefined) result.visible = node.visible;
					if (node.locked) result.locked = node.locked;
					if (node.removed) result.removed = node.removed;

					// Lightweight bounds (just position/size)
					if (node.absoluteBoundingBox) {
						result.bounds = {
							x: node.absoluteBoundingBox.x,
							y: node.absoluteBoundingBox.y,
							width: node.absoluteBoundingBox.width,
							height: node.absoluteBoundingBox.height,
						};
					}

					// Plugin data (CRITICAL for plugins)
					if (node.pluginData) result.pluginData = node.pluginData;
					if (node.sharedPluginData) result.sharedPluginData = node.sharedPluginData;

					// Component relationships (important for plugins)
					if (node.componentId) result.componentId = node.componentId;
					if (node.mainComponent) result.mainComponent = node.mainComponent; // dynamic-page-guard: allow (REST node, not the Plugin API)
					if (node.componentPropertyReferences) result.componentPropertyReferences = node.componentPropertyReferences;
					if (node.instanceOf) result.instanceOf = node.instanceOf;
					if (node.exposedInstances) result.exposedInstances = node.exposedInstances;

					// Component properties (for manipulation)
					if (node.componentProperties) result.componentProperties = node.componentProperties;

					// Characters for text nodes (plugins often need this)
					if (node.characters !== undefined) result.characters = node.characters;

					// Recursively process children
					if (node.children) {
						result.children = node.children.map((child: any) => filterForPlugin(child));
					}

					return result;
				};

				const filteredDocument = filterForPlugin(fileData.document);

				const finalResponse = {
					fileKey,
					name: fileData.name,
					lastModified: fileData.lastModified,
					version: fileData.version,
					document: filteredDocument,
					components: fileData.components
						? Object.keys(fileData.components).length
						: 0,
					styles: fileData.styles
						? Object.keys(fileData.styles).length
						: 0,
					...(nodeIds && {
						requestedNodes: nodeIds,
						nodes: fileData.nodes,
					}),
					metadata: {
						purpose: "plugin_development",
						note: "Optimized for plugin development. Contains IDs, structure, plugin data, and component relationships.",
					},
				};

				// Use adaptive response to prevent context exhaustion
				return adaptiveResponse(finalResponse, {
					toolName: "figma_get_file_for_plugin",
					compressionCallback: (adjustedLevel: string) => {
						// For plugin format, we can't reduce much without breaking functionality
						// But we can strip some less critical metadata
						const compressNode = (node: any): any => {
							const result: any = {
								id: node.id,
								name: node.name,
								type: node.type,
							};

							// Keep only essential properties based on compression level
							if (adjustedLevel !== "inventory") {
								if (node.visible !== undefined) result.visible = node.visible;
								if (node.locked !== undefined) result.locked = node.locked;
								if (node.absoluteBoundingBox) result.absoluteBoundingBox = node.absoluteBoundingBox;
								if (node.pluginData) result.pluginData = node.pluginData;
								if (node.sharedPluginData) result.sharedPluginData = node.sharedPluginData;
								if (node.componentId) result.componentId = node.componentId;
							}

							if (node.children) {
								result.children = node.children.map(compressNode);
							}

							return result;
						};

						return {
							...finalResponse,
							document: compressNode(filteredDocument),
							metadata: {
								...finalResponse.metadata,
								compressionApplied: adjustedLevel,
							},
						};
					},
					suggestedActions: [
						"Reduce depth parameter (recommend 1-2)",
						"Request specific nodeIds to narrow the scope",
						"Filter to specific component types if possible",
					],
				});
			} catch (error) {
				logger.error({ error }, "Failed to get file for plugin");
				const errorMessage =
					error instanceof Error ? error.message : String(error);
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify(
								{
									error: errorMessage,
									message: "Failed to retrieve file data for plugin development",
								}
							),
						},
					],
					isError: true,
				};
			}
		}
	);

	// Tool 15: Capture Screenshot via Plugin (Desktop Bridge)
	// This uses exportAsync() which reads the current plugin runtime state, not the cloud state
	// Solves race condition where REST API screenshots show stale data after changes
	server.registerTool(
		"figma_capture_screenshot",
		{
			description: "Capture a screenshot of a node using the plugin's exportAsync API. IMPORTANT: This tool captures the CURRENT state from the plugin runtime (not cloud state like REST API), making it reliable for validating changes immediately after making them. Use this instead of figma_get_component_image when you need to verify that changes were applied correctly. Defaults are AI-optimized: PNG at 1x with automatic downscaling so the longest side stays within the 1568px AI vision processing ceiling. PNG is the default because design tool content (flat colors, text, UI components) compresses significantly better as PNG. Use JPG for photographic or gradient-heavy content. Captures from the active file (figma_list_open_files shows which); pass fileKey to capture from another connected file. Requires a connection to the " + PLUGIN_NAME + " plugin (Figma Desktop with the plugin running).",
			inputSchema: z.object({
				nodeId: z
					.string()
					.optional()
					.describe(
						"ID of the node to capture (e.g., '1:234'). If not provided, captures the current page."
					),
				format: z
					.enum(["PNG", "JPG", "SVG"])
					.optional()
					.default("PNG")
					.describe("Image format (default: PNG). Use JPG for photographic or gradient-heavy content."),
				scale: z
					.number()
					.min(0.5)
					.max(4)
					.optional()
					.default(1)
					.describe("Scale factor (default: 1). The plugin automatically caps the effective scale so the exported image does not exceed 1568px on its longest side (the AI vision processing ceiling)."),
				fileKey: fileKeyArg,
			}),
		},
		async ({ nodeId, format, scale, fileKey }) => {
			let targetFile: { fileKey?: string; fileName?: string } | undefined;
			try {
				logger.info({ nodeId, format, scale }, "Capturing screenshot via Desktop Bridge");

				let result = null;

				// Use the connector abstraction (WebSocket transport)
				if (getDesktopConnector) {
					const connector = await getDesktopConnector(fileKey);
					targetFile = connector.getTargetFile?.();
					logger.info({ transport: connector.getTransportType?.() || 'unknown' }, "Screenshot via connector");
					result = await connector.captureScreenshot(nodeId || '', { format, scale });
					// Wrap in expected format only if connector returns raw data without a success flag
					if (result && typeof result.success === 'undefined' && result.image) {
						result = { success: true, image: result };
					}
				}

				if (!result) {
					throw new Error(
						"The " + PLUGIN_NAME + " plugin was not found. Ensure the " + PLUGIN_NAME_WITH_OLD + " plugin is running in Figma Desktop."
					);
				}

				if (!result.success) {
					throw new Error(result.error || "Screenshot capture failed");
				}

				// Determine MIME type based on format
				const mimeType = format === "JPG" ? "image/jpeg" : format === "SVG" ? "image/svg+xml" : "image/png";

				logger.info({ byteLength: result.image.byteLength, format, mimeType }, "Screenshot captured via plugin");

				// Return as MCP image content type so Claude can actually see and analyze the image
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify({
								success: true,
								image: {
									format: result.image.format,
									scale: result.image.scale,
									byteLength: result.image.byteLength,
									node: result.image.node,
									bounds: result.image.bounds,
								},
								metadata: {
									source: "plugin_export_async",
									note: "Screenshot captured successfully. The image is included below for visual analysis. This shows the CURRENT plugin runtime state (guaranteed to reflect recent changes).",
									formatAdvice: result.image.formatAdvice || undefined,
								},
							}),
						},
						{
							type: "image",
							data: result.image.base64,
							mimeType: mimeType,
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to capture screenshot");
				let errorMessage = error instanceof Error ? error.message : String(error);
				let suggestion = "Ensure Figma Desktop is open with the plugin running";
				if (nodeId && isNodeNotInFileError(errorMessage)) {
					errorMessage = nodeNotInFileMessage({
						nodeId,
						fileName: targetFile?.fileName,
						fileKey: fileKey ?? targetFile?.fileKey,
						fileKeyGiven: !!fileKey,
						figmaTimedOut: isFigmaTimeoutError(errorMessage),
					});
					suggestion = "Pass the fileKey of the file the node is in.";
				}
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify({
								error: errorMessage,
								message: "Failed to capture screenshot via the " + PLUGIN_NAME + " plugin",
								suggestion,
							}),
						},
					],
					isError: true,
				};
			}
		}
	);

	// Tool 16: Set Instance Properties (Desktop Bridge)
	// Updates component properties on an instance using setProperties()
	// This is the correct way to update TEXT/BOOLEAN/VARIANT properties on component instances
	server.registerTool(
		"figma_set_instance_properties",
		{
			description: "Update component properties on a component instance. IMPORTANT: Use this tool instead of trying to edit text nodes directly when working with component instances. Components often expose TEXT, BOOLEAN, INSTANCE_SWAP, and VARIANT properties that control their content. SLOT properties CANNOT be set here — use figma_append_to_slot to populate slot content. Direct text node editing may fail silently if the component uses properties. This tool handles the #nodeId suffix pattern automatically. Requires a connection to the " + PLUGIN_NAME + " plugin.",
			inputSchema: z.object({
				fileKey: fileKeyArg,
				nodeId: z
					.string()
					.describe(
						"ID of the INSTANCE node to update (e.g., '1:234'). Must be a component instance, not a regular frame."
					),
				properties: z
					.record(z.string(), z.union([z.string(), z.boolean()]))
					.describe(
						"Properties to set. Keys are property names (e.g., 'Label', 'Show Icon', 'Size'). " +
						"Values are strings for TEXT/VARIANT properties, booleans for BOOLEAN properties. " +
						"The tool automatically handles the #nodeId suffix for TEXT/BOOLEAN/INSTANCE_SWAP properties."
					),
			}),
		},
		async ({ fileKey, nodeId, properties }) => {
			try {
				logger.info({ nodeId, properties: Object.keys(properties) }, "Setting instance properties via Desktop Bridge");

				let result = null;

				// Use the connector abstraction (WebSocket transport)
				if (getDesktopConnector) {
					const connector = await getDesktopConnector(fileKey);
					logger.info({ transport: connector.getTransportType?.() || 'unknown' }, "Instance properties via connector");
					result = await connector.setInstanceProperties(nodeId, properties);
				}

				if (!result) {
					throw new Error(
						"The " + PLUGIN_NAME + " plugin was not found. Ensure the " + PLUGIN_NAME_WITH_OLD + " plugin is running in Figma Desktop."
					);
				}

				if (!result.success) {
					throw new Error(result.error || "Failed to set instance properties");
				}

				return {
					content: [
						{
							type: "text",
							text: JSON.stringify({
								success: true,
								instance: result.instance,
								// Plugin-side warnings (e.g. property names that didn't
								// match anything) — without these a partial apply looks
								// like a full success.
								warnings: result.warnings?.length ? result.warnings : undefined,
								metadata: {
									note: result.warnings?.length
										? "Some properties were applied, but see warnings — not every requested property matched. Use figma_capture_screenshot to verify visual changes."
										: "Instance properties updated successfully. Use figma_capture_screenshot to verify visual changes.",
								},
							}),
						},
					],
				};
			} catch (error) {
				logger.error({ error }, "Failed to set instance properties");
				const errorMessage = error instanceof Error ? error.message : String(error);
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify({
								error: errorMessage,
								message: "Failed to set instance properties via the " + PLUGIN_NAME + " plugin",
								suggestions: hintUnlessDeleted(errorMessage, [
									"Verify the node is a component INSTANCE (not a regular frame)",
									"Check available properties with figma_get_component first",
									"Ensure property names match exactly (case-sensitive)",
									"For TEXT properties, provide string values",
									"For BOOLEAN properties, provide true/false",
								]),
							}),
						},
					],
					isError: true,
				};
			}
		}
	);

}
