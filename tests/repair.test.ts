import { mkdir, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getManifestPath, loadManifest, pathExists, runDoctor, runSync, sha256,
} from "../src/index.js";
import { buildProgram } from "../src/program.js";
import { createWorkspace, readFixture, writeAgentsConfig, writeFixture, type TestWorkspace } from "./helpers.js";

describe("doctor --fix", () => {
  let workspace: TestWorkspace;
  beforeEach(async () => {
    workspace = await createWorkspace();
  });
  afterEach(async () => {
    await workspace.cleanup();
  });

  it("restores both source directories and missing outputs only when requested", async () => {
    const { root } = workspace;
    await writeAgentsConfig(root, '[project]\ntargets = ["copilot"]');
    expect((await runDoctor(workspace)).issues).toHaveLength(1);
    expect(await pathExists(join(root, ".agents/rules"))).toBe(false);
    const result = await runDoctor({ ...workspace, fix: true });
    expect(result.issues).toEqual([]);
    expect(result.repairs).toMatchObject({ created: [".agents/rules", ".agents/skills"], synced: 1 });
    for (const dir of ["rules", "skills"]) expect(await pathExists(join(root, ".agents", dir))).toBe(true);
    expect((await runDoctor({ ...workspace, fix: true })).repairs).toMatchObject({ created: [], synced: 0 });
  });

  it("repairs edits through the command and reports clean health", async () => {
    const { root, homeDir } = workspace;
    await writeAgentsConfig(root, '[project]\ntargets = ["cline", "windsurf"]');
    await writeFixture(root, ".agents/rules/base.md", "Run tests.");
    await runSync(workspace);
    await writeFixture(root, ".clinerules", "Edited");
    await rm(join(root, ".windsurfrules"));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await buildProgram().parseAsync(["doctor", "--fix", "--dir", root, "--home", homeDir], { from: "user" });
    expect(log).toHaveBeenCalledWith(expect.stringContaining("All checks passed"));
    expect(await readFixture(root, ".clinerules")).toContain("Run tests.");
    expect(await readFixture(root, ".windsurfrules")).toContain("Run tests.");
  });

  it("prunes disabled target outputs including JSON and commands but keeps shared Codex settings", async () => {
    const { root, homeDir } = workspace;
    await writeAgentsConfig(root, '[project]\ntargets = ["claude", "codex", "cursor", "cline"]\n[mcp.servers.demo]\ncommand = "node"');
    await writeFixture(root, ".agents/skills/review.md", "Review.");
    await runSync(workspace);
    const home = await readFixture(homeDir, ".codex/config.toml");
    await writeAgentsConfig(root, '[project]\ntargets = ["cline"]');
    await runSync(workspace);
    await rm(join(root, "AGENTS.md"));
    const report = await runDoctor({ ...workspace, fix: true });
    expect(report.repairs?.removed.sort()).toEqual([
      ".claude/commands/review.md", ".cursor/mcp.json", ".cursor/rules/dot-agents.mdc", ".cursor/rules/skill-review.mdc", ".mcp.json", "CLAUDE.md",
    ]);
    for (const key of report.repairs?.removed ?? []) expect(await pathExists(join(root, key))).toBe(false);
    expect(Object.keys((await loadManifest(root)).files).sort()).toEqual([".clinerules", "home:.codex/config.toml"]);
    expect(await readFixture(homeDir, ".codex/config.toml")).toBe(home);
  });

  it("preserves edited, untracked and unrelated files even with forged manifest entries", async () => {
    const { root } = workspace;
    await writeAgentsConfig(root, '[project]\ntargets = ["cline"]');
    await runSync(workspace);
    const manifest = await loadManifest(root);
    for (const key of ["notes.md", "../outside.md"]) {
      await writeFixture(root, key, "Private");
      manifest.files[key] = { target: "cline", scope: "project", hash: sha256("Private") };
    }
    await writeFixture(root, ".agents/.manifest.json", JSON.stringify(manifest));
    await writeFixture(root, ".clinerules", "Edited");
    await writeFixture(root, "AGENTS.md", "Manual");
    await writeAgentsConfig(root, '[project]\ntargets = ["windsurf"]');
    const result = await runDoctor({ ...workspace, fix: true });
    expect(result.repairs?.preserved).toEqual([".clinerules"]);
    expect(await readFixture(root, ".clinerules")).toBe("Edited");
    expect(await readFixture(root, "AGENTS.md")).toBe("Manual");
    for (const key of ["notes.md", "../outside.md"]) expect(await readFixture(root, key)).toBe("Private");
  });

  it("does not follow a linked parent during orphan removal", async () => {
    const { root, homeDir } = workspace;
    await writeAgentsConfig(root, '[project]\ntargets = ["copilot"]');
    await runSync(workspace);
    const file = ".github/copilot-instructions.md";
    const original = await readFixture(root, file);
    await rm(join(root, ".github"), { recursive: true });
    await mkdir(join(homeDir, "other"));
    await writeFixture(homeDir, "other/copilot-instructions.md", original);
    await symlink(join(homeDir, "other"), join(root, ".github"), "junction");
    await writeAgentsConfig(root, '[project]\ntargets = ["cline"]');
    expect((await runDoctor({ ...workspace, fix: true })).repairs?.preserved).toEqual([file]);
    expect(await readFixture(root, file)).toBe(original);
  });

  it("leaves MCP environment and executable failures visible after repair", async () => {
    await writeAgentsConfig(workspace.root, '[project]\ntargets = ["cursor"]\n[mcp.servers.demo]\ncommand = "missing-tool"\nargs = ["${TOKEN}"]');
    const report = await runDoctor({ ...workspace, fix: true, env: {} });
    expect(report.issues.map((issue) => issue.category)).toEqual(["env", "executable"]);
  });

  it("validates the plan before modifying a broken project", async () => {
    await writeAgentsConfig(workspace.root, '[rules]\nfiles = ["missing.md"]');
    await expect(runDoctor({ ...workspace, fix: true })).rejects.toThrow("Rule file not found");
    expect(await pathExists(getManifestPath(workspace.root))).toBe(false);
    expect(await pathExists(join(workspace.root, ".agents/skills"))).toBe(false);
  });
});
