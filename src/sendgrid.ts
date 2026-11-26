import type { LoadedAttachment } from "./attachments.js";

export interface OutgoingEmail {
  from: { email: string; name?: string };
  to: string[];
  subject: string;
  text?: string;
  html?: string;
  attachments: LoadedAttachment[];
}

export interface SendResult {
  statusCode: number;
  messageId?: string;
}

/** Abstraction over the mail API so the tools can be tested without sending anything. */
export type MailSender = (email: OutgoingEmail) => Promise<SendResult>;

export interface SendGridOptions {
  /** Defaults to https://api.sendgrid.com/. Use https://api.eu.sendgrid.com/ for EU subusers, or a local URL in tests. */
  baseUrl?: string;
  timeoutMs?: number;
}

/** Sends through the SendGrid v3 Mail Send API (POST /v3/mail/send) with Node's built-in fetch. */
export function createSendGridSender(apiKey: string, options: SendGridOptions = {}): MailSender {
  const endpoint = new URL("v3/mail/send", options.baseUrl ?? "https://api.sendgrid.com/");
  const timeoutMs = options.timeoutMs ?? 30_000;

  return async (email) => {
    const content =
      email.html !== undefined
        ? { type: "text/html", value: email.html }
        : { type: "text/plain", value: email.text ?? "" };

    const payload = {
      personalizations: [{ to: email.to.map((address) => ({ email: address })) }],
      from: email.from.name ? { email: email.from.email, name: email.from.name } : { email: email.from.email },
      subject: email.subject,
      content: [content],
      ...(email.attachments.length && {
        attachments: email.attachments.map((a) => ({
          content: a.content,
          filename: a.filename,
          type: a.type,
          disposition: "attachment",
        })),
      }),
    };

    let response: Response;
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new Error(`Could not reach SendGrid at ${endpoint.origin}: ${(err as Error).message}`);
    }

    if (!response.ok) {
      throw new Error(`SendGrid rejected the message (HTTP ${response.status}): ${await errorDetails(response)}`);
    }
    return { statusCode: response.status, messageId: response.headers.get("x-message-id") ?? undefined };
  };
}

async function errorDetails(response: Response): Promise<string> {
  const raw = await response.text().catch(() => "");
  try {
    const body = JSON.parse(raw) as { errors?: { message?: string; field?: string | null }[] };
    const details = body.errors
      ?.map((e) => (e.field ? `${e.field}: ${e.message}` : e.message))
      .filter(Boolean)
      .join("; ");
    if (details) return details;
  } catch {
    // not JSON; fall through
  }
  return raw.trim().slice(0, 500) || response.statusText || "no details";
}
