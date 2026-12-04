# Providers and models

Use `/login` to sign in with ChatGPT or save an OpenAI, OpenRouter, or DeepSeek
API key. You can sign in to more than one provider. Use `/models` to search
their models together and start a fresh conversation with your selection. Use
`/effort` to set its reasoning effort.

`/login` uses masked input and saves API keys in your OS credential store.
Environment keys also appear in the model picker. `/logout` removes the saved
key and disconnects that provider for the current launch. Remove the provider's
environment variable separately if it is set, since it will apply again on the
next launch. Conversations remain in `~/.vivi/sessions`.

## Continue with ChatGPT

Choose **Continue with ChatGPT** in `/login`, or use line-mode controls:

```sh
vivi auth login
vivi auth list
vivi --provider chatgpt --chatgpt-account ACCOUNT_ID --model MODEL --no-tui
vivi auth logout --chatgpt-account ACCOUNT_ID
```

Use the exact registration ID from `auth list`; account/workspace registrations
remain separate even with the same email. `/models` shows each signed-in
account with plan usage enabled and keeps its catalog in server order. A
[reviewed exact-slug catalog](CHATGPT_MODEL_METADATA.md) adds text/streaming support, `low`, `medium`, `high`, `xhigh` and `max` reasoning
choices, and local context budgets for these models when the account lists them:

- `gpt-6.1-sol` and `gpt-6.1-terra`: **475,000-token local working budget**
- `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna`, `gpt-5.6-sol`, `gpt-5.6-terra` and
  `gpt-5.6-luna`: **258,400-token local working budget**

Provider default sends no reasoning override. `none`/disable and `ultra` are not
offered by this conservative subscription metadata policy. These documented
choices have not all been tested against your account; account and workspace
policy can reject them. Unknown models and aliases stay conservative and need an
explicit `--reasoning-capabilities` declaration for nondefault reasoning in line
mode. Vivi assumes function-tool support for every model in the selected
subscription account's catalog, so model selection enables tools without another
prompt. `--no-tools` keeps tools disabled. Vision remains unverified for this route.

The working budgets are intentional local input-plus-output policy, **not confirmed
subscription endpoint/account limits**. They use 95% of reviewed Codex/Work or pi
defaults, applied once. The API's 1,050,000-token window and other clients' maximum
output/override ceilings are not imported as subscription limits. `/context`
keeps capacity unknown and labels the working budget and separate output reserve
(4096 tokens by default). Vivi normally compacts above 85% of the available input
budget after that reserve, rather than copying Codex's compaction threshold. No
`max_output_tokens` parameter is sent on this route. See the
[metadata policy and pinned sources](CHATGPT_MODEL_METADATA.md) for exact
model coverage, deliberate omissions, source discrepancies and calculations.

Official dynamic registration uses Vivi's own issued client ID, PKCE and verified
OIDC identity. No legacy Codex client IDs, shared `auth.json`, or ChatGPT private
backend endpoints are used. Saved token records are encrypted using an OS-protected
wrapping key. Sign-in requires access to secure storage. `/logout` lets you select
an exact account, clears its tokens, and attempts remote refresh-session revocation.
The nonsecret registration and stable opaque host ID are retained. Unconfirmed
revocation is reported.

Eligible requests use your ChatGPT plan, never an automatic API-key billing fallback.
[Manage ChatGPT usage](https://chatgpt.com/settings/usage). Local history is replayed
with `store: false`; HTTP always uses SSE, even when `--no-stream` buffers the UI.
Auto review uses your saved supported API reviewer, or asks you to configure one once; ChatGPT
OAuth is never sent to the Decisions API. Manual and Skip need no reviewer.

## Model selection and capabilities

In `/models`, type to filter by ID, name or provider; words can be in any order.
Use arrows or Page Up/Down to browse, Enter to select, Ctrl+U to clear,
Ctrl+R to refresh the catalogs, and Escape to go back.

Model capabilities use the shared endpoint-aware normalizer with the CLI's existing
documented OpenAI Responses facts. OpenRouter metadata describes its Chat Completions
gateway. Unknown models remain unverified; catalog visibility does not prove a request
will succeed. Provider default sends no reasoning override. The explicit disable choice
is offered only when supported, including optional OpenRouter token-budget models that
have no named effort choices. A documented non-streaming model uses complete responses;
unknown streaming keeps your selected stream setting.
OpenRouter selections in both full-screen and line mode are checked against the provider catalog before the
first session opens, so supported workspace tools are available on the first
turn. Explicit tools-off choices stay off; unavailable or unknown metadata stays
chat-only unless tool support was explicitly declared for this launch.

DeepSeek chat uses the native adapter, live catalog context/effort metadata, native
reasoning history and reported usage. Unknown limits remain unknown. Unsupported
imported or inconsistent reasoning/tool history fails before HTTP with `/new`
guidance; it is never silently rewritten or retried. Context compaction uses only
core-validated provider views and retains the original local transcript.

## Independent web providers

Direct is the keyless default and provides only `fetch_url`. It never executes
JavaScript and never falls back to a paid provider. `/web` independently selects
Direct, DeepSeek or Disabled; chat setup does not enable web access.

DeepSeek web adds `web_search` and routes `fetch_url` through its fixed paid API.
It uses a separate `deepseek-web` OS credential slot or launch-only key. Reusing a
DeepSeek chat key requires an explicit choice. In line mode use
`--web-provider deepseek` and `DEEPSEEK_WEB_API_KEY`; `/web direct|deepseek|disabled`
changes this launch’s selection. No key is accepted in command arguments or saved
in plaintext preferences.

The exact query/count/content choice or full URL/path/query goes to DeepSeek,
and bounded results enter the local transcript and selected chat provider’s
context. The CLI adds no original question or localization IP. The documented
estimate is US$0.00075 per successful nonempty request, not an enforceable billing
cap or receipt; DeepSeek controls pricing and actual charges. Each call has one
API dispatch and no automatic retry or fallback. Manual reviews every call;
freshly enrolled Auto can review exact current-request search/fetch proposals,
with visible human fallback on uncertainty. Changing web provider/key revokes
unattended enrollment. Explicit Skip permissions also skips ordinary web prompts. Plan continues to omit remote web requests.

Results are untrusted, provider-reported content with source URLs and explicit
local truncation. A successful API response does not verify original website
facts, HTTP status, final redirect URL or completeness. DeepSeek’s remote
JavaScript/redirect behavior is not independently verified. Local public-target
checks do not attest to DeepSeek’s remote DNS or redirects.

## Public page retrieval

`fetch_url` retrieves bounded UTF-8 text, JSON or inert HTML text from one selected
public HTTPS URL through host review. It sends the full path/query and network
metadata; GET may have server-side effects. Every redirect is validated, and a
changed origin needs a fresh decision. Limits are 3 redirects, 15 seconds active
work, 16 KiB headers, 1 MiB wire body, 1 MiB decoded body and 64 KiB text/result.
Identity, gzip, Brotli and zlib-wrapped deflate responses are supported; coding
chains, raw deflate and invalid/truncated compressed data fail closed. No login, cookies,
JavaScript, search, downloads or private/local addresses are supported. Returned
text is untrusted; uncertain sends are recorded and never automatically replayed.
Failures include a fixed local stage and a validated HTTP status when available,
without returning native diagnostics or error bodies.
