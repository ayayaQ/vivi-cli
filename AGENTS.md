# Working on vivi CLI

This repo owns the terminal application, CLI host, local state, and tool permissions. The pinned `@ayayaq/vivi` package supplies the shared agent loop, history helpers, and provider adapters. Make CLI changes here and use the documented dependency adoption process when shared core changes are needed. [Development validation](RELEASING.md#shared-registry-dependency)

## Where to work

| Area | Start here |
| --- | --- |
| Startup and public API | [`launcher.ts`](src/launcher.ts), [`main.ts`](src/main.ts), [`index.ts`](src/index.ts) |
| Interactive flow and rendering | [`application.ts`](src/application.ts), [`terminal/`](src/terminal), [`terminal/tui/`](src/terminal/tui) |
| Turns, tool registration, and review | [`host.ts`](src/host.ts), [`tools/`](src/tools), [`permissions/`](src/permissions) |
| Code Mode worker and tool receipts | [`code-mode/`](src/code-mode) |
| Sessions, context, and local settings | [`conversation/`](src/conversation), [`state/`](src/state) |
| File access, images, and project guidance | [`workspace/`](src/workspace), [`images/`](src/images) |
| Shell and background processes | [`commands/`](src/commands) |
| Providers, ChatGPT sign-in, and web | [`providers/`](src/providers), [`chatgpt/`](src/chatgpt), [`web/`](src/web) |
| MCP connections and sign-in | [`mcp/`](src/mcp), [`mcp/oauth/`](src/mcp/oauth) |
| Agent Skills | [`skills/`](src/skills) |
| Structured output | [`automation/`](src/automation) |

Edit TypeScript in `src/` and rebuild the generated `dist/` tree, which mirrors the source layout. Keep the existing NodeNext ESM conventions, including `.js` suffixes on relative imports and `import type` for type-only imports.

## Build and test

Use Node.js 26.4+ and npm 11.17.0+. CI pins npm 11.17.0 and Bun 1.4.2. Install the locked dependencies with `npm ci --ignore-scripts` when needed. Follow the seven-day cooldown and the exact `@ayayaq/vivi` exception when resolving dependencies. [Dependency policy](docs/DEPENDENCY_POLICY.md)

| Task | Command |
| --- | --- |
| Compile and emit declarations | `npm run build` |
| Format TypeScript under `src/` | `npm run format` |
| Check source formatting | `npm run format:check` |
| Run a focused Node test after building | `node --test test/instructions.test.mjs` (substitute the relevant test file) |
| Run a focused Bun test after building | `bun test test/tui.test.ts` (substitute the relevant test file) |
| Run the Node suite | `npm test` |
| Run the Bun UI suite | `npm run test:tui` |
| Validate the packed CLI | `npm run test:package` |
| Run the Node and package checks | `npm run check` |
| Inspect CI test ownership | `node scripts/ci-tests.mjs --list` |

Choose checks that exercise the affected entry point. Build before running individual tests or CI groups. On Windows, prefer the `windows-headless` or `windows-mcp` CI group when you need broader Node coverage. See their file selection and platform skips in the [CI guide](docs/CI.md#test-ownership-and-runtime-evidence).

Use fake providers, fixture transports, and temporary profiles for automated checks. The package check needs registry access to seed its isolated consumer cache and then tests offline installation. Report automated results separately from physical terminal, native credential store, and live-provider acceptance. [Platform acceptance](PLATFORM_ACCEPTANCE.md)

## Contracts to preserve

- Keep OpenTUI loading lazy and Bun-only. Changes to startup, exports, or packaging should exercise both Node line mode and the Bun UI. [Runtime boundaries](RELEASING.md#ui-runtime-and-standalone-artifacts)
- Route tool changes through the host's existing mode checks, approval binding, and cancellation paths. Define an explicit outcome policy for each new owned tool. Keep reported completion distinct from observed effects, and keep session resume free of tool or command replay. [Tool outcome coverage](test/tool-outcome-registration.test.mjs)
- Account for existing session, preference, and credential records when changing storage. Keep existing secret redaction and workspace exclusions in force. [Workspace policy](RELEASING.md#read-only-workspace-policy)
- Keep JSONL events and exit codes compatible with the versioned automation contract. Update the relevant docs and schema when intentionally changing the public interface. [Automation protocol](docs/AUTOMATION.md)
