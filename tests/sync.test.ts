import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ConfigError,
  GENERATED_MARKER,
  getManifestPath,
  parseConfig,
  planSync,
  readFileIfExists,
  runSync,
  serializeConfig,
  sha256,
} from "../src/index.js";
import {
  createWorkspace,
  readFixture,
  writeAgentsConfig,
  writeFixture,
  type TestWorkspace,
} from "./helpers.js";

interface ManifestShape {
  version: number;
  files: Record<string, { hash: string; target: string; scope: string }>;
  codex?: { managedServers: string[] };
}

interface CodexToml {
  model?: string;
  approval_policy?: string;
  mcp_servers?: Record<string, Record<string, unknown>>;
}

const fullConfig = [
  "version = 1",
  "",
  "[project]",
  'name = "sync-test"',
  'targets = ["claude", "codex", "cursor"]',
  "",
  "[mcp.servers.github]",
  'command = "node"',
  'args = ["github-server.js"]',
  "",
  "[mcp.servers.docs]",
  'transport = "http"',
  'url = "https://mcp.example.com/docs"',
].join("\n");

async function writeBaseAgents(root: string): Promise<void> {
  await writeFixture(root, ".agents/rules/01-intro.md", "# Intro\n\nFirst rule.\n");
  await writeFixture(root, ".agents/rules/02-style.md", "Second rule.\n");
  await writeFixture(
    root,
    ".agents/skills/review.md",
    "---\ndescription: Review code\n---\n\nReview the diff.\n",
  );
}

describe("sync engine", () => {
  let workspace: TestWorkspace;

  beforeEach(async () => {
    workspace = await createWorkspace();
  });

  afterEach(async () => {
    await workspace.cleanup();
  });

  it("writes every target, records a manifest, and is idempotent", async () => {
    const { root, homeDir } = workspace;
    await writeBaseAgents(root);
    await writeAgentsConfig(root, fullConfig);
    const context = { root, homeDir };

    const first = await runSync(context);
    expect(first.dryRun).toBe(false);
    expect(first.changed).toBe(8);
    expect(first.backups).toEqual([]);
    expect(first.files.filter((file) => file.action === "create")).toHaveLength(8);

    const claude = await readFixture(root, "CLAUDE.md");
    expect(claude.startsWith(`<!-- ${GENERATED_MARKER} -->`)).toBe(true);
    expect(claude.indexOf("First rule.")).toBeLessThan(claude.indexOf("Second rule."));
    const claudeMcp = JSON.parse(await readFixture(root, ".mcp.json")) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(Object.keys(claudeMcp.mcpServers)).toEqual(["docs", "github"]);
    expect(claudeMcp.mcpServers.github).toMatchObject({ type: "stdio", command: "node" });
    expect(claudeMcp.mcpServers.docs).toMatchObject({ type: "http", url: "https://mcp.example.com/docs" });

    const command = await readFixture(root, ".claude/commands/review.md");
    expect(command).toContain("description: Review code");
    expect(command).toContain("Review the diff.");

    const agents = await readFixture(root, "AGENTS.md");
    expect(agents).toContain(`<!-- ${GENERATED_MARKER} -->`);
    expect(agents).toContain("First rule.");

    const cursorRule = await readFixture(root, ".cursor/rules/dot-agents.mdc");
    expect(cursorRule.startsWith("---\ndescription: Project rules managed by dot-agents\nalwaysApply: true\n---")).toBe(true);
    expect(cursorRule).toContain(GENERATED_MARKER);
    const cursorMcp = JSON.parse(await readFixture(root, ".cursor/mcp.json")) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(cursorMcp.mcpServers.github).toEqual({ command: "node", args: ["github-server.js"] });
    expect(cursorMcp.mcpServers.docs).toEqual({ url: "https://mcp.example.com/docs" });

    const codex = parseToml(await readFixture(homeDir, ".codex/config.toml")) as CodexToml;
    expect(codex.mcp_servers).toEqual({
      docs: { url: "https://mcp.example.com/docs" },
      github: { command: "node", args: ["github-server.js"] },
    });

    const manifest = JSON.parse(await readFixture(root, ".agents/.manifest.json")) as ManifestShape;
    expect(manifest.version).toBe(1);
    expect(Object.keys(manifest.files).sort()).toEqual([
      ".claude/commands/review.md",
      ".cursor/mcp.json",
      ".cursor/rules/dot-agents.mdc",
      ".cursor/rules/skill-review.mdc",
      ".mcp.json",
      "AGENTS.md",
      "CLAUDE.md",
      "home:.codex/config.toml",
    ]);
    expect(manifest.files["CLAUDE.md"]).toEqual({
      hash: sha256(claude),
      target: "claude",
      scope: "project",
    });
    expect(manifest.codex?.managedServers).toEqual(["docs", "github"]);

    const second = await runSync(context);
    expect(second.changed).toBe(0);
    expect(second.backups).toEqual([]);
    expect(second.files.every((file) => file.action === "unchanged")).toBe(true);
    expect(await readFixture(root, "CLAUDE.md")).toBe(claude);
  });

  it("backs up existing non-generated files before overwriting them", async () => {
    const { root, homeDir } = workspace;
    const manualClaude = "Manual Claude instructions.\n";
    const manualCursorMcp = '{"mcpServers":{"manual":{"command":"manual-server"}}}\n';
    const manualCodex = [
      'model = "gpt-5"',
      'approval_policy = "on-request"',
      "",
      "[mcp_servers.user]",
      'command = "node"',
      'args = ["user-server.js"]',
      "",
    ].join("\n");

    await writeFixture(root, "CLAUDE.md", manualClaude);
    await writeFixture(root, ".cursor/mcp.json", manualCursorMcp);
    await writeFixture(homeDir, ".codex/config.toml", manualCodex);
    await writeFixture(root, ".agents/rules/core.md", "Core rule.\n");
    await writeAgentsConfig(
      root,
      [
        "version = 1",
        "[project]",
        'targets = ["claude", "codex", "cursor"]',
        "[mcp.servers.github]",
        'command = "node"',
        'args = ["github-server.js"]',
      ].join("\n"),
    );
    const context = { root, homeDir };

    const first = await runSync(context);
    expect(first.backups).toHaveLength(3);
    const sessions = await readdir(join(root, ".agents", ".backup"));
    expect(sessions).toHaveLength(1);
    const sessionDir = join(root, ".agents", ".backup", sessions[0]!);
    expect(await readFixture(sessionDir, "project/CLAUDE.md")).toBe(manualClaude);
    expect(await readFixture(sessionDir, "project/.cursor/mcp.json")).toBe(manualCursorMcp);
    expect(await readFixture(sessionDir, "home/.codex/config.toml")).toBe(manualCodex);

    const claudeFile = first.files.find((file) => file.file.displayPath === "CLAUDE.md");
    expect(claudeFile?.action).toBe("update");
    expect(claudeFile?.requiresBackup).toBe(true);
    expect(claudeFile?.backupPath).not.toBeNull();

    expect(await readFixture(root, "CLAUDE.md")).toContain(GENERATED_MARKER);
    const codex = parseToml(await readFixture(homeDir, ".codex/config.toml")) as CodexToml;
    expect(codex.model).toBe("gpt-5");
    expect(codex.approval_policy).toBe("on-request");
    expect(codex.mcp_servers?.user).toEqual({ command: "node", args: ["user-server.js"] });
    expect(codex.mcp_servers?.github).toEqual({ command: "node", args: ["github-server.js"] });

    const second = await runSync(context);
    expect(second.changed).toBe(0);
    expect(second.backups).toEqual([]);
  });

  it("updates and removes managed Codex servers while preserving user settings", async () => {
    const { root, homeDir } = workspace;
    await writeFixture(
      homeDir,
      ".codex/config.toml",
      ['model = "gpt-5"', "", "[mcp_servers.user]", 'command = "node"', 'args = ["user.js"]', ""].join("\n"),
    );
    await writeFixture(root, ".agents/rules/core.md", "Core rule.\n");
    await writeAgentsConfig(
      root,
      [
        "version = 1",
        "[project]",
        'targets = ["codex"]',
        "[mcp.servers.github]",
        'command = "node"',
        'args = ["old-github.js"]',
        "[mcp.servers.legacy]",
        'command = "legacy-server"',
      ].join("\n"),
    );
    const context = { root, homeDir };

    await runSync(context);
    let codex = parseToml(await readFixture(homeDir, ".codex/config.toml")) as CodexToml;
    expect(Object.keys(codex.mcp_servers ?? {}).sort()).toEqual(["github", "legacy", "user"]);
    let manifest = JSON.parse(await readFixture(root, ".agents/.manifest.json")) as ManifestShape;
    expect(manifest.codex?.managedServers).toEqual(["github", "legacy"]);

    const updated = parseConfig(
      [
        "version = 1",
        "[project]",
        'targets = ["codex"]',
        "[mcp.servers.github]",
        'command = "node"',
        'args = ["new-github.js"]',
      ].join("\n"),
    );
    await writeAgentsConfig(root, serializeConfig(updated));
    const changeResult = await runSync(context);
    expect(changeResult.backups.length).toBeGreaterThanOrEqual(1);
    codex = parseToml(await readFixture(homeDir, ".codex/config.toml")) as CodexToml;
    expect(codex.model).toBe("gpt-5");
    expect(codex.mcp_servers?.user).toEqual({ command: "node", args: ["user.js"] });
    expect(codex.mcp_servers?.github).toEqual({ command: "node", args: ["new-github.js"] });
    expect(codex.mcp_servers?.legacy).toBeUndefined();
    manifest = JSON.parse(await readFixture(root, ".agents/.manifest.json")) as ManifestShape;
    expect(manifest.codex?.managedServers).toEqual(["github"]);

    const withoutServers = parseConfig(
      ["version = 1", "[project]", 'targets = ["codex"]'].join("\n"),
    );
    await writeAgentsConfig(root, serializeConfig(withoutServers));
    await runSync(context);
    codex = parseToml(await readFixture(homeDir, ".codex/config.toml")) as CodexToml;
    expect(codex.model).toBe("gpt-5");
    expect(Object.keys(codex.mcp_servers ?? {})).toEqual(["user"]);
    manifest = JSON.parse(await readFixture(root, ".agents/.manifest.json")) as ManifestShape;
    expect(manifest.codex?.managedServers).toEqual([]);
  });

  it("plans dry runs without touching the disk", async () => {
    const { root, homeDir } = workspace;
    const manualClaude = "Manual Claude instructions.\n";
    await writeFixture(root, "CLAUDE.md", manualClaude);
    await writeFixture(root, ".agents/rules/core.md", "Core rule.\n");
    await writeAgentsConfig(
      root,
      ["version = 1", "[project]", 'targets = ["claude", "codex", "cursor"]'].join("\n"),
    );
    const context = { root, homeDir };

    const plan = await planSync(context);
    expect(plan.files.map((file) => `${file.action}:${file.file.displayPath}`)).toEqual([
      "update:CLAUDE.md",
      "create:.mcp.json",
      "create:AGENTS.md",
      "create:.cursor/rules/dot-agents.mdc",
      "create:.cursor/mcp.json",
    ]);

    const dryRun = await runSync(context, { dryRun: true });
    expect(dryRun.dryRun).toBe(true);
    expect(dryRun.changed).toBe(5);
    expect(dryRun.backups).toEqual([]);
    expect(dryRun.files.every((file) => file.backupPath === null)).toBe(true);
    expect(await readFixture(root, "CLAUDE.md")).toBe(manualClaude);
    expect(await readFileIfExists(join(root, "AGENTS.md"))).toBeNull();
    expect(await readFileIfExists(getManifestPath(root))).toBeNull();
    expect(await readFileIfExists(join(root, ".agents", ".backup"))).toBeNull();
    expect(await readFileIfExists(join(homeDir, ".codex", "config.toml"))).toBeNull();

    const applied = await runSync(context);
    expect(applied.changed).toBe(5);
    expect(applied.backups).toHaveLength(1);
    expect(await readFixture(root, "CLAUDE.md")).toContain(GENERATED_MARKER);
  });

  it("respects explicit rule order and target selection", async () => {
    const { root, homeDir } = workspace;
    await writeFixture(root, ".agents/rules/01-a.md", "Rule A.\n");
    await writeFixture(root, ".agents/rules/02-b.md", "Rule B.\n");
    await writeFixture(root, ".agents/rules/03-c.md", "Rule C.\n");
    await writeAgentsConfig(
      root,
      [
        "version = 1",
        "[project]",
        'targets = ["cursor"]',
        "[rules]",
        'files = ["02-b.md", "01-a.md"]',
      ].join("\n"),
    );

    const result = await runSync({ root, homeDir });
    expect(result.files.map((file) => file.file.displayPath)).toEqual([
      ".cursor/rules/dot-agents.mdc",
      ".cursor/mcp.json",
    ]);
    const rule = await readFixture(root, ".cursor/rules/dot-agents.mdc");
    expect(rule).toContain("Rule B.");
    expect(rule).toContain("Rule A.");
    expect(rule).not.toContain("Rule C.");
    expect(rule.indexOf("Rule B.")).toBeLessThan(rule.indexOf("Rule A."));
    expect(await readFileIfExists(join(root, "CLAUDE.md"))).toBeNull();
    expect(await readFileIfExists(join(root, "AGENTS.md"))).toBeNull();
    expect(await readFileIfExists(join(homeDir, ".codex", "config.toml"))).toBeNull();
  });

  it("rejects invalid rule, skill, and Codex configurations before writing anything", async () => {
    const { root, homeDir } = workspace;
    const context = { root, homeDir };

    await expect(runSync(context)).rejects.toThrow(ConfigError);

    await writeFixture(root, ".agents/rules/a.md", "Rule A.\n");
    await writeAgentsConfig(
      root,
      ["version = 1", "[project]", 'targets = ["claude"]', "[rules]", 'files = ["missing.md"]'].join("\n"),
    );
    await expect(runSync(context)).rejects.toThrow(/Rule file not found: \.agents\/rules\/missing\.md/);

    await writeAgentsConfig(
      root,
      ["version = 1", "[project]", 'targets = ["claude"]', "[rules]", 'files = ["../outside.md"]'].join("\n"),
    );
    await expect(runSync(context)).rejects.toThrow(/must stay inside \.agents\/rules/);

    await writeFixture(root, ".agents/skills/bad name.md", "Bad.\n");
    await writeAgentsConfig(root, ["version = 1", "[project]", 'targets = ["claude"]'].join("\n"));
    await expect(runSync(context)).rejects.toThrow(/must use letters, digits, dots, dashes, or underscores/);
    expect(await readFileIfExists(join(root, "CLAUDE.md"))).toBeNull();

    await rm(join(root, ".agents", "skills", "bad name.md"));
    await writeFixture(homeDir, ".codex/config.toml", "mcp_servers = [");
    await writeAgentsConfig(root, ["version = 1", "[project]", 'targets = ["claude", "codex"]'].join("\n"));
    await expect(runSync(context)).rejects.toThrow(/not valid TOML/);
    expect(await readFileIfExists(join(root, "CLAUDE.md"))).toBeNull();
    expect(await readFileIfExists(join(root, "AGENTS.md"))).toBeNull();
  });
});
