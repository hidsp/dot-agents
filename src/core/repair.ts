import { lstat, mkdir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { isErrnoException, readFileIfExists, sha256 } from "../utils/fs.js";
import {
  CLAUDE_MARKDOWN, CLAUDE_MCP, CODEX_MARKDOWN, CURSOR_MCP, CURSOR_RULE, EXTRA_MCP, RULE_PATHS, SKILL_DIRS,
} from "./compiler.js";
import { AGENTS_DIR, RULES_DIR, SKILLS_DIR } from "./config.js";
import type { TargetName } from "./schema.js";
import { applySyncPlan, type SyncPlan } from "./sync.js";

export interface DoctorRepairs {
  synced: number;
  created: string[];
  removed: string[];
  preserved: string[];
}

// Manifest keys come from the project. Only accept paths the compiler can produce.
function isOutput(target: TargetName, key: string): boolean {
  if (target === "claude" || target === "antigravity" || target === "roo") {
    const prefix = SKILL_DIRS[target] + "/";
    if (key.startsWith(prefix) && /^[a-zA-Z0-9][a-zA-Z0-9._-]*\.md$/.test(key.slice(prefix.length))) return true;
  }
  if ((target === "roo" || target === "antigravity" || target === "continue") && key === EXTRA_MCP[target]) return true;
  switch (target) {
    case "claude":
      return key === CLAUDE_MARKDOWN || key === CLAUDE_MCP;
    case "codex":
      return key === CODEX_MARKDOWN;
    case "cursor":
      return key === CURSOR_RULE || key === CURSOR_MCP ||
        /^\.cursor\/rules\/skill-[a-zA-Z0-9][a-zA-Z0-9._-]*\.mdc$/.test(key);
    default:
      return key === RULE_PATHS[target];
  }
}

async function removeIfUnchanged(root: string, key: string, hash: string): Promise<"missing" | "removed" | "preserved"> {
  let path = root;
  try {
    for (const part of key.split("/")) {
      path = join(path, part);
      const info = await lstat(path);
      if (info.isSymbolicLink() || (!info.isDirectory() && !info.isFile())) return "preserved";
      if (path === join(root, key) && !info.isFile()) return "preserved";
    }
    const content = await readFileIfExists(path);
    if (content === null) return "missing";
    if (sha256(content) !== hash) return "preserved";
    await unlink(path);
    return "removed";
  } catch (error) {
    if (isErrnoException(error, "ENOENT")) return "missing";
    throw error;
  }
}

export async function repairProject(plan: SyncPlan): Promise<DoctorRepairs> {
  const { root } = plan.context;
  const repairs: DoctorRepairs = { synced: 0, created: [], removed: [], preserved: [] };
  for (const dir of [RULES_DIR, SKILLS_DIR]) {
    if (await mkdir(join(root, AGENTS_DIR, dir), { recursive: true })) {
      repairs.created.push(AGENTS_DIR + "/" + dir);
    }
  }

  // A narrower profile must never delete another environment's outputs.
  const configured = new Set(plan.config.project.targets);
  for (const profile of Object.values(plan.config.profiles ?? {})) {
    for (const target of profile.targets ?? []) configured.add(target);
  }
  const files = { ...plan.manifest.files };
  for (const [key, entry] of Object.entries(files)) {
    if (plan.context.profile !== undefined || entry.scope !== "project" || configured.has(entry.target)) continue;
    if (!isOutput(entry.target, key)) continue;
    const outcome = await removeIfUnchanged(root, key, entry.hash);
    if (outcome !== "missing") repairs[outcome].push(key);
    if (outcome !== "preserved") delete files[key];
  }

  // Persist cleanup and refreshed hashes in the same manifest write.
  if (repairs.removed.length || Object.keys(files).length !== Object.keys(plan.manifest.files).length ||
      plan.files.some((file) => file.action !== "unchanged")) {
    const result = await applySyncPlan({ ...plan, manifest: { ...plan.manifest, files } });
    repairs.synced = result.changed;
  }
  return repairs;
}
