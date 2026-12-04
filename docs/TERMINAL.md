# Terminal usage

Each launch starts a fresh conversation. An unconfigured interactive launch opens
the existing provider/key and model pickers automatically. Escape cancels; use
`/provider` to retry. Configured launches use saved defaults without repeating setup.

## Slash commands

- `/provider` — choose official Continue with ChatGPT or an API-key provider
- `/web` — independently choose Direct, DeepSeek or Disabled web access
- `/reviewer` — explicitly choose this conversation’s OpenAI/OpenRouter Auto reviewer
- `/account` — choose a ChatGPT account/workspace, enable plan usage or sign out
- `/usage` — show the ChatGPT usage settings link
- `/models` — search and select a model
- `/effort` — choose a supported reasoning effort
- `/mode` — choose Manual, Auto review, Skip permissions or Plan
- `/new` — start a fresh conversation
- `/resume` — continue a saved conversation
- `/rename` — rename the current conversation (or `/rename NAME` in line mode)
- `/notes` — change the session-note default for new conversations
- `/menu` — open independent actions (`/settings` remains a legacy alias)
- `/memories` — manage this launch’s app-wide saved context and its future-launch default
- `/commands` — inspect or disable reviewed unsandboxed command proposals
- `/code-mode` — toggle [JavaScript tool queries](WORKSPACE_TOOLS.md#code-mode)
- `/skills` — inspect instruction-only skills and prepare creator drafts
- `/instructions` — inspect, reload or disable scoped `AGENTS.md` guidance
- `/mcp` — configure and explicitly connect trusted installed stdio servers or HTTP endpoints for reviewed tools and resource reads
- `/context` — show effective-request occupancy, model capacity, source freshness and output reserve
- `/compact` — summarize eligible older provider context, retaining the full local transcript
- `/queue` — inspect, send, undo-to-edit or clear retained messages
- `/session` — show the current session ID and saved usage
- `/help` — show commands and shortcuts
- `/exit` — quit

## Full-screen interface

The full-screen welcome shows vivi, a shortened workspace path, and one muted
model/mode row below the input. Click `/ menu` or press Ctrl+P for actions;
click the model or effort in that row to open its settings, keeping your draft.
`/session` includes the full workspace, provider, permission and data-handling
details. Context occupancy appears after the first turn, or earlier when the
effective input reaches 80% of its capacity. Idle Ready text and routine startup
notices stay hidden. Entering a `!` shell script shows its execution disclosure
beside the input before submission.

Ctrl+P opens a centered, searchable command palette over the dimmed conversation.
Type to filter actions, use arrows or the mouse wheel to browse, and Enter or click
to open one. Actions are grouped under Models & providers, Conversation, Tools &
context, Permissions, and Application. Muted headings are skipped by keyboard
navigation, and search hides sections without matches. Settings pickers and text
forms stay in the overlay. Context and session details, help, usage, and longer
settings output open scrollable detail views; Escape or Back returns to the menu
with its search preserved. Escape from
the main menu returns to the composer. Direct settings slash commands open the
same modal views and return to the composer when closed. Informational command
output stays in scrollable modal details. Credential entry and exact action
approvals retain their dedicated input and review surfaces.

## Keyboard and prompt history

Enter sends; Ctrl+J adds a line. Shift+Enter or Alt+Enter also adds a line when the
terminal reports those modifiers. Up/Down browses the last 100 submitted prompts,
including commands and queued messages, across workspaces and conversations. History
persists across launches in `prompt-history.json` in the shared profile directory
(default `~/.vivi/sessions`, overridden by `--session-dir` or `VIVI_SESSION_DIR`).
Repeated consecutive prompts occupy one entry. Down past the newest entry restores
your unfinished draft and cursor; edits made while browsing are kept until you send
or leave the composer. In multiline or wrapped text, arrows move within the text
until the first/last row. Setup dialogs and masked inputs are excluded.
Enter submits the highlighted slash command; Tab fills it in without submitting. Shift+Tab cycles
Manual / Auto review / Skip permissions / Plan while the composer is idle and preserves an unfinished
draft. Selecting Auto enables it immediately, without an extra confirmation. Entering Plan
revokes Auto enrollment; leaving Plan returns to Manual. During a turn and inside
dialogs, the shortcut does not change mode. `/mode cycle` provides the same cycle
through the command interface. `/mode` opens Manual, Auto review, Skip permissions and Plan choices in full-screen mode;
`/mode plan` enters planning directly and `/mode manual` returns to reviewed execution.

## Queued messages

While working, Enter queues messages in order at the next safe boundary, after the
complete tool batch or a text-only response. Pending input has a count and previews;
accepted input joins the transcript. Sending messages cannot be edited or removed.
Ctrl+Enter (if reported) or **Interrupt & send** queues the draft and requests
cancellation, then waits for owned cleanup before continuing. Cancellation cannot
undo completed writes, requests or command effects. Physical modifier reporting
is unverified; the button does not depend on it.
The working composer keeps the idle input's thin top and bottom borders and growing height.
`Enter queues` and muted actions share the model/mode footer: Interrupt & send
appears with a draft, while Undo latest and Clear appear with queued input when
space allows. Alt+Backspace edits the latest pending message and Ctrl+Shift+K
clears the queue, including on compact terminals.

Escape or Ctrl+C stops the turn but retains queued input. `/queue send` continues,
`/queue undo` edits the latest pending message in the full-screen composer, and
`/queue clear` removes pending input. Send or clear the queue before changing
conversations, provider, model or effort. Pending input is launch-local and discarded
on exit; accepted history is saved normally. Ctrl+C while idle exits.
Interactive line mode uses `/interrupt TEXT`; piped input remains sequential.

## Clarification questions

The assistant can ask 1–3 clarification questions in the native full-screen UI.
Choose an option, write an answer, skip, or cancel; review the answers and select
Submit to send them. Questions work in Manual, Auto review and Plan, and never
approve an action or enroll Auto review. Questions and action approvals share one
input queue. Line mode, pipes and headless hosts omit this capability.
Questions appear once in a focused dialog, with numbered choices and a highlighted
selection. Descriptions sit below the labels when space allows; compact terminals
keep them inline. Long question text and choices wrap in a scrollable body; use
PageUp/PageDown or the mouse wheel to read them while the editor and actions stay
visible. Only relevant page controls are shown, and Submit sends the reviewed answers.

## Mouse controls

The full-screen UI accepts terminal-reported mouse clicks. Click `/ menu` below
the composer to open actions for models, effort, mode, memory, skills and session
details when the draft is empty. Click a picker row to choose its exact value; the wheel moves through
picker options or scrolls the transcript. Clicking a slash-command suggestion
fills the composer without sending it. Dialogs have Choose/Confirm, Back/Cancel
and, where available, Refresh buttons. Smaller terminals hide optional action
bars to preserve space; the same commands, Enter and Escape still work.

Approval prompts show vertical choices with Approve first and initially selected.
Use Up/Down or Tab to select, then Enter to confirm, or click the desired row.
Typing or pasting `allow` cannot approve in the full-screen UI. Escape, abort and
close deny. A click must start and finish on the same displayed request and
button without dragging; rapid repeated approval clicks cannot accept the next
request. Line mode continues to require its fresh typed `allow` response.

Drag to select text in the transcript or composer; releasing the left mouse
button copies nonempty selections to the clipboard. A brief “Copied!” toast
appears above the composer on the right. Double-click word and
triple-click line selections copy too. Vivi uses the local system clipboard,
or the terminal's OSC 52 clipboard protocol for remote sessions and as a fallback.
Terminal clipboard permissions and multiplexer settings can affect copying.

Mouse reporting varies by terminal and multiplexer. [Windows Terminal supports
VT mouse input](https://learn.microsoft.com/en-us/windows/terminal/selection);
this implementation still needs interactive validation on your actual terminal.
In Windows Terminal, hold Shift to select text using the terminal instead of
sending mouse input to the application; those selections use the terminal's
copy controls. The OS pointer is controlled by your terminal. All actions remain keyboard-accessible.

## Clipboard and image previews

In the full-screen composer, text pastes of at least 1,000 characters or 10 lines
collapse to `[Pasted Content N chars]`. The complete text is sent. Backspace or
Delete next to a collapsed block removes it in one step; undo restores it.
Paste the same text again immediately beside its block to expand it for editing.
Blocks also survive draft restoration and history navigation.

Use Ctrl+V to paste a PNG or JPEG from the local system clipboard, or Alt+V if
your terminal reserves Ctrl+V. Images appear as removable `[Image #N]` blocks
with thumbnails above the text. Pasting a PNG/JPEG file path also attaches the
image, including paths with spaces and paths wrapped in single or double quotes.
Relative paths use the launch workspace. Unreadable or invalid image paths remain
text. Click a thumbnail to inspect the attachment in your default image viewer.
The viewer opens a temporary copy of the attached pixels, including clipboard
images, so changes to the original file do not change what you inspect. Opening
an image preserves the composer draft. Previews use the terminal's image protocol when
available and colored character blocks otherwise. Image attachments require
enabled workspace tools and a model with verified vision support. The agent
reads attached pixels through `workspace_read_image`; accepted image observations
are saved as immutable session snapshots. Images not yet read remain available
for this launch. The existing limits of 5 MiB and 16 megapixels per image apply.

Successful image reads also show clickable thumbnails directly beneath their
tool result, including when the tool details are collapsed. These previews use
the saved image snapshot and remain available after transcript refreshes or
session resume. A missing snapshot displays “Unavailable”; vivi does not reopen
the original workspace file to replace it.

See [workspace image tools](PROJECT_INPUTS.md#workspace-images) for model and file requirements.

## Terminal input diagnostics

Some terminals send the same input for Enter and Shift+Enter, so the application
cannot distinguish them from that byte alone. For a native Windows TTY, vivi
requests [Windows input-record reporting](https://github.com/microsoft/terminal/blob/main/doc/specs/%234999%20-%20Improved%20keyboard%20handling%20in%20Conpty.md)
to preserve reported Enter modifiers. ConPTY has separate outer and application-facing
encoders; vivi requests the application encoder even after an "already enabled"
mode-1 reply, then resets it on close. The query cannot reveal that encoder's prior
state. This targets modern Windows Terminal's active outer transport. Mode-2,
unsupported or unanswered queries leave reporting off; use Ctrl+J for a newline
when Enter and Shift+Enter arrive identically. Legacy native-framed paste support
is outside this scope.
Physical Shift+Enter behavior on Windows Terminal 1.24 remains unverified after a
user-reported failure. Raw-framed bracketed paste retains Unicode and line breaks;
chat drafts normalize CRLF or CR to LF. Other terminals use the supported Kitty keyboard
protocol automatically, or Ctrl+J when modifiers are unavailable. Alt+Enter may be
intercepted by the terminal's own fullscreen shortcut.
The composer grows as explicit or wrapped lines are added, up to ten editable
rows where the terminal has room. Larger drafts scroll inside the composer.

If reported modifiers do not work, run `vivi --diagnose-input` by itself in the
same terminal. It opens the normal native input transport without loading
credentials, preferences, workspaces, sessions or providers. Press Enter,
Shift+Enter, then Ctrl+J once each; press Escape to restore the terminal and print
the report. It collects only those key names and modifier flags, runtime/TTY
facts and Windows negotiation state. Ordinary typing and paste are ignored.
Raw input logging/debug capture must be disabled. No report is saved or sent;
review it before sharing it voluntarily. This is a diagnostic, not evidence that
physical Shift+Enter has been fixed.

## Terminal title and activity

The full-screen status shows an animated Working indicator and total elapsed
turn time, including time spent waiting for approval. Waiting for approval and
Cancelling have separate labels. The timer stops when the turn settles or the UI
closes, including non-streaming requests and failed turns.
The full-screen terminal tab shows `vivi · session name`, with `[~]` at the
start while working and `[!]` when a dialog needs input. The title is bounded and
updates only when its state or session name changes. The prior title is restored
on exit where the terminal supports xterm title stacks. Line and JSON output do
not change the terminal title.

Both full-screen and line modes report machine-readable agent activity using
[OSC 7501](https://www.superlogical.com/rex/docs/build/program-status) when their
output is a terminal. Compatible consumers such as Herdr can show `idle`,
`working`, `blocked` (permission, question or authentication), `done`, and `error`.
Only a fixed application name and state are sent—never conversation text, tool
arguments, session names, paths or credentials. Ordinary tool errors do not mark
the whole turn failed; cancellation stays working until the turn settles. Immediate
queued continuations stay working, and a completed turn stays done while the composer
waits. Interactive exit clears the report; one-shot terminal runs retain their final
done/error report (a consumer may independently clear it on process exit).

Set `VIVI_OSC7501=0` (also `false` or `off`) to disable reporting. It is also disabled
for redirected output, `TERM=dumb`, known VTE versions below 0.54 and help output.
There are no terminal capability queries or input interception. Unknown terminals
normally ignore OSC; delivery through terminal multiplexers is not guaranteed and
no passthrough escapes are used. This is CLI terminal integration, not a change to
vivi core; embedded/core users do not emit these sequences. See
[the implementation contract](TERMINAL_PROGRAM_STATUS.md) for lifecycle and
verification details.

## Line mode

Interactive TTY input can queue ordinary chat while a turn runs. `/interrupt TEXT`
requests cancellation and queues that follow-up; `/queue` controls retained input once
idle. Approval prompts keep their fresh typed allow/deny input separate. Piped input
keeps sequential line behavior and never becomes a steering or approval source.

Node.js 26.4+ supports line mode without Bun. Set `OPENAI_API_KEY` or
`OPENROUTER_API_KEY` or `DEEPSEEK_API_KEY` in your environment, then supply a model ID:

```sh
node dist/launcher.js --no-tui --provider openai --model YOUR_MODEL
node dist/launcher.js --provider openrouter --model PROVIDER/MODEL --prompt 'Hello'
```

Use `node dist/launcher.js --help` for all options, including `--resume UUID` and
`--session-dir PATH`.

## Saved conversations

Changing chat provider, model or effort starts a new conversation and keeps the old
transcript available through `/resume`.

Sessions are saved only after the first accepted user message, which also gives
them a readable name without an extra model call. Rename keeps that name through
later turns and resumes. The resume picker hides older empty sessions and uses
alternating row shading, with relative times such as `1m ago` or `2d ago` to the
left of each name. The precise local date, model and session ID remain in the
selected session's details. Older unnamed sessions use a display-only
first-message fallback; browsing them does not rewrite saved files.

## Session notes

Session-only notes are enabled by default for tool-capable models. Every note
write still requires review; `--disable-notes`, saved notes-off defaults or
`--no-tools` suppress them. Notes do not enable tools for unverified models and
do not opt you into app-wide persistent-memory sharing.

## Configure features from chat

In interactive Execute mode with a tool-capable model, ask vivi to turn memory or
skills on or off for this launch, or to toggle session-note tools for this
conversation. Review the proposed setting in the terminal and approve it to
apply after the current turn. For example, type ?Turn memory off for this launch.?

In the full-screen UI you can also ask vivi to change the saved memory or
session-note default. For example, ?Keep memory off by default? changes future
full-screen launches. ?Disable session notes by default? applies when opening
full-screen conversations. Each change requires human approval, including in
Auto review and Skip permissions.

## Persistent memory

Memory is off by default. Use `--enable-memory` for a launch, or choose the future
launch default in `/memories` → Future launch default in the full-screen UI.
`--disable-memory` overrides an enabled saved default. `/memories` enables or disables the current launch and
lets you list, add, edit and delete records. Back, Escape and Cancel never submit
a change. Manager create, edit and delete actions show the exact proposal and
require a fresh interactive approval: select Approve in the full-screen UI, or
type `allow` in line mode. Model-requested create/edit calls use the same human
path unless eligible under explicitly enrolled Auto review. Piped input cannot
approve writes or enroll Auto review.

Memories are stored as plaintext in `memories.json` alongside the CLI’s private
session files, normally `~/.vivi/sessions`. When enabled, saved context is sent to
the selected OpenAI or OpenRouter provider. Keep secrets out of memory. Disabling
memory retains existing records and stops reading or using them. Memory stays
enabled or disabled across provider/model changes, `/new` and `/resume` during
the launch. Changing its future-launch default affects future launches only.

The store is shared by CLI sessions using that state directory. A custom
`--session-dir` (or `VIVI_SESSION_DIR`) isolates its memory; desktop memory is
separate. Existing session notes remain session-only. Saved context works with
chat-only models too, but model-requested memory writes are available only when
tools are supported or explicitly declared with `--tools`. Unknown line-mode
models omit tools unless declared; `--no-tools` always omits them. Human
`/memories` actions still use the reviewed mutation path.

In line mode, first use `/memories on` or launch with `--enable-memory`, then:

```text
/memories list
/memories add I prefer concise replies
/memories edit ID REVISION Updated content
/memories delete ID REVISION
/memories off
```

Use the ID and revision shown by `list` for edits and deletions. A concurrent edit
requires refreshing and reviewing again; it is never silently overwritten.

## Usage counts

The top-right `Context ~63k/128k` measures the effective provider request, including
fresh guidance, enabled memory/skills, tools and provider-native state. `~` marks an
estimate; `?` means capacity is unknown. `/context` shows the output reserve and
trusted model-limit source/freshness. Near a known limit, the shared core summarizes
older complete tool groups; `/compact` requests this explicitly. Cancellation or a
failed summary retains the prior view. Source-bound checkpoints survive resume;
full raw history, approvals and exact tool evidence remain authoritative and retained.
The 2 MiB/2000-message transcript and 384 KiB active record limits still apply;
compaction does not bypass local storage caps.

`/session` shows cumulative accepted response-round usage, with reported summary
request usage listed separately. Cache read/write counts are input-token subsets already
included in input and total counts. A missing cache count is shown as `unreported`,
while an explicitly reported zero is shown as `0`. Each session cache count is
complete only if every accepted provider round reported that field. Old sessions
keep missing metrics unreported; no cache policy, price or savings is inferred.
