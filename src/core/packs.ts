import { lstat, rm } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { atomicWriteFile, isErrnoException, readFileIfExists, sha256 } from "../utils/fs.js";
import { SKILL_DIRS, skillOutputPath } from "./compiler.js";
import { AGENTS_DIR, CONFIG_FILE, ConfigError, loadConfig, serializeConfig } from "./config.js";
import {
  LOCK_FILE, checkOwners, parseLock, preparePack, serverHash,
  type LockedPack, type PreparedPack,
} from "./pack-lock.js";
import { downloadPack, parseSource } from "./pack-source.js";
import type { AgentsConfig } from "./schema.js";
import { applySyncPlan, planSync, type ProjectContext, type SyncResult } from "./sync.js";

export interface PackResult {
  packs: LockedPack[];
  sync: SyncResult | null;
}

interface Change {
  path: string;
  before: string | null;
  after: string | null;
}

// Do not follow linked vendor directories or files, even for a missing leaf.
async function safePath(root: string, relative: string): Promise<string> {
  const full = join(root, relative);
  let current = root;
  for (const part of relative.split("/")) {
    current = join(current, part);
    try {
      const info = await lstat(current);
      if (current === full ? !info.isFile() : !info.isDirectory()) {
        throw new ConfigError("Refusing linked or non-regular path: " + relative);
      }
    } catch (error) {
      if (isErrnoException(error, "ENOENT")) break;
      throw error;
    }
  }
  return full;
}

function mergeServers(config: AgentsConfig, pack: PreparedPack, previous?: LockedPack): void {
  const servers = config.mcp.servers;
  const owned = new Map(previous?.servers.map((server) => [server.name, server.sha256]));
  for (const name of new Set([...owned.keys(), ...pack.servers.keys()])) {
    const current = servers[name];
    const next = pack.servers.get(name);
    if (current) {
      if (serverHash(current) !== owned.get(name)) {
        throw new ConfigError(`MCP server "${name}" already exists or was edited locally.`);
      }
      if (next && serverHash(next) === owned.get(name)) continue;
      if (current.enabled) {
        throw new ConfigError(`Disable the changed MCP template "${name}" before updating and review it afterward.`);
      }
    }
    if (next) servers[name] = next;
    else delete servers[name];
  }
}

async function stageFiles(
  dir: string, pack: PreparedPack, previous: LockedPack | undefined,
  changes: Change[], removedSkills: string[],
): Promise<void> {
  const owned = new Map(previous?.files.map((file) => [file.path, file.sha256]));
  for (const relative of new Set([...owned.keys(), ...pack.files.keys()])) {
    const path = await safePath(dir, relative);
    const before = await readFileIfExists(path);
    const after = pack.files.get(relative) ?? null;
    if (before !== null && sha256(before) !== owned.get(relative)) {
      throw new ConfigError(`.agents/${relative} already exists or was edited locally. Back it up before updating.`);
    }
    if (before !== after) changes.push({ path, before, after });
    if (relative.startsWith("skills/") && after === null) {
      for (const target of ["claude", "antigravity", "roo", "cursor"] as const) {
        removedSkills.push(skillOutputPath(target, relative.slice("skills/".length, -3)));
      }
    }
  }
}

// Empty rules.files switches sync to directory discovery. Do not silently enable
// unrelated rules when a pack removes the last explicitly selected file.
function mergeRuleOrder(config: AgentsConfig, packs: PreparedPack[], previous: Map<string, LockedPack>): void {
  if (!config.rules.files.length) return;
  const order = [...config.rules.files];
  for (const pack of packs) {
    const owned = new Set(previous.get(pack.lock.source)?.files.map(({ path }) => path));
    for (const path of new Set([...owned, ...pack.files.keys()])) {
      if (!path.startsWith("rules/")) continue;
      const name = path.slice("rules/".length);
      if (!pack.files.has(path)) {
        const index = order.indexOf(name);
        if (index >= 0) order.splice(index, 1);
      } else if (!owned.has(path) && !order.includes(name)) {
        order.push(name);
      }
    }
  }
  if (!order.length) throw new ConfigError("Select a replacement rule in rules.files before updating.");
  config.rules.files = order;
}

async function write(path: string, content: string | null): Promise<void> {
  if (content === null) await rm(path, { force: true });
  else await atomicWriteFile(path, content);
}

async function commitChanges(context: ProjectContext, changes: Change[], removedSkills: string[]): Promise<SyncResult> {
  const applied: Change[] = [];
  const targets: Change[] = [];
  async function apply(change: Change): Promise<void> {
    if (await readFileIfExists(change.path) !== change.before) {
      throw new ConfigError("Workspace changed during installation. Retry the command.");
    }
    await write(change.path, change.after);
    applied.push(change);
  }
  try {
    for (const change of changes) await apply(change);
    const plan = await planSync(context);
    for (const { file, action, previousContent } of plan.files) {
      if (action !== "unchanged") {
        const path = await safePath(file.scope === "project" ? context.root : context.homeDir, file.relativePath);
        targets.push({ path, before: previousContent, after: file.content });
      }
    }
    for (const key of removedSkills) {
      const entry = plan.manifest.files[key];
      if (!entry || entry.scope !== "project") continue;
      const { target } = entry;
      if (target !== "claude" && target !== "antigravity" && target !== "roo" && target !== "cursor") continue;
      const prefix = target === "cursor" ? ".cursor/rules/skill-" : SKILL_DIRS[target] + "/";
      if (!key.startsWith(prefix)) continue;
      const path = await safePath(context.root, key);
      const before = await readFileIfExists(path);
      if (before !== null) {
        if (sha256(before) !== entry.hash) throw new ConfigError("Edited skill command: " + key);
        await apply({ path, before, after: null });
      }
      plan.files = plan.files.filter(file => file.manifestKey !== key);
      delete plan.manifest.files[key];
    }
    return await applySyncPlan(plan);
  } catch (error) {
    // Sync writes one file at a time. Undo completed writes, never concurrent edits.
    const failures: unknown[] = [];
    for (const change of [...applied, ...targets].reverse()) {
      try {
        if (await readFileIfExists(change.path) === change.after) await write(change.path, change.before);
      } catch (rollbackError) {
        failures.push(rollbackError);
      }
    }
    if (failures.length) {
      throw new AggregateError([error, ...failures], "Pack rollback incomplete. Check your working tree.");
    }
    throw error;
  }
}

async function refresh(context: ProjectContext, install?: string, frozen = false): Promise<PackResult> {
  const dir = join(context.root, AGENTS_DIR);
  await safePath(context.root, AGENTS_DIR + "/" + CONFIG_FILE);
  const lockPath = await safePath(dir, LOCK_FILE);
  const lockText = await readFileIfExists(lockPath);
  const lock = parseLock(lockText);
  const sources = install === undefined ? lock.packs.map((pack) => pack.source) : [parseSource(install).source];
  const { config, configPath, text } = await loadConfig(context.root);
  if (!sources.length) return { packs: [], sync: null };

  const previous = new Map(lock.packs.map((pack) => [pack.source, pack]));
  const next = new Map(previous);
  const prepared: PreparedPack[] = [];
  for (const source of sources) {
    const old = previous.get(source);
    const pack = preparePack(await downloadPack(source, frozen ? old?.revision : undefined));
    if (frozen && !isDeepStrictEqual(pack.lock, old)) {
      throw new ConfigError("Pack content does not match .agents/.lock.json: " + source);
    }
    prepared.push(pack);
    next.set(source, pack.lock);
  }
  const packs = [...next.values()];
  checkOwners(packs);

  const changes: Change[] = [];
  const removedSkills: string[] = [];
  const original = serializeConfig(config);
  mergeRuleOrder(config, prepared, previous);
  for (const pack of prepared) {
    const old = previous.get(pack.lock.source);
    mergeServers(config, pack, old);
    await stageFiles(dir, pack, old, changes, removedSkills);
  }
  const updated = serializeConfig(config);
  if (updated !== original) changes.push({ path: configPath, before: text, after: updated });
  const after = JSON.stringify({ version: 1, packs }, null, 2) + "\n";
  if (!frozen && lockText !== after) changes.push({ path: lockPath, before: lockText, after });
  if (await readFileIfExists(lockPath) !== lockText || await readFileIfExists(configPath) !== text) {
    throw new ConfigError("Workspace changed during download. Retry the command.");
  }
  const sync = await commitChanges(context, changes, removedSkills);
  return { packs: prepared.map((pack) => pack.lock), sync };
}

export function runInstall(context: ProjectContext, source: string): Promise<PackResult> {
  return refresh(context, source);
}

export function runUpdate(context: ProjectContext, options: { frozen?: boolean } = {}): Promise<PackResult> {
  return refresh(context, undefined, options.frozen);
}
