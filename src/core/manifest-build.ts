/**
 * The one design-system manifest build the four manifest tools share
 * (summary, component search, component details, token values).
 *
 * A build is pinned when it starts to the file it's given, or else to the
 * active file: the variable read and the component scan both go to that file,
 * through a connector bound to it, so a file switch mid-build can't mix two
 * files' data. Each file has its own cache entry. A build takes its file's
 * generation before it reads and stores through the cache's `setIfCurrent`, so
 * a build that an invalidation of its file overtook still returns its manifest
 * but never becomes the cached state.
 */
import type { IFigmaConnector } from "./figma-connector.js";
import { extractFileKey } from "./figma-api.js";
import { createChildLogger } from "./logger.js";
import {
	createEmptyManifest,
	loadManifestVariables,
	type DesignSystemManifestCache,
	type ManifestCacheEntry,
} from "./design-system-manifest.js";

const logger = createChildLogger({ component: "manifest-build" });

export interface ManifestBuildDeps {
	manifestCache: DesignSystemManifestCache;
	/** With a file key, a connector bound to that file; without one, the active file's. */
	getConnector: (fileKey?: string) => Promise<IFigmaConnector>;
	/** With a file key, that file's URL; without one, the active file's. Null when there's none. */
	getFileUrl: (fileKey?: string) => string | null;
}

export interface ManifestBuildResult {
	cacheEntry: ManifestCacheEntry;
	/** "unknown" when there's no real key (no active file). */
	fileKey: string;
	/** False on a cache hit. */
	wasLoaded: boolean;
	componentsError: string | null;
	variablesError: string | null;
}

/**
 * The sentence a manifest tool's failure reply puts in its `error`: what
 * couldn't be loaded, from which file (by its key, or "the active file" when
 * the build had none), and the load's own error.
 */
export function manifestLoadError(
	part: "components" | "variables",
	fileKey: string,
	error: string,
): string {
	const file = fileKey === "unknown" ? "the active file" : `file ${fileKey}`;
	return `The ${part} of ${file} could not be loaded (${error}).`;
}

/**
 * Returns a file's manifest from the cache, or builds it: the file `fileKey`
 * names, or the active file without one (an empty key is none).
 *
 * `forceRefresh` invalidates that file first, which also ends its shared reads,
 * so the forced build never joins a read that started before it, and a build
 * already in flight can't store over it. A build is cached only when both
 * fetches succeeded and the file has a real key; otherwise, or when an
 * invalidation overtook it, the manifest is returned uncached.
 */
export async function ensureManifest(
	deps: ManifestBuildDeps,
	opts: { forceRefresh?: boolean; fileKey?: string } = {},
): Promise<ManifestBuildResult> {
	const { manifestCache, getConnector, getFileUrl } = deps;
	// A file key given is the file. Without one, the active file's key is read
	// once, here, from its URL.
	const currentUrl = opts.fileKey ? getFileUrl(opts.fileKey) : getFileUrl();
	// extractFileKey is branch-aware: on /design/KEY/branch/BRANCH_KEY/…
	// URLs the branch key is the effective file key — an ad-hoc regex
	// here returned the main key and cached the wrong manifest for
	// branch files.
	const realKey =
		opts.fileKey || ((currentUrl ? extractFileKey(currentUrl) : null) ?? undefined);
	const fileKey = realKey ?? "unknown";

	// A forced refresh drops the entry, so the cache check below misses.
	if (opts.forceRefresh && realKey) manifestCache.invalidate(realKey);

	// Check cache first
	const cached = manifestCache.get(fileKey);
	if (cached) {
		return { cacheEntry: cached, fileKey, wasLoaded: false, componentsError: null, variablesError: null };
	}

	// Need to extract fresh data - do this silently without returning an error.
	// The generation is taken before the reads: an invalidation of the file
	// from here on makes setIfCurrent refuse this build.
	const startedAt = manifestCache.generation(fileKey);
	logger.info({ fileKey }, "Auto-loading design system cache");
	const connector = await getConnector(realKey);
	const manifest = createEmptyManifest(fileKey);
	manifest.fileUrl = currentUrl || undefined;

	// Get variables (tokens). A failed read is reported, and the manifest
	// is not cached, so a transient plugin error can't serve "0 tokens"
	// for the full TTL.
	const variablesError = await loadManifestVariables(manifest, () =>
		connector.readVariables(realKey),
	);
	if (variablesError) {
		logger.warn({ error: variablesError }, "Could not fetch variables during auto-load");
	}

	// Get components
	// Maps are keyed by component key (unique) rather than name — same-named
	// components on different pages would silently overwrite each other.
	let rawComponents:
		| { components: any[]; componentSets: any[] }
		| undefined;
	let componentsError: string | null = null;
	try {
		const componentsResult = await connector.getLocalComponents();
		if (componentsResult.success && componentsResult.data) {
			rawComponents = {
				components: componentsResult.data.components || [],
				componentSets: componentsResult.data.componentSets || [],
			};
			for (const comp of rawComponents.components) {
				manifest.components[comp.key || comp.nodeId] = {
					key: comp.key,
					nodeId: comp.nodeId,
					name: comp.name,
					description: comp.description || undefined,
					defaultSize: { width: comp.width, height: comp.height },
				};
			}
			for (const compSet of rawComponents.componentSets) {
				manifest.componentSets[compSet.key || compSet.nodeId] = {
					key: compSet.key,
					nodeId: compSet.nodeId,
					name: compSet.name,
					description: compSet.description || undefined,
					variants:
						compSet.variants?.map((v: any) => ({
							key: v.key,
							nodeId: v.nodeId,
							name: v.name,
						})) || [],
					variantAxes:
						compSet.variantAxes?.map((a: any) => ({
							name: a.name,
							values: a.values,
						})) || [],
				};
			}
		} else {
			componentsError =
				componentsResult?.error || "getLocalComponents returned no data";
		}
	} catch (error) {
		// A failed scan always has a message: an empty one would read as no
		// error, and the build would be cached as an empty file.
		componentsError =
			(error instanceof Error ? error.message : String(error)) ||
			"the component scan failed without a message";
		logger.warn({ error }, "Could not fetch components during auto-load");
	}

	// Update summary
	manifest.summary = {
		totalTokens:
			Object.keys(manifest.tokens.colors).length +
			Object.keys(manifest.tokens.spacing).length,
		totalComponents: Object.keys(manifest.components).length,
		totalComponentSets: Object.keys(manifest.componentSets).length,
		colorPalette: Object.keys(manifest.tokens.colors).slice(0, 10),
		spacingScale: Object.values(manifest.tokens.spacing)
			.map((s: any) => s.value)
			.filter((v): v is number => typeof v === "number")
			.sort((a: number, b: number) => a - b)
			.slice(0, 10),
		typographyScale: [],
		componentCategories: [],
	};

	// Cache the result — but never cache a manifest built from a FAILED
	// components fetch: serving an empty manifest as "cached" for the full
	// TTL is exactly the "search returns 0 components" poisoning bug. Nor one
	// with no real file key, nor one an invalidation overtook (setIfCurrent
	// refuses it): that one is returned as is, since it's as current as its read.
	let cacheEntry: ManifestCacheEntry | null = null;
	if (
		!componentsError &&
		!variablesError &&
		realKey &&
		manifestCache.setIfCurrent(realKey, manifest, rawComponents, startedAt)
	) {
		cacheEntry = manifestCache.get(realKey);
	}

	return {
		cacheEntry: cacheEntry ?? {
			manifest,
			timestamp: Date.now(),
			fileKey,
			rawComponents,
		},
		fileKey,
		wasLoaded: true,
		componentsError,
		variablesError,
	};
}
