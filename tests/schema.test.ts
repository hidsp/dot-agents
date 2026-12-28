import { describe, expect, it } from "vitest";
import {
  ConfigError,
  collectServerEnvReferences,
  createDefaultConfig,
  extractEnvReferences,
  parseConfig,
  serializeConfig,
} from "../src/index.js";

describe("config schema", () => {
  it("applies defaults for an empty configuration", () => {
    const config = parseConfig("");
    expect(config.version).toBe(1);
    expect(config.project.targets).toEqual(["claude", "codex", "cursor"]);
    expect(config.project.name).toBeUndefined();
    expect(config.rules.files).toEqual([]);
    expect(config.skills.enabled).toBe(true);
    expect(config.sync).toEqual({ header: true, backup: true });
    expect(config.mcp.servers).toEqual({});
  });

  it("parses a complete configuration and serializes it back losslessly", () => {
    const input = [
      "version = 1",
      "",
      "[project]",
      'name = "demo-app"',
      'targets = ["claude", "cursor"]',
      "",
      "[rules]",
      'files = ["style.md", "security.md"]',
      "",
      "[skills]",
      "enabled = false",
      "",
      "[sync]",
      "header = false",
      "backup = false",
      "",
      "[mcp.servers.github]",
      'command = "npx"',
      'args = ["-y", "@modelcontextprotocol/server-github"]',
      'transport = "stdio"',
      'description = "GitHub tools"',
      'targets = ["claude", "codex"]',
      "",
      "[mcp.servers.github.env]",
      'GITHUB_TOKEN = "${GITHUB_TOKEN}"',
      "",
      "[mcp.servers.docs]",
      'transport = "http"',
      'url = "https://mcp.example.com/docs"',
      "",
      "[mcp.servers.docs.headers]",
      'Authorization = "Bearer ${DOCS_TOKEN}"',
      "",
      "[mcp.servers.off]",
      'command = "node"',
      "enabled = false",
    ].join("\n");

    const config = parseConfig(input);
    expect(config.project).toEqual({ name: "demo-app", targets: ["claude", "cursor"] });
    expect(config.rules.files).toEqual(["style.md", "security.md"]);
    expect(config.skills.enabled).toBe(false);
    expect(config.sync).toEqual({ header: false, backup: false });
    expect(config.mcp.servers.github).toMatchObject({
      transport: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
      env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" },
      description: "GitHub tools",
      targets: ["claude", "codex"],
      enabled: true,
    });
    expect(config.mcp.servers.docs).toMatchObject({
      transport: "http",
      url: "https://mcp.example.com/docs",
      headers: { Authorization: "Bearer ${DOCS_TOKEN}" },
    });
    expect(config.mcp.servers.off?.enabled).toBe(false);

    const serialized = serializeConfig(config);
    expect(serialized).toContain("[mcp.servers.github]");
    expect(serialized).toContain('GITHUB_TOKEN = "${GITHUB_TOKEN}"');
    expect(serialized).toContain('transport = "http"');
    expect(parseConfig(serialized)).toEqual(config);
  });

  it.each([
    ["stdio without command", '[mcp.servers.broken]\nargs = ["x"]', "command"],
    ["stdio with url", '[mcp.servers.broken]\ncommand = "node"\nurl = "https://example.com"', "url"],
    ["http without url", '[mcp.servers.broken]\ntransport = "http"', "url"],
    ["http with command", '[mcp.servers.broken]\ntransport = "http"\nurl = "https://example.com"\ncommand = "node"', "command"],
    ["duplicate targets", '[project]\ntargets = ["claude", "claude"]', "unique"],
    ["unknown target", '[project]\ntargets = ["vscode"]', "targets"],
    ["empty targets", "[project]\ntargets = []", "targets"],
    ["invalid server name", '[mcp.servers."bad name"]\ncommand = "node"', "Invalid key in record"],
    ["unknown top-level key", 'unknown = "value"', "config"],
    ["wrong version", "version = 2", "version"],
  ])("rejects invalid configuration: %s", (_name, toml, expectedPath) => {
    expect(() => parseConfig(toml)).toThrow(ConfigError);
    expect(() => parseConfig(toml)).toThrow(expectedPath);
  });

  it("rejects malformed TOML with the source name", () => {
    expect(() => parseConfig("version = [", "agents.toml")).toThrow(/Invalid TOML in agents\.toml/);
  });

  it("creates a default config with selected targets", () => {
    const config = createDefaultConfig({ name: "my-tool", targets: ["cursor"] });
    expect(config.project).toEqual({ name: "my-tool", targets: ["cursor"] });
  });

  it("extracts environment references without defaults", () => {
    expect(extractEnvReferences("${A} ${B} ${C:-fallback} ${A} $D")).toEqual(["A", "B"]);
    const server = parseConfig(
      [
        "[mcp.servers.x]",
        'command = "node"',
        'args = ["--token", "${ARG_TOKEN}"]',
        'cwd = "./${CWD_VAR}"',
        "[mcp.servers.x.env]",
        'ENV_TOKEN = "${ENV_TOKEN}"',
        "",
        "[mcp.servers.remote]",
        'transport = "sse"',
        'url = "https://example.com/${URL_VAR}"',
        "[mcp.servers.remote.headers]",
        'X-Key = "${HEADER_VAR}"',
      ].join("\n"),
    ).mcp.servers;
    expect(collectServerEnvReferences(server.x!)).toEqual(["ARG_TOKEN", "CWD_VAR", "ENV_TOKEN"]);
    expect(collectServerEnvReferences(server.remote!)).toEqual(["HEADER_VAR", "URL_VAR"]);
  });
});

it("isolates nested defaults across SDK calls", () => {
  const first = parseConfig("");
  first.rules.files.push("local.md");
  first.project.targets.pop();
  first.mcp.servers.shared = parseConfig('[mcp.servers.shared]\ncommand = "node"').mcp.servers.shared!;
  expect(parseConfig("")).toMatchObject({
    project: { targets: ["claude", "codex", "cursor"] },
    rules: { files: [] },
    mcp: { servers: {} },
  });
});
