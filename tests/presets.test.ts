import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse } from "yaml";
import {
  addMcpServer, loadConfig, pathExists, runDoctor, runInit, runSync, TARGETS,
} from "../src/index.js";
import { buildProgram } from "../src/program.js";
import { createWorkspace, readFixture, writeFixture, type TestWorkspace } from "./helpers.js";

const workflow = ".github/workflows/dot-agents.yml";
const globalConfig = ".config/dot-agents/config.toml";

describe("init presets", () => {
  let workspace: TestWorkspace;
  beforeEach(async () => {
    workspace = await createWorkspace();
  });
  afterEach(async () => {
    await workspace.cleanup();
  });

  it.each(["minimal", "team", "full"] as const)("initializes %s without prompts and syncs once", async (preset) => {
    const { root, homeDir } = workspace;
    await writeFixture(homeDir, ".claude/CLAUDE.md", "Personal instructions");
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await buildProgram().parseAsync(["init", "--preset", preset, "--dir", root, "--home", homeDir], { from: "user" });
    const { config } = await loadConfig(root);
    expect(config.project.targets).toEqual(TARGETS);
    expect(config.skills.enabled).toBe(preset !== "minimal");
    expect(await pathExists(join(root, workflow))).toBe(preset !== "minimal");
    expect(await pathExists(join(root, ".claude/commands/review.md"))).toBe(preset !== "minimal");
    expect(await readFixture(root, "AGENTS.md")).not.toContain("Personal instructions");
    expect(await readFixture(root, "AGENTS.md")).toContain("Run the test suite");
    expect(await readFixture(root, ".agents/.gitignore")).toContain(".backup/");
    expect((await runDoctor(workspace)).issues).toEqual([]);
    expect((await runSync(workspace)).changed).toBe(0);
    await expect(runInit({ ...workspace, yes: true, preset })).rejects.toThrow("already initialized");
  });

  it("minimal imports project rules but leaves skills and MCP configs unmanaged", async () => {
    const { root } = workspace;
    await writeFixture(root, ".clinerules", "Check errors.");
    await writeFixture(root, ".claude/commands/check.md", "Original.");
    const json = '{"mcpServers":{"custom":{"command":"node"}}}';
    await writeFixture(root, ".mcp.json", json);
    const result = await runInit({ ...workspace, yes: false, preset: "minimal" });
    expect(result.rulesWritten).toEqual(["cline.md"]);
    expect(result.skillsWritten).toEqual([]);
    expect(result.sync?.files).toHaveLength(TARGETS.length + 1);
    expect(await readFixture(root, ".mcp.json")).toBe(json);
    expect(await readFixture(root, ".claude/commands/check.md")).toBe("Original.");
    expect(await pathExists(join(root, ".cursor/mcp.json"))).toBe(false);
    expect((await loadConfig(root)).config.mcp.enabled).toBe(false);
  });

  it("team imports commands and writes a read-only doctor workflow", async () => {
    const { root } = workspace;
    await writeFixture(root, ".claude/commands/docs.md", "Review docs.");
    const result = await runInit({ ...workspace, yes: true, preset: "team" });
    expect(result.skillsWritten).toEqual(["docs.md"]);
    const yaml: unknown = parse(await readFixture(root, workflow));
    expect(yaml).toMatchObject({
      permissions: { contents: "read" },
      jobs: { doctor: { steps: expect.arrayContaining([{ uses: "hidsp/dot-agents@v1.4.1" }]) } },
    });
    await addMcpServer({ root, command: "node", name: "test" });
    await runSync(workspace);
    expect(await readFixture(root, ".mcp.json")).toContain('"test"');
  });

  it("full keeps both templates disabled and out of generated MCP settings", async () => {
    const { root, homeDir } = workspace;
    await runInit({ ...workspace, yes: false, preset: "full" });
    const { config } = await loadConfig(root);
    expect(config.mcp.servers).toMatchObject({
      "example-local": { enabled: false, transport: "stdio" },
      "example-remote": { enabled: false, transport: "http" },
    });
    expect(JSON.parse(await readFixture(root, ".mcp.json"))).toEqual({ mcpServers: {} });
    expect(await pathExists(join(homeDir, ".codex/config.toml"))).toBe(false);
  });

  it("full preserves an existing example server and custom workflow", async () => {
    const { root } = workspace;
    await writeFixture(root, workflow, "name: Existing");
    await writeFixture(root, ".mcp.json", '{"mcpServers":{"example-local":{"command":"node"}}}');
    const result = await runInit({ ...workspace, yes: true, preset: "full" });
    expect(result.config.mcp.servers["example-local"]?.enabled).toBe(true);
    expect(await readFixture(root, workflow)).toBe("name: Existing");
  });

  it("loads the default preset from the selected home directory", async () => {
    await writeFixture(workspace.homeDir, globalConfig, '[init]\npreset = "team"');
    const result = await runInit({ ...workspace, yes: false });
    expect(result.skillsWritten).toEqual(["review.md"]);
    expect(await pathExists(join(workspace.root, workflow))).toBe(true);
  });

  it("rejects invalid defaults before writing and honors explicit overrides", async () => {
    await writeFixture(workspace.homeDir, globalConfig, '[init]\npreset = "unknown"');
    await expect(runInit({ ...workspace, yes: true })).rejects.toThrow("Invalid global");
    expect(await pathExists(join(workspace.root, ".agents"))).toBe(false);
    const result = await runInit({ ...workspace, yes: false, preset: "minimal" });
    expect(result.config.skills.enabled).toBe(false);
  });
});
