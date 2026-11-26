import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { formatBytes, loadAttachments } from "./attachments.js";
import { CONFIG_FILE_NAME, ConfigError, resolveFolderConfig, type ResolvedFolderConfig } from "./config.js";
import { checkRecipients, PolicyError } from "./policy.js";
import type { MailSender } from "./sendgrid.js";

export const SERVER_NAME = "mapek-mail";
export const SERVER_VERSION = "1.0.0";

export interface ServerOptions {
  /** Undefined when SENDGRID_API_KEY is missing; dry runs still work. */
  sender?: MailSender;
  /** Server-level domain ceiling. Undefined means "not configured", which blocks sending. */
  ceiling?: string[];
  /** Set when MAPEK_MAIL_DOMAIN_CEILING could not be parsed. */
  ceilingError?: string;
  maxTotalAttachmentBytes: number;
  /**
   * Used when the tool call gives no working directory and the client exposes no roots.
   * Order of precedence: workingDirectory argument, then the client's first file:// root
   * (Claude Code answers with the session's launch folder), then this.
   */
  fallbackDirectory: string;
  homeDirectory?: string;
  configFileName?: string;
}

const workingDirectoryParam = z
  .string()
  .optional()
  .describe(
    "Absolute path of the folder you are working in (your current working directory). The server looks for " +
      `${CONFIG_FILE_NAME} here and in each parent folder up to the home folder. Always pass this.`,
  );

export function createServer(options: ServerOptions): McpServer {
  const fileName = options.configFileName ?? CONFIG_FILE_NAME;
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        `Sends email through SendGrid. Sender and allowed recipient domains come from ${fileName} files ` +
        "found by walking up from the working directory. Attach files by path; never base64-encode them yourself.",
    },
  );

  async function startDirectory(explicit: string | undefined): Promise<string> {
    if (explicit) return path.resolve(options.fallbackDirectory, explicit);
    if (server.server.getClientCapabilities()?.roots) {
      try {
        const { roots } = await server.server.listRoots(undefined, { timeout: 3_000 });
        const root = roots.find((r) => r.uri.startsWith("file://"));
        if (root) return fileURLToPath(root.uri);
      } catch {
        // Client advertised roots but didn't answer; fall back to the process folder.
      }
    }
    return options.fallbackDirectory;
  }

  const resolve = (dir: string) =>
    resolveFolderConfig(dir, { homeDirectory: options.homeDirectory, fileName });

  server.registerTool(
    "get_email_settings",
    {
      title: "Show effective email settings",
      description:
        `Shows the sender, default recipient and allowed recipient domains that apply to a folder, and which ` +
        `${fileName} file each value came from. Use it to check what send_email will do before sending.`,
      inputSchema: { workingDirectory: workingDirectoryParam },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ workingDirectory }) =>
      run(async () => {
        const cfg = await resolve(await startDirectory(workingDirectory));
        return ok(describeSettings(cfg, options));
      }),
  );

  server.registerTool(
    "send_email",
    {
      title: "Send email via SendGrid",
      description:
        "Sends an email through SendGrid, optionally with files attached. The From address and the domains you " +
        `may send to are set by ${fileName} files, not by you. Leave "to" empty to send to the configured default ` +
        "recipient. Pass attachments as file paths; the server reads and encodes them. Use dryRun to check a " +
        "message against the rules without sending it.",
      inputSchema: {
        subject: z.string().min(1).max(500).describe("Subject line."),
        body: z.string().describe("Message body. Plain text unless isHtml is true."),
        isHtml: z.boolean().optional().describe("Send the body as HTML instead of plain text."),
        to: z
          .union([z.email(), z.array(z.email()).min(1).max(50)])
          .optional()
          .describe("Recipient address or addresses. Omit to use defaultTo from the config file."),
        attachments: z
          .array(z.string().min(1))
          .max(20)
          .optional()
          .describe("Paths of files to attach, absolute or relative to workingDirectory."),
        workingDirectory: workingDirectoryParam,
        dryRun: z.boolean().optional().describe("Check everything and report what would be sent, without sending."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async (args) =>
      run(async () => {
        const start = await startDirectory(args.workingDirectory);
        const cfg = await resolve(start);

        if (cfg.files.length === 0 || !cfg.scopeDirectory) {
          return fail(`No ${fileName} found in ${cfg.startDirectory} or any parent up to ${cfg.stopDirectory}.`);
        }
        if (!cfg.from) return fail(`None of the ${fileName} files found sets "from".\n${listFiles(cfg)}`);
        if (!cfg.allowedDomains) {
          return fail(`None of the ${fileName} files found sets "allowedDomains".\n${listFiles(cfg)}`);
        }
        if (options.ceilingError) return fail(options.ceilingError);
        if (!options.ceiling) {
          return fail(
            "MAPEK_MAIL_DOMAIN_CEILING is not set on the server, so no email can be sent. Set it to the " +
              'domains this machine may ever email (comma-separated), or to "*" to rely on the folder files alone.',
          );
        }

        const recipients = args.to === undefined ? cfg.defaultTo?.value : [args.to].flat();
        if (!recipients?.length) {
          return fail(`No recipient given and no "defaultTo" set in any ${fileName}.\n${listFiles(cfg)}`);
        }

        const checks = checkRecipients(recipients, cfg.allowedDomains.value, options.ceiling);
        const denied = checks.filter((c) => !c.allowedByFolder || !c.allowedByCeiling);
        if (denied.length) {
          const lines = denied.map((c) =>
            !c.allowedByFolder
              ? `- ${c.email}: ${c.domain} is not in allowedDomains (${cfg.allowedDomains!.file})`
              : `- ${c.email}: ${c.domain} is not allowed by the server's MAPEK_MAIL_DOMAIN_CEILING`,
          );
          return fail(`Not sent. These recipients are not allowed:\n${lines.join("\n")}`);
        }

        const attachments = await loadAttachments(args.attachments ?? [], {
          baseDirectory: cfg.startDirectory,
          scopeDirectory: cfg.scopeDirectory,
          maxTotalBytes: options.maxTotalAttachmentBytes,
        });

        const fromLabel = cfg.fromName ? `${cfg.fromName.value} <${cfg.from.value}>` : cfg.from.value;
        const attachLabel = attachments.length
          ? `${attachments.length} attachment(s), ${formatBytes(attachments.reduce((n, a) => n + a.sizeBytes, 0))}: ` +
            attachments.map((a) => a.filename).join(", ")
          : "no attachments";
        const summary = `"${args.subject}" from ${fromLabel} to ${recipients.join(", ")} with ${attachLabel}`;

        if (args.dryRun) return ok(`Dry run, nothing sent. Would send ${summary}.\n${listFiles(cfg)}`);
        if (!options.sender) return fail("SENDGRID_API_KEY is not set on the server, so email can't be sent.");

        const result = await options.sender({
          from: { email: cfg.from.value, name: cfg.fromName?.value },
          to: recipients,
          subject: args.subject,
          ...(args.isHtml ? { html: args.body } : { text: args.body }),
          attachments,
        });

        return ok(
          `Sent ${summary}. SendGrid status ${result.statusCode}` +
            (result.messageId ? `, message id ${result.messageId}.` : "."),
        );
      }),
  );

  return server;
}

function describeSettings(cfg: ResolvedFolderConfig, options: ServerOptions): string {
  const v = <T>(s: { value: T; file: string } | undefined, show: (x: T) => string) =>
    s ? `${show(s.value)}   (from ${s.file})` : "(not set)";
  const ceiling = options.ceilingError
    ? `invalid: ${options.ceilingError}`
    : options.ceiling
      ? options.ceiling.join(", ")
      : "(not set: sending is blocked)";

  return [
    `Working directory: ${cfg.startDirectory}`,
    `Searched up to:    ${cfg.stopDirectory}`,
    `From:              ${v(cfg.from, (x) => x)}`,
    `From name:         ${v(cfg.fromName, (x) => x)}`,
    `Default to:        ${v(cfg.defaultTo, (x) => x.join(", "))}`,
    `Allowed domains:   ${v(cfg.allowedDomains, (x) => x.join(", "))}`,
    `Server ceiling:    ${ceiling}`,
    `Attachments from:  ${cfg.scopeDirectory ?? "(no config file found)"}`,
    `Max attachments:   ${formatBytes(options.maxTotalAttachmentBytes)} total`,
    `SendGrid key:      ${options.sender ? "set" : "NOT set"}`,
    listFiles(cfg),
  ].join("\n");
}

function listFiles(cfg: ResolvedFolderConfig): string {
  return cfg.files.length
    ? `Config files (nearest first):\n${cfg.files.map((f) => `- ${f.path}`).join("\n")}`
    : "Config files: none found";
}

const ok = (text: string): CallToolResult => ({ content: [{ type: "text", text }] });
const fail = (text: string): CallToolResult => ({ content: [{ type: "text", text }], isError: true });

async function run(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof ConfigError || err instanceof PolicyError) return fail(err.message);
    return fail(err instanceof Error ? err.message : String(err));
  }
}
