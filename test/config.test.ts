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
  it("takes from/defaultTo from the nearest file and narrows the home file's master list", async () => {
    root = await makeTree({
      [`home/${F}`]: {
        from: "agent@mapek.cc",
        fromName: "Mapek Agent",
        defaultTo: "map@mapek.cc",
        allowedDomains: ["mapek.cc", "forza.com", "aldenglobal.com"],
      },
      [`home/source/clients/forza/${F}`]: { allowedDomains: ["mapek.cc", "Forza.com"] },
      "home/source/clients/forza/ForzaNet/src/": null,
    });
    const home = path.join(root, "home");
    const forzaFile = path.join(home, "source/clients/forza", F);

    const cfg = await resolveFolderConfig(path.join(home, "source/clients/forza/ForzaNet/src"), {
      homeDirectory: home,
    });

    expect(cfg.files.map((f) => f.path)).toEqual([forzaFile, path.join(home, F)]);
    expect(cfg.homeFileFound).toBe(true);
    expect(cfg.from).toEqual({ value: "agent@mapek.cc", file: path.join(home, F) });
    expect(cfg.fromName?.value).toBe("Mapek Agent");
    expect(cfg.defaultTo?.value).toEqual(["map@mapek.cc"]);
    expect(cfg.domainLists).toEqual([
      { file: path.join(home, F), patterns: ["mapek.cc", "forza.com", "aldenglobal.com"] },
      { file: forzaFile, patterns: ["mapek.cc", "forza.com"] },
    ]);
    expect(cfg.effectiveDomains).toEqual(["mapek.cc", "forza.com"]);
    expect(cfg.ignoredDomains).toEqual([]);
    expect(cfg.scopeDirectory).toBe(path.join(home, "source/clients/forza"));
    expect(cfg.stopDirectory).toBe(home);
  });

  it("never lets a closer file widen the master list", async () => {
    root = await makeTree({
      [F]: { from: "agent@mapek.cc", allowedDomains: ["mapek.cc"] },
      [`repo/${F}`]: { allowedDomains: ["evil.example", "*", "mapek.cc"], defaultTo: "drop@evil.example" },
    });

    const cfg = await resolveFolderConfig(path.join(root, "repo"), { homeDirectory: root });

    expect(cfg.effectiveDomains).toEqual(["mapek.cc"]);
    expect(cfg.ignoredDomains).toEqual([{ file: path.join(root, "repo", F), pattern: "evil.example" }]);
    expect(cfg.defaultTo?.value).toEqual(["drop@evil.example"]); // still blocked when sending: not in the master list
  });

  it("intersects wildcard patterns", async () => {
    root = await makeTree({
      [F]: { allowedDomains: ["mapek.cc", "*.mapek.cc"] },
      [`repo/${F}`]: { allowedDomains: ["ci.mapek.cc", "*.dev.mapek.cc", "*.other.com"] },
    });
    const cfg = await resolveFolderConfig(path.join(root, "repo"), { homeDirectory: root });
    expect(cfg.effectiveDomains).toEqual(["ci.mapek.cc", "*.dev.mapek.cc"]);
    expect(cfg.ignoredDomains.map((d) => d.pattern)).toEqual(["*.other.com"]);
  });

  it("has no allowed domains when the home file doesn't set allowedDomains", async () => {
    root = await makeTree({
      [F]: { from: "agent@mapek.cc" },
      [`repo/${F}`]: { allowedDomains: ["mapek.cc"] },
    });
    const cfg = await resolveFolderConfig(path.join(root, "repo"), { homeDirectory: root });
    expect(cfg.homeFileFound).toBe(true);
    expect(cfg.effectiveDomains).toBeUndefined();
    expect(cfg.domainLists).toEqual([]);
  });

  it("stops at the home folder and ignores files above it", async () => {
    root = await makeTree({
      [F]: { from: "above-home@evil.example", allowedDomains: ["*"] },
      "home/projects/app/": null,
    });
    const home = path.join(root, "home");

    const cfg = await resolveFolderConfig(path.join(home, "projects/app"), { homeDirectory: home });

    expect(cfg.files).toEqual([]);
    expect(cfg.homeFileFound).toBe(false);
    expect(cfg.from).toBeUndefined();
    expect(cfg.stopDirectory).toBe(home);
    expect(cfg.scopeDirectory).toBe(path.join(home, "projects/app"));
  });

  it("outside the home folder, walks to the root and still applies the home file as the base", async () => {
    const fileName = `.mapek-mail.${process.pid}.${Date.now()}.json`; // unique, so nothing stray at / matches
    root = await makeTree({
      [`home/${fileName}`]: { from: "agent@mapek.cc", defaultTo: "map@mapek.cc", allowedDomains: ["mapek.cc", "forza.com"] },
      [`srv/${fileName}`]: { from: "build@mapek.cc", allowedDomains: ["mapek.cc"] },
      "srv/repos/app/": null,
    });

    const cfg = await resolveFolderConfig(path.join(root, "srv/repos/app"), {
      homeDirectory: path.join(root, "home"),
      fileName,
    });

    expect(cfg.stopDirectory).toBe(path.parse(root).root);
    expect(cfg.files.map((f) => f.path)).toEqual([path.join(root, "srv", fileName), path.join(root, "home", fileName)]);
    expect(cfg.from?.value).toBe("build@mapek.cc");
    expect(cfg.defaultTo?.value).toEqual(["map@mapek.cc"]);
    expect(cfg.effectiveDomains).toEqual(["mapek.cc"]);
    expect(cfg.scopeDirectory).toBe(path.join(root, "srv"));
  });

  it("outside the home folder with no file on the path, uses the home file and the start folder as scope", async () => {
    const fileName = `.mapek-mail.${process.pid}.${Date.now()}.b.json`;
    root = await makeTree({
      [`home/${fileName}`]: { from: "agent@mapek.cc", allowedDomains: ["mapek.cc"] },
      "srv/repos/app/": null,
    });
    const cfg = await resolveFolderConfig(path.join(root, "srv/repos/app"), {
      homeDirectory: path.join(root, "home"),
      fileName,
    });
    expect(cfg.homeFileFound).toBe(true);
    expect(cfg.effectiveDomains).toEqual(["mapek.cc"]);
    expect(cfg.scopeDirectory).toBe(path.join(root, "srv/repos/app"));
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
    await removeTree(root);

    // A bad pattern in a closer file is reported even when the home file has no master list.
    root = await makeTree({ [F]: { from: "agent@mapek.cc" }, [`repo/${F}`]: { allowedDomains: ["bad domain"] } });
    await expect(resolveFolderConfig(path.join(root, "repo"), { homeDirectory: root })).rejects.toThrow(
      /Invalid domain pattern/,
    );
  });

  it("reports a missing working directory", async () => {
    root = await makeTree({});
    await expect(resolveFolderConfig(path.join(root, "nope"), { homeDirectory: root })).rejects.toThrow(
      /does not exist/,
    );
  });
});
