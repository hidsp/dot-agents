import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ConfigError,
  addMcpServer,
  loadConfig,
  normalizeAddMcpArgv,
  parseEnvAssignments,
  runSync,
} from "../src/index.js";
import {
  createWorkspace,
  readFixture,
  writeAgentsConfig,
  writeFixture,
  type TestWorkspace,
} from "./helpers.js";

describe("add mcp", () => {
  let workspace: TestWorkspace;

  beforeEach(async () => {
    workspace = await createWorkspace();
    await writeAgentsConfig(
      workspace.root,
      ["version = 1", "[project]", 'name = "demo"', 'targets = ["claude"]'].join("\n"),
    );
    await writeFixture(workspace.root, ".agents/rules/core.md", "Core rule.\n");
  });

  afterEach(async () => {
    await workspace.cleanup();
  });

  it("registers, sorts, and replaces MCP servers in config.toml", async () => {
    const { root, homeDir } = workspace;

    const added = await addMcpServer({
      root,
      name: "github",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
      env: ["GITHUB_TOKEN=${GITHUB_TOKEN}"],
    });
    expect(added.replaced).toBe(false);
    expect(added.config.mcp.servers.github).toMatchObject({
      transport: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
      env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" },
    });
    const configFile = await readFixture(root, ".agents/config.toml");
    expect(configFile).toContain("[mcp.servers.github]");
    expect(configFile).toContain('args = [ "-y", "@modelcontextprotocol/server-github" ]');
    expect(configFile).toContain('GITHUB_TOKEN = "${GITHUB_TOKEN}"');

    await addMcpServer({ root, name: "alpha", command: "node", args: ["alpha.js"] });
    const loaded = await loadConfig(root);
    expect(Object.keys(loaded.config.mcp.servers)).toEqual(["alpha", "github"]);
    expect(loaded.config.project).toEqual({ name: "demo", targets: ["claude"] });

    const syncResult = await runSync({ root, homeDir });
    expect(syncResult.changed).toBeGreaterThan(0);
    const mcp = JSON.parse(await readFixture(root, ".mcp.json")) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(Object.keys(mcp.mcpServers)).toEqual(["alpha", "github"]);
    expect(mcp.mcpServers.github).toMatchObject({
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
      env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" },
    });

    await expect(
      addMcpServer({ root, name: "github", command: "node", args: ["other.js"] }),
    ).rejects.toThrow(/already exists.*--force/);

    const replaced = await addMcpServer({
      root,
      name: "github",
      command: "node",
      args: ["other.js"],
      force: true,
    });
    expect(replaced.replaced).toBe(true);
    expect(replaced.config.mcp.servers.github).toMatchObject({
      command: "node",
      args: ["other.js"],
      env: {},
    });

    await runSync({ root, homeDir });
    const updatedMcp = JSON.parse(await readFixture(root, ".mcp.json")) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(updatedMcp.mcpServers.github).toMatchObject({ command: "node", args: ["other.js"] });
    expect(updatedMcp.mcpServers.github).not.toHaveProperty("env");
  });

  it("validates names, commands, and environment assignments", async () => {
    const { root } = workspace;

    await expect(addMcpServer({ root, name: "bad name", command: "node" })).rejects.toThrow(
      /Invalid MCP server name/,
    );
    await expect(addMcpServer({ root, name: "ok", command: "   " })).rejects.toThrow(/cannot be empty/);
    await expect(
      addMcpServer({ root, name: "ok", command: "node", env: ["BAD-NAME=value"] }),
    ).rejects.toThrow(/Invalid --env variable name/);

    expect(parseEnvAssignments(["TOKEN=abc=def", "EMPTY="])).toEqual({
      TOKEN: "abc=def",
      EMPTY: "",
    });
    expect(() => parseEnvAssignments(["SECRET_WITHOUT_SEPARATOR"])).toThrow(ConfigError);
    try {
      parseEnvAssignments(["SECRET_WITHOUT_SEPARATOR"]);
    } catch (error) {
      expect((error as Error).message).not.toContain("SECRET_WITHOUT_SEPARATOR");
    }

    const loaded = await loadConfig(root);
    expect(loaded.config.mcp.servers).toEqual({});
  });

  it("requires an initialized project", async () => {
    const empty = await createWorkspace();
    try {
      await expect(
        addMcpServer({ root: empty.root, name: "github", command: "node" }),
      ).rejects.toThrow(/No \.agents\/config\.toml found/);
    } finally {
      await empty.cleanup();
    }
  });
});

describe("normalizeAddMcpArgv", () => {
  it("passes flag-like --args values through to the hidden JSON option", () => {
    const argv = [
      "node",
      "cli.js",
      "add",
      "mcp",
      "github",
      "--command",
      "npx",
      "--args",
      "-y",
      "@modelcontextprotocol/server-github",
      "--env",
      "GITHUB_TOKEN=${GITHUB_TOKEN}",
      "--force",
      "--dir",
      "/tmp/work",
    ];
    expect(normalizeAddMcpArgv(argv)).toEqual([
      "node",
      "cli.js",
      "add",
      "mcp",
      "github",
      "--command",
      "npx",
      "--args-json",
      JSON.stringify(["-y", "@modelcontextprotocol/server-github"]),
      "--env",
      "GITHUB_TOKEN=${GITHUB_TOKEN}",
      "--force",
      "--dir",
      "/tmp/work",
    ]);
  });

  it("supports --args=<value> and stops at the next option", () => {
    expect(
      normalizeAddMcpArgv(["node", "cli.js", "add", "mcp", "srv", "--args=--flag", "value", "--command=node"]),
    ).toEqual([
      "node",
      "cli.js",
      "add",
      "mcp",
      "srv",
      "--args-json",
      JSON.stringify(["--flag", "value"]),
      "--command=node",
    ]);
  });

  it("leaves other commands untouched", () => {
    const argv = ["node", "cli.js", "sync", "--dry-run"];
    expect(normalizeAddMcpArgv(argv)).toEqual(argv);
  });
});
