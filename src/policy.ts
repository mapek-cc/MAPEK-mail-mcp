import { domainToASCII } from "node:url";

export class PolicyError extends Error {}

/**
 * Domain patterns:
 *   "mapek.cc"    exactly that domain
 *   "*.mapek.cc"  any subdomain of mapek.cc (not mapek.cc itself; list both if you want both)
 *   "*"           any domain
 * Patterns are lower-cased and converted to punycode so look-alike Unicode domains can't
 * sneak past a comparison.
 */
export function normalizeDomainPattern(pattern: string, source = "configuration"): string {
  const p = pattern.trim().toLowerCase().replace(/\.$/, "");
  if (p === "*") return p;
  const wildcard = p.startsWith("*.");
  const host = wildcard ? p.slice(2) : p;
  const ascii = toAsciiDomain(host);
  if (!ascii || ascii.includes("*")) {
    throw new PolicyError(`Invalid domain pattern "${pattern}" in ${source}`);
  }
  return wildcard ? `*.${ascii}` : ascii;
}

function toAsciiDomain(host: string): string | undefined {
  if (!host || host.startsWith(".") || host.includes("..") || /[\s@/\\]/.test(host)) return undefined;
  const ascii = domainToASCII(host);
  return ascii === "" ? undefined : ascii;
}

export function domainOf(email: string): string {
  const at = email.lastIndexOf("@");
  const host = at > 0 ? email.slice(at + 1).trim().toLowerCase().replace(/\.$/, "") : "";
  const ascii = toAsciiDomain(host);
  if (!ascii) throw new PolicyError(`Not a valid email address: ${email}`);
  return ascii;
}

export function matchesPattern(domain: string, pattern: string): boolean {
  if (pattern === "*") return true;
  if (pattern.startsWith("*.")) return domain.endsWith(pattern.slice(1)); // ".mapek.cc"
  return domain === pattern;
}

export function matchesAny(domain: string, patterns: readonly string[]): boolean {
  return patterns.some((p) => matchesPattern(domain, p));
}

/**
 * The domains matched by both patterns, as a single pattern, or undefined if none.
 * Two of these patterns always intersect to one pattern or nothing:
 *   "*"   ∩ p        = p
 *   d     ∩ p        = d when d matches p
 *   "*.x" ∩ "*.y"    = the narrower one when one is a subdomain of (or equal to) the other
 */
export function intersectPatterns(a: string, b: string): string | undefined {
  if (a === "*") return b;
  if (b === "*") return a;
  const aWild = a.startsWith("*.");
  const bWild = b.startsWith("*.");
  if (!aWild) return matchesPattern(a, b) ? a : undefined;
  if (!bWild) return matchesPattern(b, a) ? b : undefined;
  const x = a.slice(2);
  const y = b.slice(2);
  if (x === y || x.endsWith(`.${y}`)) return a;
  if (y.endsWith(`.${x}`)) return b;
  return undefined;
}

/** The domains allowed by both lists. */
export function intersectLists(a: readonly string[], b: readonly string[]): string[] {
  const out = new Set<string>();
  for (const pa of a) for (const pb of b) {
    const p = intersectPatterns(pa, pb);
    if (p) out.add(p);
  }
  return [...out];
}

export interface DomainList {
  file: string;
  patterns: string[];
}

export interface RecipientCheck {
  email: string;
  domain: string;
  /** The first list (master first) that doesn't allow this domain; undefined when allowed. */
  blockedBy?: DomainList;
}

/** A recipient is allowed only when every list allows it: the master list and each narrower one. */
export function checkRecipients(recipients: readonly string[], lists: readonly DomainList[]): RecipientCheck[] {
  return recipients.map((email) => {
    const domain = domainOf(email);
    return { email, domain, blockedBy: lists.find((l) => !matchesAny(domain, l.patterns)) };
  });
}
