import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { isSameOrInside, samePath } from "./paths.js";
import { normalizeDomainPattern } from "./policy.js";

export const CONFIG_FILE_NAME = ".mapek-mail.json";

/**
 * Shape of a `.mapek-mail.json` file. Every key is optional: a file only needs the keys it
 * wants to set for its folder and everything below it. Unknown keys are rejected so that a
 * typo (e.g. "allowedDomain") fails loudly instead of silently inheriting a parent's value.
 */
export const folderConfigSchema = z
  .object({
    from: z.email().optional(),
    fromName: z.string().min(1).optional(),
    defaultTo: z.union([z.email(), z.array(z.email()).min(1)]).optional(),
    allowedDomains: z.array(z.string().min(1)).optional(),
  })
  .strict();

export type FolderConfig = z.infer<typeof folderConfigSchema>;

export interface ConfigFile {
  path: string;
  config: FolderConfig;
}

/** Which file each effective value came from, so the agent (and you) can see why. */
export interface ValueSource<T> {
  value: T;
  file: string;
}

export interface ResolvedFolderConfig {
  startDirectory: string;
  /** Where the walk stopped: the home folder, or the file-system root. */
  stopDirectory: string;
  /** Files found, nearest first. */
  files: ConfigFile[];
  from?: ValueSource<string>;
  fromName?: ValueSource<string>;
  defaultTo?: ValueSource<string[]>;
  allowedDomains?: ValueSource<string[]>;
  /** Folder holding the nearest config file; attachments must live under it. */
  scopeDirectory?: string;
}

export class ConfigError extends Error {}

export interface ResolveOptions {
  homeDirectory?: string;
  fileName?: string;
}

/**
 * Walks from `startDirectory` up through its parents, collecting every config file found.
 * The walk stops after the user's home folder when the start is inside it, otherwise at the
 * file-system root. Each key is taken from the nearest file that defines it.
 */
export async function resolveFolderConfig(
  startDirectory: string,
  options: ResolveOptions = {},
): Promise<ResolvedFolderConfig> {
  const home = path.resolve(options.homeDirectory ?? os.homedir());
  const fileName = options.fileName ?? CONFIG_FILE_NAME;
  const start = path.resolve(startDirectory);

  const stat = await fs.stat(start).catch(() => undefined);
  if (!stat?.isDirectory()) {
    throw new ConfigError(`Working directory does not exist or is not a folder: ${start}`);
  }

  const stopAtHome = isSameOrInside(start, home);
  const files: ConfigFile[] = [];

  let dir = start;
  for (;;) {
    const candidate = path.join(dir, fileName);
    const config = await readConfigFile(candidate);
    if (config) files.push({ path: candidate, config });

    if (stopAtHome && samePath(dir, home)) break;
    const parent = path.dirname(dir);
    if (parent === dir) break; // reached the root
    dir = parent;
  }

  const pick = <K extends keyof FolderConfig>(key: K) => {
    const hit = files.find((f) => f.config[key] !== undefined);
    return hit ? { value: hit.config[key] as NonNullable<FolderConfig[K]>, file: hit.path } : undefined;
  };

  const defaultTo = pick("defaultTo");
  const allowedDomains = pick("allowedDomains");

  return {
    startDirectory: start,
    stopDirectory: dir,
    files,
    from: pick("from"),
    fromName: pick("fromName"),
    defaultTo: defaultTo && {
      file: defaultTo.file,
      value: Array.isArray(defaultTo.value) ? defaultTo.value : [defaultTo.value],
    },
    allowedDomains: allowedDomains && {
      file: allowedDomains.file,
      value: allowedDomains.value.map((d) => normalizeDomainPattern(d, allowedDomains.file)),
    },
    scopeDirectory: files[0] ? path.dirname(files[0].path) : undefined,
  };
}

async function readConfigFile(filePath: string): Promise<FolderConfig | undefined> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    // EACCES, EISDIR, ...: fail closed rather than silently falling back to a parent's rules.
    throw new ConfigError(`Cannot read ${filePath}: ${(err as Error).message}`);
  }

  let json: unknown;
  try {
    json = JSON.parse(raw.replace(/^﻿/, ""));
  } catch (err) {
    throw new ConfigError(`${filePath} is not valid JSON: ${(err as Error).message}`);
  }

  const parsed = folderConfigSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
      .join("; ");
    throw new ConfigError(`${filePath} is invalid: ${issues}`);
  }
  return parsed.data;
}
