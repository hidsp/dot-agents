import { readdir } from "node:fs/promises";
import { basename, dirname, extname, join, relative, resolve } from "node:path";
import { parse as parseToml } from "smol-toml";
import { parse as parseYaml } from "yaml";
import { EXTRA_MCP, RULE_PATHS, SKILL_DIRS } from "./compiler.js";
import {
  isErrnoException,
  isGeneratedContent,
  readFileIfExists,
  toPosixPath,
} from "../utils/fs.js";
import {
  RULE_TARGETS,
  type RuleTarget,
  ENV_NAME_PATTERN,
  MCP_NAME_PATTERN,
  McpServerSchema,
  type McpServer,
} from "./schema.js";

export type ScanScope = "project" | "global";
export type RuleKind = "agents" | "claude" | "cursorrules" | "cursor-rule" | RuleTarget;
export type SkillKind = "claude-command" | "antigravity-workflow" | "roo-command";
export type McpSourceFormat = "json" | "codex-toml" | "continue-yaml";

export interface ScannedRule {
  id: string;
  sourcePath: string;
  displayPath: string;
  scope: ScanScope;
  kind: RuleKind;
  suggestedName: string;
  title: string;
  content: string;
}

export interface ScannedSkill {
  id: string;
  sourcePath: string;
  displayPath: string;
  scope: ScanScope;
  kind: SkillKind;
  suggestedName: string;
  content: string;
}

export interface ScannedMcpServer {
  id: string;
  name: string;
  server: McpServer;
  sourceId: string;
  sourceLabel: string;
  sourcePath: string;
  displayPath: string;
  scope: ScanScope;
}

export interface ScannedMcpSource {
  id: string;
  label: string;
  sourcePath: string;
  displayPath: string;
  scope: ScanScope;
  format: McpSourceFormat;
  serverNames: string[];
}

export interface ScanResult {
  root: string;
  homeDir: string;
  rules: ScannedRule[];
  skills: ScannedSkill[];
  mcpServers: ScannedMcpServer[];
  mcpSources: ScannedMcpSource[];
  warnings: string[];
}

export interface ScanOptions {
  projectOnly?: boolean;
  root: string;
  homeDir: string;
}

type JsonMcpFormat = "claude-json" | "cursor-json" | "roo" | "antigravity" | "continue";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function slugify(value: string): string {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "rule" : slug;
}

function stringRecord(value: unknown, envKeysOnly = false): Record<string, string> {
  if (!isRecord(value)) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "string") {
      continue;
    }
    if (key === "" || (envKeysOnly && !ENV_NAME_PATTERN.test(key))) {
      continue;
    }
    result[key] = entry;
  }
  return result;
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((entry): entry is string => typeof entry === "string");
}

function stripFrontmatter(content: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(content);
  if (match === null) {
    return content.trim();
  }
  const body = content.slice(match[0].length).trim();
  return body === "" ? content.trim() : body;
}

function titleFromContent(content: string, fallback: string): string {
  for (const line of content.split(/\r?\n/)) {
    const match = /^#\s+(.+?)\s*#*\s*$/.exec(line.trim());
    if (match?.[1] !== undefined) {
      return match[1];
    }
  }
  return fallback;
}

function columnTitle(name: string): string {
  return name
    .split(/[-_.]+/)
    .filter((part) => part !== "")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function displayFor(absPath: string, scope: ScanScope, root: string, homeDir: string): string {
  if (scope === "project") {
    return toPosixPath(relative(root, absPath)) || basename(absPath);
  }
  return `~/${toPosixPath(relative(homeDir, absPath))}`;
}

async function listFilesRecursive(directory: string, extensions: ReadonlySet<string>): Promise<string[]> {
  const files: string[] = [];

  async function walk(current: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch (error) {
      if (isErrnoException(error, "ENOENT") || isErrnoException(error, "ENOTDIR")) {
        return;
      }
      throw error;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const entryPath = join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(entryPath);
      } else if (entry.isFile() && extensions.has(extname(entry.name).toLowerCase())) {
        files.push(entryPath);
      }
    }
  }

  await walk(directory);
  return files;
}

function normalizeJsonServer(entry: unknown, format: JsonMcpFormat): McpServer | null {
  if (!isRecord(entry)) {
    return null;
  }

  const command = typeof entry.command === "string" && entry.command.trim() !== "" ? entry.command : undefined;
  const endpoint = entry.url ?? entry.serverUrl;
  const url = typeof endpoint === "string" && endpoint.trim() !== "" ? endpoint : undefined;
  const rawType = typeof entry.type === "string" ? entry.type.toLowerCase() : "";
  let candidate: Record<string, unknown>;

  if (command !== undefined) {
    candidate = { transport: "stdio", command };
    const args = stringArray(entry.args);
    if (args.length > 0) {
      candidate.args = args;
    }
    const env = stringRecord(entry.env, true);
    if (Object.keys(env).length > 0) {
      candidate.env = env;
    }
    if (typeof entry.cwd === "string" && entry.cwd !== "") {
      candidate.cwd = entry.cwd;
    }
  } else if (url !== undefined) {
    const sse = rawType === "sse" || (format === "antigravity" && !entry.serverUrl && !rawType);
    candidate = { transport: sse ? "sse" : "http", url };
    const headers = stringRecord(entry.headers);
    if (Object.keys(headers).length > 0) {
      candidate.headers = headers;
    }
  } else {
    return null;
  }

  if (entry.disabled === true || entry.enabled === false) candidate.enabled = false;
  const parsed = McpServerSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

function normalizeCodexServer(entry: unknown): McpServer | null {
  if (!isRecord(entry)) {
    return null;
  }

  const command = typeof entry.command === "string" && entry.command.trim() !== "" ? entry.command : undefined;
  const url = typeof entry.url === "string" && entry.url.trim() !== "" ? entry.url : undefined;
  let candidate: Record<string, unknown>;

  if (command !== undefined) {
    candidate = { transport: "stdio", command };
    const args = stringArray(entry.args);
    if (args.length > 0) {
      candidate.args = args;
    }
    const env = stringRecord(entry.env, true);
    if (Object.keys(env).length > 0) {
      candidate.env = env;
    }
    if (typeof entry.cwd === "string" && entry.cwd !== "") {
      candidate.cwd = entry.cwd;
    }
  } else if (url !== undefined) {
    candidate = { transport: "http", url };
    const headers = stringRecord(entry.http_headers);
    if (Object.keys(headers).length > 0) {
      candidate.headers = headers;
    }
  } else {
    return null;
  }

  if (typeof entry.enabled === "boolean") {
    candidate.enabled = entry.enabled;
  }

  const parsed = McpServerSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

export async function scanWorkspace(options: ScanOptions): Promise<ScanResult> {
  const root = resolve(options.root);
  const homeDir = resolve(options.homeDir);
  const result: ScanResult = {
    root,
    homeDir,
    rules: [],
    skills: [],
    mcpServers: [],
    mcpSources: [],
    warnings: [],
  };

  const seenRules = new Set<string>();
  const seenSkills = new Set<string>();
  const seenMcpFiles = new Set<string>();
  const usedRuleNames = new Set<string>();
  const usedSkillNames = new Set<string>();

  function claimName(base: string, used: Set<string>): string {
    const clean = slugify(base);
    let candidate = clean;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${clean}-${suffix}`;
      suffix += 1;
    }
    used.add(candidate);
    return candidate;
  }

  async function addRule(
    absPath: string,
    scope: ScanScope,
    kind: RuleKind,
    baseName: string,
  ): Promise<void> {
    const key = resolve(absPath);
    if (seenRules.has(key)) {
      return;
    }
    seenRules.add(key);

    const raw = await readFileIfExists(absPath);
    if (raw === null || isGeneratedContent(raw)) {
      return;
    }
    const content = kind === "cursor-rule" ? stripFrontmatter(raw) : raw.trim();
    if (content === "") {
      return;
    }

    const scopedBase = scope === "global" ? `global-${baseName}` : baseName;
    const suggestedName = claimName(scopedBase, usedRuleNames);
    result.rules.push({
      id: `rule:${result.rules.length}`,
      sourcePath: absPath,
      displayPath: displayFor(absPath, scope, root, homeDir),
      scope,
      kind,
      suggestedName,
      title: titleFromContent(content, columnTitle(baseName)),
      content: `${content.trimEnd()}\n`,
    });
  }

  async function addSkill(absPath: string, scope: ScanScope, baseName: string, kind: SkillKind): Promise<void> {
    const key = resolve(absPath);
    if (seenSkills.has(key)) {
      return;
    }
    seenSkills.add(key);

    const raw = await readFileIfExists(absPath);
    if (raw === null || isGeneratedContent(raw)) {
      return;
    }
    const content = raw.trim();
    if (content === "") {
      return;
    }

    const scopedBase = scope === "global" ? `global-${baseName}` : baseName;
    result.skills.push({
      id: `skill:${result.skills.length}`,
      sourcePath: absPath,
      displayPath: displayFor(absPath, scope, root, homeDir),
      scope,
      kind,
      suggestedName: claimName(scopedBase, usedSkillNames),
      content: `${content}\n`,
    });
  }

  function registerMcpSource(
    absPath: string,
    scope: ScanScope,
    label: string,
    format: McpSourceFormat,
    entries: Array<{ name: string; server: McpServer }>,
  ): void {
    if (entries.length === 0) {
      return;
    }
    const sourceId = `mcp-source:${result.mcpSources.length}`;
    const displayPath = displayFor(absPath, scope, root, homeDir);
    result.mcpSources.push({
      id: sourceId,
      label,
      sourcePath: absPath,
      displayPath,
      scope,
      format,
      serverNames: entries.map((entry) => entry.name),
    });
    for (const entry of entries) {
      result.mcpServers.push({
        id: `mcp-server:${result.mcpServers.length}`,
        name: entry.name,
        server: entry.server,
        sourceId,
        sourceLabel: label,
        sourcePath: absPath,
        displayPath,
        scope,
      });
    }
  }

  async function scanJsonMcp(
    absPath: string,
    scope: ScanScope,
    label: string,
    format: JsonMcpFormat,
  ): Promise<void> {
    const key = resolve(absPath);
    if (seenMcpFiles.has(key)) {
      return;
    }
    seenMcpFiles.add(key);

    const text = await readFileIfExists(absPath);
    if (text === null) {
      return;
    }
    const displayPath = displayFor(absPath, scope, root, homeDir);
    let raw: unknown;
    try {
      raw = JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      result.warnings.push(`Skipped ${displayPath}: invalid JSON (${detail}).`);
      return;
    }
    if (!isRecord(raw)) {
      result.warnings.push(`Skipped ${displayPath}: expected a JSON object.`);
      return;
    }
    const serversRaw = raw.mcpServers;
    if (serversRaw === undefined) {
      return;
    }
    if (!isRecord(serversRaw)) {
      result.warnings.push(`Skipped ${displayPath}: "mcpServers" must be an object.`);
      return;
    }

    const entries: Array<{ name: string; server: McpServer }> = [];
    for (const [name, entry] of Object.entries(serversRaw)) {
      if (!MCP_NAME_PATTERN.test(name)) {
        result.warnings.push(`Skipped MCP server "${name}" in ${displayPath}: invalid server name.`);
        continue;
      }
      const server = normalizeJsonServer(entry, format);
      if (server === null) {
        result.warnings.push(
          `Skipped MCP server "${name}" in ${displayPath}: expected a stdio command or a remote url.`,
        );
        continue;
      }
      entries.push({ name, server });
    }
    registerMcpSource(absPath, scope, label, "json", entries);
  }

  async function scanCodexMcp(absPath: string, scope: ScanScope, label: string): Promise<void> {
    const key = resolve(absPath);
    if (seenMcpFiles.has(key)) {
      return;
    }
    seenMcpFiles.add(key);

    const text = await readFileIfExists(absPath);
    if (text === null) {
      return;
    }
    const displayPath = displayFor(absPath, scope, root, homeDir);
    let raw: unknown;
    try {
      raw = parseToml(text);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      result.warnings.push(`Skipped ${displayPath}: invalid TOML (${detail}).`);
      return;
    }
    if (!isRecord(raw)) {
      return;
    }
    const serversRaw = raw.mcp_servers;
    if (serversRaw === undefined) {
      return;
    }
    if (!isRecord(serversRaw)) {
      result.warnings.push(`Skipped ${displayPath}: "mcp_servers" must be a table.`);
      return;
    }

    const entries: Array<{ name: string; server: McpServer }> = [];
    for (const [name, entry] of Object.entries(serversRaw)) {
      if (!MCP_NAME_PATTERN.test(name)) {
        result.warnings.push(`Skipped MCP server "${name}" in ${displayPath}: invalid server name.`);
        continue;
      }
      const server = normalizeCodexServer(entry);
      if (server === null) {
        result.warnings.push(
          `Skipped MCP server "${name}" in ${displayPath}: expected a stdio command or a remote url.`,
        );
        continue;
      }
      entries.push({ name, server });
    }
    registerMcpSource(absPath, scope, label, "codex-toml", entries);
  }

  async function scanRuleDirectory(
    directory: string,
    scope: ScanScope,
    prefix: string,
    kind: RuleKind = "cursor-rule",
  ): Promise<void> {
    const files = await listFilesRecursive(directory, new Set([".mdc", ".md"]));
    for (const file of files) {
      const withoutExtension = toPosixPath(relative(directory, file)).replace(/\.(mdc|md)$/i, "");
      await addRule(file, scope, kind, `${prefix}${withoutExtension}`);
    }
  }

  async function scanCommandsDirectory(directory: string, scope: ScanScope, kind: SkillKind = "claude-command"): Promise<void> {
    const files = await listFilesRecursive(directory, new Set([".md"]));
    for (const file of files) {
      const withoutExtension = toPosixPath(relative(directory, file)).replace(/\.md$/i, "");
      await addSkill(file, scope, withoutExtension, kind);
    }
  }

  // Workspace rules.
  await addRule(join(root, "AGENTS.md"), "project", "agents", "agents");
  await addRule(join(root, "CLAUDE.md"), "project", "claude", "claude");
  await addRule(join(root, ".cursorrules"), "project", "cursorrules", "cursorrules");
  await scanRuleDirectory(join(root, ".cursor", "rules"), "project", "cursor-");
  for (const target of RULE_TARGETS) {
    await addRule(join(root, RULE_PATHS[target]), "project", target, target);
  }
  for (const target of ["antigravity", "roo", "continue", "amazonq"] as const) {
    await scanRuleDirectory(join(root, dirname(RULE_PATHS[target])), "project", target + "-", target);
  }
  await scanCommandsDirectory(join(root, SKILL_DIRS.claude), "project");
  await scanCommandsDirectory(join(root, SKILL_DIRS.antigravity), "project", "antigravity-workflow");
  await scanCommandsDirectory(join(root, SKILL_DIRS.roo), "project", "roo-command");

  // Workspace MCP configurations.
  await scanJsonMcp(join(root, ".mcp.json"), "project", ".mcp.json", "claude-json");
  await scanJsonMcp(join(root, ".cursor", "mcp.json"), "project", ".cursor/mcp.json", "cursor-json");

  for (const target of ["antigravity", "roo"] as const) {
    await scanJsonMcp(join(root, EXTRA_MCP[target]), "project", EXTRA_MCP[target], target);
  }
  const continueDir = join(root, ".continue", "mcpServers");
  for (const file of await listFilesRecursive(continueDir, new Set([".yaml", ".yml"]))) {
    const label = displayFor(file, "project", root, homeDir);
    const text = await readFileIfExists(file);
    if (!text) continue;
    let document: unknown;
    try {
      document = parseYaml(text, { maxAliasCount: 20 });
    } catch {
      result.warnings.push(`Skipped ${label}: invalid YAML.`);
      continue;
    }
    if (!isRecord(document) || !Array.isArray(document.mcpServers)) {
      result.warnings.push(`Skipped ${label}: expected an mcpServers list.`);
      continue;
    }
    const entries: Array<{ name: string; server: McpServer }> = [];
    for (const item of document.mcpServers) {
      const server = normalizeJsonServer(item, "continue");
      if (isRecord(item) && typeof item.name === "string" && MCP_NAME_PATTERN.test(item.name) && server) {
        entries.push({ name: item.name, server });
      } else {
        result.warnings.push(`Skipped invalid MCP server in ${label}.`);
      }
    }
    registerMcpSource(file, "project", label, "continue-yaml", entries);
  }

  // Global rules and commands.
  if (options.projectOnly) return result;

  await addRule(join(homeDir, ".claude", "CLAUDE.md"), "global", "claude", "claude");
  await addRule(join(homeDir, ".codex", "AGENTS.md"), "global", "agents", "codex");
  await addRule(join(homeDir, ".cursorrules"), "global", "cursorrules", "cursorrules");
  await scanRuleDirectory(join(homeDir, ".cursor", "rules"), "global", "cursor-");
  await scanCommandsDirectory(join(homeDir, ".claude", "commands"), "global");

  // Global MCP configurations.
  await scanJsonMcp(join(homeDir, ".claude.json"), "global", "~/.claude.json", "claude-json");
  await scanJsonMcp(join(homeDir, ".cursor", "mcp.json"), "global", "~/.cursor/mcp.json", "cursor-json");
  await scanCodexMcp(join(homeDir, ".codex", "config.toml"), "global", "~/.codex/config.toml");

  return result;
}
