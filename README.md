# dot-agents

[![CLI on npm](https://img.shields.io/npm/v/dot-agents-cli?label=CLI)](https://www.npmjs.com/package/dot-agents-cli)
[![MCP on npm](https://img.shields.io/npm/v/dot-agents-mcp?label=MCP)](https://www.npmjs.com/package/dot-agents-mcp)
[![CI](https://img.shields.io/github/actions/workflow/status/hidsp/dot-agents/ci.yml?branch=main&label=CI)](https://github.com/hidsp/dot-agents/actions/workflows/ci.yml)
[![License MIT](https://img.shields.io/badge/license-MIT-2864b0)](LICENSE)
[![CLI in HOL Registry](https://img.shields.io/badge/HOL_Registry-CLI-1a7f64)](https://hol.org/registry/plugins)
[![MCP on Glama](https://img.shields.io/badge/Glama-MCP-6750a4)](https://glama.ai/mcp/servers/@hidsp/dot-agents-mcp)

**Manage rules, skills and MCP settings for 12 AI coding agents from one `.agents/` directory.**

[![Animated terminal showing MCP preset installation, sync and live tool discovery](assets/demo.svg)](#quickstart)

**Version 1.4.2** protects edited files and supports [live MCP checks and 12 offline presets](#manage-mcp-servers) and [skill translation for four agents](#translate-a-skill). Existing manifests keep their target selection. [Profiles](#configuration-profiles) let you switch environments without editing shared settings.

[Fullstack starter](https://github.com/hidsp/dot-agents-starter-fullstack) / [Security pack](https://github.com/hidsp/dot-agents-pack-security) / [HOL catalog listing](https://github.com/hashgraph-online/awesome-ai-plugins/blob/main/README.md#tools--integrations)

## Documentation

- [Quickstart](#quickstart) · [MCP configuration](#manage-mcp-servers) · [Skills](#translate-a-skill) · [Profiles](#configuration-profiles)
- [Remote packs](#remote-packs) · [Safety](#safety) · [CLI reference](#cli-reference) · [GitHub Action](#ci--github-action) · [SDK](#programmatic-sdk)
- [Release and ecosystem compatibility](docs/releases.md)

## The problem

Every AI coding agent wants its own file in its own format. Use two agents and you maintain two copies of the same rules. Use four and the copies drift, MCP servers get registered in one tool but not another, and nobody remembers which `CLAUDE.md` is current.

| Without dot-agents | With dot-agents |
| --- | --- |
| Rules duplicated in `CLAUDE.md`, `AGENTS.md`, `.cursorrules`, and `.cursor/rules/*.mdc` | Rules live once in `.agents/rules/*.md` and compile to every target |
| MCP servers configured by hand in `~/.claude.json`, `.cursor/mcp.json`, `~/.codex/config.toml` | MCP servers declared once in `.agents/config.toml` and synced to the six MCP-capable adapters |
| Hand-edited generated files silently drift out of date | `dot-agents doctor` reports drift, missing binaries, and missing env vars |
| Onboarding a teammate means "copy my dotfiles" | Commit `.agents/`, run `dot-agents sync`, done |
| Overwriting a teammate's Codex config risks losing their settings | Unrelated settings are preserved, and user-managed files are backed up first |

## Quickstart

Install the [v1.4.2 release](https://github.com/hidsp/dot-agents/releases/tag/v1.4.2) with Node.js 20 or newer. The release archive works even when the npm version badge still shows a previous version.

```sh
npm install --global https://github.com/hidsp/dot-agents/releases/download/v1.4.2/dot-agents-cli-1.4.2.tgz
dot-agents init
dot-agents status
dot-agents doctor
```

In a terminal, choose a preset and press Space to toggle agents. Press Enter to confirm. **Custom** lets you review imports from both the project and home directory. Use `init --yes` to import everything without prompts or supply a preset for a project-only setup.

```sh
# Example for a different, uninitialized project
dot-agents init --preset team --target claude --target roo --target zed
```

Review imported rules, commands, MCP settings and generated files. Exclude `.agents/.backup/` from Git. Commit only shareable settings.

## Manage MCP servers

Use `mcp list --presets` anywhere. In an initialized project, add a preset, review the generated files and test the connection.

```sh
dot-agents mcp list --presets
dot-agents mcp add dot-agents
dot-agents mcp list
dot-agents mcp test dot-agents --timeout 30000
dot-agents mcp test --profile work --json
dot-agents mcp remove dot-agents
```

The profile example requires a configured `work` profile. Leave out the server name to test every enabled server. The default deadline is 10,000 ms per server, including startup, negotiation and every page of tool results. The accepted range is 1 to 300,000 ms. Up to four checks run at once. Allow extra time for a cold package cache.

**Review commands and endpoints before testing.** Listing and adding use a built-in registry with no network lookups. Adding a preset enables MCP sync and writes a pinned `npx -y` invocation. Adding and removing update the base configuration, then sync all configured agents. The six [MCP adapters](#what-gets-generated) write native server settings. Other targets continue to receive their supported files. Existing names require `--force`. An incomplete profile override that depends on a base server must be updated before removing it.

Within the MCP command group, only `mcp test` starts processes or contacts endpoints. It can download packages via `npx` and uses the permissions of the current account. Use `doctor` for static checks on untrusted projects. The probe sends `initialize`, `notifications/initialized` and `tools/list` without calling tools. It supports newline-delimited stdio and Streamable HTTP with JSON or event-stream replies. Legacy `sse` connections get a diagnostic. HTTP redirects are refused.

```text
MCP test  1 of 1 passed
Server          Status   Latency  Protocol    Tools
dot-agents      ok        140 ms  2025-11-25  4
```

With `--json`, `mcp test` returns `healthy`, `tested` and `servers`. Each result includes `name`, `transport`, `ok`, `latencyMs`, `protocolVersion`, `toolCount` and an optional `error`. Disabled entries are skipped. The command exits 1 if a probe fails, and 0 if all probes pass or no servers are enabled. `mcp list` shows required variable names and effective enablement without connecting.

### Built-in registry

| Preset | Server package or release | Required input |
| --- | --- | --- |
| `filesystem` | `@modelcontextprotocol/server-filesystem` | `FILESYSTEM_ROOT` for the allowed directory |
| `github` | `@modelcontextprotocol/server-github` (archived) | `GITHUB_PERSONAL_ACCESS_TOKEN` |
| `postgres` | `@modelcontextprotocol/server-postgres` (archived) | `DATABASE_URL` for a read-only role |
| `sqlite` | `@executeautomation/database-server` | `SQLITE_DB_PATH` |
| `playwright` | `@playwright/mcp` | None |
| `puppeteer` | `@modelcontextprotocol/server-puppeteer` (archived) | None |
| `fetch` | `mcp-fetch-server` | None |
| `memory` | `@modelcontextprotocol/server-memory` | None |
| `brave-search` | `@brave/brave-search-mcp-server` | `BRAVE_API_KEY` |
| `sequential-thinking` | `@modelcontextprotocol/server-sequential-thinking` | None |
| `context7` | `@upstash/context7-mcp` | None |
| `dot-agents` | CLI 1.4.2 and MCP 0.2.2 GitHub release archives | None |

Use `dot-agents mcp list --presets --json` for exact package versions, arguments and mappings. The CLI runs on Node.js 20+. The pinned filesystem, memory and sequential-thinking servers require Node.js 24+, fetch requires 22+, and Context7 requires 20.18.1+. Archived packages no longer receive upstream fixes. Review them and use least-privilege credentials, or register a maintained alternative with `--command`.

For example, `dot-agents mcp add github` writes the following configuration without reading the token.

```toml
[mcp.servers.github]
command = "npx"
args = ["-y", "@modelcontextprotocol/server-github@2025.4.8"]

[mcp.servers.github.env]
GITHUB_PERSONAL_ACCESS_TOKEN = "${GITHUB_PERSONAL_ACCESS_TOKEN}"
```

Keep credentials in environment variables. The live check resolves placeholders in memory, passes a restricted environment plus explicit mappings to stdio servers, and omits command output and secret values from reports. A resolved argument such as `DATABASE_URL` may be visible to local process monitors. Generated configs preserve placeholders. Check how your agent resolves them before use.

## Translate a skill

Create `.agents/skills/review.md`, enable skills, then run `dot-agents sync --dry-run` to inspect the translations before writing.

```markdown
---
description: Review changes for regressions
globs: ["src/**/*.ts", "tests/**/*.ts"]
alwaysApply: false
arguments: ["<path>", "[depth]"]
---

Review the selected changes. Report the risk and a focused regression test.
```

| Target | Output | Translation |
| --- | --- | --- |
| Claude Code | `.claude/commands/review.md` | Description and `argument-hint`. Native Claude metadata such as `allowed-tools` stays here. |
| Cursor | `.cursor/rules/skill-review.mdc` | Description, comma-separated `globs` and boolean `alwaysApply`. Argument guidance goes in the Markdown body. |
| Google Antigravity | `.agent/workflows/review.md` | Description in frontmatter and argument guidance in the body. |
| Roo Code | `.roo/commands/review.md` | Description and `argument-hint`. |

A hint can be a string or a list of strings. An explicit `argument-hint` wins over `arguments`. Missing descriptions are derived from the Markdown. Only literal `alwaysApply: true` opts into automatic application. Skill rules have a `skill-` prefix to avoid replacing Cursor's shared `dot-agents.mdc`. Existing manual outputs are backed up when backups are enabled. Commit the new Cursor outputs when upgrading a project that checks drift in CI.

## Initialization presets

Choose one preset in a fresh project. Each runs without prompts, imports project rules, writes a starter rule if needed, selects all 12 targets unless restricted by `--target`, and performs the first sync. Presets skip home directory imports.

| Command | What it sets up |
| --- | --- |
| `dot-agents init --preset minimal` | Rules only. Skills and MCP sync are disabled. |
| `dot-agents init --preset team` | Shared rules, imported commands and workflows or a starter review skill, and a GitHub Actions drift check. MCP sync stays disabled. |
| `dot-agents init --preset full` | Team setup plus project MCP imports and disabled local and HTTP server examples. Review the examples before enabling them. |

Team and full preserve an existing `.github/workflows/dot-agents.yml`. Commit the generated project outputs so the workflow can compare them with your sources. Full can update managed Codex home settings when active servers are configured. For minimal and team, `[mcp]` has `enabled = false` so existing MCP files stay untouched. Adding a server with `dot-agents add mcp` enables MCP sync.

To choose a default for new projects, create `~/.config/dot-agents/config.toml` under your home directory (or the directory passed to `--home`).

```toml
[init]
preset = "team"
```

An explicit `--preset` skips prompts. A global default preselects the interactive choice and applies to `--yes` when no explicit preset is given.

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

This read-only check prints a unified diff from files on disk to the expected output of `sync`. It includes all active rule files, skill commands and workflows, project MCP files, and changes to managed entries in `~/.codex/config.toml`. It exits **0** when clean and **1** on drift. `sync --dry-run` previews the same changes without failing on drift. Use `doctor` to check executables and environment references as well.

Set `NO_COLOR=1` for plain patches in CI. Diffs contain file contents. Keep secrets out of configs and restrict access to logs.

## Terminal and JSON output

Interactive terminals show rounded cards and a sync tree with relative paths, backup locations and counts. Use `NO_COLOR=1` to disable color. Pipes receive plain text without ANSI formatting. For scripts, request a single JSON document.

```sh
dot-agents status --profile work --json
dot-agents diff --profile work --json
dot-agents doctor --profile work --json
```

`status` returns counts, targets and `synced`. It exits 0 on a successful inspection even with drift. `diff` returns `changed` and `files`, and exits 1 on drift. JSON patches include Markdown text. Configuration changes have `redacted: true` and `diff: null` to keep credentials and home settings out of logs. `doctor` returns `healthy`, `issues`, `checked` and optional repair results. Unresolved issues exit 1. Protect logs containing project instructions.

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

Try typing `dot-agents init --target ` or `dot-agents init --preset ` and pressing Tab. The command prints a native script to standard output and leaves shell profiles unchanged.

## What gets generated

By default, generated rule files include `AUTO-GENERATED BY dot-agents. DO NOT EDIT DIRECTLY`. Edit `.agents/` instead and re-run `dot-agents sync`.

The [target matrix](#dot-agents-ecosystem) lists all 12 rule paths. `init` imports existing Markdown and skips generated rules and skills. Existing configurations retain their target lists. With no `project.targets`, sync still uses Claude Code, OpenAI Codex CLI and Cursor.

| Target | Additional managed files |
| --- | --- |
| Claude Code | `.mcp.json` and `.claude/commands/<skill>.md` |
| OpenAI Codex CLI | Managed servers in `~/.codex/config.toml` |
| Cursor | `.cursor/mcp.json` and `.cursor/rules/skill-<skill>.mdc` |
| Google Antigravity | `.agent/mcp_config.json` and `.agent/workflows/<skill>.md` |
| Aider | `.aider.conf.yml` adds `CONVENTIONS.md` to `read` while preserving other paths and settings |
| Roo Code | `.roo/mcp.json` and `.roo/commands/<skill>.md` |
| Continue | `.continue/mcpServers/dot-agents.yaml` |

Limit individual servers to `claude`, `codex`, `cursor`, `antigravity`, `roo` or `continue` using `targets`. Shared Aider and Codex files are preserved during orphan cleanup. Review generated configurations before allowing agents to launch commands.

### Safety

- **Dry run first.** `dot-agents sync --dry-run` prints a colored unified diff of every file that would change and writes nothing.
- **Backups before overwrites.** When sync or repair replaces an existing file without a matching manifest hash (for example a hand-written `AGENTS.md`), the original is copied to `.agents/.backup/<timestamp>/` first. Add `.agents/.backup/` to `.gitignore`.
- **Recovery policy.** Manual changes always receive a backup, even with legacy `backup = false`. Read-only and malformed JSON targets block writes. Sync stages updates, rolls back failures when possible and retires unchanged obsolete skills. Review edited orphan files manually.
- **Automation.** Use `dot-agents init --preset full --yes --json` for a summary. Update existing CI workflows to `hidsp/dot-agents@v1.4.2`. Continue YAML keeps document version 1.4.0 across CLI patches.
- **Safe Codex merge.** `~/.codex/config.toml` is shared with your personal setup. Sync updates only the servers it owns, removes servers it previously owned but no longer declares, and preserves unrelated settings.
- **Secrets stay as references.** Write `GITHUB_TOKEN = "${GITHUB_TOKEN}"` in your config; the placeholder is passed through to agent configs. `dot-agents doctor` checks that the variable is set without ever printing its value.
- **Watch mode.** `dot-agents sync --watch` re-syncs whenever `.agents/` changes.

## CLI reference

| Command | Description |
| --- | --- |
| `dot-agents completion <shell>` | Print completions for Bash, Zsh, Fish, or PowerShell |
| `dot-agents init --preset <name>` | Initialize a minimal, team, or full project without prompts |
| `dot-agents init [--yes] [--target <agent>]...` | Choose a preset and targets interactively, or import with `--yes` |
| `dot-agents profile create <name>` | Add a profile section and its Markdown directory |
| `dot-agents profile list` | Show configured profiles, targets, and extra rule counts |
| `dot-agents install <source>` | Install a GitHub or HTTPS pack, lock it, and sync |
| `dot-agents update [--frozen]` | Refresh all packs or verify locked revisions, then sync |
| `dot-agents diff [--profile <name>] [--json]` | Show a read-only unified diff and exit 1 on drift |
| `dot-agents sync [--dry-run] [--watch] [--profile <name>]` | Compile `.agents/` into all configured targets |
| `dot-agents status [--profile <name>] [--json]` | Show sync health for each configured target, active rule and skill counts, and configured and enabled MCP server counts |
| `dot-agents doctor [--profile <name>] [--json]` | Audit generated files, MCP executables on `PATH`, referenced environment variables, and drift. Exits 1 when issues are found |
| `dot-agents doctor --fix [--profile <name>] [--json]` | Recreate missing source directories, sync configured outputs, remove unchanged files from removed targets, then repeat diagnostics |
| `dot-agents mcp list [--presets] [--profile <name>] [--json]` | Show configured servers or the offline registry |
| `dot-agents mcp add <name> [--command <cmd>] [--force] [--json]` | Add a preset or a custom stdio command and sync |
| `dot-agents mcp remove <name> [--json]` | Remove a base server and sync |
| `dot-agents mcp test [name] [--timeout <ms>] [--profile <name>] [--json]` | Probe enabled servers and report connection health |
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
# Register a custom stdio command with an explicit environment mapping
dot-agents mcp add docs --command node --args scripts/docs.mjs --env TOKEN='${DOCS_TOKEN}'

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
      - uses: hidsp/dot-agents@v1.4.2
```

The Action runs `npx --yes dot-agents-cli@1.4.2 doctor` by default. When that npm version is unavailable it builds the tagged checkout with its lockfile and runs the same command. To fail on drift and print the patch without checking MCP executables or environment variables, set the command to `diff`. The optional `profile` input selects a profile for `sync`, `status`, `diff`, or `doctor`. Omit it for the base configuration. Commit the outputs for the profile CI checks. For a monorepo, point `working-directory` at the subproject.

```yaml
- uses: hidsp/dot-agents@v1.4.2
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
targets = ["claude", "codex", "cursor", "windsurf", "cline", "copilot", "antigravity", "aider", "roo", "continue", "zed", "amazonq"]

[rules]
files = ["00-overview.md", "10-style.md"]

[skills]
enabled = true

[sync]
header = true
backup = true

[mcp.servers.github]
command = "npx"
args = ["-y", "@modelcontextprotocol/server-github@2025.4.8"]
env = { GITHUB_PERSONAL_ACCESS_TOKEN = "${GITHUB_PERSONAL_ACCESS_TOKEN}" }

[mcp.servers.docs]
transport = "http"
url = "https://docs.example.com/mcp"
headers = { Authorization = "Bearer ${DOCS_TOKEN}" }

[mcp.servers.time]
command = "uvx"
args = ["mcp-server-time"]
targets = ["claude", "cursor"]
```

Rules are plain Markdown files listed in `rules.files`, compiled in order. Skills in `.agents/skills/` become Claude Code and Roo Code commands, Cursor rules and Google Antigravity workflows. If a skill has YAML frontmatter with a `description`, it is used as the command description; otherwise one is derived from the body.

MCP servers support `stdio` (default: `command`, `args`, `env`, `cwd`) and `http` / `sse` (`url`, `headers`) transports. Set `enabled = false` to keep a server in the manifest without syncing it.

## Project structure

```text
.agents/
  config.toml         Manifest: targets, rules, skills, MCP servers
  rules/
    00-overview.md    Project rules, compiled in order
    10-style.md
  skills/
    deploy.md         Reusable skill, translated for four adapters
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

  CFG --> SCHEMA
  RULES --> COMPILER
  SKILLS --> COMPILER
  PROFILES --> COMPILER
  SCHEMA --> COMPILER
  COMPILER --> PLAN
  PLAN <--> MANIFEST
  PLAN --> RULEOUT["12 rule targets"]
  PLAN --> MCP["6 MCP adapters"]
  PLAN --> SKILLOUT["4 skill adapters"]
  PLAN --> CHECK["Status, diff and doctor"]
```

## Programmatic SDK

Install the [release archive](#quickstart) as a project dependency by omitting `--global`. The ESM package includes TypeScript declarations. Importing it starts no prompts or filesystem operations.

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

## dot-agents Ecosystem

| Project | Role |
| --- | --- |
| [dot-agents](https://github.com/hidsp/dot-agents) | CLI and TypeScript SDK for rules, skills, profiles and MCP configuration |
| [dot-agents-mcp](https://github.com/hidsp/dot-agents-mcp) | Companion MCP server for inspection, previews and repairs over stdio |
| [dot-agents-starter-fullstack](https://github.com/hidsp/dot-agents-starter-fullstack) | Next.js and TypeScript starter with project rules and CI checks |
| [dot-agents-pack-security](https://github.com/hidsp/dot-agents-pack-security) | Installable security rules, audit skill and disabled scanner template |

**CLI 1.4.2** supports 12 agents. The companion server is **dot-agents-mcp 0.2.2**.

| Agent | Target | Rule file |
| --- | --- | --- |
| Claude Code | `claude` | `CLAUDE.md` |
| OpenAI Codex CLI | `codex` | `AGENTS.md` |
| Cursor | `cursor` | `.cursor/rules/dot-agents.mdc` |
| Windsurf | `windsurf` | `.windsurfrules` |
| Cline | `cline` | `.clinerules` |
| GitHub Copilot | `copilot` | `.github/copilot-instructions.md` |
| Google Antigravity | `antigravity` | `.agent/rules/dot-agents.md` |
| Aider | `aider` | `CONVENTIONS.md` |
| Roo Code | `roo` | `.roo/rules/dot-agents.md` |
| Continue | `continue` | `.continue/rules/dot-agents.md` |
| Zed AI | `zed` | `.rules` |
| Amazon Q Developer | `amazonq` | `.amazonq/rules/dot-agents.md` |

[CLI commands](https://github.com/hidsp/dot-agents#cli-reference) include `init`, `sync`, `status`, `diff`, `doctor --fix`, `mcp list`, `mcp add`, `mcp remove`, `mcp test`, `install <source>`, `update`, `profile list`, `profile create <name>`, `add mcp <name> --command <cmd>` and `completion <shell>`. Use `--profile <name>` with `sync`, `status`, `diff` or `doctor`. The last three also support `--json`.

## Requirements

- Node.js 20 or newer
- ESM only

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](./CONTRIBUTING.md) for setup, checks, and guidelines.

## License

[MIT](./LICENSE)
