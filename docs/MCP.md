# MCP servers

## HTTPS setup

Use `/mcp` to add an HTTPS server URL and name, then choose Connect or Sign in.
The same provider-independent controls are available as `vivi mcp add NAME URL`,
`list`, `connect`, `login`, `logout`, and `remove`. Add saves a disabled entry;
no model or API key is needed. New HTTP servers use automatic protocol
compatibility; exact `2026-07-28` and legacy overrides are in Advanced or
`--protocol`. Existing pins are preserved; choose Automatic in Advanced to
explicitly change an existing HTTP pin.

You can also ask the agent to add an MCP URL or start guided setup. `mcp_list`
reads fresh local entries, status and configuration revision without starting a
process, refreshing metadata, signing in or making a network request. It works
in Plan. `mcp_setup` proposes one add/connect/login/logout/remove action through
the same trusted service as `/mcp` and the CLI. Each exact proposal needs fresh
human approval, including in Auto; Plan cannot run setup actions. Add saves a
disabled HTTPS entry. Connection and account-access approvals remain with you.
The agent cannot supply credentials, arbitrary headers/settings or executable,
download and installation commands. Newly connected tools are available on the
next turn. Setup is offered only when interactive human review and durable local
outcome evidence are available.

Setup evidence records accepted proposals, durable intent and confirmed effects
separately from transcript checkpoints. Cancellation or a failed cleanup cannot
hide an already saved entry, issued grant, local sign-in change or established connection. Interrupted or uncertain
setup is never resumed or replayed automatically; inspect `/mcp` before retrying.

## Local stdio setup

For local stdio servers, Advanced can add an already installed executable,
its separate arguments, working directory and explicit legacy or pinned modern
protocol. Entries start disabled every launch. Enable requires fresh human
approval showing that exact launch; Disable closes the owned process tree.
For Bun servers, use `--no-install` followed by an absolute installed JS/TS
script path and its separate arguments. Inline code and package commands are unsupported.
Windows Node servers should explicitly allow `SYSTEMROOT` (included in the minimal
profile/temp option); an empty environment can prevent Node 26.4 from starting.
Windows native stdio startup allows up to 45 seconds for cold helper readiness.
Other startup and protocol/category deadlines remain 10 seconds; each metadata
page remains bounded to 5 seconds. Cancellation requests stop immediately, with
the existing 5-second Windows cleanup bound. If native cleanup cannot be verified,
the connection remains an error and cannot restart until explicit cleanup succeeds.
The startup allowance does not resolve cold-cancellation cleanup uncertainty.
For account-independent line management, run
`node dist/launcher.js --no-tui --prompt /mcp`; no model or provider key is needed.

## Tool and resource approvals

Starting a trusted server runs its code with your OS permissions before any
tool-call approval. It can access files and network; this is not a sandbox.
Connected, ready catalogs expose bounded tool aliases and schemas to the agent.
Remote tool calls and resource reads require human approval in Manual and Auto
review; explicitly enrolled Skip permissions skips ordinary prompts only for already-connected servers. Reads use exact discovered resource URIs. Admitted scalar RFC 6570 templates can
propose one expanded absolute URI with every variable supplied as a string; the
existing human approval shows the template, exact values and expanded URI.
Unsupported templates remain metadata only. Expansion performs no I/O, URI
normalization, completion or linked reads.
Unsupported schemas are quarantined; stale catalogs and changed connections block
calls. Results are bounded, untrusted data; uncertain outcomes disable the connection
without retry. Send intent and outcomes are persisted separately from transcript
checkpoints; interrupted sessions recover the known or uncertain result without
replaying the operation. Requests cancelled before sending stay marked as not sent.

## HTTP transport

HTTP entries use an exact trusted Streamable HTTP endpoint. HTTPS is required;
unencrypted HTTP is available only for explicitly allowed literal `127.0.0.1` or
`[::1]` endpoints. URL credentials, queries, fragments and arbitrary headers are
unavailable. Legacy seven-field stdio entries remain compatible. HTTP servers
receive protocol/catalog requests only after fresh endpoint approval. Redirects,
background GET streams, automatic sign-in, stream resumption and operation replay
are disabled. Modern `2026-07-28` uses POST JSON or request-scoped SSE without
transport sessions; legacy compatibility accepts an in-memory session ID and
uses the same POST endpoint without an old separate HTTP+SSE fallback. Explicit
metadata refresh remains available. Responses are byte-bounded before SDK parsing
and cancellation aborts the request and its response stream.

Embedders may provide a trusted session-only `httpAuthorization(server)` snapshot
with `{ revision, bearerToken? }`. Tokens stay outside saved server configuration,
approval bindings, transcripts and model context; the revision must change whenever
account, issuer, scope or token changes. A changed/expired snapshot revokes the old
connection, requires fresh approval, and never replays an operation.

## Browser sign-in

HTTPS sign-in discovers protected-resource and authorization-server metadata,
selects advertised scopes, and prepares supported public client setup. One reviewed
setup approval covers the exact public registration metadata when DCR is needed,
browser sign-in, and connection to the same MCP endpoint. You still grant account
access yourself in the browser. Existing issuer-bound public clients are preferred;
a configured, validated hosted JSON client metadata document is used when supported,
then advertised DCR. There is no assumed hosted vivi client identity. Unsupported
issuers are guided to Advanced preregistration settings.

Approved public client settings and sign-in credentials can be saved in
OS-protected encrypted storage for the current profile. Restarting still needs a
fresh Connect approval; eligible credentials refresh once before connection,
without repeating browser or public-client setup. Disconnect and shutdown clear
RAM and retain saved sign-in. Sign out forgets saved tokens locally; removal or
identity changes forget the affected record. Unrelated server edits retain it.
HTTP 401/403 clears the denied saved credentials and never replays an operation
or signs in automatically. Locked/unavailable secure storage needs an explicit
session-only choice, also available with `vivi mcp login NAME --session-only`.
Local logout does not revoke issuer grants. Saving/editing configuration currently
disconnects all launch-owned MCP connections; the menu discloses affected servers.
Fixture validation does not establish live provider/callback acceptance. Review
provider permissions, expiry and spending limits before granting access; a cap is
not permission to spend. See [OAuth setup details](MCP_OAUTH_SESSION.md) and
[saved sign-in details](MCP_OAUTH_PERSISTENCE.md).
Credential environment values, repository auto-discovery, package installation
and automatic reconnects remain unsupported.

## Windows requirements

Windows requires Windows 10+/Server 2016+ and built-in Windows PowerShell
FullLanguage for owned Job Object cleanup.
