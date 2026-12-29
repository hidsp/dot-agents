import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ConfigError,
  TARGETS,
  GENERATED_MARKER,
  loadConfig,
  readFileIfExists,
  runDoctor,
  runInit,
  scanWorkspace,
  type InitPrompter,
} from "../src/index.js";
import {
  createWorkspace,
  readFixture,
  writeFixture,
  type TestWorkspace,
} from "./helpers.js";

interface PromptCall {
  kind: "multiselect" | "confirm";
  message: string;
  initialValues?: readonly string[];
  optionValues?: readonly string[];
}

function fakePrompter(
  calls: PromptCall[],
  multiselectAnswers: string[][],
  confirmAnswers: boolean[],
): InitPrompter {
  return {
    async multiselect(params) {
      calls.push({
        kind: "multiselect",
        message: params.message,
        initialValues: params.initialValues,
        optionValues: params.options.map((option) => option.value),
      });
      return multiselectAnswers.shift() ?? [];
    },
    async confirm(params) {
      calls.push({ kind: "confirm", message: params.message, initialValues: params.initialValue === true ? ["true"] : ["false"] });
      return confirmAnswers.shift() ?? true;
    },
  };
}

async function writeLegacyWorkspace(workspace: TestWorkspace): Promise<void> {
  const { root, homeDir } = workspace;
  await writeFixture(root, "package.json", JSON.stringify({ name: "fixture-app", version: "1.0.0" }));
  await writeFixture(root, "CLAUDE.md", "# Claude Rules\nUse strict TypeScript.\n");
  await writeFixture(root, "AGENTS.md", "# Agents Rules\nKeep patches small.\n");
  await writeFixture(
    root,
    ".cursor/rules/style.mdc",
    "---\ndescription: Style\nalwaysApply: true\n---\n\nFollow the style guide.\n",
  );
  await writeFixture(root, ".claude/commands/review.md", "Review this change carefully.\n");
  await writeFixture(
    root,
    ".mcp.json",
    JSON.stringify({
      mcpServers: {
        github: { command: "node", args: ["project-github.js"], env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" } },
        docs: { type: "http", url: "https://mcp.example.com/docs" },
      },
    }),
  );

  await writeFixture(homeDir, ".claude/CLAUDE.md", "# Global Claude\nAlways add tests.\n");
  await writeFixture(
    homeDir,
    ".claude.json",
    JSON.stringify({
      mcpServers: {
        github: { command: "node", args: ["global-github.js"] },
        "global-tool": { command: "node", args: ["global-tool.js"] },
      },
    }),
  );
  await writeFixture(
    homeDir,
    ".codex/config.toml",
    [
      'model = "gpt-5"',
      "",
      "[mcp_servers.codex-tool]",
      'command = "node"',
      'args = ["codex-tool.js"]',
    ].join("\n"),
  );
}

describe("init", () => {
  let workspace: TestWorkspace;

  beforeEach(async () => {
    workspace = await createWorkspace();
  });

  afterEach(async () => {
    await workspace.cleanup();
  });

  it("imports every discovered config in --yes mode and syncs immediately", async () => {
    await writeLegacyWorkspace(workspace);
    const { root, homeDir } = workspace;
    let scanned = false;

    const result = await runInit({
      root,
      homeDir,
      yes: true,
      onScan: () => {
        scanned = true;
      },
    });

    expect(scanned).toBe(true);
    expect(result.rulesWritten).toEqual(["agents.md", "claude.md", "cursor-style.md", "global-claude.md"]);
    expect(result.skillsWritten).toEqual(["review.md"]);
    expect(result.config.project).toEqual({
      name: "fixture-app",
      targets: [...TARGETS],
    });
    expect(Object.keys(result.config.mcp.servers)).toEqual(["codex-tool", "docs", "github", "global-tool"]);
    expect(result.config.mcp.servers.github).toMatchObject({
      command: "node",
      args: ["project-github.js"],
      env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" },
    });

    expect(await readFixture(root, ".agents/rules/claude.md")).toContain("Use strict TypeScript.");
    expect(await readFixture(root, ".agents/rules/agents.md")).toContain("Keep patches small.");
    expect(await readFixture(root, ".agents/rules/cursor-style.md")).toBe("Follow the style guide.\n");
    expect(await readFixture(root, ".agents/rules/global-claude.md")).toContain("Always add tests.");
    expect(await readFixture(root, ".agents/skills/review.md")).toContain("Review this change carefully.");

    const loaded = await loadConfig(root);
    expect(loaded.config).toEqual(result.config);
    expect(result.sync).not.toBeNull();
    expect(result.sync?.changed).toBeGreaterThan(0);

    const claude = await readFixture(root, "CLAUDE.md");
    expect(claude).toContain(GENERATED_MARKER);
    expect(claude).toContain("Use strict TypeScript.");
    expect(claude).toContain("Keep patches small.");
    expect(claude).toContain("Always add tests.");
    expect(claude).not.toContain("Edit this file directly");

    const agents = await readFixture(root, "AGENTS.md");
    expect(agents).toContain(GENERATED_MARKER);

    const cursorRule = await readFixture(root, ".cursor/rules/dot-agents.mdc");
    expect(cursorRule).toContain("alwaysApply: true");
    expect(cursorRule).toContain("Follow the style guide.");

    const projectMcp = JSON.parse(await readFixture(root, ".mcp.json")) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(Object.keys(projectMcp.mcpServers)).toEqual(["codex-tool", "docs", "github", "global-tool"]);
    expect(projectMcp.mcpServers.github).toMatchObject({ command: "node", args: ["project-github.js"] });
    expect(projectMcp.mcpServers.docs).toMatchObject({ type: "http", url: "https://mcp.example.com/docs" });

    const codex = parseToml(await readFixture(homeDir, ".codex/config.toml")) as {
      model: string;
      mcp_servers: Record<string, Record<string, unknown>>;
    };
    expect(codex.model).toBe("gpt-5");
    expect(Object.keys(codex.mcp_servers).sort()).toEqual(["codex-tool", "docs", "github", "global-tool"]);
    expect(codex.mcp_servers.github).toMatchObject({ command: "node", args: ["project-github.js"] });

    const report = await runDoctor({
      root,
      homeDir,
      env: { ...process.env, GITHUB_TOKEN: "present" },
      platform: process.platform,
      pathValue: process.env.PATH ?? process.env.Path ?? "",
      pathExt: process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD",
    });
    expect(report.issues).toEqual([]);

    await expect(runInit({ root, homeDir, yes: true })).rejects.toThrow(/already initialized/);
  });

  it("imports and backs up a manual rule that quotes the generated header", async () => {
    const { root } = workspace;
    const manual = ["Keep this example.", "", "```html", `<!-- ${GENERATED_MARKER} -->`, "```", ""].join("\n");
    await writeFixture(root, "CLAUDE.md", manual);

    const result = await runInit({ ...workspace, yes: true, targets: ["claude"] });

    expect(result.rulesWritten).toEqual(["claude.md"]);
    expect(await readFixture(root, ".agents/rules/claude.md")).toBe(manual);
    expect(result.sync?.backups).toHaveLength(1);
    expect(await readFileIfExists(result.sync!.backups[0]!)).toBe(manual);
  });

  it("creates a fresh .agents setup when no legacy configs exist", async () => {
    const { root, homeDir } = workspace;

    const result = await runInit({ root, homeDir, yes: true });

    expect(result.scan.rules).toEqual([]);
    expect(result.rulesWritten).toEqual([]);
    expect(result.skillsWritten).toEqual([]);
    expect(result.config.project).toEqual({ name: "project", targets: [...TARGETS] });
    expect(result.config.mcp.servers).toEqual({});
    expect(await readdir(join(root, ".agents/rules"))).toEqual([]);
    expect(await readdir(join(root, ".agents/skills"))).toEqual([]);

    const claude = await readFixture(root, "CLAUDE.md");
    expect(claude).toContain(GENERATED_MARKER);
    expect(claude).toContain("No rules found.");
    const mcp = JSON.parse(await readFixture(root, ".mcp.json")) as { mcpServers: Record<string, unknown> };
    expect(mcp.mcpServers).toEqual({});
    expect(await readFileIfExists(join(homeDir, ".codex", "config.toml"))).toBeNull();
    expect(await readFileIfExists(join(root, ".agents/.manifest.json"))).not.toBeNull();
  });

  it("honors interactive selections", async () => {
    await writeLegacyWorkspace(workspace);
    const { root, homeDir } = workspace;
    const scan = await scanWorkspace({ root, homeDir });
    const agentsRule = scan.rules.find((rule) => rule.suggestedName === "agents");
    const docsServer = scan.mcpServers.find((server) => server.name === "docs");
    expect(agentsRule).toBeDefined();
    expect(docsServer).toBeDefined();

    const calls: PromptCall[] = [];
    const prompter = fakePrompter(
      calls,
      [[agentsRule!.id], [], [docsServer!.id], ["cursor", "claude"]],
      [true],
    );

    const result = await runInit({ root, homeDir, yes: false, prompter });

    expect(calls.map((call) => call.kind)).toEqual([
      "multiselect",
      "multiselect",
      "multiselect",
      "multiselect",
      "confirm",
    ]);
    expect(calls[0]?.message).toContain("Select existing rules");
    expect(calls[0]?.optionValues).toHaveLength(scan.rules.length);
    expect(calls[0]?.initialValues).toEqual(scan.rules.map((rule) => rule.id));
    expect(calls[1]?.message).toContain("Select commands and workflows");
    expect(calls[2]?.message).toContain("Select MCP servers");
    expect(calls[3]?.optionValues).toEqual([...TARGETS]);
    expect(calls[4]?.initialValues).toEqual(["true"]);

    expect(result.rulesWritten).toEqual(["agents.md"]);
    expect(result.skillsWritten).toEqual([]);
    expect(Object.keys(result.config.mcp.servers)).toEqual(["docs"]);
    expect(result.config.project.targets).toEqual(["claude", "cursor"]);
    expect(result.sync).not.toBeNull();
    const leftoverAgents = await readFileIfExists(join(root, "AGENTS.md"));
    expect(leftoverAgents).toBe("# Agents Rules\nKeep patches small.\n");
    expect(await readFileIfExists(join(root, ".claude/commands/review.md"))).not.toContain(GENERATED_MARKER);
    expect(await readFileIfExists(join(homeDir, ".codex/config.toml"))).not.toContain(GENERATED_MARKER);
    expect(await readFileIfExists(join(root, "CLAUDE.md"))).toContain(GENERATED_MARKER);
    expect(await readFileIfExists(join(root, ".agents/rules/claude.md"))).toBeNull();
  });

  it("supports skipping sync and validates interactive prerequisites", async () => {
    const { root, homeDir } = workspace;

    await expect(runInit({ root, homeDir, yes: false })).rejects.toThrow(/requires a terminal prompt adapter/);

    const calls: PromptCall[] = [];
    const zeroTargets = fakePrompter(calls, [[]], []);
    await expect(runInit({ root, homeDir, yes: false, prompter: zeroTargets })).rejects.toThrow(
      /Select at least one target/,
    );
    expect(calls).toHaveLength(1);

    const skipCalls: PromptCall[] = [];
    const skipSync = fakePrompter(skipCalls, [["claude"]], [false]);
    const result = await runInit({ root, homeDir, yes: false, prompter: skipSync });
    expect(result.sync).toBeNull();
    expect(result.config.project.targets).toEqual(["claude"]);
    expect(await readFileIfExists(join(root, ".agents/config.toml"))).not.toBeNull();
    expect(await readFileIfExists(join(root, "CLAUDE.md"))).toBeNull();
  });

  it("throws a typed error for missing config when already initialized", async () => {
    const { root, homeDir } = workspace;
    await writeFixture(root, ".agents/config.toml", 'version = 1\n[project]\ntargets = ["claude"]\n');
    await expect(runInit({ root, homeDir, yes: true })).rejects.toBeInstanceOf(ConfigError);
  });
});
