import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSendGridSender } from "../src/sendgrid.js";

// A local stand-in for api.sendgrid.com, so the real @sendgrid/mail request is exercised.
let server: http.Server;
let requests: { url?: string; auth?: string; body: any }[] = [];
let reply: { status: number; body: unknown } = { status: 202, body: "" };
let baseUrl = "";

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      requests.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(raw) });
      res.writeHead(reply.status, { "content-type": "application/json", "x-message-id": "local-1" });
      res.end(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}/`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("createSendGridSender", () => {
  it("posts a v3 mail/send payload with attachments", async () => {
    requests = [];
    reply = { status: 202, body: "" };
    const send = createSendGridSender("SG.test-key", { baseUrl });

    const result = await send({
      from: { email: "agent@mapek.cc", name: "Mapek Agent" },
      to: ["map@mapek.cc"],
      subject: "Report",
      text: "See attached.",
      attachments: [
        { path: "/x/report.csv", filename: "report.csv", type: "text/csv", sizeBytes: 3, content: "YSxi" },
      ],
    });

    expect(result).toEqual({ statusCode: 202, messageId: "local-1" });
    expect(requests).toHaveLength(1);
    const req = requests[0]!;
    expect(req.url).toBe("/v3/mail/send");
    expect(req.auth).toBe("Bearer SG.test-key");
    expect(req.body.from).toEqual({ email: "agent@mapek.cc", name: "Mapek Agent" });
    expect(req.body.subject).toBe("Report");
    expect(req.body.personalizations[0].to).toEqual([{ email: "map@mapek.cc" }]);
    expect(req.body.content).toEqual([{ type: "text/plain", value: "See attached." }]);
    expect(req.body.attachments).toEqual([
      { content: "YSxi", filename: "report.csv", type: "text/csv", disposition: "attachment" },
    ]);
  });

  it("turns SendGrid errors into a readable message", async () => {
    reply = { status: 403, body: { errors: [{ message: "The from address does not match a verified Sender Identity.", field: "from" }] } };
    const send = createSendGridSender("SG.test-key", { baseUrl });
    await expect(
      send({ from: { email: "nobody@mapek.cc" }, to: ["map@mapek.cc"], subject: "s", text: "b", attachments: [] }),
    ).rejects.toThrow("SendGrid rejected the message (HTTP 403): from: The from address does not match a verified Sender Identity.");
  });
});
