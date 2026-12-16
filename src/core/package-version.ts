import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PACKAGE_ROOT } from "./resolve-package-root.js";

/** Read the installed server version, not the bundled plugin or upstream version. */
export function readServerPackageVersion(onError?: (error: unknown) => void): string {
  try {
    const { version } = JSON.parse(
      readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8"),
    ) as { version?: unknown };
    if (typeof version === "string" && version.length > 0) return version;
  } catch (error) {
    onError?.(error);
  }
  return "0.0.0";
}
