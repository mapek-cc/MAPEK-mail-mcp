import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigError, resolveFolderConfig } from "../src/config.js";
import { makeTree, removeTree } from "./helpers.js";

const F = ".mapek-mail.json";
let root: string | undefined;
afterEach(async () => {
  if (root) await removeTree(root);
  root = undefined;
});

describe("resolveFolderConfig", () => {
  it("takes each key from the nearest file that defines it", async () => {
    root = await makeTree({
      [`home/${F}`]: {
        from: "agent@mapek.cc",
        fromName: "Mapek Agent",
        defaultTo: "map@mapek.cc",
        allowedDomains: ["mapek.cc"],
      },
      [`home/source/clients/forza/${F}`]: { allowedDomains: ["mapek.cc", "Forza.com"] },
      "home/source/clients/forza/ForzaNet/src/": null,
    });
    const home = path.join(root, "home");

    const cfg = await resolveFolderConfig(path.join(home, "source/clients/forza/ForzaNet/src"), {
      homeDirectory: home,
    });

    expect(cfg.files.map((f) => f.path)).toEqual([
      path.join(home, "source/clients/forza", F),
      path.join(home, F),
    ]);
    expect(cfg.from).toEqual({ value: "agent@mapek.cc", file: path.join(home, F) });
    expect(cfg.fromName?.value).toBe("Mapek Agent");
    expect(cfg.defaultTo?.value).toEqual(["map@mapek.cc"]);
    expect(cfg.allowedDomains).toEqual({
      value: ["mapek.cc", "forza.com"],
      file: path.join(home, "source/clients/forza", F),
    });
    expect(cfg.scopeDirectory).toBe(path.join(home, "source/clients/forza"));
    expect(cfg.stopDirectory).toBe(home);
  });

  it("stops at the home folder and ignores files above it", async () => {
    root = await makeTree({
      [F]: { from: "above-home@evil.example", allowedDomains: ["*"] },
      "home/projects/app/": null,
    });
    const home = path.join(root, "home");

    const cfg = await resolveFolderConfig(path.join(home, "projects/app"), { homeDirectory: home });

    expect(cfg.files).toEqual([]);
    expect(cfg.from).toBeUndefined();
    expect(cfg.stopDirectory).toBe(home);
  });

  it("walks to the file-system root when the start is outside the home folder", async () => {
    const fileName = `.mapek-mail.${process.pid}.${Date.now()}.json`; // unique, so nothing stray at / matches
    root = await makeTree({
      [`srv/${fileName}`]: { from: "build@mapek.cc", allowedDomains: ["mapek.cc"] },
      "srv/repos/app/": null,
      "home/": null,
    });

    const cfg = await resolveFolderConfig(path.join(root, "srv/repos/app"), {
      homeDirectory: path.join(root, "home"),
      fileName,
    });

    expect(cfg.from?.value).toBe("build@mapek.cc");
    expect(cfg.stopDirectory).toBe(path.parse(root).root);
  });

  it("accepts a list for defaultTo", async () => {
    root = await makeTree({ [F]: { defaultTo: ["a@mapek.cc", "b@mapek.cc"] } });
    const cfg = await resolveFolderConfig(root, { homeDirectory: root });
    expect(cfg.defaultTo?.value).toEqual(["a@mapek.cc", "b@mapek.cc"]);
  });

  it("fails closed on invalid JSON instead of falling back to a parent", async () => {
    root = await makeTree({
      [F]: { from: "agent@mapek.cc", allowedDomains: ["mapek.cc"] },
      [`app/${F}`]: "{ not json",
    });
    await expect(resolveFolderConfig(path.join(root, "app"), { homeDirectory: root })).rejects.toThrow(
      /not valid JSON/,
    );
  });

  it("rejects unknown keys so typos are caught", async () => {
    root = await makeTree({ [F]: { from: "agent@mapek.cc", allowedDomain: ["mapek.cc"] } });
    await expect(resolveFolderConfig(root, { homeDirectory: root })).rejects.toThrow(ConfigError);
  });

  it("rejects an invalid from address and bad domain patterns", async () => {
    root = await makeTree({ [F]: { from: "not-an-email" } });
    await expect(resolveFolderConfig(root, { homeDirectory: root })).rejects.toThrow(/from/);
    await removeTree(root);

    root = await makeTree({ [F]: { allowedDomains: ["foo.*.com"] } });
    await expect(resolveFolderConfig(root, { homeDirectory: root })).rejects.toThrow(/Invalid domain pattern/);
  });

  it("reports a missing working directory", async () => {
    root = await makeTree({});
    await expect(resolveFolderConfig(path.join(root, "nope"), { homeDirectory: root })).rejects.toThrow(
      /does not exist/,
    );
  });
});
