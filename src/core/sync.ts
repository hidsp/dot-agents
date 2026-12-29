import { checkPath, commitChanges, type Change } from "./transaction.js";
import { watch, type FSWatcher } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import {
  BackupManager,
  isErrnoException,
  isPathInside,
  pathExists,
  readFileIfExists,
  sha256,
  toPosixPath,
} from "../utils/fs.js";
import {
  compileClaude,
  compileCodex,
  compileCursor,
  AIDER_CONFIG, SKILL_DIRS,
  compileProjectTarget,
  mergeCodexConfig,
  type CodexServerConfig,
  type CompiledFile,
  type CompileInput,
  type LoadedRule,
  type LoadedSkill,
} from "./compiler.js";
import {
  AGENTS_DIR,
  BACKUP_DIR,
  ConfigError,
  formatZodError, getConfigPath, serializeConfig,
  loadConfig,
  MANIFEST_FILE,
  RULES_DIR,
  SKILLS_DIR,
} from "./config.js";
import {
  ManifestSchema,
  type AgentsConfig,
  type Manifest,
  type ManifestFileSchema,
  type TargetName,
} from "./schema.js";
import { loadProfileRules, resolveProfile } from "./profiles.js";
import type { z } from "zod";

export interface ProjectContext {
  profile?: string;
  root: string;
  homeDir: string;
}

export interface ContextOptions {
  profile?: string;
  dir?: string;
  home?: string;
}

export function resolveContext(options: ContextOptions = {}): ProjectContext {
  return {
    ...(options.profile !== undefined && { profile: options.profile }),
    root: resolve(options.dir ?? process.cwd()),
    homeDir: resolve(options.home ?? homedir()),
  };
}

type ManifestFileEntry = z.infer<typeof ManifestFileSchema>;

export type FileAction = "remove" | "create" | "update" | "unchanged";

export interface PlannedFile {
  file: CompiledFile;
  path: string;
  manifestKey: string;
  previousContent: string | null;
  action: FileAction;
  reason: string;
  requiresBackup: boolean;
}

export interface SyncPlan {
  ruleCount: number;
  skillCount: number;
  context: ProjectContext;
  config: AgentsConfig;
  manifest: Manifest;
  files: PlannedFile[];
  codexManagedServers: string[] | null;
}

export interface AppliedFile extends PlannedFile {
  backupPath: string | null;
}

export interface SyncResult {
  plan: SyncPlan;
  dryRun: boolean;
  files: AppliedFile[];
  backups: string[];
  changed: number;
}

export function getManifestPath(root: string): string {
  return join(root, AGENTS_DIR, MANIFEST_FILE);
}

export async function loadManifest(root: string): Promise<Manifest> {
  const manifestPath = getManifestPath(root);
  const text = await readFileIfExists(manifestPath);
  if (text === null) {
    return { version: 1, files: {} };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ConfigError(
      `Invalid manifest at .agents/${MANIFEST_FILE} (${detail}). Delete the file and run "dot-agents sync" to rebuild it.`,
    );
  }
  const parsed = ManifestSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ConfigError(
      `Invalid manifest at .agents/${MANIFEST_FILE}: ${formatZodError(parsed.error)}. Delete the file and run "dot-agents sync" to rebuild it.`,
    );
  }
  return parsed.data;
}

export async function loadRules(root: string, config: AgentsConfig): Promise<LoadedRule[]> {
  const rulesDir = join(root, AGENTS_DIR, RULES_DIR);
  let relativeFiles: string[];

  if (config.rules.files.length > 0) {
    relativeFiles = config.rules.files.map((file) => {
      const normalized = file.replace(/\\/g, "/");
      if (isAbsolute(file) || normalized.split("/").includes("..")) {
        throw new ConfigError(`Rule path "${file}" must stay inside .agents/rules.`);
      }
      return normalized;
    });
  } else {
    let entries;
    try {
      entries = await readdir(rulesDir, { withFileTypes: true });
    } catch (error) {
      if (isErrnoException(error, "ENOENT")) {
        return [];
      }
      throw error;
    }
    relativeFiles = entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md") && !entry.name.startsWith("."))
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right));
  }

  const rules: LoadedRule[] = [];
  for (const relativeFile of relativeFiles) {
    const absolutePath = resolve(rulesDir, relativeFile);
    if (!isPathInside(rulesDir, absolutePath)) {
      throw new ConfigError(`Rule path "${relativeFile}" must stay inside .agents/rules.`);
    }
    const content = await readFileIfExists(absolutePath);
    if (content === null) {
      throw new ConfigError(`Rule file not found: .agents/rules/${relativeFile}`);
    }
    rules.push({
      name: toPosixPath(relativeFile),
      relativePath: toPosixPath(relativeFile),
      content,
    });
  }
  return rules;
}

const SKILL_NAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

export async function loadSkills(root: string, config: AgentsConfig): Promise<LoadedSkill[]> {
  if (!config.skills.enabled) {
    return [];
  }
  const skillsDir = join(root, AGENTS_DIR, SKILLS_DIR);
  let entries;
  try {
    entries = await readdir(skillsDir, { withFileTypes: true });
  } catch (error) {
    if (isErrnoException(error, "ENOENT")) {
      return [];
    }
    throw error;
  }

  const seen = new Set<string>();
  const skills: LoadedSkill[] = [];
  const files = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md") && !entry.name.startsWith("."))
    .sort((left, right) => left.name.localeCompare(right.name));

  for (const entry of files) {
    const name = basename(entry.name).slice(0, -3);
    if (!SKILL_NAME_PATTERN.test(name)) {
      throw new ConfigError(
        `Skill file ".agents/skills/${entry.name}" must use letters, digits, dots, dashes, or underscores in its name.`,
      );
    }
    const key = name.toLowerCase();
    if (seen.has(key)) {
      throw new ConfigError(`Duplicate skill name "${name}" in .agents/skills.`);
    }
    seen.add(key);

    const content = await readFileIfExists(join(skillsDir, entry.name));
    if (content === null) {
      continue;
    }
    skills.push({
      name,
      relativePath: entry.name,
      content,
    });
  }
  return skills;
}

function manifestKey(file: Pick<CompiledFile, "scope" | "relativePath">): string {
  const normalized = toPosixPath(file.relativePath);
  return file.scope === "home" ? `home:${normalized}` : normalized;
}

function classifyFile(
  file: CompiledFile,
  current: string | null,
  entry: ManifestFileEntry | undefined,
  sharedConfig = false,
): { action: FileAction; reason: string; requiresBackup: boolean } {
  if (current === null) {
    return { action: "create", reason: "file does not exist yet", requiresBackup: false };
  }
  if (current === file.content) {
    return { action: "unchanged", reason: "up to date", requiresBackup: false };
  }
  if (sharedConfig) {
    return {
      action: "update",
      reason: "MCP entries are out of sync with .agents/config.toml",
      requiresBackup: true,
    };
  }
  if (entry !== undefined) {
    return {
      action: "update",
      reason: "generated file was modified outside dot-agents",
      requiresBackup: entry.hash !== sha256(current),
    };
  }
  return {
    action: "update",
    reason: "existing file differs from generated output",
    requiresBackup: true,
  };
}

function absolutePathFor(context: ProjectContext, file: CompiledFile): string {
  return file.scope === "home"
    ? resolve(context.homeDir, file.relativePath)
    : resolve(context.root, file.relativePath);
}

export async function planSync(context: ProjectContext): Promise<SyncPlan> {
  return planFromConfig(context, (await loadConfig(context.root)).config);
}

export async function planFromConfig(context: ProjectContext, base: AgentsConfig): Promise<SyncPlan> {
  const config = context.profile === undefined ? base : resolveProfile(base, context.profile);
  const manifest = await loadManifest(context.root);
  const rules = await loadRules(context.root, config);
  if (context.profile !== undefined) rules.push(...await loadProfileRules(context.root, context.profile));
  const skills = await loadSkills(context.root, config);
  const input: CompileInput = { config, rules, skills };

  const compiled: CompiledFile[] = [];
  let codexServers: Record<string, CodexServerConfig> | null = null;

  for (const target of config.project.targets) {
    if (target === "claude") {
      compiled.push(...compileClaude(input));
    } else if (target === "cursor") {
      compiled.push(...compileCursor(input));
    } else if (target === "codex") {
      const codex = compileCodex(input);
      compiled.push(codex.file);
      if (config.mcp.enabled !== false) codexServers = codex.servers;
    } else {
      const existing = target === "aider" ? await readFileIfExists(join(context.root, AIDER_CONFIG)) : null;
      compiled.push(...compileProjectTarget(input, target, existing));
    }
  }

  const files: PlannedFile[] = [];
  // Only retire known skill paths which still match their managed bytes.
  if (!context.profile) {
    for (const [key, entry] of Object.entries(manifest.files)) {
      const target = entry.target;
      if (entry.scope !== "project" || !config.project.targets.includes(target)) continue;
      if (target !== "cursor" && target !== "roo" && target !== "claude" && target !== "antigravity") continue;
      const prefix = target === "cursor" ? ".cursor/rules/skill-" : SKILL_DIRS[target] + "/";
      const pattern = target === "cursor" ? /^[\w.-]+\.mdc$/ : /^[\w.-]+\.md$/;
      if (!key.startsWith(prefix) || !pattern.test(key.slice(prefix.length)) || compiled.some(f => manifestKey(f) === key)) continue;
      const path = join(context.root, key);
      await checkPath(context.root, path);
      const previousContent = await readFileIfExists(path);
      if (previousContent === null) { delete manifest.files[key]; continue; }
      if (sha256(previousContent) !== entry.hash) continue;
      files.push({ path, previousContent, manifestKey: key, action: "remove", reason: "retired skill", requiresBackup: false,
        file: { target, scope: "project", relativePath: key, displayPath: key,
          kind: target === "cursor" ? "mdc" : "markdown", content: "" } });
    }
  }
  for (const file of compiled) {
    const path = absolutePathFor(context, file);
    const key = manifestKey(file);
    const previousContent = await readFileIfExists(path);
    if (file.kind === "json" && previousContent !== null) {
      let raw: unknown;
      try { raw = JSON.parse(previousContent.replace(/^\uFEFF/, "")); }
      catch { throw new ConfigError("Fix invalid JSON before syncing " + key); }
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new ConfigError("Expected object in " + key);
      const { mcpServers, ...extra } = raw as Record<string, unknown>;
      if (mcpServers !== undefined && (!mcpServers || typeof mcpServers !== "object" || Array.isArray(mcpServers))) {
        throw new ConfigError("Invalid mcpServers in " + key);
      }
      if (Object.keys(extra).length) {
        const generated: unknown = JSON.parse(file.content);
        file.content = JSON.stringify({ ...extra, ...generated as object }, null, 2) + "\n";
      }
    }
    const classification = classifyFile(file, previousContent, manifest.files[key]);
    if (file.relativePath === AIDER_CONFIG && classification.action === "update") classification.requiresBackup = true;
    files.push({
      file,
      path,
      manifestKey: key,
      previousContent,
      ...classification,
    });
  }

  let codexManagedServers: string[] | null = null;
  if (codexServers !== null) {
    const codexPath = join(context.homeDir, ".codex", "config.toml");
    const existing = await readFileIfExists(codexPath);
    const unowned: string[] = [];
    const merge = mergeCodexConfig(existing, codexServers, manifest.codex?.managedServers ?? [], unowned);
    codexManagedServers = Object.keys(codexServers).filter(name => !unowned.includes(name)).sort((left, right) => left.localeCompare(right));

    if (merge.content !== null) {
      const codexFile: CompiledFile = {
        target: "codex",
        scope: "home",
        relativePath: ".codex/config.toml",
        displayPath: "~/.codex/config.toml",
        kind: "toml",
        content: merge.content,
      };
      const key = manifestKey(codexFile);
      const classification = classifyFile(codexFile, existing, manifest.files[key], true);
      files.push({
        file: codexFile,
        path: codexPath,
        manifestKey: key,
        previousContent: existing,
        ...classification,
      });
    }
  }

  return { context, config, manifest, files, codexManagedServers, ruleCount: rules.length, skillCount: skills.length };
}

export async function applySyncPlan(plan: SyncPlan, dryRun = false, originalConfig?: string): Promise<SyncResult> {
  const plannedChanges = plan.files.filter((file) => file.action !== "unchanged");
  if (dryRun) {
    return {
      plan,
      dryRun: true,
      files: plan.files.map((file) => ({ ...file, backupPath: null })),
      backups: [],
      changed: plannedChanges.length,
    };
  }

  const backupPaths = new Map<string, string>();
  const backups: string[] = [];

  const root = plan.context.root;
  await checkPath(root, getManifestPath(root));
  await checkPath(root, join(root, AGENTS_DIR, BACKUP_DIR));
  for (const file of plannedChanges) {
    await checkPath(file.file.scope === "home" ? plan.context.homeDir : root, file.path);
  }
  {
    const backupManager = new BackupManager(plan.context.root, plan.context.homeDir);
    for (const file of plannedChanges) {
      if (!file.requiresBackup || file.previousContent === null) {
        continue;
      }
      const backupPath = await backupManager.backup(file.path, file.previousContent);
      backupPaths.set(file.manifestKey, backupPath);
      backups.push(backupPath);
    }
  }

  const changes: Change[] = plannedChanges.map(file => ({
    path: file.path, before: file.previousContent, after: file.action === "remove" ? null : file.file.content,
  }));
  if (originalConfig !== undefined) {
    changes.push({ path: getConfigPath(root), before: originalConfig, after: serializeConfig(plan.config) });
  }

  const manifestFiles: Record<string, ManifestFileEntry> = { ...plan.manifest.files };
  for (const file of plan.files) {
    if (file.action === "remove") { delete manifestFiles[file.manifestKey]; continue; }
    manifestFiles[file.manifestKey] = {
      hash: sha256(file.file.content),
      target: file.file.target,
      scope: file.file.scope,
    };
  }

  const nextManifest: Manifest = {
    version: 1,
    files: manifestFiles,
    aiderReadAdded: plan.manifest.aiderReadAdded,
  };
  if (plan.codexManagedServers !== null) {
    nextManifest.codex = { managedServers: [...plan.codexManagedServers] };
  } else if (plan.manifest.codex !== undefined) {
    nextManifest.codex = plan.manifest.codex;
  }
  const aider = plan.files.find(f => f.manifestKey === AIDER_CONFIG);
  if (aider && aider.action !== "unchanged") nextManifest.aiderReadAdded = plan.config.project.targets.includes("aider");
  const path = getManifestPath(root);
  changes.push({ path, before: await readFileIfExists(path), after: JSON.stringify(nextManifest, null, 2) + "\n" });
  await commitChanges(changes);

  return {
    plan,
    dryRun: false,
    files: plan.files.map((file) => ({
      ...file,
      backupPath: backupPaths.get(file.manifestKey) ?? null,
    })),
    backups,
    changed: plannedChanges.length,
  };
}

export async function runSync(
  context: ProjectContext,
  options: { dryRun?: boolean } = {},
): Promise<SyncResult> {
  const plan = await planSync(context);
  return applySyncPlan(plan, options.dryRun ?? false);
}

export interface WatchOptions extends ProjectContext {
  debounceMs?: number;
  onSync: (result: SyncResult | null, error?: unknown) => void | Promise<void>;
}

export interface WatchHandle {
  close(): Promise<void>;
}

function isIgnoredWatchEvent(filename: string): boolean {
  const normalized = filename.replace(/\\/g, "/");
  const segments = normalized.split("/");
  if (segments.includes(BACKUP_DIR)) {
    return true;
  }
  const leaf = segments[segments.length - 1] ?? "";
  return leaf === MANIFEST_FILE || leaf.endsWith(".tmp");
}

async function collectWatchDirectories(agentsDir: string): Promise<string[]> {
  const directories: string[] = [];

  async function walk(directory: string, depth: number): Promise<void> {
    try {
      await readdir(directory);
    } catch {
      return;
    }
    directories.push(directory);
    if (depth >= 3) {
      return;
    }
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && !entry.name.startsWith(".")) {
        await walk(join(directory, entry.name), depth + 1);
      }
    }
  }

  await walk(agentsDir, 0);
  return directories;
}

export async function watchWorkspace(options: WatchOptions): Promise<WatchHandle> {
  const agentsDir = join(options.root, AGENTS_DIR);
  if (!(await pathExists(agentsDir))) {
    throw new ConfigError(
      `No .agents directory found in ${options.root}. Run "dot-agents init" before using --watch.`,
    );
  }
  const context: ProjectContext = { root: options.root, homeDir: options.homeDir, profile: options.profile };
  const debounceMs = options.debounceMs ?? 150;
  const watchers = new Map<string, FSWatcher>();
  let timer: NodeJS.Timeout | null = null;
  let closed = false;
  let running = false;
  let activeSync: Promise<SyncResult> | undefined;
  let pending = false;

  async function runOnce(): Promise<void> {
    if (closed) {
      return;
    }
    if (running) {
      pending = true;
      return;
    }
    running = true;
    try {
      activeSync = runSync(context);
      const result = await activeSync;
      if (!closed) {
        await options.onSync(result);
      }
    } catch (error) {
      if (!closed) {
        await options.onSync(null, error);
      }
    } finally {
      activeSync = undefined;
      running = false;
      if (pending && !closed) {
        pending = false;
        schedule();
      }
    }
  }

  function schedule(): void {
    if (closed) {
      return;
    }
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      void runOnce();
    }, debounceMs);
  }

  async function refreshWatchers(): Promise<void> {
    if (closed) {
      return;
    }
    const directories = await collectWatchDirectories(agentsDir);
    if (closed) return;
    for (const [directory, watcher] of watchers) {
      if (!directories.includes(directory)) {
        watcher.close();
        watchers.delete(directory);
      }
    }
    for (const directory of directories) {
      if (watchers.has(directory)) {
        continue;
      }
      try {
        const watcher = watch(directory, { persistent: true }, (_eventType, filename) => {
          const name = filename === null ? "" : filename.toString();
          if (name !== "" && isIgnoredWatchEvent(name)) {
            return;
          }
          schedule();
          void refreshWatchers();
        });
        watcher.on("error", () => {
          watcher.close();
          watchers.delete(directory);
        });
        watchers.set(directory, watcher);
      } catch {
        // The directory may have disappeared between listing and watching.
      }
    }
  }

  await refreshWatchers();
  await runOnce();

  return {
    async close(): Promise<void> {
      closed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      for (const watcher of watchers.values()) {
        watcher.close();
      }
      watchers.clear();
      await activeSync?.catch(() => undefined);
    },
  };
}

export function targetLabel(target: TargetName): string {
  if (target === "claude") {
    return "Claude Code";
  }
  if (target === "codex") {
    return "OpenAI Codex CLI";
  }
  return {
    cursor: "Cursor",
    windsurf: "Windsurf",
    cline: "Cline",
    copilot: "GitHub Copilot",
    antigravity: "Google Antigravity",
    aider: "Aider",
    roo: "Roo Code",
    continue: "Continue",
    zed: "Zed AI",
    amazonq: "Amazon Q Developer",
  }[target];
}
