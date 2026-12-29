import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BackupManager,
  GENERATED_MARKER,
  atomicWriteFile,
  colorizeDiff,
  generateUnifiedDiff,
  generatedComment,
  isGeneratedContent,
  isPathInside,
  sha256,
} from "../src/index.js";
import { createWorkspace, writeFixture, type TestWorkspace } from "./helpers.js";

describe("filesystem utilities", () => {
  let workspace: TestWorkspace;

  beforeEach(async () => {
    workspace = await createWorkspace();
  });

  afterEach(async () => {
    await workspace.cleanup();
  });

  it("writes files atomically and leaves no temporary files behind", async () => {
    const target = join(workspace.root, "nested", "dir", "file.txt");
    await atomicWriteFile(target, "first\n");
    expect(await readFile(target, "utf8")).toBe("first\n");

    await atomicWriteFile(target, "second\n");
    expect(await readFile(target, "utf8")).toBe("second\n");

    const entries = await readdir(join(workspace.root, "nested", "dir"));
    expect(entries).toEqual(["file.txt"]);
  });

  it("stores timestamped backups by scope and reuses one session directory", async () => {
    const manager = new BackupManager(workspace.root, workspace.homeDir);
    const projectTarget = join(workspace.root, ".cursor", "mcp.json");
    const homeTarget = join(workspace.homeDir, ".codex", "config.toml");
    const projectBackup = await manager.backup(projectTarget, '{"manual":true}\n');
    const homeBackup = await manager.backup(homeTarget, 'model = "manual"\n');

    const backupRoot = join(workspace.root, ".agents", ".backup");
    const sessions = await readdir(backupRoot);
    expect(sessions).toHaveLength(1);
    const sessionDir = join(backupRoot, sessions[0]!);
    expect(relative(sessionDir, projectBackup)).toBe(join("project", ".cursor", "mcp.json"));
    expect(relative(sessionDir, homeBackup)).toBe(join("home", ".codex", "config.toml"));
    expect(await readFile(projectBackup, "utf8")).toBe('{"manual":true}\n');
    expect(await readFile(homeBackup, "utf8")).toBe('model = "manual"\n');
  });

  it("generates unified diffs with hunks and handles empty files", () => {
    const oldText = ["line one", "line two", "line three", "line four", "line five", "line six", "line seven"].join("\n") + "\n";
    const newText = ["line one", "line two", "line three", "line four", "line FIVE", "line six", "line seven", "line eight"].join("\n") + "\n";
    const diff = generateUnifiedDiff("CLAUDE.md", oldText, newText);
    expect(diff).toContain("--- a/CLAUDE.md");
    expect(diff).toContain("+++ b/CLAUDE.md");
    expect(diff).toContain("@@ -2,6 +2,7 @@");
    expect(diff).toContain("-line five");
    expect(diff).toContain("+line FIVE");
    expect(diff).toContain("+line eight");
    expect(diff).not.toContain("-line one");
    expect(generateUnifiedDiff("CLAUDE.md", oldText, oldText)).toBe("");

    const created = generateUnifiedDiff("AGENTS.md", "", "first\nsecond\n");
    expect(created).toContain("@@ -0,0 +1,2 @@");
    expect(created).toContain("+first");
    expect(created).toContain("+second");

    const removed = generateUnifiedDiff("AGENTS.md", "first\nsecond\n", "");
    expect(removed).toContain("@@ -1,2 +0,0 @@");
    expect(removed).toContain("-first");

    expect(colorizeDiff(created)).toContain("+first");
    expect(colorizeDiff("")).toBe("");
  });

  it("recognizes the generated header only at the start of the Markdown body", () => {
    const frontmatter = "---\r\ndescription: Review\r\n---\r\n\r\n";
    expect(isGeneratedContent(frontmatter + generatedComment() + "\r\nReview.")).toBe(true);
    expect(isGeneratedContent("\uFEFF" + frontmatter + generatedComment())).toBe(true);
    expect(isGeneratedContent(frontmatter + "Review.\r\n" + generatedComment())).toBe(false);
    expect(isGeneratedContent("---\n---\nReview.\n---\n" + generatedComment())).toBe(false);
    expect(isGeneratedContent("    " + generatedComment())).toBe(false);
  });

  it("detects generated content, hashes, and path containment", async () => {
    expect(generatedComment()).toBe(`<!-- ${GENERATED_MARKER} -->`);
    expect(isGeneratedContent(`<!-- ${GENERATED_MARKER} -->\ntext`)).toBe(true);
    expect(isGeneratedContent("manual content")).toBe(false);
    expect(sha256("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(isPathInside(workspace.root, join(workspace.root, "a", "b"))).toBe(true);
    expect(isPathInside(workspace.root, workspace.root)).toBe(false);
    expect(isPathInside(workspace.root, join(workspace.homeDir, "x"))).toBe(false);
    await writeFixture(workspace.root, "present.txt", "x");
    expect(isPathInside(workspace.root, join(workspace.root, "present.txt"))).toBe(true);
  });
});
