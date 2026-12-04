# Workspace tools and commands

## Workspace tools

The CLI uses the current working directory where you launch vivi as its selected
workspace. Use `--workspace PATH` to choose another folder, or `--no-workspace` to
disable workspace access for that launch. These flags cannot be combined. Relative
paths are resolved from the launch directory, not the installed CLI or private
profile folder. The selected folder is shown at startup in both interfaces.
The full-screen header keeps it visible through conversation changes, using `~`
for the home directory and shortening long paths. Compact terminals and question
dialogs hide that row to preserve input space. Use `/session` in the full-screen
UI to see the full canonical folder.
Its root is never saved as a preference or restored from a session; a resumed
conversation uses the current launch’s folder. The model cannot select or switch
folders. For an unverified model, also declare its tool support with `--tools`;
`--no-tools` always omits these tools.

```sh
bun dist/launcher.js --workspace ./my-project
node dist/launcher.js --no-tui --model YOUR_MODEL --tools --workspace ./my-project
bun dist/launcher.js --no-workspace
```

The assistant can list files, match file paths with `workspace_glob`, read UTF-8 text, and search literal text. Reads may be
sent to your selected provider and saved in the local conversation transcript.
Choose a folder whose contents you are comfortable sharing. File names and contents
are treated as untrusted data. Text creation and precise edits require host review.
Commands need separate trust as described below. Reviewed workspace tools also
support individual text-file deletion, move/rename and directory creation. They do
not grant network tools, plugin discovery or permanent folder trust.

The default applies to CLI launches only. Library users of `CliHost` must still
explicitly open and pass a `ReadOnlyWorkspace`; importing or constructing a host
does not grant access to the application’s working directory.

Root and nested `.gitignore` files apply to all workspace tools, including direct reads.
Symlinks, multi-link files, repository internals, common credential locations,
`.env`/`.env.*`, key files, `node_modules`, and `.cache` are unavailable. Ignore rules
cannot override these exclusions. The active CLI state folder is also excluded,
including a custom `--session-dir` inside the project. Ordinary config such as `package.json` and
`tsconfig.json` remains readable. This policy cannot identify every secret: move
sensitive files outside the selected folder or exclude them with `.gitignore`.

`workspace_create_text` proposes one new UTF-8 file; it never overwrites an existing
entry or creates parent folders. `workspace_edit_text` replaces one unique literal
`before` target with `after`. First read the file and use its returned `revision`
(the SHA-256 of all raw bytes) as `expectedRevision`; stale or ambiguous edits fail.
BOM, line endings and every byte outside the replacement are preserved. Files are
bounded at 256 KiB and the complete JSON-quoted unified review diff at 48 KiB.
Larger diffs are refused; exact Auto requests above 16 KiB stay Manual without
truncation. Manual shows the diff and asks each time; piped/headless writes are denied.

`workspace_delete_file` deletes one UTF-8 text file, and `workspace_move_file` moves
or renames one to an absent destination inside the workspace. Both require the
latest `workspace_read` SHA-256 revision and files no larger than 256 KiB. Deletion
also requires a complete review diff within 48 KiB. Directory moves and recursive
deletion are unavailable. `workspace_mkdir` creates one absent directory; parent
folders must already exist. Manual asks before changing files. Auto assesses each exact proposal for risk. Skip permissions retains ordinary host checks.
Both move endpoints follow workspace policy and project guidance. Moves create an
exclusive destination copy, verify bytes, then remove the source. An interrupted
move can leave both paths; a partial result identifies this and requires inspection
before retrying. No existing destination is overwritten.

Text creation/edit publication uses an exclusive temporary sibling `.vivi-stage-*.tmp`, then exclusive
hard-link creation or replacement rename. Staging is cleaned up; no persistent
backup is retained. Creation fails closed if the filesystem cannot create hard links.
An uncertain outcome requires reading the file before retrying. These are ordinary
workspace checks, not hostile-filesystem containment or compare-and-swap guarantees;
portable Windows directory crash durability is not claimed.

`workspace_glob` matches file names without reading contents. Its pattern is relative
to its optional `path`, with forward slashes and case-sensitive matching on every OS.
Use `*`, `?`, or standalone `**`, such as `**/*test*.ts`; escapes, double quotes,
negation, brackets, braces, extglobs and regex are unavailable. Dotfiles follow the same exclusions.
It defaults to depth 8 and 50 results; returned paths stay workspace-relative.

Output is bounded: listings and globs have at most 100 entries; literal searches at most 50
matches; reads return up to 8 KiB from text files no larger than 256 KiB. Traversal
is at most 8 levels per call and stops after 1,000 entries, 200 search/glob files, 2 MiB
of searched text, or 10 seconds. `truncated: true` means the result is incomplete,
including deeper directories not visited. Escape/Ctrl+C cancels a running turn.

`workspace_list` includes file `sizeBytes` and ISO `modifiedAt` timestamps.
`scannedEntries` counts examined directory entries, including excluded entries and
lookahead used to detect truncation; it can exceed returned results. `scannedFiles`
counts eligible files examined. `scannedBytes` counts scanned file content bytes,
so metadata-only listings report zero.

The read-only `session_status` tool exposes the current provider, model, reasoning,
task mode, approval mode and effective request context usage, including in Plan.
Unknown context is `null`; token estimates retain their estimated flag. It works
independently of session notes and does not change permissions or settings.

Paths are workspace-relative, with forward slashes. Parent traversal, drive/UNC
paths, ambiguous Windows components, and link aliases are refused. The host checks
canonical paths and file identities and withholds results when it detects concurrent
changes. This is not an OS sandbox against hostile programs changing the tree;
use a project folder you control. Exact policy and verification limits are in
[RELEASING.md](../RELEASING.md#read-only-workspace-policy).

## Project instructions

The host loads scoped `AGENTS.md` guidance from the selected workspace, never its
parents. User instructions, permissions and required reviews still take precedence.
Use `/instructions` for status, `reload` to refresh or `disable` for this launch.
See [project instructions and image input](PROJECT_INPUTS.md) for details.

## Workspace images

Mention an image path to let the agent inspect it with `workspace_read_image` when the model supports vision. The full-screen composer also supports [pasted images](TERMINAL.md#clipboard-and-image-previews).

## Reviewed commands

Command proposals are available from startup with a selected workspace, supported
tools and an interactive approval surface. The first exact `command_start` approval
includes the unsandboxed-execution disclosure; there is no separate enablement
approval. Manual asks for each process launch. Auto sends each exact agent-proposed launch, including restarts, to the configured reviewer.
Explicitly enrolled Skip permissions skips that ordinary prompt, not command validation.
`/commands off` or `--disable-commands` disables proposals; `/commands on` restores
them for this launch/session. Execution permission is never saved or restored
from history. Piped/headless input cannot approve a process.

For file inspection within the workspace, vivi prefers `workspace_list`,
`workspace_read`, `workspace_glob` and `workspace_search`. In Auto, the reviewer can
approve routine shell reads, including PowerShell pipelines and reads of a project
the user named outside the working directory. The reviewer sees the resolved
executable, exact arguments, working directory and runtime limits. Shell commands
run as the current OS user and can act outside the workspace.

The approval shows the resolved executable, exact argv array, resolved working
directory, and foreground timeout or background lifetime. `/commands` shows the
full disclosure about unsandboxed execution and environment handling. Execution uses
`shell:false`; to use shell syntax, explicitly request a shell executable and its
arguments. Ordinary commands stay foreground/turn-scoped: `command_poll` reads
bounded output and `command_stop` halts the process tree; turn completion or
cancellation stops them. Output is untrusted and may be sent to your provider and
saved in history.

For noninteractive dev servers/watchers, explicitly request `command_start` with
`background:true`. Approval identifies this longer lifetime. The CLI owns these
jobs independently of model history: they survive completed/cancelled turns and
context compaction, and the agent receives a fresh current-job snapshot. Use
`command_list`, `command_logs`, `command_stop` and `command_restart`, or
`/processes`, `/processes logs ID`, `/processes stop ID`, `/processes restart ID`
and `/processes stop-all`. Restart verifies old-tree cleanup first and requires
fresh command admission under the current mode; it never automatically retries or revives a job.
The compact process bar has independent Next, Stop and Stop All controls; F6
stops its selected job and F7 stops all jobs, even during inference or a dialog.
Line mode supports the same commands and F6/F7 (F6 targets the latest active job).
These cleanup controls do not cancel inference or consume the composer draft.

Background log tails are byte-capped and mark older output as truncated; noisy
servers are not killed just for producing lifetime output. No interactive stdin
or PTY is provided. `!` remains an explicitly approved one-shot foreground shell
command. Leaving the owning session, changing command trust/account, or normal
CLI shutdown stops background jobs. Unconfirmed cleanup remains visible and
blocks restart; inspect it instead of starting a replacement. IDs are opaque and
valid only in this CLI launch/session, never raw PIDs or saved execution authority.
There is no cross-launch persistence or automatic restart. Abrupt host termination
such as SIGKILL, escaped POSIX descendants and external services are outside the
normal cleanup guarantee.

This is **unsandboxed**: commands have your OS account’s file and network access,
including outside cwd. The fixed minimal environment excludes saved provider keys,
but it does not prevent reading credential files. Only approve commands you trust.
Cleanup covers inherited POSIX process groups and Windows Job Object descendants;
commands deliberately escaping those boundaries or using external services remain
outside that guarantee. Windows needs Windows 10+/Server 2016+ and built-in
PowerShell FullLanguage; unsupported or locked-down native setup fails before execution.
Windows argv uses standard C-runtime/managed parsing. `cmd.exe`, `command.com`,
and `.bat`/`.cmd` files are unsupported; explicit PowerShell is supported.
Windows PowerShell 5.1 may take tens of seconds preparing built-in modules on first
use and emit progress on stderr. That output is preserved; request an explicit
`timeoutMs` when needed (30 seconds by default, maximum 5 minutes).

## User shell commands

Start a submitted message with `!` to run the remaining text as a shell script,
then let the agent continue from its actual output and exit status. **Send approves
that exact unsandboxed command**; there is no second confirmation. Agent-proposed
`command_start` uses the active permission mode for each launch.
The composer marks shell input before submission. A busy `!` waits until the
current turn and its cleanup finish; queued commands run in FIFO order. Interrupt
& send cancels the current turn first. Ordinary Escape/Ctrl-C stops the active
command/turn and retains unstarted queued input; `/queue clear` removes it.
Entering Plan or disabling commands revokes unstarted queued shell commands.

This requires a selected workspace, enabled command tools and an interactive
terminal in Execute mode. The script starts in that workspace and uses `/bin/sh -c`
on Linux/macOS or explicit profile-free Windows PowerShell on Windows, **not**
necessarily your login shell. Quoting, pipes, redirects and multiline scripts are
passed intact (up to 4 KiB); no whitespace splitting is performed. In line mode,
each submitted line is one script. Shell processes have closed stdin, so interactive
editors, password prompts and background sessions are unsupported. Each command
gets a fresh shell and the existing minimal command environment; `cd`/`export` do
not change later commands or the CLI's selected workspace.

Commands use the existing hard timeout (30 seconds by default, at most 5 minutes)
and 1 MiB total-output stop limit. Their agent context retains at most 24 KiB of
output, with explicit truncation and a further encoded-message bound. Output is
untrusted data and is saved locally and sent to the selected provider. Known
credentials are blocked in scripts and screened in output, but this is not a
sandbox or a guarantee that arbitrary output contains no secrets. A successful
shell exit does not verify file changes or remote effects.

Normal cancellation waits for process cleanup and saves the observed outcome.
Provider/checkpoint failures retain only inert outcome context, never an executable
retry. Resuming a saved session never runs `!` text. Abrupt termination or a crash
before the outcome checkpoint can lose that command's transcript observation;
it never causes automatic replay. Check external effects before manually retrying.

## Instruction-only Agent Skills

`/skills` lists and inspects standard SKILL.md documents, prepares creator requests
in the composer, and enables or disables skills for this launch. Existing
`<session-dir>/agent-skills/<name>/SKILL.md` folders and up to eight explicit
`--skills-dir PATH` roots remain read-only. No workspace, home, ancestor, or community
discovery is performed. `--no-skills` disables skills. Metadata goes to the selected
provider; instructions and imported UTF-8 text resources load progressively through
`list_skills` and `read_skill`, without running scripts.

The bundled read-only `skill-creator` can draft an instruction-only skill, then propose
`save_skill`. Interactive Execute mode shows the exact before/after SKILL.md source,
canonical name and SHA-256 revisions for exact review. Auto assesses the proposed
skill for risk. Manual and Skip permissions ask for a human decision.
Plan, noninteractive launches and models without tools cannot save. A successful save
becomes discoverable on the next turn; the current turn keeps its fixed catalog.

Reviewed creation and replacement store exact standard SKILL.md source in
`<session-dir>/installed-skills/skills.sqlite`, using Node/Bun's built-in SQLite driver.
The database holds instruction text, canonical names, exact-source revisions and immutable
commit receipts. No scripts, resources or binary assets are installed. Legacy folders,
explicit imports and the bundled creator are never migrated or overwritten. Name collisions
are excluded with diagnostics instead of silently shadowing a source. Incomplete import-name
discovery withholds installed skills and blocks new saves until refreshed.

Approval holds no database lock. A short transaction rechecks the stored revision after
review, then atomically commits source and receipt. A stale proposal must be reviewed again.
Native commit errors are reconciled against the durable receipt through a fresh connection;
an unresolved outcome is explicitly unknown with a receipt correlation and must not be
retried blindly. SQLite storage is capped at 8 MiB. The store requires a stable private
app-owned local profile; it does not claim isolation from hostile filesystem replacement.
Existing workspace tools cannot target that private state profile. Skill hints grant no
tools, permissions or automatic approval eligibility.

Discovery uses canonical filesystem identity for ordinary Windows path aliases, preserves
original files, and reports unavailable roots, invalid formats and duplicate names.
Bounds are 100 skills including the creator, 64 KiB per UTF-8 document/resource, 2 MiB total
documents, and 24 KiB catalog metadata; serialized tool reads must also fit the session
transcript limit. Exact human approval displays are bounded too; oversized proposals are
denied rather than truncated. Existing credential/private-state exclusions remain. Prior
restricted filesystem assessments stay excluded and unrun; new tests cover only the new
installed-store functionality and ordinary SQLite transactions.

## Code Mode

Open **/menu → Tools & context → Code Mode** or type `/code-mode` to turn JavaScript tool queries on or off. In accessible line mode, `/code-mode` toggles the setting and `/code-mode on` or `/code-mode off` sets it directly. The choice applies to the next message and is saved for future interactive launches. Code Mode starts off on a fresh install. The `--code-mode` flag enables it for one launch. The model can check availability with `session_status`.

`Object.keys(tools)` lists the other tools advertised for the current turn. Execute can include connected MCP tools, trusted commands, and installed extensions. Plan has its usual local tools. The runner also works without a selected workspace. Embedders can set `codeMode: true` on `CliHost`.

A script calls `await tools[name](args)` with the same arguments as a direct call. Results are parsed JSON or plain text. Tool errors reject the call. Image observations are attached to a successful parent result. Each query gets a fresh QuickJS worker with an 8 MiB heap, 10 seconds of active script time, eight calls, and four in flight. Source and returned JSON are each limited to 8 KiB. Host tool waits pause the script clock. Each tool retains its own timeout and approval rules.

Workspace text creates and edits return `{staged:true}`. Stage one change per file in each batch. Workspace list, glob, search, and text reads see the on-disk contents. Vivi reviews pending changes together before another kind of tool runs or the script returns successfully. For example, a command that runs tests after a staged edit sees the approved file contents. The command still goes through its own permission check.

The result records workspace reads in `reads`, staged edits in `writes`, and other tool calls in `calls`. Each has a child ID and an outcome. Earlier effects can persist if a later call fails or the script is cancelled. Inspect those receipts before retrying.
