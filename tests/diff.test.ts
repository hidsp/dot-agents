import { rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { pc } from "../src/utils/ui.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateUnifiedDiff, pathExists, runSync, TARGETS } from "../src/index.js";
import { buildProgram } from "../src/program.js";
import { createWorkspace, readFixture, writeAgentsConfig, writeFixture, type TestWorkspace } from "./helpers.js";

describe("dot-agents diff", () => {
  let workspace: TestWorkspace;
  let root: string;
  const previous = process.exitCode;

  beforeEach(async () => {
    workspace = await createWorkspace();
    root = workspace.root;
    await writeAgentsConfig(root, `[project]\ntargets = ${JSON.stringify(TARGETS)}\n[mcp.servers.demo]\ncommand = "node"`);
    await writeFixture(root, ".agents/rules/base.md", "Run tests.");
    await writeFixture(root, ".agents/skills/check.md", "Check the change.");
    process.exitCode = 0;
  });
  afterEach(async () => {
    process.exitCode = previous;
    await workspace.cleanup();
  });

  async function diff() {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await buildProgram().parseAsync(["diff", "--dir", root, "--home", workspace.homeDir], { from: "user" });
    return log.mock.calls.flat().join("\n");
  }

  it("returns 0 when clean and leaves the manifest untouched", async () => {
    await runSync(workspace);
    const path = join(root, ".agents/.manifest.json");
    const before = await stat(path);
    expect(await diff()).toContain("in sync");
    expect(process.exitCode).toBe(0);
    expect((await stat(path)).mtimeMs).toBe(before.mtimeMs);
  });

  it("prints creation hunks for all twelve targets, MCP outputs and skill commands without writing", async () => {
    const output = stripVTControlCharacters(await diff());
    expect(process.exitCode).toBe(1);
    const names = ["CLAUDE.md", "AGENTS.md", ".cursor/rules/dot-agents.mdc", ".windsurfrules",
      ".clinerules", ".github/copilot-instructions.md", ".mcp.json", ".cursor/mcp.json",
      "~/.codex/config.toml", ".claude/commands/check.md", ".cursor/rules/skill-check.mdc", ".agent/rules/dot-agents.md",
      ".agent/workflows/check.md", ".agent/mcp_config.json", "CONVENTIONS.md", ".aider.conf.yml",
      ".roo/rules/dot-agents.md", ".roo/commands/check.md", ".roo/mcp.json", ".continue/rules/dot-agents.md",
      ".continue/mcpServers/dot-agents.yaml", ".rules", ".amazonq/rules/dot-agents.md"];
    for (const name of names) {
      expect(output).toContain(`--- a/${name}\n+++ b/${name}\n@@ -0,0 +1,`);
      const path = name.startsWith("~/") ? join(workspace.homeDir, name.slice(2)) : join(root, name);
      expect(await pathExists(path)).toBe(false);
    }
    expect(await pathExists(join(root, ".agents/.manifest.json"))).toBe(false);
    expect(await pathExists(join(root, ".agents/.backup"))).toBe(false);
  });

  it("prints only changed files and distinguishes missing files from modified content", async () => {
    await runSync(workspace);
    await writeFixture(root, "AGENTS.md", "Local edit.\n");
    await rm(join(root, ".windsurfrules"));
    const raw = await diff();
    expect(process.exitCode).toBe(1);
    expect(raw).toContain(pc.red("-Local edit."));
    expect(raw).toContain(pc.green("+Run tests."));
    const output = stripVTControlCharacters(raw);
    expect(output).toContain("--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1,1 +1,");
    expect(output).toContain("--- a/.windsurfrules");
    expect(output).not.toContain("CLAUDE.md");
    expect(await readFixture(root, "AGENTS.md")).toBe("Local edit.\n");
    expect(await pathExists(join(root, ".windsurfrules"))).toBe(false);
  });

  it("audits the merged Codex configuration and leaves unrelated settings alone", async () => {
    await runSync(workspace);
    const home = workspace.homeDir;
    const text = 'model = "local"\n[mcp_servers.demo]\ncommand = "changed"\n';
    await writeFixture(home, ".codex/config.toml", text);
    const output = stripVTControlCharacters(await diff());
    expect(output).toContain("+++ b/~/.codex/config.toml");
    expect(output).toContain('-command = "changed"');
    expect(output).toContain('+command = "node"');
    expect(output).not.toContain('-model = "local"');
    expect(process.exitCode).toBe(1);
    expect(await readFixture(home, ".codex/config.toml")).toBe(text);
  });

  it("ignores disabled targets and unmanaged MCP files", async () => {
    await writeAgentsConfig(root, '[project]\ntargets = ["claude"]\n[mcp]\nenabled = false');
    await runSync(workspace);
    await writeFixture(root, ".mcp.json", "unmanaged");
    await writeFixture(root, ".clinerules", "unmanaged");
    expect(await diff()).toContain("in sync");
    expect(process.exitCode).toBe(0);
  });

  it("emits hunks even when only the newline style or final newline changed", () => {
    expect(generateUnifiedDiff("file", "same", "same\n")).toContain(
      "@@ -1,1 +1,1 @@\n-same\n\\ No newline at end of file\n+same\n",
    );
    expect(generateUnifiedDiff("file", "same\r\n", "same\n")).toContain("-same\r\n+same\n");
  });
});
