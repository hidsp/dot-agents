import { parse as parseToml } from "smol-toml";
import { describe, expect, it } from "vitest";
import {
  CompileError,
  CURSOR_FRONTMATTER,
  GENERATED_MARKER,
  compileClaude,
  compileCodex,
  compileCursor,
  mergeCodexConfig,
  parseConfig,
  type CodexServerConfig,
  type CompileInput,
  type CompiledFile,
} from "../src/index.js";

function fileByName(files: readonly CompiledFile[], displayPath: string): CompiledFile {
  const file = files.find((entry) => entry.displayPath === displayPath);
  if (file === undefined) {
    throw new Error(`Expected compiled file ${displayPath}`);
  }
  return file;
}

function baseInput(): CompileInput {
  const config = parseConfig(
    [
      "version = 1",
      "",
      "[project]",
      'name = "demo"',
      'targets = ["claude", "codex", "cursor"]',
      "",
      "[mcp.servers.github]",
      'command = "npx"',
      'args = ["-y", "@modelcontextprotocol/server-github"]',
      'targets = ["claude", "codex"]',
      "",
      "[mcp.servers.github.env]",
      'GITHUB_TOKEN = "${GITHUB_TOKEN}"',
      "",
      "[mcp.servers.docs]",
      'transport = "http"',
      'url = "https://mcp.example.com/docs"',
      'targets = ["claude", "cursor"]',
      "",
      "[mcp.servers.docs.headers]",
      'Authorization = "Bearer ${DOCS_TOKEN}"',
      "",
      "[mcp.servers.cursor-only]",
      'command = "node"',
      'args = ["cursor-mcp.js"]',
      'targets = ["cursor"]',
      "",
      "[mcp.servers.disabled]",
      'command = "node"',
      "enabled = false",
    ].join("\n"),
  );

  return {
    config,
    rules: [
      { name: "01-intro.md", relativePath: "01-intro.md", content: "# Intro\nRule one.\n" },
      { name: "02-style.md", relativePath: "02-style.md", content: "Use tabs for indentation.\n" },
    ],
    skills: [
      {
        name: "review",
        relativePath: "review.md",
        content:
          "---\nname: review\ndescription: Review a pull request\nargument-hint: <pr-number>\nallowed-tools: Read, Grep\n---\n\nReview PR #$ARGUMENTS carefully.\n",
      },
      {
        name: "help",
        relativePath: "help.md",
        content: "# Help\n\nHelp me understand `this` code.\n\nMore details follow.\n",
      },
    ],
  };
}

describe("target compilers", () => {
  it("compiles Claude Code files, MCP config, and skill commands", () => {
    const files = compileClaude(baseInput());
    expect(files.map((file) => file.displayPath)).toEqual([
      "CLAUDE.md",
      ".mcp.json",
      ".claude/commands/help.md",
      ".claude/commands/review.md",
    ]);

    const claude = fileByName(files, "CLAUDE.md").content;
    expect(claude.startsWith(`<!-- ${GENERATED_MARKER} -->`)).toBe(true);
    expect(claude).toContain("<!-- source: .agents/rules/01-intro.md -->");
    expect(claude).toContain("<!-- source: .agents/rules/02-style.md -->");
    expect(claude.indexOf("Rule one.")).toBeLessThan(claude.indexOf("Use tabs"));

    const mcp = JSON.parse(fileByName(files, ".mcp.json").content) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(Object.keys(mcp.mcpServers)).toEqual(["docs", "github"]);
    expect(mcp.mcpServers.github).toEqual({
      type: "stdio",
      command: "npx",
      args: ["-y", "@modelcontextprotocol/server-github"],
      env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" },
    });
    expect(mcp.mcpServers.docs).toEqual({
      type: "http",
      url: "https://mcp.example.com/docs",
      headers: { Authorization: "Bearer ${DOCS_TOKEN}" },
    });

    const review = fileByName(files, ".claude/commands/review.md").content;
    expect(review.startsWith("---\ndescription: Review a pull request\n")).toBe(true);
    expect(review).toContain("argument-hint:");
    expect(review).toContain("allowed-tools:");
    expect(review).not.toContain("name: review");
    expect(review).toContain(`<!-- ${GENERATED_MARKER} -->`);
    expect(review).toContain("<!-- source: .agents/skills/review.md -->");
    expect(review).toContain("Review PR #$ARGUMENTS carefully.");

    const help = fileByName(files, ".claude/commands/help.md").content;
    expect(help).toContain("description: Help me understand this code.");
    const helpFrontmatter = help.slice(0, help.indexOf("\n---", 3));
    expect(helpFrontmatter).not.toContain("`this`");
  });

  it("compiles Cursor rules with valid frontmatter and Cursor MCP config", () => {
    const files = compileCursor(baseInput());
    expect(files.map((file) => file.displayPath)).toEqual([
      ".cursor/rules/dot-agents.mdc",
      ".cursor/mcp.json",
      ".cursor/rules/skill-review.mdc",
      ".cursor/rules/skill-help.mdc",
    ]);

    const rule = fileByName(files, ".cursor/rules/dot-agents.mdc").content;
    expect(rule.startsWith(`${CURSOR_FRONTMATTER}\n\n<!-- ${GENERATED_MARKER} -->`)).toBe(true);
    expect(rule).toContain("alwaysApply: true");
    expect(rule).toContain("Rule one.");
    expect(rule).toContain("Use tabs for indentation.");

    const mcp = JSON.parse(fileByName(files, ".cursor/mcp.json").content) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    expect(Object.keys(mcp.mcpServers)).toEqual(["cursor-only", "docs"]);
    expect(mcp.mcpServers["cursor-only"]).toEqual({ command: "node", args: ["cursor-mcp.js"] });
    expect(mcp.mcpServers["cursor-only"]).not.toHaveProperty("type");
    expect(mcp.mcpServers.docs).toEqual({
      url: "https://mcp.example.com/docs",
      headers: { Authorization: "Bearer ${DOCS_TOKEN}" },
    });
  });

  it("compiles Codex instructions and Codex MCP server entries", () => {
    const codex = compileCodex(baseInput());
    expect(codex.file.displayPath).toBe("AGENTS.md");
    expect(codex.file.content).toContain(`<!-- ${GENERATED_MARKER} -->`);
    expect(codex.file.content).toContain("Rule one.");
    expect(codex.servers).toEqual({
      github: {
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-github"],
        env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" },
      },
    });
  });

  it("honors header, skills, and empty-rule settings", () => {
    const input = baseInput();
    input.config = parseConfig(
      [
        "version = 1",
        "[project]",
        'targets = ["claude"]',
        "[skills]",
        "enabled = false",
        "[sync]",
        "header = false",
      ].join("\n"),
    );
    const files = compileClaude(input);
    expect(files.map((file) => file.displayPath)).toEqual(["CLAUDE.md", ".mcp.json"]);
    expect(fileByName(files, "CLAUDE.md").content).not.toContain(GENERATED_MARKER);

    const emptyRules = compileClaude({ ...baseInput(), rules: [] });
    expect(fileByName(emptyRules, "CLAUDE.md").content).toContain("No rules found.");
  });
});

describe("Codex config merging", () => {
  const servers: Record<string, CodexServerConfig> = {
    github: { command: "npx", args: ["-y", "pkg"] },
    docs: { url: "https://mcp.example.com/docs", http_headers: { Authorization: "Bearer ${DOCS_TOKEN}" } },
  };

  it("handles missing and empty configs", () => {
    expect(mergeCodexConfig(null, {}, [])).toEqual({ content: null, changed: false });
    expect(mergeCodexConfig(null, {}, ["ghost"])).toEqual({ content: null, changed: false });

    const created = mergeCodexConfig(null, servers, []);
    expect(created.changed).toBe(true);
    const parsed = parseToml(created.content ?? "") as {
      mcp_servers: Record<string, Record<string, unknown>>;
    };
    expect(parsed.mcp_servers).toEqual(servers);
  });

  it("preserves unrelated settings and user servers, removes stale managed servers", () => {
    const existing = [
      "# user comment that stringify will drop",
      'model = "gpt-5"',
      'approval_policy = "on-request"',
      "",
      "[mcp_servers.user]",
      'command = "node"',
      'args = ["user.js"]',
      "",
      "[mcp_servers.stale]",
      'command = "old-server"',
      "",
    ].join("\n");

    const merged = mergeCodexConfig(existing, servers, ["stale"]);
    expect(merged.changed).toBe(true);
    expect(merged.content).not.toBeNull();

    const parsed = parseToml(merged.content ?? "") as {
      model: string;
      approval_policy: string;
      mcp_servers: Record<string, Record<string, unknown>>;
    };
    expect(parsed.model).toBe("gpt-5");
    expect(parsed.approval_policy).toBe("on-request");
    expect(Object.keys(parsed.mcp_servers).sort()).toEqual(["docs", "github", "user"]);
    expect(parsed.mcp_servers.user).toEqual({ command: "node", args: ["user.js"] });
    expect(parsed.mcp_servers.github).toEqual({ command: "npx", args: ["-y", "pkg"] });
    expect(parsed.mcp_servers.docs).toEqual(servers.docs);

    const again = mergeCodexConfig(merged.content, servers, ["github", "docs"]);
    expect(again).toEqual({ content: merged.content, changed: false });

    const removed = mergeCodexConfig(merged.content, {}, ["github", "docs"]);
    expect(removed.changed).toBe(true);
    const afterRemoval = parseToml(removed.content ?? "") as {
      model: string;
      mcp_servers: Record<string, unknown>;
    };
    expect(afterRemoval.model).toBe("gpt-5");
    expect(Object.keys(afterRemoval.mcp_servers)).toEqual(["user"]);
  });

  it("returns the original text untouched when managed entries already match", () => {
    const formatted = [
      "# keep this comment",
      'model = "o3"',
      "",
      "[mcp_servers.github]",
      'command = "npx"',
      'args = ["-y", "pkg"]',
      "",
    ].join("\n");

    expect(
      mergeCodexConfig(formatted, { github: { command: "npx", args: ["-y", "pkg"] } }, []),
    ).toEqual({ content: formatted, changed: false });
  });

  it("refuses to overwrite malformed Codex configs", () => {
    expect(() => mergeCodexConfig("mcp_servers = [", servers, [])).toThrow(CompileError);
    expect(() => mergeCodexConfig('mcp_servers = "nope"', servers, [])).toThrow(
      /"mcp_servers" is not a TOML table/,
    );
  });
});
