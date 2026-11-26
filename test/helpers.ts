import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** Creates a temp folder and fills it from a map of relative path -> file content (string or JSON). */
export async function makeTree(files: Record<string, unknown>): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "mapek-mail-")));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    if (rel.endsWith("/")) {
      await fs.mkdir(full, { recursive: true });
      continue;
    }
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, typeof content === "string" ? content : JSON.stringify(content));
  }
  return root;
}

export const removeTree = (root: string) => fs.rm(root, { recursive: true, force: true });
