import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadAttachments } from "../src/attachments.js";
import { makeTree, removeTree } from "./helpers.js";

let root: string | undefined;
afterEach(async () => {
  if (root) await removeTree(root);
  root = undefined;
});

const rules = (scope: string, base = scope, maxTotalBytes = 1024 * 1024) => ({
  baseDirectory: base,
  scopeDirectory: scope,
  maxTotalBytes,
});

describe("loadAttachments", () => {
  it("reads files by path, relative to the working directory, and base64-encodes them", async () => {
    root = await makeTree({ "repo/out/report.csv": "a,b\n1,2\n", "repo/notes.md": "# hi" });
    const repo = path.join(root, "repo");

    const files = await loadAttachments(["out/report.csv", path.join(repo, "notes.md")], rules(root, repo));

    expect(files.map((f) => [f.filename, f.type, f.sizeBytes])).toEqual([
      ["report.csv", "text/csv", 8],
      ["notes.md", "text/markdown", 4],
    ]);
    expect(Buffer.from(files[0]!.content, "base64").toString()).toBe("a,b\n1,2\n");
  });

  it("returns nothing for no attachments", async () => {
    root = await makeTree({});
    expect(await loadAttachments([], rules(root))).toEqual([]);
  });

  it("refuses files outside the governed folder", async () => {
    root = await makeTree({ "scope/a.txt": "x", "outside/secret.txt": "y" });
    await expect(
      loadAttachments(["../outside/secret.txt"], rules(path.join(root, "scope"))),
    ).rejects.toThrow(/outside/);
  });

  it("refuses symlinks that point outside the governed folder", async () => {
    root = await makeTree({ "scope/": null, "outside/secret.txt": "y" });
    await fs.symlink(path.join(root, "outside/secret.txt"), path.join(root, "scope/link.txt"));
    await expect(loadAttachments(["link.txt"], rules(path.join(root, "scope")))).rejects.toThrow(/outside/);
  });

  it("refuses secrets files and credential folders", async () => {
    root = await makeTree({
      ".env": "KEY=1",
      ".env.production": "KEY=1",
      ".env.example": "KEY=",
      ".ssh/config": "Host x",
      "certs/site.pem": "---",
      "id_ed25519": "key",
    });
    for (const p of [".env", ".env.production", ".ssh/config", "certs/site.pem", "id_ed25519"]) {
      await expect(loadAttachments([p], rules(root))).rejects.toThrow(/credentials|secrets/);
    }
    await expect(loadAttachments([".env.example"], rules(root))).resolves.toHaveLength(1);
  });

  it("enforces the total size limit across all files", async () => {
    root = await makeTree({ "a.bin": "x".repeat(600), "b.bin": "x".repeat(600) });
    await expect(loadAttachments(["a.bin"], rules(root, root, 1000))).resolves.toHaveLength(1);
    await expect(loadAttachments(["a.bin", "b.bin"], rules(root, root, 1000))).rejects.toThrow(/total more than/);
  });

  it("reports missing files and folders", async () => {
    root = await makeTree({ "dir/": null });
    await expect(loadAttachments(["missing.txt"], rules(root))).rejects.toThrow(/not found/);
    await expect(loadAttachments(["dir"], rules(root))).rejects.toThrow(/not a regular file/);
  });
});
