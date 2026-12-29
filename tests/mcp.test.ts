import { join, resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  editMcpServer, getMcpPreset, loadConfig, MCP_PRESETS, normalizeAddMcpArgv, pathExists,
  TARGETS, testMcpServers, type McpTestResult,
} from "../src/index.js";
import { buildProgram } from "../src/program.js";
import { createWorkspace, readFixture, writeAgentsConfig, writeFixture, type TestWorkspace } from "./helpers.js";

let ws: TestWorkspace;
const savedExit = process.exitCode;
beforeEach(async () => {
  ws = await createWorkspace();
  await writeAgentsConfig(ws.root, '[project]\ntargets = ["claude"]');
  process.exitCode = 0;
});
afterEach(async () => {
  process.exitCode = savedExit;
  await ws.cleanup();
});

async function invoke(...argv: string[]) {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  log.mockClear();
  const args = normalizeAddMcpArgv(["mcp", ...argv, "--dir", ws.root, "--home", ws.homeDir]);
  await buildProgram().parseAsync(args, { from: "user" });
  const output = log.mock.calls.map(row => row.join(" ")).join("\n");
  expect(output).not.toContain("private-data");
  expect(output).not.toContain(ws.root);
  if (argv.includes("--json")) {
    expect(log).toHaveBeenCalledTimes(1);
    expect(output).not.toContain("\x1b");
    const result: unknown = JSON.parse(output);
    return result;
  }
  return output;
}

async function stdio(mode: string, extra = "") {
  const fixture = await readFile(new URL("./fixtures/mcp.mjs", import.meta.url), "utf8");
  await writeFixture(ws.root, "server/mock.mjs", fixture);
  const arg = mode === "env" ? ', "prefix-${MCP_FIXTURE_SECRET}"' : "";
  await writeAgentsConfig(ws.root, [
    "[mcp.servers.demo]", 'command = "node"', 'cwd = "server"', `args = ["mock.mjs", "${mode}"${arg}]`, extra,
  ].join("\n"));
}

describe("MCP registry", () => {
  it("lists 12 local presets without a network or server connection", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(MCP_PRESETS).toEqual(["filesystem", "github", "postgres", "sqlite", "playwright", "puppeteer",
      "fetch", "memory", "brave-search", "sequential-thinking", "context7", "dot-agents"]);
    expect(await invoke("list", "--presets", "--json")).toEqual({ presets: MCP_PRESETS.map(getMcpPreset) });
    expect(await invoke("list", "--presets")).toContain("sequential-thinking");
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(MCP_PRESETS)("installs %s offline and syncs its stdio entry", async name => {
    const preset = getMcpPreset(name);
    expect(await invoke("add", name, "--json")).toMatchObject({ name, action: "added" });
    expect((await loadConfig(ws.root)).config.mcp.servers[name]).toMatchObject({
      transport: "stdio", command: "npx", args: preset.args,
    });
    expect(JSON.parse(await readFixture(ws.root, ".mcp.json")).mcpServers[name]).toMatchObject({ command: "npx" });
    expect(await pathExists(join(ws.root, "node_modules"))).toBe(false);
  });

  it("adds and removes a preset across a 12-agent workspace without persisting secrets", async () => {
    vi.stubEnv("GITHUB_PERSONAL_ACCESS_TOKEN", "private-data");
    await writeAgentsConfig(ws.root, "[project]\ntargets = " + JSON.stringify(TARGETS) + "\n[mcp]\nenabled = false");
    await writeFixture(ws.homeDir, ".codex/config.toml", 'model = "keep"');
    expect(await invoke("add", "github", "--json")).toMatchObject({ action: "added", archived: true });
    const config = await readFixture(ws.root, ".agents/config.toml");
    expect(config).toContain("${GITHUB_PERSONAL_ACCESS_TOKEN}");
    expect(config).not.toContain("private-data");
    const files = [".mcp.json", ".cursor/mcp.json", ".agent/mcp_config.json", ".roo/mcp.json",
      ".continue/mcpServers/dot-agents.yaml", join(ws.homeDir, ".codex/config.toml")];
    for (const file of files) {
      const text = await readFile(resolve(ws.root, file), "utf8");
      expect(text).toContain("@modelcontextprotocol/server-github@");
      expect(text).not.toContain("private-data");
    }
    expect(await readFixture(ws.root, ".amazonq/rules/dot-agents.md")).toContain("AUTO-GENERATED");
    expect(await invoke("list", "--json")).toMatchObject({ enabled: 1, servers: [
      { name: "github", requiredEnv: ["GITHUB_PERSONAL_ACCESS_TOKEN"] },
    ] });
    expect(await invoke("remove", "github", "--json")).toMatchObject({ action: "removed", changed: 6 });
    for (const file of files) {
      expect(await readFile(resolve(ws.root, file), "utf8")).not.toContain("github");
    }
    expect(await readFixture(ws.homeDir, ".codex/config.toml")).toContain('model = "keep"');
    expect(await invoke("list", "--json")).toEqual({ enabled: 0, servers: [] });
  });

  it("supports custom arguments, rejects duplicate names and leaves profiles intact", async () => {
    await writeAgentsConfig(ws.root, '[profiles.work]\ntargets = ["roo"]');
    expect(await invoke("add", "demo", "--command", "node", "--args", "--version", "--json"))
      .toMatchObject({ action: "added" });
    expect((await loadConfig(ws.root)).config.mcp.servers.demo?.args).toEqual(["--version"]);
    await expect(invoke("add", "demo", "--command", "node")).rejects.toThrow("already exists");
    expect(await invoke("add", "demo", "--command", "node", "--force")).toContain("updated");
    expect(await invoke("remove", "demo")).toContain("removed");
    expect((await loadConfig(ws.root)).config.profiles?.work?.targets).toEqual(["roo"]);
    await expect(invoke("remove", "demo")).rejects.toThrow("not registered");
    await expect(invoke("add", "constructor")).rejects.toThrow("Unknown MCP preset");
  });

  it("does not commit an edit if planning fails or a profile would lose its command", async () => {
    const text = '[mcp.servers.demo]\ncommand = "node"\n[profiles.work.mcp.servers.demo]\nargs = ["work"]';
    await writeAgentsConfig(ws.root, text);
    await expect(editMcpServer(ws, "demo")).rejects.toThrow("dependent MCP override");
    await writeFixture(ws.homeDir, ".codex/config.toml", "invalid = [");
    await expect(invoke("add", "memory")).rejects.toThrow("Cannot merge");
    expect(await readFixture(ws.root, ".agents/config.toml")).toBe(text);
  });
});

describe("MCP live checks", () => {
  it("negotiates stdio, sends initialized, counts all pages and passes only mapped secrets", async () => {
    vi.stubEnv("MCP_FIXTURE_SECRET", "private-data");
    await stdio("env", 'env = { MAPPED = "${MCP_FIXTURE_SECRET}" }');
    expect(await invoke("test", "--json")).toMatchObject({ healthy: true, tested: 1, servers: [
      { name: "demo", ok: true, protocolVersion: "2025-03-26", toolCount: 2, latencyMs: expect.any(Number) },
    ] });
    expect(process.exitCode).toBe(0);
    expect(await invoke("test", "demo")).toContain("Latency  Protocol    Tools");
    expect(await pathExists(join(ws.root, ".agents/.manifest.json"))).toBe(false);
  });

  it("checks missing variables and executables and skips disabled servers", async () => {
    vi.stubEnv("MCP_UNSET", undefined);
    await writeAgentsConfig(ws.root, [
      "[mcp.servers.bad]", 'command = "missing-mcp-executable-unique"',
      "[mcp.servers.missing]", 'command = "node"', 'env = { TOKEN = "${MCP_UNSET}" }',
      "[mcp.servers.disabled]", 'command = "node"', "enabled = false",
    ].join("\n"));
    expect(await invoke("test", "--json")).toMatchObject({
      healthy: false, tested: 2, servers: [
        { name: "bad", error: expect.stringContaining("not found") },
        { name: "missing", error: expect.stringContaining("MCP_UNSET") },
      ],
    });
    expect(process.exitCode).toBe(1);
    expect(await invoke("list")).toContain("disabled");
  });

  it("checks all enabled servers even if another probe fails", async () => {
    await stdio("ok", '[mcp.servers.bad]\ncommand = "missing-mcp-executable-unique"');
    expect(await invoke("test", "--json")).toMatchObject({
      healthy: false, tested: 2, servers: [{ name: "bad", ok: false }, { name: "demo", ok: true, toolCount: 2 }],
    });
    expect(process.exitCode).toBe(1);
  });

  it("uses the effective profile and global enable flag", async () => {
    await stdio("ok", "[mcp]\nenabled = false\n[profiles.ci.mcp]\nenabled = true");
    expect(await invoke("test", "--json")).toMatchObject({ healthy: true, tested: 0 });
    expect(await invoke("test", "--profile", "ci", "--json")).toMatchObject({ healthy: true, tested: 1 });
    expect(await invoke("list", "--profile", "ci", "--json")).toMatchObject({ enabled: 1 });
    await expect(invoke("test", "demo")).rejects.toThrow("missing or disabled");
  });

  it.each([["hang", "Timed out"], ["stall", "Timed out"], ["error", "rejected initialize"],
    ["malformed", "Malformed"], ["exit", "exited"], ["loop", "Repeated"]])("handles %s without echoing diagnostics", async (mode, error) => {
    await stdio(mode);
    const timeoutMs = mode === "hang" || mode === "stall" ? 350 : 2500;
    const result = await testMcpServers(ws, { timeoutMs });
    const server: McpTestResult | undefined = result.servers[0];
    expect(server).toMatchObject({ ok: false, toolCount: null, error: expect.stringContaining(error) });
    expect(server?.latencyMs).toBeLessThan(timeoutMs + 1000);
    expect(JSON.stringify(result)).not.toContain("private-data");
  });

  it.each(["0", "1.1", "invalid", "300001"])("rejects timeout %s", async value => {
    await expect(invoke("test", "--timeout", value)).rejects.toThrow("Timeout");
  });
});
