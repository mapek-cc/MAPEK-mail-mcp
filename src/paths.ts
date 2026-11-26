import path from "node:path";

/** Windows and macOS file systems are case-insensitive by default; Linux is not. */
const caseInsensitive = process.platform === "win32" || process.platform === "darwin";

function comparable(p: string): string {
  const resolved = path.resolve(p);
  const trimmed =
    resolved.length > path.parse(resolved).root.length ? resolved.replace(/[\\/]+$/, "") : resolved;
  return caseInsensitive ? trimmed.toLowerCase() : trimmed;
}

export function samePath(a: string, b: string): boolean {
  return comparable(a) === comparable(b);
}

/** True when `child` is `parent` itself or somewhere beneath it. */
export function isSameOrInside(child: string, parent: string): boolean {
  const c = comparable(child);
  const p = comparable(parent);
  if (c === p) return true;
  const rel = path.relative(p, c);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}
