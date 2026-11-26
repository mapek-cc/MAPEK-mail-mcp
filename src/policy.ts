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
 * The ceiling is the server-level list of domains this machine may ever email, set through
 * the MAPEK_MAIL_DOMAIN_CEILING environment variable. Folder files choose which of those
 * apply where; they can never add a domain the ceiling doesn't allow. That matters because a
 * coding agent can write a `.mapek-mail.json` into its own working folder.
 *
 * Returns undefined when the variable is unset, so the caller can refuse to send.
 */
export function parseCeiling(raw: string | undefined): string[] | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  return raw
    .split(/[\s,;]+/)
    .filter(Boolean)
    .map((p) => normalizeDomainPattern(p, "MAPEK_MAIL_DOMAIN_CEILING"));
}

export interface RecipientCheck {
  email: string;
  domain: string;
  allowedByFolder: boolean;
  allowedByCeiling: boolean;
}

export function checkRecipients(
  recipients: readonly string[],
  folderDomains: readonly string[],
  ceiling: readonly string[],
): RecipientCheck[] {
  return recipients.map((email) => {
    const domain = domainOf(email);
    return {
      email,
      domain,
      allowedByFolder: matchesAny(domain, folderDomains),
      allowedByCeiling: matchesAny(domain, ceiling),
    };
  });
}
