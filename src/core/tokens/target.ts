/**
 * The one Figma file a token tool call works on (#67).
 *
 * figma_import_tokens and figma_export_tokens resolve it once, at the start of
 * the call: the `fileKey` input, else tokens.config.json's `figmaFile`, else
 * the file active at that moment. Every command then goes through a connector
 * bound to that file, so a file that becomes active mid-call doesn't move it,
 * and a named file that isn't connected is refused rather than replaced by
 * another.
 */

import { PLUGIN_NAME_WITH_OLD } from "../plugin-name.js";
import { loadTokensConfig } from "./config.js";

const KEY_RE = /^[A-Za-z0-9]+$/;
const FILE_PATH_RE = /^\/(?:design|file|board|slides)\/([^/]+)(?:\/(.*))?$/;

/**
 * A Figma file key, or a figma.com file URL (branch-aware). A URL must be on
 * figma.com or a subdomain, with a `/design|file|board|slides/<key>` path. A
 * branch URL names the branch in either of Figma's forms: a
 * `/branch/<branchKey>` after the key, or a `?branch-id=<branchKey>` query.
 * The path form wins when a URL has both. A branch segment with no key after
 * it, or a `branch-id` that isn't a key, is refused rather than read as the
 * main file. Throws on anything else, naming the value and where it came from
 * (decision 4).
 */
export function parseFigmaFileRef(ref: string, source: "figmaFile" | "fileKey" = "figmaFile"): string {
  if (KEY_RE.test(ref)) return ref;
  const key = keyFromUrl(ref);
  if (key) return key;
  const named = source === "fileKey" ? "fileKey" : "tokens.config.json's figmaFile";
  throw new Error(
    `[figma-console-mcp] ${named} ${JSON.stringify(ref)} is neither a Figma file key nor a Figma file URL, so nothing was read or written. ` +
      "Use the file's key (figma_list_open_files lists them) or its figma.com URL.",
  );
}

/** The file key a figma.com file URL names, or null when it isn't one. */
function keyFromUrl(ref: string): string | null {
  let url: URL;
  try {
    url = new URL(ref);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  if (host !== "figma.com" && !host.endsWith(".figma.com")) return null;
  const match = FILE_PATH_RE.exec(url.pathname);
  if (!match || !KEY_RE.test(match[1])) return null;
  const rest = (match[2] ?? "").split("/");
  if (rest[0] === "branch") {
    return rest[1] && KEY_RE.test(rest[1]) ? rest[1] : null;
  }
  if (url.searchParams.has("branch-id")) {
    const branchId = url.searchParams.get("branch-id") ?? "";
    return KEY_RE.test(branchId) ? branchId : null;
  }
  return match[1];
}

export interface TokenTarget {
  /** Bound to fileKey: every command goes to that file or is refused. */
  connector: any;
  fileKey: string;
  fileName: string | null;
  from: "fileKey" | "figmaFile" | "active";
}

/**
 * Resolves the call's target file and returns a connector bound to it.
 *
 * A named file (`fileKey`, else `figmaFile`) isn't checked here: its bound
 * connector refuses the first command if it isn't connected, before anything
 * is written. Without one, the active file is read once and bound, so callers
 * must not await I/O before calling this (decision 13: the editor guard checks
 * the same file in the same tick).
 */
export async function resolveTokenTarget(opts: {
  fileKey?: string;
  /** tokens.config.json's figmaFile, unparsed. */
  figmaFile?: string;
  getDesktopConnector: (fileKey?: string) => Promise<any>;
}): Promise<TokenTarget> {
  let named: string | undefined;
  let from: TokenTarget["from"] = "active";
  if (opts.fileKey) {
    named = parseFigmaFileRef(opts.fileKey, "fileKey");
    from = "fileKey";
  } else if (opts.figmaFile) {
    named = parseFigmaFileRef(opts.figmaFile, "figmaFile");
    from = "figmaFile";
  }

  let fileKey = named;
  if (!fileKey) {
    const active = await opts.getDesktopConnector();
    const activeKey: unknown = active?.getTargetFile?.()?.fileKey;
    if (typeof activeKey !== "string" || !activeKey) {
      throw new Error(
        `[figma-console-mcp] No Figma file is active, so nothing was read or written. Open the ${PLUGIN_NAME_WITH_OLD} plugin in the file, or pass fileKey.`,
      );
    }
    fileKey = activeKey;
  }

  const connector = await opts.getDesktopConnector(fileKey);
  const fileName: unknown = connector?.getTargetFile?.()?.fileName;
  return {
    connector,
    fileKey,
    fileName: typeof fileName === "string" && fileName ? fileName : null,
    from,
  };
}

/**
 * The file a token tool call names before it runs: the fileKey input, else
 * the config's figmaFile; undefined when neither names one (the active file);
 * null when the config or its figmaFile can't be read (let the handler report
 * it). Never throws. The editor guard uses it, so it reads the same file
 * resolveTokenTarget will.
 */
export function tokenToolFileKey(input: { fileKey?: unknown; configPath?: unknown }): string | null | undefined {
  try {
    if (typeof input.fileKey === "string" && input.fileKey) {
      return parseFigmaFileRef(input.fileKey, "fileKey");
    }
    const loaded = loadTokensConfig({
      explicitPath: typeof input.configPath === "string" && input.configPath ? input.configPath : undefined,
    });
    const figmaFile = loaded?.config.figmaFile;
    return figmaFile ? parseFigmaFileRef(figmaFile, "figmaFile") : undefined;
  } catch {
    return null;
  }
}
