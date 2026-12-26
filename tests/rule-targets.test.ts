import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  compileProjectRule,
  createDefaultConfig,
  generatedComment,
  getManifestPath,
  loadManifest,
  readFileIfExists,
  runDoctor,
  runInit,
  runSync,
  scanWorkspace,
} from "../src/index.js";
import { createWorkspace, readFixture, writeAgentsConfig, writeFixture } from "./helpers.js";

const targets = [
  ["windsurf", ".windsurfrules"],
  ["cline", ".clinerules"],
  ["copilot", ".github/copilot-instructions.md"],
] as const;

describe.each(targets)("%s project rules", (target, path) => {
  it("renders Markdown with optional headers and source attribution", () => {
    const config = createDefaultConfig({ targets: [target] });
    const rules = [{ name: "style", relativePath: "style.md", content: "Write tests." }];
    const input = { config, rules, skills: [] };
    const body = "<!-- source: .agents/rules/style.md -->\n\nWrite tests.\n";
    expect(compileProjectRule(input, target)).toEqual({
      target, scope: "project", relativePath: path, displayPath: path, kind: "markdown",
      content: generatedComment() + "\n\n" + body,
    });
    config.sync.header = false;
    expect(compileProjectRule(input, target).content).toBe(body);
  });

  it("imports and backs up manual rules once during init --yes", async ({ onTestFinished }) => {
    const workspace = await createWorkspace();
    onTestFinished(workspace.cleanup);
    const { root } = workspace;
    await writeFixture(root, path, "Keep changes small.\n");
    const result = await runInit({ ...workspace, yes: true });
    expect(result.rulesWritten).toEqual([target + ".md"]);
    expect(await readFixture(root, ".agents/rules/" + target + ".md")).toBe("Keep changes small.\n");
    expect(result.sync?.backups).toHaveLength(1);
    expect(await readFixture(root, path)).toContain(generatedComment());
    expect(await readFixture(root, "AGENTS.md")).toContain("Keep changes small.");
    expect((await scanWorkspace(workspace)).rules).toEqual([]);
  });

  it("previews, syncs and repairs only the configured output", async ({ onTestFinished }) => {
    const workspace = await createWorkspace();
    onTestFinished(workspace.cleanup);
    const { root } = workspace;
    await writeAgentsConfig(root, '[project]\ntargets = ["' + target + '"]');
    await writeFixture(root, ".agents/rules/core.md", "Run tests.");
    const preview = await runSync(workspace, { dryRun: true });
    expect(preview.files.map((file) => file.file.displayPath)).toEqual([path]);
    expect(await readFileIfExists(join(root, path))).toBeNull();
    expect(await readFileIfExists(getManifestPath(root))).toBeNull();
    expect((await runDoctor(workspace)).issues).toMatchObject([{ category: "drift", target, path }]);

    expect((await runSync(workspace)).changed).toBe(1);
    expect((await loadManifest(root)).files[path]).toMatchObject({ target, scope: "project" });
    expect(await readFixture(root, path)).toContain("Run tests.");
    expect((await runSync(workspace)).changed).toBe(0);
    await writeFixture(root, path, "Manual edit");
    expect((await runDoctor(workspace)).issues).toMatchObject([{ category: "drift", target, path }]);
    expect((await runSync(workspace, { dryRun: true })).changed).toBe(1);
    expect(await readFixture(root, path)).toBe("Manual edit");
    await runSync(workspace);
    expect((await runDoctor(workspace)).issues).toEqual([]);
  });
});
