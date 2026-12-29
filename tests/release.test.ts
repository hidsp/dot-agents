import { chmod, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { editMcpServer, runDoctor, runInit, runSync, pathExists } from "../src/index.js";
import { createWorkspace, readFixture, writeFixture, type TestWorkspace } from "./helpers.js";

let ws: TestWorkspace;
beforeEach(async () => { ws = await createWorkspace(); });
afterEach(async () => { await ws.cleanup(); });

it.each(["sync", "repair"])("backs up an edited managed file during %s", async mode => {
  await runInit({ ...ws, yes: true, preset: "full" });
  const original = await readFixture(ws.root, "CLAUDE.md") + "Manual change\r\n";
  await writeFixture(ws.root, "CLAUDE.md", original);
  if (mode === "sync") await runSync(ws);
  else await runDoctor({ ...ws, fix: true });
  const { readdir } = await import("node:fs/promises");
  const sessions = await readdir(join(ws.root, ".agents/.backup"));
  expect(sessions).toHaveLength(1);
  expect(await readFixture(ws.root, ".agents/.backup/" + sessions[0] + "/project/CLAUDE.md")).toBe(original);
});

it("retires unchanged skill outputs without deleting local edits", async () => {
  await runInit({ ...ws, yes: true, preset: "full" });
  await rm(join(ws.root, ".agents/skills/review.md"));
  await writeFixture(ws.root, ".roo/commands/review.md", "Manual");
  expect((await runSync(ws, { dryRun: true })).changed).toBe(3);
  await runSync(ws);
  expect(await pathExists(join(ws.root, ".claude/commands/review.md"))).toBe(false);
  expect(await readFixture(ws.root, ".roo/commands/review.md")).toBe("Manual");
});

it("retains unrelated JSON fields and normalizes BOM and skill suffixes", async () => {
  await writeFixture(ws.root, ".mcp.json", '\uFEFF{"ui":true,"mcpServers":{}}');
  await runInit({ ...ws, yes: true, preset: "full" });
  await writeFixture(ws.root, ".agents/skills/Test.MD", "\uFEFF---\r\narguments: file\r\n---\r\nBody");
  await runSync(ws);
  expect(await readFixture(ws.root, ".claude/commands/Test.md")).toContain("argument-hint: file");
  expect(await readFixture(ws.root, ".mcp.json")).toContain('"ui": true');
});

it("protects unmanaged Codex entries and leaves the source unchanged", async () => {
  await runInit({ ...ws, yes: true, preset: "full" });
  const original = await readFixture(ws.root, ".agents/config.toml");
  await writeFixture(ws.homeDir, ".codex/config.toml", '[mcp_servers.local]\ncommand = "node"');
  await expect(editMcpServer(ws, "local", { command: "other" })).rejects.toThrow("Unmanaged");
  expect(await readFixture(ws.root, ".agents/config.toml")).toBe(original);
});

it.skipIf(process.platform === "win32")("refuses a read-only destination before committing MCP changes", async () => {
  await runInit({ ...ws, yes: true, preset: "full" });
  const before = await readFixture(ws.root, ".mcp.json");
  const config = await readFixture(ws.root, ".agents/config.toml");
  await chmod(join(ws.root, ".cursor/mcp.json"), 0o444);
  await expect(editMcpServer(ws, "local", { command: "node" })).rejects.toThrow("read-only");
  expect(await readFixture(ws.root, ".mcp.json")).toBe(before);
  expect(await readFixture(ws.root, ".agents/config.toml")).toBe(config);
});

