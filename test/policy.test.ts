import { describe, expect, it } from "vitest";
import { checkRecipients, domainOf, matchesAny, normalizeDomainPattern, parseCeiling } from "../src/policy.js";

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

describe("parseCeiling", () => {
  it("returns undefined when unset or blank", () => {
    expect(parseCeiling(undefined)).toBeUndefined();
    expect(parseCeiling("  ")).toBeUndefined();
  });

  it("splits on commas, semicolons and spaces", () => {
    expect(parseCeiling("mapek.cc, *.Forza.com;client.ca  other.io")).toEqual([
      "mapek.cc",
      "*.forza.com",
      "client.ca",
      "other.io",
    ]);
  });

  it("throws on an invalid entry", () => {
    expect(() => parseCeiling("mapek.cc, bad*domain")).toThrow(/MAPEK_MAIL_DOMAIN_CEILING/);
  });
});

describe("checkRecipients", () => {
  it("reports folder and ceiling decisions separately", () => {
    const [a, b, c] = checkRecipients(
      ["map@mapek.cc", "cfo@forza.com", "x@evil.com"],
      ["mapek.cc", "forza.com", "evil.com"],
      ["mapek.cc", "forza.com"],
    );
    expect(a).toMatchObject({ allowedByFolder: true, allowedByCeiling: true });
    expect(b).toMatchObject({ allowedByFolder: true, allowedByCeiling: true });
    expect(c).toMatchObject({ allowedByFolder: true, allowedByCeiling: false });
  });
});
