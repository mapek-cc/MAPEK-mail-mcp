# mapek-mail-mcp

An MCP server that lets a coding agent (Claude Code or any MCP client) send email through SendGrid, with
files attached by path. **Who the mail comes from and which domains it may go to are set by
`.mapek-mail.json` files on disk, not by the agent.**

## How the settings are found

When a tool runs, the server starts in the agent's working folder and walks up through each parent
folder, looking for `.mapek-mail.json`:

- If the folder is inside your home folder, the walk stops **at your home folder** (it is checked; folders above it are not).
- Otherwise the walk goes **up to the file-system root** (for example `D:\repos\...` on Windows or `/srv/...` on Linux).

Each key is taken from the **nearest** file that sets it. A file only needs the keys it wants to change
for its folder and everything below it.

```
~/.mapek-mail.json                      from, fromName, defaultTo, allowedDomains: ["mapek.cc"]
~/source/clients/forza/.mapek-mail.json allowedDomains: ["mapek.cc", "forza.com"]
~/source/clients/forza/ForzaNet/        <- agent works here: from/defaultTo come from ~, domains from forza
~/source/mapek/RelayRaven/              <- agent works here: everything comes from ~ (mapek.cc only)
```

The working folder is, in order: the tool call's `workingDirectory` argument, the client's first
`file://` root (Claude Code answers with the folder the session was started in), then
`CLAUDE_PROJECT_DIR`, then the server process's current folder.

### `.mapek-mail.json`

```json
{
  "from": "agent@mapek.cc",
  "fromName": "Mapek Agent",
  "defaultTo": "marc-andre@mapek.cc",
  "allowedDomains": ["mapek.cc", "*.mapek.cc"]
}
```

| Key | Meaning |
|---|---|
| `from` | Sender address. Must be a verified Sender Identity or on an authenticated domain in SendGrid. |
| `fromName` | Optional display name. |
| `defaultTo` | Address or list of addresses used when the agent doesn't give `to`. |
| `allowedDomains` | Recipient domains allowed for this folder and below. `mapek.cc` = exactly that domain, `*.mapek.cc` = its subdomains, `*` = any. |

Unknown keys, invalid JSON or an unreadable file are errors. The server never skips a broken file
and falls back to a parent's rules, so a typo can't loosen anything.

## The server-level ceiling (required)

A coding agent can write a `.mapek-mail.json` into its own working folder. So the server also has a
**ceiling**: the `MAPEK_MAIL_DOMAIN_CEILING` environment variable lists every domain this machine may
ever email. A recipient must be allowed by **both** the nearest `allowedDomains` and the ceiling. Folder
files decide which domains apply where; they can't add one the ceiling doesn't allow.

If the variable isn't set, the server refuses to send. Set it to `*` if you deliberately want the
folder files alone to decide.

## Attachments

The agent passes **file paths**, never base64. The server reads and encodes each file. Rules:

- Relative paths are resolved against the working folder.
- After following symlinks, every file must sit under the folder holding the **nearest** `.mapek-mail.json`.
- Never sent: anything under `.ssh`, `.aws`, `.azure`, `.gnupg`, `.kube`, `.docker`, `.git` or `.claude`,
  plus `.env` / `.env.*` (except `.example`, `.sample` and `.template`), `*.pem`, `*.key`, `*.pfx`,
  `*.p12`, `id_rsa`-style keys, `.npmrc`, `.netrc`, `.pgpass`, `.git-credentials` and `secrets.json`.
- Total size limit: `MAPEK_MAIL_MAX_ATTACHMENT_MB` (default 20). SendGrid caps a whole message at
  30 MB and base64 adds about a third, so don't raise this above about 22.

## Tools

| Tool | What it does |
|---|---|
| `send_email` | `subject`, `body`, optional `isHtml`, `to`, `attachments` (paths), `workingDirectory`, `dryRun`. Checks every rule, then sends. With `dryRun: true` it reports what would be sent and sends nothing (no API key needed). |
| `get_email_settings` | Shows the effective sender, default recipient, allowed domains and ceiling for a folder, and which file each value came from. |

## Server environment variables

| Variable | Required | Notes |
|---|---|---|
| `SENDGRID_API_KEY` | yes, to send | Use a restricted key with only the **Mail Send** permission. |
| `MAPEK_MAIL_DOMAIN_CEILING` | yes, to send | Comma-, space- or semicolon-separated domain patterns, or `*`. |
| `MAPEK_MAIL_MAX_ATTACHMENT_MB` | no | Default `20`. |
| `SENDGRID_BASE_URL` | no | Default `https://api.sendgrid.com/`. Use `https://api.eu.sendgrid.com/` for an EU subuser. |

## Install for Claude Code

Needs Node 20 or later.

```bash
npm ci
npm run build
```

Register it for all your projects (`--scope user`). Keep `--transport stdio` between the last `--env`
and the server name, or the CLI reads the name as another `KEY=value` pair:

```bash
claude mcp add --scope user \
  --env SENDGRID_API_KEY=SG.xxxxx \
  --env MAPEK_MAIL_DOMAIN_CEILING=mapek.cc,forza.com \
  --transport stdio mapek-mail \
  -- node /home/map/source/mapek/mapek-mail-mcp/dist/index.js
```

On Windows (PowerShell), use the full path to `dist\index.js`, for example
`-- node C:\source\mapek\mapek-mail-mcp\dist\index.js`.

`--env` values are stored in plain text in `~/.claude.json`, which is one more reason to use a key
limited to Mail Send.

Then put a `.mapek-mail.json` in your home folder (start from `.mapek-mail.example.json`), run
`claude`, and ask it to call `get_email_settings`.

## Development

```bash
npm test          # vitest: walk-up resolution, domain policy, attachments, tools over an in-memory MCP connection, SendGrid payload against a local fake API
npm run typecheck
npm run build
```

Layout:

```
src/index.ts        entry point: reads env, starts the stdio server
src/server.ts       tool definitions (send_email, get_email_settings)
src/config.ts       .mapek-mail.json schema and the walk-up resolver
src/policy.ts       domain patterns, ceiling, recipient checks
src/attachments.ts  path checks, secrets denylist, size limit, base64
src/sendgrid.ts     POST /v3/mail/send with fetch
```
