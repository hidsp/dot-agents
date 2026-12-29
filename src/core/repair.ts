import { isSeq, isScalar, parseDocument } from "yaml";
import { checkPath } from "./transaction.js";
import { lstat, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { isErrnoException, readFileIfExists, sha256 } from "../utils/fs.js";
import {
  AIDER_CONFIG, CLAUDE_MARKDOWN, CLAUDE_MCP, CODEX_MARKDOWN, CURSOR_MCP, CURSOR_RULE, EXTRA_MCP, RULE_PATHS, SKILL_DIRS,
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

async function inspectOutput(root: string, key: string, hash: string) {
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
    return { content };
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
    const outcome = await inspectOutput(root, key, entry.hash);
    if (outcome === "missing") { delete files[key]; continue; }
    if (outcome === "preserved") { repairs.preserved.push(key); continue; }
    if (key === RULE_PATHS.aider) {
      const path = join(root, AIDER_CONFIG);
      await checkPath(root, path);
      const previousContent = await readFileIfExists(path);
      if (previousContent !== null && previousContent.includes(key)) {
        const doc = parseDocument(previousContent);
        const read = doc.get("read");
        if (!plan.manifest.aiderReadAdded || files[AIDER_CONFIG]?.hash !== sha256(previousContent) ||
            doc.errors.length || !isSeq(read) || read.items.filter(v => isScalar(v) && v.value === key).length !== 1) {
          repairs.preserved.push(key);
          continue;
        }
        read.items = read.items.filter(v => !isScalar(v) || v.value !== key);
        if (!read.items.length) doc.delete("read");
        plan.files.push({ path, manifestKey: AIDER_CONFIG, previousContent, action: "update",
          requiresBackup: true, reason: "retire managed Aider read",
          file: { target: "aider", scope: "project", relativePath: AIDER_CONFIG,
            displayPath: AIDER_CONFIG, kind: "yaml", content: doc.toString() } });
      }
    }
    plan.files.push({ path: join(root, key), manifestKey: key, previousContent: outcome.content,
      action: "remove", requiresBackup: false, reason: "disabled target",
      file: { target: entry.target, scope: "project", relativePath: key,
        displayPath: key, kind: "markdown", content: "" } });
  }

  // Persist cleanup and refreshed hashes in the same manifest write.
  if (repairs.removed.length || Object.keys(files).length !== Object.keys(plan.manifest.files).length ||
      plan.files.some((file) => file.action !== "unchanged")) {
    const result = await applySyncPlan({ ...plan, manifest: { ...plan.manifest, files } });
    repairs.removed.push(...result.files.filter(f => f.action === "remove").map(f => f.manifestKey));
    repairs.synced = result.changed;
  }
  return repairs;
}
