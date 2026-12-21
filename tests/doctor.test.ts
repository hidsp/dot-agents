import { chmod, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  findExecutable,
  runDoctor,
  runSync,
  type DoctorOptions,
} from "../src/index.js";
import {
  createWorkspace,
  readFixture,
  writeAgentsConfig,
  writeFixture,
  type TestWorkspace,
} from "./helpers.js";

const PATH_VALUE = process.env.PATH ?? process.env.Path ?? "";
const PATH_EXT = process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD";

function doctorOptions(
  workspace: TestWorkspace,
  envOverrides: Record<string, string | undefined> = {},
): DoctorOptions {
  return {
    root: workspace.root,
    homeDir: workspace.homeDir,
    env: { ...process.env, ...envOverrides },
    platform: process.platform,
    pathValue: PATH_VALUE,
    pathExt: PATH_EXT,
  };
}

const doctorConfig = [
  "version = 1",
  "",
  "[project]",
  'targets = ["claude", "codex", "cursor"]',
  "",
  "[mcp.servers.github]",
  'command = "node"',
  'args = ["github-server.js", "--token", "${GITHUB_TOKEN}"]',
  "",
  "[mcp.servers.github.env]",
  'GITHUB_TOKEN = "${GITHUB_TOKEN}"',
  "",
  "[mcp.servers.remote]",
  'transport = "http"',
  'url = "https://mcp.example.com/${TENANT}"',
  "",
  "[mcp.servers.remote.headers]",
  'Authorization = "Bearer ${API_KEY}"',
].join("\n");

describe("doctor", () => {
  let workspace: TestWorkspace;

  beforeEach(async () => {
    workspace = await createWorkspace();
  });

  afterEach(async () => {
    await workspace.cleanup();
  });

  it("passes on a synced project with available executables and environment variables", async () => {
    const { root, homeDir } = workspace;
    await writeFixture(root, ".agents/rules/core.md", "Core rule.\n");
    await writeAgentsConfig(root, doctorConfig);
    await runSync({ root, homeDir });

    const report = await runDoctor(
      doctorOptions(workspace, {
        GITHUB_TOKEN: "secret-github-value",
        API_KEY: "secret-api-value",
        TENANT: "acme",
      }),
    );

    expect(report.issues).toEqual([]);
    expect(report.checked).toEqual({ files: 6, servers: 2, envReferences: 3 });
  });

  it("reports drift after manual edits or deleted generated files and clears it after sync", async () => {
    const { root, homeDir } = workspace;
    await writeFixture(root, ".agents/rules/core.md", "Core rule.\n");
    await writeAgentsConfig(root, doctorConfig);
    await runSync({ root, homeDir });

    const env = {
      GITHUB_TOKEN: "secret-github-value",
      API_KEY: "secret-api-value",
      TENANT: "acme",
    };

    await writeFixture(root, "CLAUDE.md", `${await readFixture(root, "CLAUDE.md")}\nManual edit.\n`);
    await rm(join(root, ".cursor", "mcp.json"));
    await writeFixture(root, ".mcp.json", `${await readFixture(root, ".mcp.json")}\n`);

    const driftReport = await runDoctor(doctorOptions(workspace, env));
    const driftIssues = driftReport.issues.filter((issue) => issue.category === "drift");
    expect(driftIssues).toHaveLength(3);
    const messages = driftIssues.map((issue) => issue.message).join("\n");
    expect(messages).toContain("CLAUDE.md is out of sync: generated file was modified outside dot-agents.");
    expect(messages).toContain("Missing .cursor/mcp.json.");
    expect(messages).toContain(".mcp.json is out of sync: generated file was modified outside dot-agents.");

    await runSync({ root, homeDir });
    const cleanReport = await runDoctor(doctorOptions(workspace, env));
    expect(cleanReport.issues).toEqual([]);
  });

  it("detects missing environment variables without exposing secret values", async () => {
    const { root, homeDir } = workspace;
    await writeFixture(root, ".agents/rules/core.md", "Core rule.\n");
    await writeAgentsConfig(
      root,
      [
        "version = 1",
        "[project]",
        'targets = ["claude"]',
        "[mcp.servers.github]",
        'command = "node"',
        'args = ["github-server.js", "${EXTRA_TOKEN}", "${WITH_DEFAULT:-fallback}"]',
        "",
        "[mcp.servers.github.env]",
        'GITHUB_TOKEN = "${GITHUB_TOKEN}"',
        'API_KEY = "${API_KEY}"',
      ].join("\n"),
    );
    await runSync({ root, homeDir });

    const report = await runDoctor(
      doctorOptions(workspace, {
        GITHUB_TOKEN: "super-secret-value-that-must-not-leak",
        API_KEY: undefined,
        EXTRA_TOKEN: undefined,
      }),
    );

    expect(report.checked.envReferences).toBe(3);
    const envIssues = report.issues.filter((issue) => issue.category === "env");
    expect(envIssues.map((issue) => issue.variable)).toEqual(["API_KEY", "EXTRA_TOKEN"]);
    expect(envIssues.every((issue) => issue.server === "github")).toBe(true);
    expect(envIssues.map((issue) => issue.message).join("\n")).not.toContain("GITHUB_TOKEN");
    expect(envIssues.map((issue) => issue.message).join("\n")).toContain("API_KEY, which is not set");
    expect(envIssues.map((issue) => issue.message).join("\n")).toContain("EXTRA_TOKEN, which is not set");
    expect(JSON.stringify(report)).not.toContain("super-secret-value-that-must-not-leak");
    expect(JSON.stringify(report)).not.toContain("WITH_DEFAULT");
  });

  it("checks executables for enabled stdio servers only", async () => {
    const { root, homeDir } = workspace;
    await writeFixture(root, ".agents/rules/core.md", "Core rule.\n");
    await writeAgentsConfig(
      root,
      [
        "version = 1",
        "[project]",
        'targets = ["claude"]',
        "[mcp.servers.ghost]",
        'command = "dot-agents-missing-executable-xyz"',
        "[mcp.servers.node-ok]",
        'command = "node"',
        'args = ["server.js"]',
        "[mcp.servers.remote-only]",
        'transport = "http"',
        'url = "https://mcp.example.com/mcp"',
        "[mcp.servers.disabled-ghost]",
        'command = "another-missing-executable-xyz"',
        "enabled = false",
      ].join("\n"),
    );
    await runSync({ root, homeDir });

    const report = await runDoctor(doctorOptions(workspace));

    expect(report.checked.servers).toBe(3);
    expect(report.issues).toHaveLength(1);
    expect(report.issues[0]).toMatchObject({ category: "executable", server: "ghost" });
    expect(report.issues[0]?.message).toContain('uses executable "dot-agents-missing-executable-xyz"');
  });
});

describe("findExecutable", () => {
  let workspace: TestWorkspace;

  beforeEach(async () => {
    workspace = await createWorkspace();
  });

  afterEach(async () => {
    await workspace.cleanup();
  });

  it("finds executables on PATH and returns null when missing", async () => {
    expect(
      await findExecutable("node", {
        pathValue: PATH_VALUE,
        platform: process.platform,
        pathExt: PATH_EXT,
      }),
    ).not.toBeNull();
    expect(
      await findExecutable("dot-agents-missing-executable-xyz", {
        pathValue: PATH_VALUE,
        platform: process.platform,
        pathExt: PATH_EXT,
      }),
    ).toBeNull();
  });

  it("honors PATHEXT on Windows and executable bits elsewhere", async () => {
    const binDir = join(workspace.root, "bin");
    const fileName = process.platform === "win32" ? "fake-tool.cmd" : "fake-tool";
    const toolPath = await writeFixture(binDir, fileName, process.platform === "win32" ? "@echo off\n" : "#!/bin/sh\nexit 0\n");
    if (process.platform !== "win32") {
      await chmod(toolPath, 0o755);
    }

    const found = await findExecutable("fake-tool", {
      pathValue: binDir,
      platform: process.platform,
      pathExt: ".CMD;.EXE",
      cwd: workspace.root,
    });
    expect(found).not.toBeNull();
    expect(found?.toLowerCase()).toBe(toolPath.toLowerCase());

    const direct = await findExecutable(`./bin/${fileName}`, {
      pathValue: "",
      platform: process.platform,
      cwd: workspace.root,
    });
    expect(direct?.toLowerCase()).toBe(toolPath.toLowerCase());

    expect(
      await findExecutable("./bin/not-there", {
        pathValue: "",
        platform: process.platform,
        cwd: workspace.root,
      }),
    ).toBeNull();
  });
});
