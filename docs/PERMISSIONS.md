# Permissions

Manual is the first-launch default. Use `/mode` to choose Manual, Auto review, Skip permissions or Plan. See [workspace tools and commands](WORKSPACE_TOOLS.md) and [MCP servers](MCP.md) for tool-specific behavior.

## Plan mode

Plan is a read-only task policy, separate from Manual/Auto approval. It advertises
and dispatches only enabled local reads: informational clarification, arithmetic, current time, session-note
reads, memory listing, skill listing/reading, credential-free local MCP status,
and bounded workspace reads/searches.
Existing feature opt-ins, model tool support, secret screening and read permissions
still apply. Workspace/note/memory mutations, every unsandboxed command, public URL
GETs, feature setting changes, MCP setup changes and remote calls/resources, and imported extensions are unavailable, even if described
as read-only. The assistant describes its plan in a normal response and stays in
Plan until you explicitly change mode. Switching does not execute old proposals.
Choosing Auto from Plan switches to execution once an available reviewer is selected.
Cancelling reviewer setup or an unavailable reviewer keeps Plan active.
Plan does not mean zero filesystem writes: normal conversation checkpoints,
transcripts, local store locks/recovery and shutdown bookkeeping still run. Explicit
host controls such as session renaming and memory management keep their existing
review rules. New and resumed conversations restore your saved mode, as do new launches.
Model and reasoning-effort changes keep your selected mode. Each host still applies
its current account, workspace, tool and trust checks.

## Optional Auto review

Manual is the initial default. Your last selected mode (Manual, Auto, Skip permissions
or Plan) is saved for future conversations and launches. `/reviewer` or first-time
Auto setup saves your OpenAI/OpenRouter reviewer independently of the chat provider.
The configured environment or OS credential-store key is reused automatically; keys
chosen for one launch only must be provided again after exiting.
DeepSeek and ChatGPT OAuth are not decision backends; ChatGPT Auto requires a separately configured API reviewer credential. Account changes revoke the current host’s unattended authority. Changing the reviewer while Auto is active keeps Auto enabled with the new reviewer.
`/mode` opens the current conversation's mode choice. Choosing Auto review enables
it immediately, with a brief status message and no additional confirmation.
Shift+Tab and `/mode cycle` switch modes directly, and `--approval-mode auto`
enables Auto at launch on an interactive terminal. Piped, headless and unavailable
approval surfaces stay Manual, even with that flag. Use `/mode` again
to return to Manual. Mode and reviewer choices are saved in app preferences.
Resuming a transcript uses the current preferences; transcripts never grant approval
authority or restore old tool actions. `--approval-mode manual` overrides a saved
Auto or Skip choice and becomes the new remembered mode on an interactive launch.
Replacing an API key revokes enrollment immediately, including if the subsequent
model picker is cancelled; start a new conversation before enrolling again.

Auto assesses the exact action in the context of the current request. Routine
intermediate steps can qualify without the user spelling out a tool name or command.
Eligible actions include shell launches, workspace and memory changes, skill saves,
connected MCP operations, and web requests. Existing capability gates apply.
Explicit management controls such as MCP setup and sign-in keep their own approval
paths. Each tool still checks that its prepared action is current before execution.

The review sends the exact current user request, tool arguments and prepared
before/after changed text, workspace-relative paths and full-file hashes, resolved
command executable and arguments, connected MCP operation details, or exact web
request details. The selected reviewer receives this data through OpenAI
`gpt-6-luna`, or OpenRouter routed to TypeSafe `typesafe/jev-1.13`. It uses only
that account’s configured key, with no copied credential store, account discovery,
cross-provider fallback or live model selection. Enabling Auto allows this bounded
request/proposal text to be sent to those recipients for decision review, including
eligible agent proposals you did not request, to assess whether you authorized
the exact change. It may contain personal or sensitive information
about you or others. Known credentials are excluded; content recognized as
sensitive stays Manual and is not sent to the decision provider. This lexical
filter cannot reliably identify every private detail. Keep Manual if you do not
want potentially private text shared. A conversation or provider/account change
disables Auto; this product setting is not global permission
to transmit credentials or unrelated content. This adds API charges. Review
is limited to sixteen calls per turn, an eight-second deadline and 16 KiB for the
full decision request. Larger exact evidence stays Manual without truncation;
there is no hard prepaid USD cost guarantee. Returned review usage and any
reported cost are recorded separately from chat/session usage.

The versioned host heuristics require **every** check to meet the selected
reviewer's threshold: **99.5% for OpenAI** and **99.9% for OpenRouter** by default.
`/auto-threshold` opens the full-screen threshold picker (also in `/settings`);
in line mode it shows the current reviewer threshold and usage.
`/auto-threshold 95` saves a 95% override for the selected reviewer;
`/auto-threshold default` removes that reviewer's override and restores its
conservative default without changing the other reviewer. The picker offers
Default, 90%, 95%, 99%, and Custom. Custom values are **90–100% inclusive, in
0.1 percentage-point steps** (for example `99.5`); a 100% cutoff requires an
estimate of exactly 1 for every check. These nonsecret settings persist across
launches and apply in both the full-screen and line interfaces, but never
restore Auto enrollment. Changes require an idle interactive conversation,
revoke existing Auto enrollment, and require selecting Auto again with `/mode`.

Lower thresholds allow more uncertain proposals. The 90% minimum is a product
input bound, **not a validated safety floor**. These thresholds are uncalibrated
and do not establish comparable behavior between providers. Model estimates
can be wrong and do not prove authorization. Any check at or below `0.05`
still recommends rejection; changing the allow threshold never changes this
fixed rejection cutoff, host blocks, sensitive-data handling, or human-only actions.
Full-screen approvals show the exact action followed by the reviewer’s
recommendation and one bar per scored requirement. The transcript keeps a compact
summary with a bar for the lowest estimate and values for the other checks. The
pass threshold applies to each check. Privacy screening and unavailable reviews
show an explanation in place of scores. Audit metadata retains the effective
threshold used for a decision.
A model rejection may still be reviewed by a human when host policy allows it.
For inconclusive scores, Auto gives the agent the failed checks and their scores
after the first two deferred proposals in a turn. The agent can use the feedback
to propose a revised action. A third inconclusive proposal goes to human review.
Submitting the same deferred proposal again uses the earlier assessment and
counts toward the limit. Explicit reviewer rejections, privacy blocks and
unavailable reviews use the ordinary approval path. Stale or cancelled proposals
cannot commit. The UI shows each request for revision and the eventual decision.
If OpenAI returns an invalid response, Vivi can retry that review once per turn
within the same deadline and call budget. A persistent failure shows the HTTP
status, response type, and OpenAI request ID when available.

The terminal labels approvals, denials, and requests for human review separately
from tool results. A command approval covers the launch proposal. The process
status and any observed outcomes appear in its tool card. See [reviewed commands](WORKSPACE_TOOLS.md#reviewed-commands).

## Skip permissions

Use `/mode` → **Skip permissions**, `/mode skip`, or `--approval-mode skip` in
a live interactive terminal. Selection enables it directly, without a second confirmation.
Your choice is remembered across new conversations, resumes and launches, alongside the other modes. It skips ordinary
prompts without human **or AI** review for eligible, host-prepared local changes,
public/paid web requests, trusted commands and already-connected MCP operations.

Hard denials, path/workspace and known-secret checks, validation, cancellation and
session/account/trust boundaries remain. Skill installation, MCP setup/connect/sign-in
and credential/trust administration still require human action. Account/workspace/trust
changes revoke enrollment. Unsandboxed commands still run as your OS user and can act
outside the workspace or read credential files; Skip neither grants OS privileges nor
adds a sandbox. Shift+Tab cycles Manual → Auto → Skip permissions → Plan.
The saved Skip mode restores without another confirmation on an interactive launch.

## Tool completion and effects

Tool cards keep completion separate from effects. Reserved local reads have an observed local outcome. A workspace, note, memory or installed-skill write is confirmed only after its owned commit receipt; a later cancellation or durability warning cannot turn a published write into a failed save. A denied or cancelled request before its effect boundary is shown as not attempted. A failure after commit admission remains uncertain unless publication was observed.

Command cards report the observed process lifecycle. A running process is not a completed command; a zero exit code confirms process completion, while arbitrary file and network effects remain unknown. MCP success confirms the protocol response, not an intended third-party change. Local MCP configuration changes can have confirmed host receipts; incomplete setup retains known effects in the details and leaves the overall effects uncertain. Public URL cards distinguish retrieval status, HTTP transmission, and possible DNS/TLS metadata disclosure. Failure before any network operation differs from a request that may have reached a server.

Imported extension results confirm only that their executor returned or failed. Claims inside result JSON cannot establish effects, approval or permission. Historical result bodies alone never acquire new receipts. Exact current-run call, occurrence, arguments and canonical result binding is required for live and saved outcomes; cold replay restores saved evidence without executing tools. If evidence persistence fails, replay keeps the uncertainty visible. Skill saving receives a local-mutation policy only when its separate human-reviewed capability is enabled; outcome reporting grants no save authority.

The registration coverage test inventories every enabled owned pack, conditional MCP resource tools, dynamic MCP aliases, Plan mode and disabled tools. Adding an owned tool without an explicit outcome policy fails registration instead of silently inheriting a generic success label.

Each CLI turn owns its shared extension registrations and cancellation listeners.
Closing a turn seals dispatch and awaits admitted checkpoints and resource drains;
MCP connections stay launch-owned. Trusted imports grant no extra permissions.
