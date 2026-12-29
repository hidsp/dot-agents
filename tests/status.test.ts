import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { getManifestPath, pathExists, runInit, runStatus, runSync } from "../src/index.js";
import { buildProgram } from "../src/program.js";
import { createWorkspace, readFixture, writeAgentsConfig, writeFixture } from "./helpers.js";

it("displays twelve targets and distinguishes drift without changing outputs or the manifest", async ({ onTestFinished }) => {
  const workspace = await createWorkspace();
  onTestFinished(workspace.cleanup);
  const { root, homeDir } = workspace;
  await runInit({ ...workspace, yes: true });
  const before = await readFixture(root, ".agents/.manifest.json");
  await writeFixture(root, ".github/copilot-instructions.md", "Edited");
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  await buildProgram().parseAsync(["status", "--dir", root, "--home", homeDir], { from: "user" });
  const output = log.mock.calls.flat().join("\n");
  for (const name of ["Claude Code", "OpenAI Codex CLI", "Cursor", "Windsurf", "Cline"]) {
    expect(output).toMatch(new RegExp(name + ".*Synced"));
  }
  expect(output).toMatch(/GitHub Copilot.*Drifted/);
  expect(await readFixture(root, ".github/copilot-instructions.md")).toBe("Edited");
  expect(await readFixture(root, ".agents/.manifest.json")).toBe(before);
});

it("counts selected rules, skills and configured versus enabled servers before first sync", async ({ onTestFinished }) => {
  const workspace = await createWorkspace();
  onTestFinished(workspace.cleanup);
  const { root } = workspace;
  await writeAgentsConfig(root, [
    '[project]', 'targets = ["claude"]', '[rules]', 'files = ["a.md"]',
    '[mcp.servers.one]', 'command = "node"', '[mcp.servers.two]', 'command = "node"', 'enabled = false',
  ].join("\n"));
  for (const file of ["rules/a.md", "rules/b.md", "skills/review.md"]) {
    await writeFixture(root, ".agents/" + file, "Instructions");
  }
  expect(await runStatus(workspace)).toEqual({
    rules: 1, skills: 1, servers: 2, enabledServers: 1, targets: [{ target: "claude", synced: false }],
  });
  expect(await pathExists(getManifestPath(root))).toBe(false);
  expect(await pathExists(join(root, "CLAUDE.md"))).toBe(false);
  await runSync(workspace);
  expect((await runStatus(workspace)).targets).toEqual([{ target: "claude", synced: true }]);
  await writeFixture(root, ".mcp.json", "{}");
  expect((await runStatus(workspace)).targets[0]?.synced).toBe(false);
});
