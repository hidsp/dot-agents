import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pathExists, runSync } from "../src/index.js";
import { buildProgram } from "../src/program.js";
import { card, tree } from "../src/utils/ui.js";
import { createWorkspace, writeAgentsConfig, writeFixture, type TestWorkspace } from "./helpers.js";

let ws: TestWorkspace;
const savedExit = process.exitCode;
beforeEach(async () => {
  ws = await createWorkspace();
  await writeAgentsConfig(ws.root, '[project]\ntargets = ["claude"]\n[profiles.work]\ntargets = ["roo", "continue"]\n[mcp.servers.test]\ncommand = "node"\nenv = { KEY = "fixture-secret" }');
  await writeFixture(ws.root, ".agents/rules/style.md", "Run checks.");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  process.exitCode = savedExit;
  await ws.cleanup();
});

async function invoke(...argv: string[]) {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  log.mockClear();
  process.exitCode = 0;
  await buildProgram().parseAsync([...argv, "--dir", ws.root, "--home", ws.homeDir], { from: "user" });
  expect(log).toHaveBeenCalledTimes(1);
  const output = String(log.mock.calls[0]?.[0]);
  expect(output).not.toContain("\x1b");
  expect(output).not.toContain(ws.root);
  expect(output).not.toContain("fixture-secret");
  const parsed: unknown = JSON.parse(output);
  return { parsed, code: process.exitCode };
}

it("returns JSON status with effective targets and drift without writing", async () => {
  const result = await invoke("status", "--profile", "work", "--json");
  expect(result).toMatchObject({ code: 0, parsed: { profile: "work", synced: false, rules: 1, skills: 0,
    enabledServers: 1, targets: [{ target: "roo", synced: false }, { target: "continue", synced: false }] } });
  expect(await pathExists(join(ws.root, ".agents/.manifest.json"))).toBe(false);
});

it("returns JSON doctor reports before and after repair", async () => {
  expect(await invoke("doctor", "--json")).toMatchObject({ code: 1, parsed: { healthy: false, checked: { files: 2 } } });
  expect(await invoke("doctor", "--fix", "--json")).toMatchObject({ code: 0, parsed: { healthy: true, issues: [], repairs: { synced: 2 } } });
});

it("returns JSON diffs for rules, masks config contents and preserves exit codes", async () => {
  const result = await invoke("diff", "--json", "--profile", "work");
  expect(result).toMatchObject({ code: 1, parsed: { changed: 4, files: [
    { target: "roo", diff: expect.stringContaining("+Run checks.") },
    { path: ".roo/mcp.json", redacted: true, diff: null },
    { target: "continue", action: "create" },
    { path: ".continue/mcpServers/dot-agents.yaml", redacted: true, diff: null },
  ] } });
  expect(await pathExists(join(ws.root, ".roo"))).toBe(false);
  await runSync({ ...ws, profile: "work" });
  expect(await invoke("diff", "--profile", "work", "--json")).toMatchObject({ code: 0, parsed: { changed: 0, files: [] } });
});

it("renders balanced terminal cards and simplifies redirected output", () => {
  const lines = stripVTControlCharacters(card("Status", "12 agents", "1.3.0", true)).split("\n");
  expect(lines[0]).toContain("\u256d\u2500 dot-agents v1.3.0");
  expect(lines[2]).toContain("\u256f");
  expect(new Set(lines.map((line) => line.length)).size).toBe(1);
  expect(card("Status", "12 agents", "1.3.0", false)).toBe("Status  12 agents");
});

it("respects NO_COLOR even when other tools request color", async () => {
  vi.stubEnv("NO_COLOR", "1");
  vi.stubEnv("FORCE_COLOR", "1");
  vi.resetModules();
  const ui = await import("../src/utils/ui.js");
  expect(ui.card("Init", "12 agents", undefined, true)).not.toContain("\x1b");
  expect(ui.pc.green("ok")).toBe("ok");
});

it("shows only relative paths in the output tree and backup notices", async () => {
  await writeFixture(ws.root, "CLAUDE.md", "Manual.");
  const output = stripVTControlCharacters(tree(await runSync(ws)));
  expect(output).toContain("Claude Code");
  expect(output).toContain("update  CLAUDE.md");
  expect(output).toContain("backup  .agents/.backup/");
  expect(output).not.toContain(ws.root);
});

it("suggests the transposed command and exits 1", async () => {
  let error = "";
  const cli = buildProgram().exitOverride().configureOutput({ writeErr: (text) => { error += text; } });
  await expect(cli.parseAsync(["snyc"], { from: "user" })).rejects.toMatchObject({ exitCode: 1 });
  expect(error).toContain('Did you mean "sync"?');
});
