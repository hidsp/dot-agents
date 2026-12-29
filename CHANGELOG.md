# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.4.2] - 2026-12-29

- Protect manual edits and quoted generation markers. Stage sync and MCP updates, reject read-only outputs and roll back failed writes.
- Retire unchanged skills and owned Aider references. Preserve shared settings, reject unmanaged Codex conflicts and protect malformed MCP JSON.
- Normalize BOM and Markdown extensions, stabilize Continue output, add init JSON, align the Action and restore Commander 14 for Node 20.

## [1.4.1] - 2026-12-29

- Wait for local MCP child-process termination before returning, including on Windows.
- Wait for in-flight watcher writes on shutdown and prevent watcher recreation after closure.
- Expand CI coverage to Linux, macOS and Windows with Node 20, 22 and 24.
- Restrict CI credentials, clarify pending npm publication, and add release/compatibility documentation.
- Keep existing release downloads pinned until the patch is released.

## [1.4.0] - 2026-12-29

### Added

- Manage servers with `mcp list`, `mcp add`, `mcp remove` and `mcp test`. All four commands support `--json`. The original `add mcp` syntax still works.
- Discover 12 bundled presets offline. Installation preserves environment placeholders and syncs configured targets. Review archived packages before use.
- Test trusted stdio and Streamable HTTP servers with a per-server deadline. Inspect latency, negotiated protocol and paginated tool counts. Missing credentials and binaries produce diagnostics without exposing values.
- Translate skill metadata for Claude Code, Cursor, Google Antigravity and Roo Code. Cursor receives a separate `skill-<name>.mdc` file with glob and activation settings.

### Upgrade notes

- Run `dot-agents sync --dry-run` and commit the new Cursor skill outputs if skills are enabled. Review changes in generated commands and workflows before syncing.
- The composite Action and generated workflows use `hidsp/dot-agents@v1.4.0`. Static doctor checks do not start MCP servers.

## [1.3.0] - 2026-12-29

### Added

- Sync, import and audit rules for Google Antigravity, Aider, Roo Code, Continue, Zed AI and Amazon Q Developer. New projects offer 12 targets. Existing manifests retain their original target selection.
- Generate Antigravity workflows and Roo commands, JSON MCP settings for both, and Continue MCP YAML. Merge Aider's `read` list without replacing unrelated settings.
- Select a preset and agents during interactive init, or repeat `--target` to script a selection. All four completion scripts include the new target names.
- Inspect terminal cards, a tree of generated files and backups, and typo suggestions. Request JSON from `status`, `diff` and `doctor`. JSON diff output hides config contents.

### Changed

- The composite Action and generated workflows target v1.3.0. If npm publication is pending, the Action builds the tagged source.
- Profiles introduced in v1.2.0 support all 12 agents. The v1.2.0 release remains unchanged.

## [1.2.0] - 2026-12-29

### Added

- Create named environments with `dot-agents profile create <name>`. Use `dot-agents profile list` to inspect each target list and extra rule count.
- Select a profile with `--profile <name>` on `sync`, `status`, `diff`, and `doctor`, including watch, dry-run, and repair modes. Omitting the flag keeps the base configuration.
- Set profile targets, append ordered Markdown from `.agents/profiles/<name>/`, and override MCP servers, environment variables, and headers without rewriting shared settings.
- Use `createProfile`, `listProfiles`, `resolveProfile` and profile-aware project contexts in the TypeScript SDK.
- Find the HOL Registry, companion MCP server, Glama listing, fullstack starter, and security pack in the README badges.

### Changed

- The composite GitHub Action runs `dot-agents-cli@1.2.0` and accepts an optional `profile` input. Newly generated team workflows use `hidsp/dot-agents@v1.2.0`.
- Profile repairs preserve outputs for other environments. Base repairs retain targets declared by a profile. Existing version 1 TOML files remain valid.

## [1.1.0] - 2026-12-28

### Added

- Install rules, skills and MCP templates from public GitHub repositories, subpaths and direct HTTPS URLs with `dot-agents install <source>`. Try `dot-agents install github:hidsp/dot-agents/examples/review-pack`.
- Track source revisions, SHA-256 hashes and ownership in `.agents/.lock.json`. Commit the lockfile alongside the vendored files for offline sync.
- Refresh installed packs and sync once with `dot-agents update`. Use `update --frozen` to restore the locked GitHub commits and verify HTTPS content without advancing the lock.
- Review all active targets with `dot-agents diff`. It prints colorized unified diffs, writes nothing and exits 1 on drift.
- Use the typed `runInstall` and `runUpdate` SDK exports and shell completions for the new commands.

### Safety and compatibility

- New MCP templates start disabled for review. Name collisions and local edits stop updates. Changed, active server definitions require explicit deactivation before replacement.
- Fixed shared nested config defaults across SDK calls and missing diff hunks for newline-only changes.
- The composite GitHub Action and generated team workflow target v1.1.0. Existing version 1 TOML configurations need no migration.

## [1.0.0] - 2026-12-26

First stable release of the CLI and TypeScript SDK. Existing version 1 TOML files remain valid and require no migration.

### Added

- Generate Bash, Zsh, Fish, and PowerShell completions for both executable names, including command flags and preset choices.
- Initialize rules only with `--preset minimal`, add shared skills and a CI drift check with `team`, or include project MCP imports and disabled stdio and HTTP examples with `full`.
- Choose a global default in `~/.config/dot-agents/config.toml`. An explicit preset overrides that default. Presets scan project files only and select all six rule targets.
- Use `mcp.enabled = false` to leave existing MCP outputs untouched. The SDK exposes the preset type and supported values.
- Added structured bug reports, feature requests, a pull request checklist, and coordinated vulnerability disclosure guidance.

### Changed

- The composite GitHub Action and generated team workflow target v1.0.0.
- The animated terminal demo walks through initialization, status, synchronization, and diagnostics with all six tools.

## [0.3.0] - 2026-12-26

### Added

- `dot-agents status` reports sync health for each configured target, active rules and skills, and configured and enabled MCP servers without writing files.
- `dot-agents doctor --fix` repairs drift, restores missing source directories, and removes unchanged project outputs for removed targets. It preserves edited orphans and checks for remaining issues.
- The typed SDK now exports `validateConfig`, `runStatus`, `DotAgentsConfig`, `McpServerConfig`, `StatusReport`, and `DoctorRepairs`.

### Changed

- The composite GitHub Action runs `dot-agents-cli@0.3.0`.

## [0.2.0] - 2026-12-26

### Added

- Import and sync project rules for Windsurf (`.windsurfrules`), Cline (`.clinerules`), and GitHub Copilot (`.github/copilot-instructions.md`). All three support dry runs, backups, and drift checks.
- Run `doctor` in CI with `hidsp/dot-agents@v0.2.0`. The composite Action accepts `command` and `working-directory` inputs.

## [0.1.1] - 2026-12-21

### Fixed

- Added the `dot-agents-cli` executable alias so `npx dot-agents-cli` resolves correctly.

## [0.1.0] - 2026-12-21

### Added

- `dot-agents init` to scan a workspace and home directory for existing rules, skills, and MCP server configs and import them into `.agents/`. Supports `--yes` for non-interactive setup.
- `dot-agents sync` to compile `.agents/config.toml`, `.agents/rules/*.md`, and `.agents/skills/*.md` into Claude Code, OpenAI Codex CLI, and Cursor configs. Supports `--dry-run` (colored unified diff) and `--watch`.
- Target adapters:
  - Claude Code: `CLAUDE.md`, `.mcp.json`, `.claude/commands/*.md`
  - OpenAI Codex CLI: `AGENTS.md`, `~/.codex/config.toml` (merged `mcp_servers` entries that preserve unrelated user settings)
  - Cursor: `.cursor/rules/dot-agents.mdc`, `.cursor/mcp.json`
- `dot-agents doctor` to audit generated files, check MCP executables on `PATH`, detect missing environment variables referenced as `${VAR}` without printing values, and report drift between `.agents/` and generated outputs.
- `dot-agents add mcp <name> --command <cmd> [--args ...] [--env KEY=VALUE]` to register an MCP server and sync immediately.
- Automatic timestamped backups in `.agents/.backup/` before modifying user-managed files.
- Typed programmatic API exported from the package root.
