import { join } from "node:path";
import { parse } from "yaml";
import { afterEach, beforeEach, expect, it } from "vitest";
import { loadManifest, pathExists, runDoctor, runSync, scanWorkspace } from "../src/index.js";
import { createWorkspace, readFixture, writeAgentsConfig, writeFixture, type TestWorkspace } from "./helpers.js";

const paths = {
  claude: ".claude/commands/review.md",
  cursor: ".cursor/rules/skill-review.mdc",
  antigravity: ".agent/workflows/review.md",
  roo: ".roo/commands/review.md",
};
const description = "Review: changes";
const doc = [
  "---", "name: ignored", 'description: "Review: changes"', 'globs: ["src/**/*.ts", "tests/**/*.ts"]',
  "alwaysApply: true", 'arguments: ["<path>", "[depth]"]', "allowed-tools: Read, Grep", "---",
  "Inspect $ARGUMENTS.", "",
].join("\r\n");

let ws: TestWorkspace;
beforeEach(async () => {
  ws = await createWorkspace();
  await writeAgentsConfig(ws.root, '[project]\ntargets = ["claude", "cursor", "antigravity", "roo"]');
  await writeFixture(ws.root, ".agents/skills/review.md", doc);
});
afterEach(async () => { await ws.cleanup(); });

async function metadata(target: keyof typeof paths) {
  const content = await readFixture(ws.root, paths[target]);
  const yaml = /^---\n([\s\S]*?)\n---\n/.exec(content)?.[1];
  if (!yaml) throw new Error("Missing frontmatter");
  return { fields: parse(yaml) as Record<string, unknown>, content };
}

it("translates only applicable fields, preserving command arguments, descriptions and body", async () => {
  await runSync(ws);
  const claude = await metadata("claude");
  expect(claude.fields).toEqual({ description, "argument-hint": "<path> [depth]", "allowed-tools": "Read, Grep" });
  const roo = await metadata("roo");
  expect(roo.fields).toEqual({ description, "argument-hint": "<path> [depth]" });
  const workflow = await metadata("antigravity");
  expect(workflow.fields).toEqual({ description });
  const cursor = await metadata("cursor");
  expect(cursor.fields).toEqual({ description, globs: "src/**/*.ts, tests/**/*.ts", alwaysApply: true });
  for (const value of [cursor, workflow]) expect(value.content).toContain("Arguments: <path> [depth]");
  for (const value of [claude, roo, cursor, workflow]) {
    expect(value.content).toContain("Inspect $ARGUMENTS.");
    expect(value.content).toContain("<!-- source: .agents/skills/review.md -->");
  }
  expect((await runSync(ws)).changed).toBe(0);
  expect(await readFixture(ws.root, ".agents/skills/review.md")).toBe(doc);
  expect((await scanWorkspace(ws)).rules).toHaveLength(0);
});

it("uses conservative defaults and honors explicit native hints", async () => {
  await writeFixture(ws.root, ".agents/skills/review.md",
    '---\nargument-hint: "[native]"\narguments: ignored\nglobs: "*.ts"\nalwaysApply: "false"\n---\n# Review\n\nCheck code.');
  await runSync(ws);
  expect((await metadata("claude")).fields["argument-hint"]).toBe("[native]");
  expect((await metadata("cursor")).fields).toEqual({ description: "Check code.", globs: "*.ts", alwaysApply: false });
});

it("avoids collisions with the main Cursor rule and detects drift in each skill", async () => {
  await writeFixture(ws.root, ".agents/skills/dot-agents.md", "Run checks.");
  await runSync(ws);
  expect(await readFixture(ws.root, ".cursor/rules/dot-agents.mdc")).not.toContain("Run checks.");
  expect(await readFixture(ws.root, ".cursor/rules/skill-dot-agents.mdc")).toContain("Run checks.");
  for (const path of Object.values(paths)) await writeFixture(ws.root, path, "edited");
  const report = await runDoctor(ws);
  expect(report.issues.map(issue => issue.path).sort()).toEqual(Object.values(paths).sort());
  expect((await runDoctor({ ...ws, fix: true })).issues).toEqual([]);
});

it("backs up an existing manual Cursor rule and preserves it when locally edited during cleanup", async () => {
  await writeFixture(ws.root, paths.cursor, "Manual rule.");
  const result = await runSync(ws);
  expect(result.backups).toHaveLength(1);
  expect((await loadManifest(ws.root)).files[paths.cursor]?.target).toBe("cursor");
  await writeFixture(ws.root, paths.cursor, "Keep local change.");
  await writeAgentsConfig(ws.root, '[project]\ntargets = ["roo"]');
  expect((await runDoctor({ ...ws, fix: true })).repairs?.preserved).toContain(paths.cursor);
  expect(await readFixture(ws.root, paths.cursor)).toBe("Keep local change.");
});

it("does not generate skill outputs when disabled", async () => {
  await writeAgentsConfig(ws.root, '[project]\ntargets = ["claude","cursor","antigravity","roo"]\n[skills]\nenabled = false');
  await runSync(ws);
  for (const path of Object.values(paths)) expect(await pathExists(join(ws.root, path))).toBe(false);
});
