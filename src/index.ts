#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { parseCeiling } from "./policy.js";
import { createSendGridSender } from "./sendgrid.js";
import { createServer, SERVER_NAME } from "./server.js";

// stdout carries the MCP protocol; anything human-readable goes to stderr.
const log = (msg: string) => console.error(`[${SERVER_NAME}] ${msg}`);

const apiKey = process.env.SENDGRID_API_KEY?.trim();
if (!apiKey) log("SENDGRID_API_KEY is not set; send_email will only work with dryRun.");

let ceiling: string[] | undefined;
let ceilingError: string | undefined;
try {
  ceiling = parseCeiling(process.env.MAPEK_MAIL_DOMAIN_CEILING);
  if (!ceiling) log("MAPEK_MAIL_DOMAIN_CEILING is not set; sending is blocked until it is.");
} catch (err) {
  ceilingError = (err as Error).message;
  log(ceilingError);
}

const maxMb = Number(process.env.MAPEK_MAIL_MAX_ATTACHMENT_MB ?? "20");
if (!Number.isFinite(maxMb) || maxMb <= 0) {
  log("MAPEK_MAIL_MAX_ATTACHMENT_MB must be a positive number.");
  process.exit(1);
}

const server = createServer({
  sender: apiKey ? createSendGridSender(apiKey, { baseUrl: process.env.SENDGRID_BASE_URL }) : undefined,
  ceiling,
  ceilingError,
  maxTotalAttachmentBytes: Math.floor(maxMb * 1024 * 1024),
  // Claude Code sets CLAUDE_PROJECT_DIR for the servers it launches.
  fallbackDirectory: process.env.CLAUDE_PROJECT_DIR || process.cwd(),
});

await server.connect(new StdioServerTransport());
log("ready on stdio");
