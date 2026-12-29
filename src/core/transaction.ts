import { readFile, lstat, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { atomicWriteFile, isErrnoException, isPathInside, readFileIfExists } from "../utils/fs.js";
import { ConfigError } from "./config.js";

export interface Change {
  path: string;
  before: string | null;
  after: string | null;
}

export async function checkPath(root: string, path: string): Promise<void> {
  if (!isPathInside(root, path)) throw new ConfigError("Invalid output path.");
  let current = resolve(root);
  for (const part of relative(root, path).split(sep)) {
    current = join(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink()) throw new ConfigError("Refusing linked output: " + current);
    } catch (error) {
      if (isErrnoException(error, "ENOENT")) return;
      throw error;
    }
  }
}

async function unchanged(change: Change) {
  const { path, before } = change;
  if (await readFileIfExists(path) !== before) throw new ConfigError("Workspace changed. Retry sync.");
  if (before === null) return 0o600;
  const info = await lstat(path);
  if (!(await readFile(path)).equals(Buffer.from(before))) throw new ConfigError("Changed or non-UTF-8 output. Review before retrying.");
  if (!info.isFile() || !(info.mode & 0o222)) throw new ConfigError("Cannot replace read-only or linked file: " + path);
  return info.mode & 0o777;
}

// Stage every file before the first rename. Roll back only our own revisions.
export async function commitChanges(changes: Change[]) {
  const staged = [];
  const applied = [];
  const temps = new Set<string>();
  async function stage(path: string, value: string, mode: number) {
    await mkdir(dirname(path), { recursive: true });
    const temp = join(dirname(path), "." + randomUUID() + ".tmp");
    temps.add(temp);
    await writeFile(temp, value, { flag: "wx", mode });
    return temp;
  }
  try {
    const manifest = changes.at(-1);
    if (!manifest || manifest.after === null) throw new ConfigError("Missing manifest.");
    await unchanged(manifest);
    for (const change of changes.slice(0, -1)) {
      const mode = await unchanged(change);
      const temp = change.after === null ? null : await stage(change.path, change.after, mode);
      staged.push({ change, mode, temp });
    }
    for (const item of staged) {
      await unchanged(item.change);
      if (item.temp) await rename(item.temp, item.change.path);
      else await rm(item.change.path);
      applied.push(item);
    }
    await unchanged(manifest);
    await atomicWriteFile(manifest.path, manifest.after);
  } catch (error) {
    let incomplete = false;
    for (const { change: { path, before, after }, mode } of applied.reverse()) {
      try {
        if (await readFileIfExists(path) !== after) { incomplete = true; continue; }
        if (before === null) await rm(path);
        else await rename(await stage(path, before, mode), path);
      } catch { incomplete = true; }
    }
    if (incomplete) throw new ConfigError("Partial rollback. Review backups and run dot-agents diff.");
    throw error;
  } finally {
    await Promise.all([...temps].map(path => rm(path, { force: true }).catch(() => undefined)));
  }
}
