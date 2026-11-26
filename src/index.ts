#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createSendGridSender } from "./sendgrid.js";
import { createServer, SERVER_NAME } from "./server.js";

// stdout carries the MCP protocol; anything human-readable goes to stderr.
const log = (msg: string) => console.error(`[${SERVER_NAME}] ${msg}`);

const apiKey = process.env.SENDGRID_API_KEY?.trim();
if (!apiKey) log("SENDGRID_API_KEY is not set; send_email will only work with dryRun.");

if (process.env.MAPEK_MAIL_DOMAIN_CEILING !== undefined) {
  log(
    "MAPEK_MAIL_DOMAIN_CEILING is no longer used and is ignored: allowedDomains in ~/.mapek-mail.json is now " +
      "the master list. You can remove it from the server's registration.",
  );
}

const maxMb = Number(process.env.MAPEK_MAIL_MAX_ATTACHMENT_MB ?? "20");
if (!Number.isFinite(maxMb) || maxMb <= 0) {
  log("MAPEK_MAIL_MAX_ATTACHMENT_MB must be a positive number.");
  process.exit(1);
}

const server = createServer({
  sender: apiKey ? createSendGridSender(apiKey, { baseUrl: process.env.SENDGRID_BASE_URL }) : undefined,
  maxTotalAttachmentBytes: Math.floor(maxMb * 1024 * 1024),
  // Claude Code sets CLAUDE_PROJECT_DIR for the servers it launches.
  fallbackDirectory: process.env.CLAUDE_PROJECT_DIR || process.cwd(),
});

await server.connect(new StdioServerTransport());
log("ready on stdio");
