import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parse as yaml } from "yaml";
import {
  createDefaultConfig, loadConfig, mergeAiderConfig, parseConfig, pathExists,
  runDoctor, runInit, runStatus, runSync, scanWorkspace, TARGETS,
} from "../src/index.js";
import { buildProgram } from "../src/program.js";
import { createWorkspace, readFixture, writeAgentsConfig, writeFixture, type TestWorkspace } from "./helpers.js";

const agents = [
  ["antigravity", ".agent/rules/dot-agents.md"],
  ["aider", "CONVENTIONS.md"],
  ["roo", ".roo/rules/dot-agents.md"],
  ["continue", ".continue/rules/dot-agents.md"],
  ["zed", ".rules"],
  ["amazonq", ".amazonq/rules/dot-agents.md"],
] as const;

let ws: TestWorkspace;
beforeEach(async () => { ws = await createWorkspace(); });
afterEach(async () => { await ws.cleanup(); });

describe.each(agents)("%s adapter", (target, path) => {
  it("imports a manual rule, backs it up and skips generated rules on rescan", async () => {
    await writeFixture(ws.root, path, "Preserve the public API.");
    const result = await runInit({ ...ws, yes: true, targets: [target] });
    expect(result.rulesWritten).toEqual([target + ".md"]);
    expect(await readFixture(ws.root, ".agents/rules/" + target + ".md")).toContain("Preserve the public API.");
    expect(result.sync?.backups).toHaveLength(1);
    expect(await readFixture(ws.root, path)).toContain("AUTO-GENERATED");
    expect((await scanWorkspace(ws)).rules).toEqual([]);
    expect(await pathExists(join(ws.root, "CLAUDE.md"))).toBe(false);
  });

  it("plans, syncs and repairs only the active environment", async () => {
    await writeAgentsConfig(ws.root, `[project]\ntargets = ["cursor"]\n[profiles.work]\ntargets = ["${target}"]`);
    await writeFixture(ws.root, ".agents/profiles/work/policy.md", "Work rule.");
    const context = { ...ws, profile: "work" };
    const plan = await runSync(context, { dryRun: true });
    expect(plan.files[0]?.file.displayPath).toBe(path);
    expect(await pathExists(join(ws.root, path))).toBe(false);
    await runSync(context);
    expect(await readFixture(ws.root, path)).toContain("Work rule.");
    expect((await runSync(context)).changed).toBe(0);
    await writeFixture(ws.root, path, "Changed");
    expect((await runStatus(context)).targets).toEqual([{ target, synced: false }]);
    expect((await runDoctor(context)).issues).toMatchObject([{ category: "drift", path }]);
    expect((await runDoctor({ ...context, fix: true })).issues).toEqual([]);
    expect(await readFixture(ws.root, path)).toContain("Work rule.");
    expect(await pathExists(join(ws.root, ".cursor"))).toBe(false);
  });
});

it("keeps implicit legacy targets and explicit six-agent manifests stable", () => {
  const legacy = ["claude", "codex", "cursor"];
  expect(parseConfig("").project.targets).toEqual(legacy);
  expect(createDefaultConfig().project.targets).toEqual(legacy);
  const six = [...legacy, "windsurf", "cline", "copilot"];
  expect(parseConfig("[project]\ntargets = " + JSON.stringify(six)).project.targets).toEqual(six);
  expect(TARGETS).toHaveLength(12);
});

it("merges Aider read paths without dropping options or changing an already synced file", () => {
  expect(yaml(mergeAiderConfig(null))).toEqual({ read: ["CONVENTIONS.md"] });
  for (const previous of ["GUIDE.md", "[GUIDE.md]"]) {
    const next = mergeAiderConfig(`# Keep\nmodel: custom\nread: ${previous}\n`);
    expect(next).toContain("# Keep");
    expect(yaml(next)).toEqual({ model: "custom", read: ["GUIDE.md", "CONVENTIONS.md"] });
    expect(mergeAiderConfig(next)).toBe(next);
  }
  expect(() => mergeAiderConfig("read: [")).toThrow(".aider.conf.yml");
  expect(() => mergeAiderConfig("read: [true]")).toThrow("read");
});

it("detects Aider linkage drift, backs up edits and preserves the shared YAML during cleanup", async () => {
  await writeAgentsConfig(ws.root, '[project]\ntargets = ["aider"]');
  await runSync(ws);
  await writeFixture(ws.root, ".aider.conf.yml", "model: custom\n");
  expect((await runDoctor(ws)).issues).toMatchObject([{ path: ".aider.conf.yml" }]);
  expect((await runSync(ws)).backups).toHaveLength(1);
  await writeAgentsConfig(ws.root, '[project]\ntargets = ["zed"]');
  await runDoctor({ ...ws, fix: true });
  expect(await readFixture(ws.root, ".aider.conf.yml")).toContain("model: custom");
});

it("imports extra rules, workflows, commands and JSON/YAML servers without activating disabled tools", async () => {
  await writeFixture(ws.root, ".agent/rules/style.md", "Choose simple names.");
  await writeFixture(ws.root, ".roo/rules/project.md", "Use modules.");
  await writeFixture(ws.root, ".continue/rules/test.md", "Write tests.");
  await writeFixture(ws.root, ".amazonq/rules/guide.md", "Run checks.");
  await writeFixture(ws.root, ".agent/workflows/audit.md", "Review dependencies.");
  await writeFixture(ws.root, ".roo/commands/lint.md", "Check formatting.");
  await writeFixture(ws.root, ".agent/mcp_config.json", '{"mcpServers":{"docs":{"serverUrl":"https://example.org/mcp"}}}');
  await writeFixture(ws.root, ".roo/mcp.json", '{"mcpServers":{"tool":{"command":"node","disabled":true}}}');
  await writeFixture(ws.root, ".continue/mcpServers/dot-agents.yaml", "mcpServers:\n  - name: check\n    command: node\n    args: [check.js]\n");
  const result = await runInit({ ...ws, yes: true });
  expect(result.config.project.targets).toEqual(TARGETS);
  expect(result.rulesWritten).toHaveLength(4);
  expect(result.skillsWritten).toEqual(["audit.md", "lint.md"]);
  expect(result.config.mcp.servers).toMatchObject({
    docs: { transport: "http" }, tool: { enabled: false }, check: { args: ["check.js"] },
  });
  for (const dir of [".agent/workflows", ".roo/commands", ".claude/commands"]) {
    expect(await readFixture(ws.root, dir + "/audit.md")).toContain("Review dependencies.");
    expect(await readFixture(ws.root, dir + "/lint.md")).toContain("Check formatting.");
  }
  expect(await readFixture(ws.root, ".roo/mcp.json")).not.toContain('"tool"');
  expect((await scanWorkspace(ws)).skills).toHaveLength(0);
});

it("scopes transports, environment placeholders and enabled servers across the three new MCP targets", async () => {
  await writeAgentsConfig(ws.root, [
    "[project]", 'targets = ["antigravity", "roo", "continue"]',
    "[mcp.servers.docs]", 'transport = "http"', 'url = "https://example.org/mcp"',
    'headers = {Authorization = "Bearer ${TOKEN}"}',
    "[mcp.servers.run]", 'command = "node"', 'args = ["check.js"]', 'targets = ["roo", "continue"]',
  ].join("\n"));
  await runSync(ws);
  const gravity = JSON.parse(await readFixture(ws.root, ".agent/mcp_config.json"));
  expect(gravity.mcpServers.run).toBeUndefined();
  expect(gravity.mcpServers.docs.serverUrl).toBe("https://example.org/mcp");
  const roo = JSON.parse(await readFixture(ws.root, ".roo/mcp.json"));
  expect(roo.mcpServers.docs).toMatchObject({ type: "streamable-http", headers: { Authorization: "Bearer ${TOKEN}" } });
  expect(roo.mcpServers.run).toMatchObject({ type: "stdio", command: "node" });
  expect(yaml(await readFixture(ws.root, ".continue/mcpServers/dot-agents.yaml"))).toMatchObject({
    schema: "v1", mcpServers: [{ name: "docs", type: "streamable-http" }, { name: "run", args: ["check.js"] }],
  });
  expect((await runDoctor({ ...ws, env: { PATH: process.env.PATH } })).issues).toMatchObject([{ variable: "TOKEN" }]);
});

it("supports a preset and target picker without overriding explicit non-interactive options", async () => {
  const selectPreset = vi.fn(async () => "team" as const);
  const multiselect = vi.fn(async () => ["roo", "zed"]);
  const result = await runInit({ ...ws, yes: false, prompter: { selectPreset, multiselect, confirm: vi.fn() } });
  expect(multiselect).toHaveBeenCalledWith(expect.objectContaining({ initialValues: [...TARGETS] }));
  expect(result.config.project.targets).toEqual(["roo", "zed"]);
  expect(result.config.mcp.enabled).toBe(false);
  expect(await pathExists(join(ws.root, ".roo/commands/review.md"))).toBe(true);
});

it("accepts repeatable --target options with --yes", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  await buildProgram().parseAsync(["init", "--yes", "--target", "zed", "--target", "amazonq",
    "--dir", ws.root, "--home", ws.homeDir], { from: "user" });
  expect((await loadConfig(ws.root)).config.project.targets).toEqual(["zed", "amazonq"]);
});

it("does not prune edited commands or unfamiliar paths from the manifest", async () => {
  await writeAgentsConfig(ws.root, '[project]\ntargets = ["antigravity", "roo", "continue"]');
  await writeFixture(ws.root, ".agents/skills/check.md", "Check results.");
  await runSync(ws);
  await writeFixture(ws.root, ".agent/workflows/check.md", "Keep this.");
  await writeAgentsConfig(ws.root, '[project]\ntargets = ["amazonq"]');
  const changes = (await runDoctor({ ...ws, fix: true })).repairs;
  expect(changes?.removed).toEqual(expect.arrayContaining([".roo/commands/check.md", ".agent/mcp_config.json", ".continue/mcpServers/dot-agents.yaml"]));
  expect(changes?.preserved).toContain(".agent/workflows/check.md");
});
