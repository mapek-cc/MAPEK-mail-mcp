import fs from "node:fs/promises";
import path from "node:path";
import { isSameOrInside } from "./paths.js";
import { PolicyError } from "./policy.js";

export interface LoadedAttachment {
  path: string;
  filename: string;
  type: string;
  sizeBytes: number;
  /** base64 */
  content: string;
}

/** Folders whose contents are never attached, wherever they appear under the scope. */
const BLOCKED_FOLDERS = new Set([".ssh", ".aws", ".azure", ".gnupg", ".kube", ".docker", ".git", ".claude"]);

/** File names that typically hold secrets. */
const BLOCKED_FILES: RegExp[] = [
  /^\.env$/i,
  /^\.env\.(?!example$|sample$|template$).+$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /\.(pem|key|pfx|p12|kdbx|keystore|jks)$/i,
  /^\.(npmrc|netrc|pgpass|git-credentials)$/i,
  /^secrets\.json$/i,
];

const MIME_TYPES: Record<string, string> = {
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".log": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".json": "application/json",
  ".xml": "application/xml",
  ".html": "text/html",
  ".htm": "text/html",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".sql": "application/sql",
  ".diff": "text/x-diff",
  ".patch": "text/x-diff",
};

export interface AttachmentRules {
  /** Relative paths are resolved against this folder (the agent's working directory). */
  baseDirectory: string;
  /** Every attachment must resolve (after following links) to somewhere under this folder. */
  scopeDirectory: string;
  maxTotalBytes: number;
}

export async function loadAttachments(
  requested: readonly string[],
  rules: AttachmentRules,
): Promise<LoadedAttachment[]> {
  if (requested.length === 0) return [];

  const scope = await fs.realpath(rules.scopeDirectory);
  const checked: { real: string; size: number }[] = [];
  let total = 0;

  // Validate everything before reading anything, so a bad path fails fast and cheaply.
  for (const p of requested) {
    const requestedPath = path.resolve(rules.baseDirectory, p);
    let real: string;
    try {
      real = await fs.realpath(requestedPath);
    } catch {
      throw new PolicyError(`Attachment not found: ${requestedPath}`);
    }

    if (!isSameOrInside(real, scope)) {
      throw new PolicyError(
        `Attachment ${requestedPath} is outside ${scope}. Attachments must come from the folder of the nearest ` +
          ".mapek-mail.json (or the working folder, when no file sits between it and the root).",
      );
    }

    const segments = path.relative(scope, real).split(path.sep);
    const fileName = segments[segments.length - 1] ?? "";
    if (segments.slice(0, -1).some((s) => BLOCKED_FOLDERS.has(s.toLowerCase()))) {
      throw new PolicyError(`Attachment ${requestedPath} is inside a folder that holds credentials.`);
    }
    if (BLOCKED_FILES.some((re) => re.test(fileName))) {
      throw new PolicyError(`Attachment ${requestedPath} looks like a secrets file and can't be sent.`);
    }

    const stat = await fs.stat(real);
    if (!stat.isFile()) throw new PolicyError(`Attachment is not a regular file: ${requestedPath}`);

    total += stat.size;
    if (total > rules.maxTotalBytes) {
      throw new PolicyError(
        `Attachments total more than ${formatBytes(rules.maxTotalBytes)}. Zip them, or send fewer files.`,
      );
    }
    checked.push({ real, size: stat.size });
  }

  return Promise.all(
    checked.map(async ({ real, size }) => ({
      path: real,
      filename: path.basename(real),
      type: MIME_TYPES[path.extname(real).toLowerCase()] ?? "application/octet-stream",
      sizeBytes: size,
      content: (await fs.readFile(real)).toString("base64"),
    })),
  );
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
