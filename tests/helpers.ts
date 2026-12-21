import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export interface TestWorkspace {
  base: string;
  root: string;
  homeDir: string;
  cleanup: () => Promise<void>;
}

export async function createWorkspace(): Promise<TestWorkspace> {
  const base = await mkdtemp(join(tmpdir(), "dot-agents-test-"));
  const root = join(base, "project");
  const homeDir = join(base, "home");
  await mkdir(root, { recursive: true });
  await mkdir(homeDir, { recursive: true });
  return {
    base,
    root,
    homeDir,
    cleanup: () => rm(base, { recursive: true, force: true }),
  };
}

export async function writeFixture(baseDir: string, relativePath: string, content: string): Promise<string> {
  const target = join(baseDir, relativePath);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content, "utf8");
  return target;
}

export async function readFixture(baseDir: string, relativePath: string): Promise<string> {
  return readFile(join(baseDir, relativePath), "utf8");
}

export async function writeAgentsConfig(root: string, toml: string): Promise<void> {
  await writeFixture(root, ".agents/config.toml", toml);
}
