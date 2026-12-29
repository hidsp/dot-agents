import { mkdir, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadConfig, loadManifest, pathExists, runInstall, runUpdate, saveConfig, sha256,
} from "../src/index.js";
import { parseLock } from "../src/core/pack-lock.js";
import * as fsTools from "../src/utils/fs.js";
import { buildProgram } from "../src/program.js";
import { createWorkspace, readFixture, writeAgentsConfig, writeFixture, type TestWorkspace } from "./helpers.js";

const url = "https://example.org/shared/style.md";
const repo = "github:team/standards";
const api = "https://api.github.com/repos/team/standards";
const revision = "a".repeat(40);
const tree = "b".repeat(40);
const lockPath = ".agents/.lock.json";
const style = ".agents/rules/vendor-style.md";
const template = '[mcp.servers.search]\ncommand = "node"\nargs = ["search.js"]\nenv = { TOKEN = "${TOKEN}" }\n';
const http = vi.fn<typeof fetch>();
const fixtures = new Map<string, string>();

function github(files: Record<string, string>, sha = revision): void {
  const head = JSON.stringify({ sha, commit: { tree: { sha: tree } } });
  fixtures.set(api + "/commits/HEAD", head);
  fixtures.set(api + "/commits/" + sha, head);
  fixtures.set(api + "/git/trees/" + tree + "?recursive=1", JSON.stringify({
    truncated: false,
    tree: [
      { path: "rules/link.md", mode: "120000", type: "blob" },
      ...Object.keys(files).map((path) => ({ path, mode: "100644", type: "blob" })),
    ],
  }));
  for (const [path, content] of Object.entries(files)) {
    fixtures.set(`https://raw.githubusercontent.com/team/standards/${sha}/${path}`, content);
  }
}

describe("remote packs", () => {
  let workspace: TestWorkspace;
  let root: string;
  beforeEach(async () => {
    workspace = await createWorkspace();
    root = workspace.root;
    await writeAgentsConfig(root, 'version = 1\n');
    fixtures.clear();
    http.mockReset().mockImplementation(async (request) => {
      const body = fixtures.get(String(request));
      return body === undefined ? new Response(null, { status: 404 }) : new Response(body);
    });
    vi.stubGlobal("fetch", http);
  });
  afterEach(async () => {
    await workspace.cleanup();
  });

  async function cli(...args: string[]) {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await buildProgram().parseAsync([...args, "--dir", root, "--home", workspace.homeDir], { from: "user" });
    return log.mock.calls.flat().join(" ");
  }

  it("installs HTTPS through the CLI, records the exact bytes and updates outputs", async () => {
    const first = "Prefer explicit types.\r\n";
    fixtures.set(url, first);
    expect(await cli("install", url)).toContain(url);
    expect(await readFixture(root, style)).toBe(first);
    expect(await readFixture(root, "AGENTS.md")).toContain(first.trim());
    expect(parseLock(await readFixture(root, lockPath))).toEqual({ version: 1, packs: [{
      source: url, revision: "sha256:" + sha256(first), sha256: sha256(first),
      files: [{ path: "rules/vendor-style.md", sha256: sha256(first) }], servers: [],
    }] });
    expect(http).toHaveBeenCalledWith(url, expect.objectContaining({ redirect: "error" }));
    fixtures.set(url, "Prefer inference.");
    await cli("update");
    expect(await readFixture(root, "CLAUDE.md")).toContain("Prefer inference.");
    const lock = parseLock(await readFixture(root, lockPath));
    expect(lock.packs[0]?.sha256).toBe(sha256("Prefer inference."));
    expect(lock.packs[0]?.files[0]?.sha256).toBe(sha256("Prefer inference."));
  });

  it("pins a repository tree to one commit and imports only the source pack", async () => {
    await writeAgentsConfig(root, '[project]\ntargets = ["claude"]\n[mcp.servers.local]\ncommand = "local-tool"\n');
    github({
      "README.md": "ignore", ".mcp.json": "ignore", ".agents/rules/style.md": "Shared rules",
      ".agents/skills/review.md": "Check the tests.", ".agents/config.toml": template,
    });
    const output = await cli("install", repo);
    expect(output).toContain(revision);
    expect(output).toContain("search");
    expect(http).toHaveBeenCalledTimes(5);
    expect(http.mock.calls.slice(2).every(([path]) => String(path).includes("/" + revision + "/.agents/"))).toBe(true);
    expect(await readFixture(root, style)).toBe("Shared rules");
    expect(await readFixture(root, ".agents/skills/vendor-review.md")).toBe("Check the tests.");
    expect(await readFixture(root, ".claude/commands/vendor-review.md")).toContain("Check the tests.");
    const { config } = await loadConfig(root);
    expect(config.project.targets).toEqual(["claude"]);
    expect(config.mcp.servers).toMatchObject({
      local: { command: "local-tool" },
      search: { command: "node", env: { TOKEN: "${TOKEN}" }, enabled: false },
    });
    expect(await readFixture(root, ".mcp.json")).not.toContain("search");
    const text = await readFixture(root, lockPath);
    expect(text).not.toContain("TOKEN");
    expect(parseLock(text).packs[0]).toMatchObject({
      source: repo, revision, sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      servers: [{ name: "search", sha256: expect.stringMatching(/^[0-9a-f]{64}$/) }],
    });
  });

  it("selects only the requested directory and single-file subpaths", async () => {
    github({ "web/rules/style.md": "Web", "api/rules/style.md": "API", "extra/lint.md": "Lint." });
    await runInstall(workspace, repo + "/web");
    await runInstall(workspace, repo + "/extra/lint.md");
    expect(await readFixture(root, style)).toBe("Web");
    expect(await readFixture(root, ".agents/rules/vendor-lint.md")).toBe("Lint.");
    expect(http).toHaveBeenCalledTimes(6);
  });

  it.each([
    ["skills/review.md", "review"],
    ["testing/SKILL.md", "testing"],
    ["deploy.skill.md", "deploy"],
  ])("detects skill source %s and respects disabled skills", async (path, name) => {
    await writeAgentsConfig(root, "[skills]\nenabled = false\n");
    const source = "https://example.org/" + path;
    fixtures.set(source, "Run this skill.");
    await runInstall(workspace, source);
    expect(await readFixture(root, ".agents/skills/vendor-" + name + ".md")).toBe("Run this skill.");
    expect(await pathExists(join(root, ".claude/commands/vendor-" + name + ".md"))).toBe(false);
  });

  it("appends to explicit rule order once and syncs even on a no-op update", async () => {
    await writeAgentsConfig(root, '[rules]\nfiles = ["local.md"]\n');
    await writeFixture(root, ".agents/rules/local.md", "Local first.");
    fixtures.set(url, "Shared second.");
    await runInstall(workspace, url);
    const lock = await readFixture(root, lockPath);
    expect((await runInstall(workspace, url)).sync?.changed).toBe(0);
    expect((await loadConfig(root)).config.rules.files).toEqual(["local.md", "vendor-style.md"]);
    await writeFixture(root, "AGENTS.md", "drift");
    expect((await runUpdate(workspace)).sync?.changed).toBe(1);
    expect(await readFixture(root, "AGENTS.md")).toMatch(/Local first\.[\s\S]*Shared second\./);
    expect(await readFixture(root, lockPath)).toBe(lock);
  });

  it("safely merges HTTP and stdio JSON templates with global MCP sync disabled", async () => {
    await writeAgentsConfig(root, "[mcp]\nenabled = false");
    const source = "https://example.org/.mcp.json";
    fixtures.set(source, JSON.stringify({ mcpServers: {
      docs: { type: "http", url: "https://example.org/docs" }, run: { command: "node" },
    } }));
    await runInstall(workspace, source);
    expect((await loadConfig(root)).config.mcp).toMatchObject({
      enabled: false, servers: { docs: { transport: "http", enabled: false }, run: { enabled: false } },
    });
    expect(await pathExists(join(root, ".mcp.json"))).toBe(false);
  });

  it("keeps local activation on unchanged templates and blocks changing a live command", async () => {
    const source = "https://example.org/config.toml";
    fixtures.set(source, template);
    await runInstall(workspace, source);
    const { config } = await loadConfig(root);
    config.mcp.servers.search!.enabled = true;
    await saveConfig(root, config);
    await runUpdate(workspace);
    expect(await readFixture(root, ".mcp.json")).toContain("search.js");
    fixtures.set(source, template.replace("search.js", "changed.js"));
    await expect(runUpdate(workspace)).rejects.toThrow("Disable");
    expect(await readFixture(root, ".agents/config.toml")).not.toContain("changed.js");
    config.mcp.servers.search!.enabled = false;
    await saveConfig(root, config);
    await runUpdate(workspace);
    expect((await loadConfig(root)).config.mcp.servers.search).toMatchObject({ enabled: false, args: ["changed.js"] });
  });

  it("updates multiple files and removes only obsolete owned sources and commands", async () => {
    github({ "rules/style.md": "First", "skills/lint.md": "Review", "config.toml": template });
    const old = await runInstall(workspace, repo);
    expect(await readFixture(root, ".cursor/rules/skill-vendor-lint.mdc")).toContain("Review");
    await writeFixture(root, ".agents/rules/local.md", "Keep this.");
    github({ "rules/style.md": "Second", "rules/new.md": "Added" }, "d".repeat(40));
    const updated = await runUpdate(workspace);
    expect(updated.packs[0]?.revision).toBe("d".repeat(40));
    expect(updated.packs[0]?.sha256).not.toBe(old.packs[0]?.sha256);
    expect(await readFixture(root, "CLAUDE.md")).toContain("Second");
    expect(await readFixture(root, "CLAUDE.md")).toContain("Keep this.");
    expect(await readFixture(root, ".agents/rules/vendor-new.md")).toBe("Added");
    expect((await loadConfig(root)).config.mcp.servers).toEqual({});
    for (const path of [".agents/skills/vendor-lint.md", ".claude/commands/vendor-lint.md", ".cursor/rules/skill-vendor-lint.mdc"]) {
      expect(await pathExists(join(root, path))).toBe(false);
    }
    expect((await loadManifest(root)).files[".claude/commands/vendor-lint.md"]).toBeUndefined();
  });

  it("restores pinned GitHub files with --frozen and leaves the lock unchanged", async () => {
    github({ "rules/style.md": "Original" });
    await runInstall(workspace, repo);
    await rm(join(root, style));
    const lock = await readFixture(root, lockPath);
    fixtures.delete(api + "/commits/HEAD");
    await cli("update", "--frozen");
    expect(await readFixture(root, style)).toBe("Original");
    expect(await readFixture(root, lockPath)).toBe(lock);
    expect(http.mock.calls.map(([path]) => path)).toContain(api + "/commits/" + revision);
  });

  it("rejects changed HTTPS bytes in frozen mode", async () => {
    fixtures.set(url, "Original");
    await runInstall(workspace, url);
    fixtures.set(url, "Changed");
    await expect(runUpdate(workspace, { frozen: true })).rejects.toThrow("does not match");
    expect(await readFixture(root, style)).toBe("Original");
  });

  it("preflights all sources before writing when one remote fails", async () => {
    fixtures.set(url, "Original");
    const second = "https://example.org/other.md";
    fixtures.set(second, "Other");
    await runInstall(workspace, url);
    await runInstall(workspace, second);
    const lock = await readFixture(root, lockPath);
    fixtures.set(url, "New content");
    fixtures.delete(second);
    await expect(runUpdate(workspace)).rejects.toThrow("HTTP 404");
    expect(await readFixture(root, style)).toBe("Original");
    expect(await readFixture(root, lockPath)).toBe(lock);
  });

  it("refuses to take over an existing server, even when the pack includes new files", async () => {
    const local = '[mcp.servers.search]\ncommand = "local"';
    await writeAgentsConfig(root, local);
    github({ "config.toml": template, "rules/style.md": "Ignore" });
    await expect(runInstall(workspace, repo)).rejects.toThrow("already exists");
    expect(await readFixture(root, ".agents/config.toml")).toBe(local);
    expect(await pathExists(join(root, style))).toBe(false);
    expect(await pathExists(join(root, lockPath))).toBe(false);
  });

  it("rejects unowned vendor files, competing packs and edits to locked files", async () => {
    fixtures.set(url, "Original");
    await writeFixture(root, style, "Existing");
    await expect(runInstall(workspace, url)).rejects.toThrow("already exists");
    await rm(join(root, style));
    await runInstall(workspace, url);
    github({ "rules/style.md": "Collision" });
    await expect(runInstall(workspace, repo)).rejects.toThrow("Duplicate");
    await writeFixture(root, style, "Edited locally");
    await expect(runUpdate(workspace)).rejects.toThrow("edited locally");
    expect(await readFixture(root, style)).toBe("Edited locally");
  });

  it("rolls back files, config and lock if the sync plan fails", async () => {
    const local = '[rules]\nfiles = ["missing.md"]';
    await writeAgentsConfig(root, local);
    fixtures.set(url, "Original");
    await expect(runInstall(workspace, url)).rejects.toThrow("Rule file not found");
    expect(await readFixture(root, ".agents/config.toml")).toBe(local);
    expect(await pathExists(join(root, style))).toBe(false);
    expect(await pathExists(join(root, lockPath))).toBe(false);
  });

  it("does not follow linked vendor directories", async () => {
    const target = join(workspace.homeDir, "other");
    await mkdir(target);
    await symlink(target, join(root, ".agents/rules"), "junction");
    fixtures.set(url, "Original");
    await expect(runInstall(workspace, url)).rejects.toThrow("linked");
    expect(await pathExists(join(target, "vendor-style.md"))).toBe(false);
  });

  it.each(["http://example.org/style.md", "file:style.md", "github:bad", "github:org/repo/../config.toml",
    "https://example.org/file?token=value", "https://user:pass@example.org/style.md"])(
    "rejects invalid source %s without fetching", async (source) => {
      await expect(runInstall(workspace, source)).rejects.toThrow("Expected");
      expect(http).not.toHaveBeenCalled();
    },
  );

  it("rejects malformed or unsafe lock paths before downloading", async () => {
    await writeFixture(root, lockPath, "broken");
    await expect(runUpdate(workspace)).rejects.toThrow("Invalid .agents/.lock.json");
    fixtures.set(url, "Original");
    await rm(join(root, lockPath));
    await runInstall(workspace, url);
    const lock = await readFixture(root, lockPath);
    await writeFixture(root, lockPath, lock.replace("rules/vendor-style.md", "../config.toml"));
    await expect(runUpdate(workspace)).rejects.toThrow("Invalid .agents/.lock.json");
    expect(http).toHaveBeenCalledTimes(1);
  });

  it("rejects incomplete trees and packs containing no recognized files", async () => {
    github({ "README.md": "Read" });
    await expect(runInstall(workspace, repo)).rejects.toThrow("No matching");
    fixtures.set(api + "/git/trees/" + tree + "?recursive=1", '{"truncated":true,"tree":[]}');
    await expect(runInstall(workspace, repo)).rejects.toThrow("truncated");
  });

  it("rejects malformed MCP templates without logging their contents", async () => {
    const source = "https://example.org/mcp.json";
    fixtures.set(source, '{"mcpServers":{"bad":{"env":{"TOKEN":"sensitive"}}}}');
    await expect(runInstall(workspace, source)).rejects.toThrow(/^Invalid MCP template\. Expected dot-agents TOML or JSON with mcpServers\.$/);
    expect(await pathExists(join(root, lockPath))).toBe(false);
  });

  it("rejects oversize downloads and HTML responses", async () => {
    fixtures.set(url, "a".repeat(5 * 1024 * 1024 + 1));
    await expect(runInstall(workspace, url)).rejects.toThrow("limit");
    fixtures.set(url, "<!doctype html><html></html>");
    await expect(runInstall(workspace, url)).rejects.toThrow("HTML");
  });

  it("uses a standalone AGENTS.md as a single rule in a repository without a pack layout", async () => {
    github({ "README.md": "Documentation", "AGENTS.md": "Test first." });
    await runInstall(workspace, repo);
    expect(await readFixture(root, ".agents/rules/vendor-agents.md")).toBe("Test first.");
  });

  it("honors local rule selection and prevents accidental opt-in to directory discovery", async () => {
    await writeFixture(root, ".agents/rules/local.md", "Local only");
    await writeFixture(root, ".agents/rules/unselected.md", "Unselected");
    github({ "rules/style.md": "Style", "skills/lint.md": "Lint." });
    await runInstall(workspace, repo);
    await writeAgentsConfig(root, '[rules]\nfiles = ["local.md"]');
    await runUpdate(workspace);
    expect(await readFixture(root, "AGENTS.md")).not.toContain("Style");
    await writeAgentsConfig(root, '[rules]\nfiles = ["vendor-style.md"]');
    github({ "skills/lint.md": "Lint." });
    await expect(runUpdate(workspace)).rejects.toThrow("replacement rule");
    expect(await readFixture(root, style)).toBe("Style");
  });

  it("preserves edited skill commands when the upstream skill disappears", async () => {
    github({ "rules/style.md": "First", "skills/lint.md": "Lint." });
    await runInstall(workspace, repo);
    const command = ".claude/commands/vendor-lint.md";
    await writeFixture(root, command, "User content.");
    github({ "rules/style.md": "Second" });
    await expect(runUpdate(workspace)).rejects.toThrow("Edited skill command");
    expect(await readFixture(root, command)).toBe("User content.");
    expect(await readFixture(root, style)).toBe("First");
    expect(await readFixture(root, ".agents/skills/vendor-lint.md")).toBe("Lint.");
  });

  it("restores both sources and generated targets when a late sync write fails", async () => {
    fixtures.set(url, "Before");
    await runInstall(workspace, url);
    const lock = await readFixture(root, lockPath);
    fixtures.set(url, "After");
    const write = fsTools.atomicWriteFile;
    vi.spyOn(fsTools, "atomicWriteFile").mockImplementation(async (path, content) => {
      if (path.endsWith(".manifest.json")) throw new Error("Write failed");
      return write(path, content);
    });
    await expect(runUpdate(workspace)).rejects.toThrow("Write failed");
    expect(await readFixture(root, lockPath)).toBe(lock);
    expect(await readFixture(root, style)).toBe("Before");
    for (const name of ["CLAUDE.md", "AGENTS.md", ".cursor/rules/dot-agents.mdc"]) {
      expect(await readFixture(root, name)).toContain("Before");
    }
  });

  it("keeps local MCP argument edits and refuses to replace them", async () => {
    const source = "https://example.org/config.toml";
    fixtures.set(source, template);
    await runInstall(workspace, source);
    const { config } = await loadConfig(root);
    config.mcp.servers.search!.args = ["local.js"];
    await saveConfig(root, config);
    await expect(runUpdate(workspace)).rejects.toThrow("edited locally");
    expect((await loadConfig(root)).config.mcp.servers.search?.args).toEqual(["local.js"]);
  });

  it("leaves an initialized project without a lock untouched", async () => {
    expect(await cli("update")).toContain("No remote packs installed");
    expect(http).not.toHaveBeenCalled();
    expect(await pathExists(join(root, "AGENTS.md"))).toBe(false);
  });
});
