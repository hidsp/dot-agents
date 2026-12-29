# dot-agents

[![npm version](https://img.shields.io/npm/v/dot-agents-cli.svg)](https://www.npmjs.com/package/dot-agents-cli)
[![CI](https://github.com/hidsp/dot-agents/actions/workflows/ci.yml/badge.svg)](https://github.com/hidsp/dot-agents/actions/workflows/ci.yml)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Node.js 20+](https://img.shields.io/badge/node-%3E%3D20-43853d)](https://nodejs.org)

[![HOL Registry listing](https://img.shields.io/badge/HOL_Registry-listed-1a7f64)](https://hol.org/registry/plugins)
[![Companion MCP server](https://img.shields.io/badge/MCP-companion_server-2864b0)](https://github.com/hidsp/dot-agents-mcp)
[![MCP server on Glama](https://img.shields.io/badge/Glama-MCP_server-6750a4)](https://glama.ai/mcp/servers/@hidsp/dot-agents-mcp)
[![Official fullstack starter](https://img.shields.io/badge/Starter-fullstack-2864b0)](https://github.com/hidsp/dot-agents-starter-fullstack)
[![Official security pack](https://img.shields.io/badge/Pack-security-1a7f64)](https://github.com/hidsp/dot-agents-pack-security)

![dot-agents terminal demo](./assets/demo.svg)

**One source of truth for AI coding agent rules, skills, and MCP servers.**

Write your instructions once in `.agents/`. `dot-agents` compiles, validates, and syncs them to Claude Code, OpenAI Codex CLI, Cursor, Windsurf, Cline, and GitHub Copilot in a single command.

**Version 1.2.0** adds [profiles](#configuration-profiles) for work, personal projects, and CI. Each profile can select targets, add rules, and override MCP settings. Existing version 1 TOML files need no migration.

## Ecosystem & Companion Tools

- **[dot-agents-mcp](https://github.com/hidsp/dot-agents-mcp)** is the official MCP server built on the dot-agents TypeScript SDK.
- Start a project with the [official fullstack starter](https://github.com/hidsp/dot-agents-starter-fullstack) or [install shared rules](#remote-packs) from the [security pack](https://github.com/hidsp/dot-agents-pack-security).
- Listed in the **[HOL Registry](https://github.com/hashgraph-online/awesome-ai-plugins/blob/main/README.md#tools--integrations)** under Tools & Integrations.

## The problem

Every AI coding agent wants its own file in its own format. Use two agents and you maintain two copies of the same rules. Use four and the copies drift, MCP servers get registered in one tool but not another, and nobody remembers which `CLAUDE.md` is current.

| Without dot-agents | With dot-agents |
| --- | --- |
| Rules duplicated in `CLAUDE.md`, `AGENTS.md`, `.cursorrules`, and `.cursor/rules/*.mdc` | Rules live once in `.agents/rules/*.md` and compile to every target |
| MCP servers configured by hand in `~/.claude.json`, `.cursor/mcp.json`, `~/.codex/config.toml` | MCP servers declared once in `.agents/config.toml` and synced to Claude Code, Codex, and Cursor |
| Hand-edited generated files silently drift out of date | `dot-agents doctor` reports drift, missing binaries, and missing env vars |
| Onboarding a teammate means "copy my dotfiles" | Commit `.agents/`, run `dot-agents sync`, done |
| Overwriting a teammate's Codex config risks losing their settings | Unrelated settings are preserved, and user-managed files are backed up first |

## Quickstart

```sh
npx dot-agents-cli init
```

`init` scans your workspace and home directory for existing agent configs (`CLAUDE.md`, `AGENTS.md`, `.cursorrules`, `.cursor/rules`, `.cursor/mcp.json`, `.mcp.json`, `.claude/commands`, `~/.claude.json`, `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.codex/config.toml`, and more), lets you pick what to import, writes `.agents/`, and runs the first sync.

For CI or scripted setup:

```sh
npx dot-agents-cli init --yes
```

For the shorter commands below, install the CLI with `npm install --global dot-agents-cli`. Review imported files, exclude `.agents/.backup/` from Git, and commit only shareable settings.

```sh
git add .agents && git commit -m "chore: adopt dot-agents"
dot-agents sync
dot-agents doctor
```

## Initialization presets

Choose one preset in a fresh project. Each runs without prompts, imports project rules, writes a starter rule if needed, selects all six targets, and performs the first sync. Presets skip home directory imports.

| Command | What it sets up |
| --- | --- |
| `dot-agents init --preset minimal` | Rules only. Skills and MCP sync are disabled. |
| `dot-agents init --preset team` | Shared rules, imported Claude commands or a starter review skill, and a GitHub Actions drift check. MCP sync stays disabled. |
| `dot-agents init --preset full` | Team setup plus project MCP imports and disabled local and HTTP server examples. Review the examples before enabling them. |

Team and full preserve an existing `.github/workflows/dot-agents.yml`. Commit the generated project outputs so the workflow can compare them with your sources. Full can update managed Codex home settings when active servers are configured. For minimal and team, `[mcp]` has `enabled = false` so existing MCP files stay untouched. Adding a server with `dot-agents add mcp` enables MCP sync.

To choose a default for new projects, create `~/.config/dot-agents/config.toml` under your home directory (or the directory passed to `--home`).

```toml
[init]
preset = "team"
```

An explicit `--preset` wins. Without a local flag or global default, `init` remains interactive and `init --yes` imports all discovered settings, including home settings.

## Configuration profiles

A profile applies to one command. With no `--profile` flag, the CLI reads the base configuration. Profiles share the same output paths, so switching profiles can change what `diff` reports.

In an initialized project, create a profile and add a rule.

```sh
dot-agents profile create work
echo "Run the integration suite before merging." > .agents/profiles/work/10-testing.md
dot-agents profile list
```

`profile create` adds an empty `[profiles.work]` section to `.agents/config.toml` and creates its rule directory. It preserves existing rule files and leaves generated files alone. If you use an inline TOML table for `profiles`, creating a profile can reformat the config and remove comments.

Names start with a letter or digit and can contain up to 64 ASCII letters, digits, underscores, and dashes. Use the exact name when selecting a profile.

Edit the new section in place. The example below includes a shared server so you can see which settings change.

```toml
[mcp.servers.build]
command = "node"
args = ["scripts/build-server.js"]
env = { TOKEN = "${BUILD_TOKEN}", REGION = "shared" }

[profiles.work]
targets = ["claude", "cursor", "codex"]

[profiles.work.mcp.servers.build]
env = { TOKEN = "${WORK_BUILD_TOKEN}" }

[profiles.personal.mcp.servers.build]
enabled = false

[profiles.ci]
targets = ["copilot", "cline"]
```

- **Targets** default to `project.targets`. A profile's `targets` replaces the full list and must contain at least one supported target, with no duplicates. Unselected files are left untouched.
- **Rules** start with the base rules in their usual order. The CLI then appends visible `.md` files directly under `.agents/profiles/<name>/` in filename order. Extra rules are optional. `profile list` shows each profile's targets and extra rule count.
- **MCP servers** inherit their base settings. The `work` example changes `TOKEN` while keeping `REGION`. Environment variables and headers merge by key, and arrays such as `args` replace the inherited array. Changing transport requires fresh connection settings. You can also add a server under `[profiles.work.mcp.servers.<name>]`.
- **MCP controls** apply at two levels. Set `enabled = false` on one server to exclude it from generated settings. Set it under `[profiles.work.mcp]` to leave MCP files unmanaged for that profile. A profile can also enable MCP when the base preset disables it. Keep secrets in environment variables.

```sh
dot-agents sync --profile work --dry-run
dot-agents sync --profile work
dot-agents status --profile work
dot-agents diff --profile work
dot-agents doctor --profile work
dot-agents doctor --profile work --fix
```

`sync --watch` retains the selected profile. `status` and `diff` are read-only. `doctor` checks the selected targets and applicable MCP servers. With a profile, `doctor --fix` repairs drift without pruning other targets. Run `dot-agents sync` to regenerate the base targets. Check the [diff](#review-drift) before committing environment-specific output.

## Remote packs

Run `install` in an initialized project. Try the [review pack](./examples/review-pack) in this repository. It adds a regression testing rule and a Claude review command.

```sh
dot-agents install github:hidsp/dot-agents/examples/review-pack
git diff
dot-agents status
```

`install` fetches the source, records ownership in `.agents/.lock.json` and syncs your active targets. A second install of the same source refreshes that pack. Review the upstream content first. Rules and skills can influence what an agent does.

| Source | What gets imported |
| --- | --- |
| `github:owner/repo` | A public repository at its default branch HEAD, pinned to one commit for the entire download |
| `github:owner/repo/path/to/pack` | A pack directory, a `rules` or `skills` directory, or one file at the requested path |
| `https://example.org/rules/style.md` | A single rule at `.agents/rules/vendor-style.md` |
| `https://example.org/skills/review.md` | A single skill at `.agents/skills/vendor-review.md` |
| `https://example.org/mcp.json` | Server templates from `mcpServers`. A TOML file can supply `[mcp.servers.<name>]` instead. |

### Publish a pack

Put these files at the pack root or in its `.agents/` directory. When both layouts exist, `.agents/` wins. All sections are optional.

```text
rules/
  style.md
skills/
  review.md
config.toml
```

- Markdown in `rules/` and `skills/` becomes `vendor-<name>.md` in the corresponding local directory. Names are lowercased and sanitized. `skills/<name>/SKILL.md` and `<name>.skill.md` also work as skill sources when selected directly. A repository with no pack layout may supply a standalone `AGENTS.md` or `CLAUDE.md` rule.
- `config.toml` uses the [project schema](#configuration). Only server definitions are imported. Alternatively, supply `.mcp.json` or `mcp.json` with a top-level `mcpServers` object. Keep credentials in environment placeholders.
- New MCP templates start **disabled**. Review the command, arguments, URL, and environment references before setting `enabled = true` on the server and running `dot-agents sync`. If the project disables MCP globally, also enable it under `[mcp]`. An update preserves local activation for unchanged templates. Disable an active template before accepting changes to it.
- Imports respect the skills setting and append new rules to an explicit `rules.files` list. Config edits use the standard TOML serializer, which may reformat the file and remove comments. Name collisions and locally edited vendor files stop the operation.
- Use direct, credential-free HTTPS URLs without query strings, fragments, or redirects. Downloads are limited to 64 files and 5 MiB per pack. GitHub API rate limits apply.

### Update and reproduce a setup

```sh
dot-agents update           # Refresh all packs, rewrite the lock, then sync once
dot-agents update --frozen  # Fetch the locked versions and verify hashes
```

Commit `.agents/.lock.json`, the vendored Markdown files, and `.agents/config.toml` together. The version 1 lock records the source, revision, pack SHA-256, destination paths and their hashes, and server names and template hashes. GitHub revisions are commit SHAs. HTTPS revisions use the content SHA-256. The separate `.agents/.manifest.json` tracks generated outputs.

A teammate with the committed files can run `dot-agents sync` offline. To restore missing files, `update --frozen` downloads the pinned GitHub commit or checks that a direct URL still serves the same bytes. It refuses to change the lock or overwrite local edits. Use an immutable URL for reliable restores.

A regular `update` checks all sources before writing. It removes obsolete, unchanged files owned by a pack and syncs the configured outputs. Keep local customizations in separate files. Review `git status` and `git diff` after installing or updating, including new files.

## Review drift

```sh
dot-agents diff
```

This read-only check prints a unified diff from files on disk to the expected output of `sync`. It includes all active rule files, Claude skill commands, project MCP files, and changes to managed entries in `~/.codex/config.toml`. It exits **0** when clean and **1** on drift. `sync --dry-run` previews the same changes without failing on drift. Use `doctor` to check executables and environment references as well.

Set `NO_COLOR=1` for plain patches in CI. Diffs contain file contents. Keep secrets out of configs and restrict access to logs.

## Shell completion

Install the CLI globally, then use the line for your shell. For Bash, Zsh, and PowerShell, add the line to your shell profile to load completions in future sessions.

```sh
# Bash
source <(dot-agents completion bash)

# Zsh, after compinit
source <(dot-agents completion zsh)

# Fish
mkdir -p ~/.config/fish/completions
dot-agents completion fish > ~/.config/fish/completions/dot-agents.fish
```

```powershell
dot-agents completion powershell | Out-String | Invoke-Expression
```

Try typing `dot-agents init --preset ` and pressing Tab. The command prints a native script to standard output and leaves shell profiles unchanged.

## What gets generated

By default, generated rule files include `AUTO-GENERATED BY dot-agents. DO NOT EDIT DIRECTLY`. Edit `.agents/` instead and re-run `dot-agents sync`.

| Target | Files | Notes |
| --- | --- | --- |
| Claude Code | `CLAUDE.md`, `.mcp.json`, `.claude/commands/<skill>.md` | Project-scoped MCP config; each skill becomes a slash command |
| OpenAI Codex CLI | `AGENTS.md`, `~/.codex/config.toml` | Only the `mcp_servers` entries managed by dot-agents are merged; your other keys and servers are preserved |
| Cursor | `.cursor/rules/dot-agents.mdc`, `.cursor/mcp.json` | Rule file uses `alwaysApply: true` frontmatter |
| Windsurf | `.windsurfrules` | Project rules |
| Cline | `.clinerules` | Project rules in a single file |
| GitHub Copilot | `.github/copilot-instructions.md` | Repository instructions |

`init` imports existing rules from all six tools and skips files with the generated header. New projects select all six targets by default. Existing configurations keep their selected targets. If you omit `project.targets`, sync still uses Claude Code, Codex, and Cursor. To add a tool, edit the target list below and run `dot-agents sync --dry-run`.

MCP server targets are limited to `claude`, `codex`, and `cursor`.

### Safety

- **Dry run first.** `dot-agents sync --dry-run` prints a colored unified diff of every file that would change and writes nothing.
- **Backups before overwrites.** When sync replaces an existing file it did not generate (for example a hand-written `AGENTS.md`), the original is copied to `.agents/.backup/<timestamp>/` first. Add `.agents/.backup/` to `.gitignore`.
- **Safe Codex merge.** `~/.codex/config.toml` is shared with your personal setup. Sync updates only the servers it owns, removes servers it previously owned but no longer declares, and preserves unrelated settings.
- **Secrets stay as references.** Write `GITHUB_TOKEN = "${GITHUB_TOKEN}"` in your config; the placeholder is passed through to agent configs. `dot-agents doctor` checks that the variable is set without ever printing its value.
- **Watch mode.** `dot-agents sync --watch` re-syncs whenever `.agents/` changes.

## CLI reference

| Command | Description |
| --- | --- |
| `dot-agents completion <shell>` | Print completions for Bash, Zsh, Fish, or PowerShell |
| `dot-agents init --preset <name>` | Initialize a minimal, team, or full project without prompts |
| `dot-agents init [--yes]` | Scan for existing agent configs and create `.agents/` interactively (or import everything with `--yes`) |
| `dot-agents profile create <name>` | Add a profile section and its Markdown directory |
| `dot-agents profile list` | Show configured profiles, targets, and extra rule counts |
| `dot-agents install <source>` | Install a GitHub or HTTPS pack, lock it, and sync |
| `dot-agents update [--frozen]` | Refresh all packs or verify locked revisions, then sync |
| `dot-agents diff [--profile <name>]` | Show a read-only unified diff and exit 1 on drift |
| `dot-agents sync [--dry-run] [--watch] [--profile <name>]` | Compile `.agents/` into all configured targets |
| `dot-agents status [--profile <name>]` | Show sync health for each configured target, active rule and skill counts, and configured and enabled MCP server counts |
| `dot-agents doctor [--profile <name>]` | Audit generated files, MCP executables on `PATH`, referenced environment variables, and drift. Exits 1 when issues are found |
| `dot-agents doctor --fix [--profile <name>]` | Recreate missing source directories, sync configured outputs, remove unchanged files from removed targets, then repeat diagnostics |
| `dot-agents add mcp <name> --command <cmd> [--args <args...>] [--env KEY=VALUE]... [--force]` | Register an MCP server in `.agents/config.toml` and sync immediately |
| `dot-agents --version` | Print the version |

All project commands accept `--dir <path>` (workspace root, default: current directory) and `--home <path>` (home directory to scan and sync, default: your user home).

### Check and repair a project

```sh
dot-agents status
dot-agents doctor
dot-agents sync --dry-run
dot-agents doctor --fix
```

`status` reads the current config and compares expected outputs with files on disk. A target shows **Drifted** if even one output differs or is missing. Use `doctor` for a failing exit code in CI and for MCP environment and executable checks.

`doctor --fix` requires a valid config. It creates missing `.agents/rules/` and `.agents/skills/` directories and applies the same sync and backup settings as `sync`. Review your source files first. Missing source content cannot be recovered, and edits to active generated outputs can be overwritten.

After removing a target from `project.targets`, use `doctor --fix` to clean up its project files. Cleanup only deletes recognized outputs whose content matches the last recorded manifest hash. It preserves modified or linked outputs and never deletes shared Codex home settings. The dry run above previews sync changes only. Missing MCP binaries and environment variables still require manual fixes.

### Examples

```sh
# Register a stdio MCP server. Flags like -y are passed through to --args.
dot-agents add mcp github --command npx --args -y @modelcontextprotocol/server-github \
  --env GITHUB_TOKEN='${GITHUB_TOKEN}'

# Python MCP server via uvx
dot-agents add mcp time --command uvx --args mcp-server-time

# Preview what a sync would change
dot-agents sync --dry-run

# Re-sync on every edit under .agents/
dot-agents sync --watch
```

## CI / GitHub Action

Commit the generated project files alongside `.agents/` so CI can check them for drift.

```yaml
name: Agent rules
on: [push, pull_request]
permissions:
  contents: read
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - uses: hidsp/dot-agents@v1.2.0
```

The Action runs `npx --yes dot-agents-cli@1.2.0 doctor` by default. To fail on drift and print the patch without checking MCP executables or environment variables, set the command to `diff`. The optional `profile` input selects a profile for `sync`, `status`, `diff`, or `doctor`. Omit it for the base configuration. Commit the outputs for the profile CI checks. For a monorepo, point `working-directory` at the subproject.

```yaml
- uses: hidsp/dot-agents@v1.2.0
  with:
    command: diff
    profile: ci
    working-directory: packages/app
```

## Configuration

`.agents/config.toml` is validated with a strict schema. An example with every section:

```toml
version = 1

[project]
name = "my-app"
targets = ["claude", "codex", "cursor", "windsurf", "cline", "copilot"]

[rules]
files = ["00-overview.md", "10-style.md"]

[skills]
enabled = true

[sync]
header = true
backup = true

[mcp.servers.github]
command = "npx"
args = ["-y", "@modelcontextprotocol/server-github"]
env = { GITHUB_TOKEN = "${GITHUB_TOKEN}" }

[mcp.servers.docs]
transport = "http"
url = "https://docs.example.com/mcp"
headers = { Authorization = "Bearer ${DOCS_TOKEN}" }

[mcp.servers.time]
command = "uvx"
args = ["mcp-server-time"]
targets = ["claude", "cursor"]
```

Rules are plain Markdown files listed in `rules.files`, compiled in order. Skills are Markdown files in `.agents/skills/`; each becomes a Claude Code slash command in `.claude/commands/`. If a skill has YAML frontmatter with a `description`, it is used as the command description; otherwise one is derived from the body.

MCP servers support `stdio` (default: `command`, `args`, `env`, `cwd`) and `http` / `sse` (`url`, `headers`) transports. Set `enabled = false` to keep a server in the manifest without syncing it.

## Project structure

```text
.agents/
  config.toml         Manifest: targets, rules, skills, MCP servers
  rules/
    00-overview.md    Project rules, compiled in order
    10-style.md
  skills/
    deploy.md         Reusable skill, synced to Claude Code commands
  profiles/
    work/
      10-testing.md   Additional work rules
  .lock.json          Remote pack revisions and SHA-256 hashes
  .manifest.json      Hashes of generated files (used for drift detection)
  .backup/            Timestamped backups of overwritten user files
```

## Architecture

```mermaid
flowchart LR
  subgraph Source["Single source of truth"]
    CFG[".agents/config.toml"]
    RULES[".agents/rules/*.md"]
    SKILLS[".agents/skills/*.md"]
    PROFILES[".agents/profiles/&lt;name&gt;/*.md"]
  end

  subgraph Core["dot-agents core"]
    SCHEMA["schema.ts\nZod validation"]
    COMPILER["compiler.ts\nTarget adapters"]
    PLAN["sync.ts\nPlan, diff, backup, write"]
    MANIFEST[".agents/.manifest.json"]
  end

  subgraph Targets["Generated outputs"]
    CLAUDE["CLAUDE.md\n.mcp.json\n.claude/commands/*.md"]
    CODEX["AGENTS.md\n~/.codex/config.toml"]
    CURSOR[".cursor/rules/dot-agents.mdc\n.cursor/mcp.json"]
    WINDSURF[".windsurfrules"]
    CLINE[".clinerules"]
    COPILOT[".github/copilot-instructions.md"]
  end

  DOCTOR["doctor.ts\nDrift, PATH, env checks"]

  CFG --> SCHEMA
  RULES --> SCHEMA
  SKILLS --> SCHEMA
  PROFILES --> PLAN
  SCHEMA --> COMPILER
  COMPILER --> PLAN
  PLAN <--> MANIFEST
  PLAN --> CLAUDE
  PLAN --> CODEX
  PLAN --> CURSOR
  CLAUDE --> DOCTOR
  CODEX --> DOCTOR
  CURSOR --> DOCTOR
  PLAN --> WINDSURF --> DOCTOR
  PLAN --> CLINE --> DOCTOR
  PLAN --> COPILOT --> DOCTOR
  CFG --> DOCTOR
```

## Programmatic SDK

Install with `npm install dot-agents-cli`. The ESM package includes TypeScript declarations. Importing it starts no prompts or filesystem operations.

```ts
import {
  loadConfig, resolveContext, runDoctor, runStatus, runSync, validateConfig,
  type DoctorReport, type DotAgentsConfig, type SyncResult,
} from "dot-agents-cli";

const context = resolveContext({});
const { config } = await loadConfig(context.root);
const proposed: DotAgentsConfig = validateConfig({
  ...config,
  project: { ...config.project, targets: ["claude", "copilot"] },
});
console.log("Proposed targets", proposed.project.targets);

// These operations read the saved configuration.
const status = await runStatus(context);
console.table(status.targets);
const preview: SyncResult = await runSync(context, { dryRun: true });
console.log("Pending writes", preview.changed);
const report: DoctorReport = await runDoctor(context);
console.log(report.issues);
```

`validateConfig` accepts an unknown object, applies schema defaults, and throws `ConfigError` on invalid input. Use `parseConfig` for TOML text. To initialize a new project and register a server, run the following once in a trusted workspace. The team preset imports project settings and syncs immediately.

```ts
import {
  addMcpServer, resolveContext, runDoctor, runInit, type McpServerConfig,
} from "dot-agents-cli";

const context = resolveContext({});
await runInit({ ...context, yes: true, preset: "team" });
const { config } = await addMcpServer({
  root: context.root,
  name: "docs",
  command: "node",
  args: ["scripts/docs-server.js"],
});
const server: McpServerConfig | undefined = config.mcp.servers.docs;
console.log(server?.transport);
const { repairs, issues } = await runDoctor({ ...context, fix: true });
console.log(repairs, issues);
```

The SDK accepts a profile in the project context. Use the same context for each operation so diagnostics match the proposed output.

```ts
import { listProfiles, resolveContext, runDoctor, runStatus, runSync } from "dot-agents-cli";

const work = resolveContext({ profile: "work" });
console.table(await listProfiles(work.root));
console.table((await runStatus(work)).targets);
console.log((await runSync(work, { dryRun: true })).changed);
console.log((await runDoctor(work)).issues);
```

The same pack operations are available in the SDK. Each returns a `PackResult` containing the processed lock entries and the sync result. An update with no installed packs returns `sync: null`.

```ts
import { resolveContext, runInstall, runUpdate } from "dot-agents-cli";

const context = resolveContext();
const { packs } = await runInstall(context, "github:hidsp/dot-agents/examples/review-pack");
console.log(packs[0]?.revision);
await runUpdate(context, { frozen: true });
```

## Requirements

- Node.js 20 or newer
- ESM only

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](./CONTRIBUTING.md) for setup, checks, and guidelines.

## License

[MIT](./LICENSE)
