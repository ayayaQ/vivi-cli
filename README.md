# vivi CLI

Vivi is a terminal agent for your project. Chat with your ChatGPT plan or an
OpenAI, OpenRouter, or DeepSeek API key, inspect and edit workspace files, and
resume conversations across launches.

## Run from source

You'll need Node.js 26.4+, npm 11.17.0+, and [Bun](https://bun.sh) 1.3+ for the
full-screen interface. See the [dependency policy](docs/DEPENDENCY_POLICY.md)
for npm upgrade instructions.

```sh
git clone https://github.com/ayayaQ/vivi-cli.git
cd vivi-cli
npm ci --ignore-scripts
npm run build
bun dist/launcher.js
```

On first launch, choose a provider and model, then send a message. Press
**Ctrl+P** for the command menu or use `/resume` to reopen a conversation.
Vivi uses the current folder as its workspace. Pass `--workspace PATH` to
work in another folder.

## Documentation

- [Terminal usage](docs/TERMINAL.md) covers commands, shortcuts, pasted images, saved sessions, and [line mode with Node.js](docs/TERMINAL.md#line-mode).
- [Providers and models](docs/PROVIDERS.md) covers ChatGPT sign-in, API keys, model selection, and web search.
- [Workspace tools](docs/WORKSPACE_TOOLS.md) covers file access, project instructions, shell commands, Agent Skills, and [Code Mode](docs/WORKSPACE_TOOLS.md#code-mode).
- [Permissions](docs/PERMISSIONS.md) covers Manual, Auto review, Skip permissions, and Plan.
- [MCP servers](docs/MCP.md) covers local and remote connections.
- [Structured automation](docs/AUTOMATION.md) covers JSONL events and schema-validated output.

## Development

Run `npm run check` for the Node and package checks and `npm run test:tui` for
the Bun UI tests. See [release and validation notes](RELEASING.md) for details.

[Apache-2.0 license](LICENSE)
