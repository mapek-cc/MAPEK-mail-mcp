import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { isSameOrInside, samePath } from "./paths.js";
import { intersectLists, normalizeDomainPattern, type DomainList } from "./policy.js";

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
  /** Path of the master file, `.mapek-mail.json` in the home folder. */
  homeFile: string;
  homeFileFound: boolean;
  /**
   * Files that apply, nearest first. The home file is always the last one when it exists,
   * including for folders outside the home folder.
   */
  files: ConfigFile[];
  from?: ValueSource<string>;
  fromName?: ValueSource<string>;
  defaultTo?: ValueSource<string[]>;
  /** allowedDomains lists that apply: the home file's (the master list) first, then narrower ones, outermost first. */
  domainLists: DomainList[];
  /** Domains allowed after narrowing. Undefined when the home file doesn't set allowedDomains. */
  effectiveDomains?: string[];
  /** Entries in narrower files that the outer lists don't allow, so they have no effect. */
  ignoredDomains: { file: string; pattern: string }[];
  /** Attachments must live under this folder: the nearest config file's folder, or the start folder if none. */
  scopeDirectory: string;
}

export class ConfigError extends Error {}

export interface ResolveOptions {
  homeDirectory?: string;
  fileName?: string;
}

/**
 * Walks from `startDirectory` up through its parents, collecting every config file found.
 * The walk stops after the user's home folder when the start is inside it, otherwise at the
 * file-system root; in that case the home folder's file still applies, as the base layer.
 *
 * - `from`, `fromName` and `defaultTo` come from the nearest file that sets them.
 * - `allowedDomains` in the home file is the master list. A file closer to the start can only
 *   narrow it, never widen it, because a coding agent can write a `.mapek-mail.json` into the
 *   folder it is working in.
 */
export async function resolveFolderConfig(
  startDirectory: string,
  options: ResolveOptions = {},
): Promise<ResolvedFolderConfig> {
  const home = path.resolve(options.homeDirectory ?? os.homedir());
  const fileName = options.fileName ?? CONFIG_FILE_NAME;
  const homeFile = path.join(home, fileName);
  const start = path.resolve(startDirectory);

  const stat = await fs.stat(start).catch(() => undefined);
  if (!stat?.isDirectory()) {
    throw new ConfigError(`Working directory does not exist or is not a folder: ${start}`);
  }

  const stopAtHome = isSameOrInside(start, home);
  const onPath: ConfigFile[] = [];

  let dir = start;
  for (;;) {
    const candidate = path.join(dir, fileName);
    const config = await readConfigFile(candidate);
    if (config) onPath.push({ path: candidate, config });

    if (stopAtHome && samePath(dir, home)) break;
    const parent = path.dirname(dir);
    if (parent === dir) break; // reached the root
    dir = parent;
  }

  const files = [...onPath];
  let homeEntry = stopAtHome ? onPath.find((f) => samePath(f.path, homeFile)) : undefined;
  if (!stopAtHome) {
    const config = await readConfigFile(homeFile);
    if (config) {
      homeEntry = { path: homeFile, config };
      files.push(homeEntry);
    }
  }

  const pick = <K extends keyof FolderConfig>(key: K) => {
    const hit = files.find((f) => f.config[key] !== undefined);
    return hit ? { value: hit.config[key] as NonNullable<FolderConfig[K]>, file: hit.path } : undefined;
  };
  const defaultTo = pick("defaultTo");

  const toList = (f: ConfigFile): DomainList => ({
    file: f.path,
    patterns: f.config.allowedDomains!.map((d) => normalizeDomainPattern(d, f.path)),
  });

  const domainLists: DomainList[] = [];
  const ignoredDomains: { file: string; pattern: string }[] = [];
  let effectiveDomains: string[] | undefined;

  if (homeEntry?.config.allowedDomains) {
    const master = toList(homeEntry);
    domainLists.push(master);
    effectiveDomains = master.patterns;

    const narrower = files
      .filter((f) => f !== homeEntry && f.config.allowedDomains)
      .reverse() // outermost first
      .map(toList);
    for (const list of narrower) {
      for (const p of list.patterns) {
        if (intersectLists(effectiveDomains, [p]).length === 0) ignoredDomains.push({ file: list.file, pattern: p });
      }
      effectiveDomains = intersectLists(effectiveDomains, list.patterns);
      domainLists.push(list);
    }
  } else {
    // Without a master list nothing may be sent; still validate the other files' patterns.
    files.filter((f) => f.config.allowedDomains).forEach(toList);
  }

  return {
    startDirectory: start,
    stopDirectory: dir,
    homeFile,
    homeFileFound: homeEntry !== undefined,
    files,
    from: pick("from"),
    fromName: pick("fromName"),
    defaultTo: defaultTo && {
      file: defaultTo.file,
      value: Array.isArray(defaultTo.value) ? defaultTo.value : [defaultTo.value],
    },
    domainLists,
    effectiveDomains,
    ignoredDomains,
    scopeDirectory: onPath[0] ? path.dirname(onPath[0].path) : start,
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
