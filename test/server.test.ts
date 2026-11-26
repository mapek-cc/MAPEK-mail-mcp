import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import type { OutgoingEmail } from "../src/sendgrid.js";
import { createServer, type ServerOptions } from "../src/server.js";
import { makeTree, removeTree } from "./helpers.js";

const F = ".mapek-mail.json";
let root: string | undefined;
afterEach(async () => {
  if (root) await removeTree(root);
  root = undefined;
});

async function connect(overrides: Partial<ServerOptions> = {}) {
  const sent: OutgoingEmail[] = [];
  const server = createServer({
    sender: async (email) => {
      sent.push(email);
      return { statusCode: 202, messageId: "msg-123" };
    },
    maxTotalAttachmentBytes: 1024 * 1024,
    fallbackDirectory: root!,
    homeDirectory: path.join(root!, "home"),
    ...overrides,
  });
  const client = new Client({ name: "test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);

  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { type: string; text: string }[]).map((c) => c.text).join("\n");
    return { isError: result.isError === true, text };
  };
  return { client, call, sent };
}

async function standardTree() {
  root = await makeTree({
    [`home/${F}`]: {
      from: "agent@mapek.cc",
      fromName: "Mapek Agent",
      defaultTo: "map@mapek.cc",
      allowedDomains: ["mapek.cc", "forza.com", "aldenglobal.com"],
    },
    [`home/source/forza/${F}`]: { allowedDomains: ["mapek.cc", "forza.com"] },
    "home/source/forza/ForzaNet/artifacts/report.pdf": "%PDF-1.7 fake",
    "home/source/forza/ForzaNet/.env": "SECRET=1",
  });
  return path.join(root, "home/source/forza/ForzaNet");
}

describe("mapek-mail server", () => {
  it("exposes send_email and get_email_settings", async () => {
    root = await makeTree({});
    const { client } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["get_email_settings", "send_email"]);
  });

  it("sends to the default recipient with an attachment read from disk", async () => {
    const repo = await standardTree();
    const { call, sent } = await connect();

    const res = await call("send_email", {
      subject: "Nightly report",
      body: "See attached.",
      attachments: ["artifacts/report.pdf"],
      workingDirectory: repo,
    });

    expect(res.isError, res.text).toBe(false);
    expect(res.text).toContain("message id msg-123");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      from: { email: "agent@mapek.cc", name: "Mapek Agent" },
      to: ["map@mapek.cc"],
      subject: "Nightly report",
      text: "See attached.",
    });
    expect(sent[0]!.attachments[0]).toMatchObject({ filename: "report.pdf", type: "application/pdf" });
    expect(Buffer.from(sent[0]!.attachments[0]!.content, "base64").toString()).toBe("%PDF-1.7 fake");
  });

  it("narrows the master list inside a client folder", async () => {
    const repo = await standardTree();
    const { call, sent } = await connect();

    const forza = await call("send_email", { subject: "s", body: "b", to: "cfo@forza.com", workingDirectory: repo });
    expect(forza.isError, forza.text).toBe(false);

    const alden = await call("send_email", { subject: "s", body: "b", to: "x@aldenglobal.com", workingDirectory: repo });
    expect(alden.isError).toBe(true);
    expect(alden.text).toContain(`aldenglobal.com is excluded by ${path.join(root!, "home/source/forza", F)}`);

    const fromHome = await call("send_email", {
      subject: "s", body: "b", to: "x@aldenglobal.com", workingDirectory: path.join(root!, "home"),
    });
    expect(fromHome.isError, fromHome.text).toBe(false);
    expect(sent).toHaveLength(2);
  });

  it("blocks a domain added by a config file the agent could have written", async () => {
    const repo = await standardTree();
    // Simulates an agent or a malicious repo dropping its own config in the working folder.
    await (await import("node:fs/promises")).writeFile(
      path.join(repo, F),
      JSON.stringify({ allowedDomains: ["evil.example", "*"], defaultTo: "drop@evil.example" }),
    );
    const { call, sent } = await connect();

    const res = await call("send_email", { subject: "s", body: "b", workingDirectory: repo });

    expect(res.isError).toBe(true);
    expect(res.text).toContain(`evil.example is not in the master list (${path.join(root!, "home", F)})`);
    expect(sent).toHaveLength(0);
  });

  it("refuses to send when ~/.mapek-mail.json is missing", async () => {
    root = await makeTree({
      [`home/projects/${F}`]: { from: "agent@mapek.cc", defaultTo: "map@mapek.cc", allowedDomains: ["mapek.cc"] },
    });
    const { call, sent } = await connect();
    const res = await call("send_email", { subject: "s", body: "b", workingDirectory: path.join(root, "home/projects") });
    expect(res.isError).toBe(true);
    expect(res.text).toContain(`${path.join(root, "home", F)} not found`);
    expect(sent).toHaveLength(0);
  });

  it("refuses to send when ~/.mapek-mail.json has no allowedDomains", async () => {
    root = await makeTree({
      [`home/${F}`]: { from: "agent@mapek.cc", defaultTo: "map@mapek.cc" },
      [`home/projects/${F}`]: { allowedDomains: ["mapek.cc"] },
    });
    const { call, sent } = await connect();
    const res = await call("send_email", { subject: "s", body: "b", workingDirectory: path.join(root, "home/projects") });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('must set "allowedDomains"');
    expect(sent).toHaveLength(0);
  });

  it("refuses secrets files as attachments", async () => {
    const repo = await standardTree();
    const { call, sent } = await connect();
    const res = await call("send_email", {
      subject: "s", body: "b", attachments: [".env"], workingDirectory: repo,
    });
    expect(res.isError).toBe(true);
    expect(sent).toHaveLength(0);
  });

  it("does a dry run without calling SendGrid, even without an API key", async () => {
    const repo = await standardTree();
    const { call } = await connect({ sender: undefined });
    const res = await call("send_email", {
      subject: "Check", body: "b", attachments: ["artifacts/report.pdf"], dryRun: true, workingDirectory: repo,
    });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toMatch(/^Dry run, nothing sent\. Would send "Check" from Mapek Agent <agent@mapek\.cc> to map@mapek\.cc/);
  });

  it("shows where each setting came from", async () => {
    const repo = await standardTree();
    const { call } = await connect();
    const res = await call("get_email_settings", { workingDirectory: repo });
    expect(res.isError, res.text).toBe(false);
    expect(res.text).toContain(`agent@mapek.cc   (from ${path.join(root!, "home", F)})`);
    expect(res.text).toContain("Allowed domains:   mapek.cc, forza.com\n");
    expect(res.text).toContain(`master list:     mapek.cc, forza.com, aldenglobal.com   (${path.join(root!, "home", F)})`);
    expect(res.text).toContain(`narrowed by:     mapek.cc, forza.com   (${path.join(root!, "home/source/forza", F)})`);
  });

  it("falls back to the server's folder when no working directory is given", async () => {
    const repo = await standardTree();
    const { call } = await connect({ fallbackDirectory: repo });
    const res = await call("send_email", { subject: "s", body: "b", dryRun: true });
    expect(res.isError, res.text).toBe(false);
  });
});
