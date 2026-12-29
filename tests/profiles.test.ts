import { mkdir, readFile, stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addMcpServer, ConfigError, createProfile, listProfiles, loadConfig, parseConfig, pathExists,
  resolveContext, resolveProfile, runDoctor, runStatus, runSync, serializeConfig, watchWorkspace,
} from "../src/index.js";
import { buildProgram } from "../src/program.js";
import { createWorkspace, readFixture, writeAgentsConfig, writeFixture, type TestWorkspace } from "./helpers.js";

const configPath = ".agents/config.toml";
const base = `# Shared project
[project]
targets = ["claude", "codex"]
[rules]
files = ["base.md"]
[mcp.servers.build]
command = "node"
args = ["base.js"]
env = { TOKEN = "\${BASE_KEY}", REGION = "shared" }
[mcp.servers.docs]
transport = "http"
url = "https://example.org/docs"
headers = { Accept = "application/json", Auth = "\${DOCS_KEY}" }
targets = ["codex"]
`;
const profiles = `
[profiles.work]
targets = ["cursor", "claude"]
[profiles.work.mcp.servers.build]
args = ["work.js"]
env = { TOKEN = "\${WORK_KEY}" }
[profiles.work.mcp.servers.extra]
transport = "http"
url = "https://example.org/extra"

[profiles.ci]
targets = ["copilot"]

[profiles.personal.mcp.servers.build]
enabled = false
[profiles.personal.mcp.servers.docs]
headers = { Auth = "\${PERSONAL_KEY}" }
`;

describe("profile schema and resolution", () => {
  it("round-trips sparse patches without materializing defaults or mutating the base", () => {
    const config = parseConfig(base + profiles);
    const original = structuredClone(config);
    expect(config.profiles?.work?.mcp?.servers?.build).toEqual({ args: ["work.js"], env: { TOKEN: "${WORK_KEY}" } });
    expect(parseConfig(serializeConfig(config))).toEqual(config);
    const work = resolveProfile(config, "work");
    expect(work.project.targets).toEqual(["cursor", "claude"]);
    expect(work.mcp.servers.build).toMatchObject({
      command: "node", args: ["work.js"], env: { TOKEN: "${WORK_KEY}", REGION: "shared" },
    });
    expect(work.mcp.servers.docs).toBeUndefined();
    expect(work.mcp.servers.extra?.enabled).toBe(true);
    const personal = resolveProfile(config, "personal");
    expect(personal.project.targets).toEqual(config.project.targets);
    expect(personal.mcp.servers.build?.enabled).toBe(false);
    expect(personal.mcp.servers.docs?.headers).toEqual({ Accept: "application/json", Auth: "${PERSONAL_KEY}" });
    expect(config).toEqual(original);
  });

  it("replaces connection details on transport changes without reactivating a disabled server", () => {
    const config = parseConfig(base.replace('args = ["base.js"]', "enabled = false") + `
[profiles.work.mcp.servers.build]
transport = "http"
url = "https://example.org/remote"
`);
    const server = resolveProfile(config, "work").mcp.servers.build;
    expect(server).toMatchObject({ transport: "http", enabled: false, env: {}, args: [] });
    expect(server?.command).toBeUndefined();
  });

  it("validates new servers after applying a selected profile", () => {
    const config = parseConfig(base + '\n[profiles.work.mcp.servers.new]\nargs = ["new"]');
    expect(() => resolveProfile(config, "work")).toThrow("profiles.work.mcp.servers.new");
    expect(() => resolveProfile(config, "absent")).toThrow("Unknown profile");
  });

  it.each([
    '[profiles.work]\ntargets = []',
    '[profiles.work]\ntargets = ["claude", "claude"]',
    '[profiles.work]\ntargets = ["unknown"]',
    '[profiles.work]\nunsupported = true',
    '[profiles.work.mcp.servers.demo]\nenv = { "bad-key" = "value" }',
    '[profiles.work.mcp.servers.demo]\nunknown = true',
    '[profiles."../bad"]',
  ])("rejects invalid overrides %s", (toml) => {
    expect(() => parseConfig(toml)).toThrow(ConfigError);
  });
});

describe("profile CLI and SDK", () => {
  let workspace: TestWorkspace;
  let root: string;
  const previousExit = process.exitCode;

  beforeEach(async () => {
    workspace = await createWorkspace();
    root = workspace.root;
    await writeAgentsConfig(root, base);
    await writeFixture(root, ".agents/rules/base.md", "Shared instructions.");
    await writeFixture(root, ".agents/rules/unused.md", "Excluded instructions.");
    process.exitCode = 0;
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    process.exitCode = previousExit;
    await workspace.cleanup();
  });

  async function cli(...args: string[]) {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    log.mockClear();
    process.exitCode = 0;
    await buildProgram().parseAsync([...args, "--dir", root, "--home", workspace.homeDir], { from: "user" });
    return { text: stripVTControlCharacters(log.mock.calls.flat().join("\n")), code: process.exitCode };
  }

  it("lists an empty project and creates a profile without syncing or rewriting comments", async () => {
    expect((await cli("profile", "list")).text).toContain("No profiles configured");
    expect(await pathExists(join(root, ".agents/profiles"))).toBe(false);
    expect((await cli("profile", "create", "work")).text).toContain("[profiles.work]");
    expect((await stat(join(root, ".agents/profiles/work"))).isDirectory()).toBe(true);
    expect(await readFixture(root, configPath)).toBe(base + "\n[profiles.work]\n");
    expect(await pathExists(join(root, "CLAUDE.md"))).toBe(false);
    expect(await pathExists(join(root, ".agents/.manifest.json"))).toBe(false);
    expect(await listProfiles(root)).toEqual([{ name: "work", targets: ["claude", "codex"], extraRules: 0 }]);
  });

  it("rejects duplicate names and preserves pre-existing Markdown", async () => {
    await writeFixture(root, ".agents/profiles/work/guide.md", "Existing.");
    await createProfile(root, "work");
    const text = await readFixture(root, configPath);
    await expect(cli("profile", "create", "work")).rejects.toThrow("already exists");
    await expect(createProfile(root, "WORK")).rejects.toThrow("already exists");
    expect(await readFixture(root, configPath)).toBe(text);
    expect(await readFixture(root, ".agents/profiles/work/guide.md")).toBe("Existing.");
  });

  it("supports inline TOML tables and keeps profiles through add mcp", async () => {
    await writeAgentsConfig(root, 'profiles = { ci = { targets = ["copilot"] } }\n');
    await createProfile(root, "work");
    await addMcpServer({ root, name: "local", command: "node" });
    expect((await loadConfig(root)).config.profiles).toEqual({ ci: { targets: ["copilot"] }, work: {} });
  });

  it.each(["../outside", "bad/name", "bad.name", "two words", "__proto__", "constructor", "NUL", "a".repeat(65)])(
    "rejects an unsafe profile name %s before writing", async (name) => {
      await expect(createProfile(root, name)).rejects.toThrow("Invalid profile name");
      expect(await readFixture(root, configPath)).toBe(base);
      expect(await pathExists(join(root, ".agents/profiles"))).toBe(false);
    },
  );

  it("refuses a linked profile directory and ignores symlinked rule files", async () => {
    const path = join(root, ".agents/profiles");
    await mkdir(path);
    await symlink(workspace.homeDir, join(path, "work"), "junction");
    await expect(createProfile(root, "work")).rejects.toThrow("symbolic links");
    await writeAgentsConfig(root, base + profiles);
    await expect(cli("sync", "--profile", "work")).rejects.toThrow("symbolic links");
    await mkdir(join(path, "ci"));
    const outside = await writeFixture(workspace.homeDir, "other.md", "Other file");
    await symlink(outside, join(path, "ci/other.md"));
    await cli("sync", "--profile", "ci");
    expect(await readFixture(root, ".github/copilot-instructions.md")).not.toContain("Other file");
  });

  it("lists sorted profile names, active targets and extra rule counts without disclosing server config", async () => {
    await writeAgentsConfig(root, base + profiles);
    await writeFixture(root, ".agents/profiles/work/check.md", "Do the checks.");
    await writeFixture(root, ".agents/profiles/work/private.txt", "Ignored.");
    const { text } = await cli("profile", "list");
    expect(text.split("\n").map((line) => line.split(" ")[0])).toEqual(["ci", "personal", "work"]);
    expect(text).toContain("work  cursor, claude  (+1 rule)");
    expect(text).not.toContain("WORK_KEY");
    expect(await readFixture(root, configPath)).toBe(base + profiles);
  });

  it("appends only the chosen profile's rules in order and compiles only its targets", async () => {
    await writeAgentsConfig(root, base + profiles);
    for (const [file, text] of [
      ["work/20-review.md", "Review."], ["work/10-build.md", "Build."], ["work/.hidden.md", "Hidden."],
      ["ci/10-ci.md", "CI only."], ["work/nested/child.md", "Nested."],
    ] as const) await writeFixture(root, ".agents/profiles/" + file, text);
    await cli("sync", "--profile", "work");
    for (const path of ["CLAUDE.md", ".cursor/rules/dot-agents.mdc"]) {
      const text = await readFixture(root, path);
      expect(text).toMatch(/Shared instructions\.[\s\S]*Build\.[\s\S]*Review\./);
      expect(text).toContain("<!-- source: .agents/profiles/work/10-build.md -->");
      expect(text).not.toMatch(/Excluded|Hidden|Nested|CI only/);
    }
    for (const path of [".mcp.json", ".cursor/mcp.json"]) {
      const contents = JSON.parse(await readFixture(root, path));
      expect(contents.mcpServers.build).toMatchObject({
        args: ["work.js"], env: { TOKEN: "${WORK_KEY}", REGION: "shared" },
      });
      expect(contents.mcpServers.extra.url).toBe("https://example.org/extra");
      expect(contents.mcpServers.docs).toBeUndefined();
    }
    expect(await pathExists(join(root, "AGENTS.md"))).toBe(false);
    expect(await pathExists(join(workspace.homeDir, ".codex/config.toml"))).toBe(false);
    expect(await readFixture(root, configPath)).toBe(base + profiles);
  });

  it("keeps the base config as the default after a profiled sync", async () => {
    await writeAgentsConfig(root, base + profiles);
    await writeFixture(root, ".agents/profiles/work/team.md", "Work only.");
    await cli("sync", "--profile", "work");
    const cursor = await readFixture(root, ".cursor/rules/dot-agents.mdc");
    await cli("sync");
    expect(await readFixture(root, "CLAUDE.md")).not.toContain("Work only.");
    expect(await readFixture(root, ".mcp.json")).toContain("${BASE_KEY}");
    expect(await readFixture(root, ".mcp.json")).not.toContain("extra");
    expect(await readFixture(root, ".cursor/rules/dot-agents.mdc")).toBe(cursor);
    expect(await readFixture(root, "AGENTS.md")).toContain("Shared instructions.");
    expect((await cli("diff")).code).toBe(0);
  });

  it("merges profile changes into Codex without affecting unrelated settings", async () => {
    await writeAgentsConfig(root, base + profiles);
    await writeFixture(workspace.homeDir, ".codex/config.toml", 'model = "local"\n');
    await cli("sync");
    await cli("sync", "--profile", "personal");
    const text = await readFixture(workspace.homeDir, ".codex/config.toml");
    expect(text).toContain('model = "local"');
    expect(text).toContain("${PERSONAL_KEY}");
    expect(text).not.toMatch(/DOCS_KEY|BASE_KEY|mcp_servers\.build/);
    expect((await cli("diff", "--profile", "personal")).code).toBe(0);
    expect((await cli("diff")).code).toBe(1);
  });

  it("uses the chosen profile for dry runs, status and diff without writing", async () => {
    await writeAgentsConfig(root, base + profiles);
    await writeFixture(root, ".agents/profiles/ci/policy.md", "CI rules.");
    const dry = await cli("sync", "--profile", "ci", "--dry-run");
    expect(dry.text).toContain("+CI rules.");
    expect(dry.code).toBe(0);
    const status = await cli("status", "--profile", "ci");
    expect(status.text).toContain("Profile: ci");
    expect(status.text).toContain("Rules: 2");
    expect(status.text).toMatch(/GitHub Copilot.*Drifted/);
    expect(status.text).not.toContain("Claude Code");
    const drift = await cli("diff", "--profile", "ci");
    expect(drift.code).toBe(1);
    expect(drift.text).toContain("+++ b/.github/copilot-instructions.md");
    expect(drift.text).toContain("+CI rules.");
    expect(await pathExists(join(root, ".github"))).toBe(false);
    expect(await pathExists(join(root, ".agents/.manifest.json"))).toBe(false);
    await cli("sync", "--profile", "ci");
    expect((await cli("status", "--profile", "ci")).text).toMatch(/GitHub Copilot.*Synced/);
    expect((await cli("diff", "--profile", "ci")).code).toBe(0);
    await writeFixture(root, ".agents/profiles/ci/policy.md", "Changed.");
    expect((await cli("diff", "--profile", "ci")).text).toContain("-CI rules.");
  });

  it("checks only effective MCP environment names and does not print values", async () => {
    await writeAgentsConfig(root, base + profiles);
    const context = resolveContext({ dir: root, home: workspace.homeDir, profile: "work" });
    await runSync(context);
    expect((await runStatus(context)).enabledServers).toBe(2);
    const missing = await runDoctor({ ...context, env: { PATH: process.env.PATH } });
    expect(missing.issues.map(({ variable }) => variable)).toEqual(["WORK_KEY"]);
    vi.stubEnv("WORK_KEY", "example-env-value");
    const { text, code } = await cli("doctor", "--profile", "work");
    expect(code).toBe(0);
    expect(text).toContain("All checks passed");
    expect(text).not.toContain("example-env-value");
    expect((await runDoctor({ ...context, profile: "ci" })).checked.servers).toBe(0);
  });

  it("honors a profile-wide MCP opt-out without overwriting existing files", async () => {
    await writeAgentsConfig(root, base + '\n[profiles.work.mcp]\nenabled = false\n');
    await writeFixture(root, ".mcp.json", "Leave this alone");
    await cli("sync", "--profile", "work");
    expect(await readFixture(root, ".mcp.json")).toBe("Leave this alone");
    expect((await cli("doctor", "--profile", "work")).code).toBe(0);
  });

  it("repairs selected outputs without pruning base or other profile targets", async () => {
    await writeAgentsConfig(root, base + profiles);
    await writeFixture(root, ".agents/profiles/ci/policy.md", "CI rules.");
    await cli("sync");
    const original = await readFixture(root, "AGENTS.md");
    const first = await cli("doctor", "--profile", "ci");
    expect(first.code).toBe(1);
    expect(first.text).toContain("dot-agents sync --profile ci");
    const repaired = await cli("doctor", "--profile", "ci", "--fix");
    expect(repaired.code).toBe(0);
    expect(await readFixture(root, "AGENTS.md")).toBe(original);
    const policy = ".github/copilot-instructions.md";
    expect(await readFixture(root, policy)).toContain("CI rules.");
    await writeFixture(root, policy, "Edited");
    expect((await cli("doctor", "--fix", "--profile", "ci")).code).toBe(0);
    await runDoctor({ ...workspace, fix: true });
    expect(await readFixture(root, policy)).toContain("CI rules.");
  });

  it("uses selected rules on watch startup and subsequent changes", async () => {
    await writeAgentsConfig(root, base + profiles);
    const file = await writeFixture(root, ".agents/profiles/ci/policy.md", "First.");
    const output = join(root, ".github/copilot-instructions.md");
    const watch = await watchWorkspace({ ...workspace, profile: "ci", debounceMs: 20, onSync: vi.fn() });
    try {
      expect(await readFile(output, "utf8")).toContain("First.");
      await writeFixture(root, ".agents/profiles/ci/policy.md", "Second.");
      await vi.waitFor(async () => expect(await readFile(output, "utf8")).toContain("Second."));
      expect(await readFile(file, "utf8")).toBe("Second.");
    } finally {
      await watch.close();
    }
  });

  it.each(["sync", "status", "diff", "doctor"])("fails closed for an unknown profile in %s", async (command) => {
    await expect(cli(command, "--profile", "missing")).rejects.toThrow("Unknown profile");
    expect(await pathExists(join(root, ".agents/.manifest.json"))).toBe(false);
    expect(await pathExists(join(root, "CLAUDE.md"))).toBe(false);
  });
});
