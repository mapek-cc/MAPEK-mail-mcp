import { describe, expect, it } from "vitest";
import { checkRecipients, domainOf, intersectLists, intersectPatterns, matchesAny, normalizeDomainPattern } from "../src/policy.js";

describe("domain matching", () => {
  it("matches exact domains case-insensitively", () => {
    expect(matchesAny(domainOf("Someone@MAPEK.cc"), ["mapek.cc"])).toBe(true);
    expect(matchesAny(domainOf("someone@mail.mapek.cc"), ["mapek.cc"])).toBe(false);
  });

  it("treats *.domain as subdomains only", () => {
    const patterns = [normalizeDomainPattern("*.mapek.cc")];
    expect(matchesAny("mail.mapek.cc", patterns)).toBe(true);
    expect(matchesAny("a.b.mapek.cc", patterns)).toBe(true);
    expect(matchesAny("mapek.cc", patterns)).toBe(false);
  });

  it("does not match look-alike suffixes", () => {
    expect(matchesAny("evilmapek.cc", ["mapek.cc", "*.mapek.cc"])).toBe(false);
    expect(matchesAny("mapek.cc.evil.com", ["mapek.cc", "*.mapek.cc"])).toBe(false);
  });

  it("normalizes Unicode domains to punycode on both sides", () => {
    const pattern = normalizeDomainPattern("bücher.example");
    expect(pattern).toBe("xn--bcher-kva.example");
    expect(matchesAny(domainOf("info@BÜCHER.example"), [pattern])).toBe(true);
  });

  it("supports * as any domain", () => {
    expect(matchesAny("anything.example", ["*"])).toBe(true);
  });

  it("rejects malformed addresses", () => {
    expect(() => domainOf("no-at-sign")).toThrow();
    expect(() => domainOf("a@")).toThrow();
    expect(() => domainOf("a@b..c")).toThrow();
  });
});

describe("intersectPatterns", () => {
  it.each([
    ["*", "mapek.cc", "mapek.cc"],
    ["mapek.cc", "*", "mapek.cc"],
    ["mapek.cc", "mapek.cc", "mapek.cc"],
    ["mapek.cc", "forza.com", undefined],
    ["ci.mapek.cc", "*.mapek.cc", "ci.mapek.cc"],
    ["*.mapek.cc", "ci.mapek.cc", "ci.mapek.cc"],
    ["mapek.cc", "*.mapek.cc", undefined],
    ["*.dev.mapek.cc", "*.mapek.cc", "*.dev.mapek.cc"],
    ["*.mapek.cc", "*.dev.mapek.cc", "*.dev.mapek.cc"],
    ["*.mapek.cc", "*.mapek.cc", "*.mapek.cc"],
    ["*.mapek.cc", "*.forza.com", undefined],
    ["*.ek.cc", "*.mapek.cc", undefined],
  ])("%s ∩ %s = %s", (a, b, expected) => {
    expect(intersectPatterns(a, b)).toBe(expected);
  });

  it("intersects lists without duplicates", () => {
    expect(intersectLists(["mapek.cc", "*.mapek.cc"], ["*", "ci.mapek.cc", "mapek.cc"])).toEqual([
      "mapek.cc",
      "*.mapek.cc",
      "ci.mapek.cc",
    ]);
  });
});

describe("checkRecipients", () => {
  it("reports the first list that blocks each recipient", () => {
    const master = { file: "/home/map/.mapek-mail.json", patterns: ["mapek.cc", "forza.com", "aldenglobal.com"] };
    const forza = { file: "/home/map/forza/.mapek-mail.json", patterns: ["mapek.cc", "forza.com", "evil.com"] };
    const [a, b, c, d] = checkRecipients(
      ["map@mapek.cc", "cfo@forza.com", "x@aldenglobal.com", "y@evil.com"],
      [master, forza],
    );
    expect(a?.blockedBy).toBeUndefined();
    expect(b?.blockedBy).toBeUndefined();
    expect(c?.blockedBy).toBe(forza);
    expect(d?.blockedBy).toBe(master);
  });
});
