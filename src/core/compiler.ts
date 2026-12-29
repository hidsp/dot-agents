import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { isMap, isScalar, isSeq, parseDocument, parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { generatedComment, toPosixPath } from "../utils/fs.js";
import type { AgentsConfig, McpServer, McpTarget, RuleTarget, TargetName } from "./schema.js";

export const CLAUDE_MARKDOWN = "CLAUDE.md";
export const CODEX_MARKDOWN = "AGENTS.md";
export const CURSOR_RULE = ".cursor/rules/dot-agents.mdc";
export const CURSOR_MCP = ".cursor/mcp.json";
export const CLAUDE_MCP = ".mcp.json";
export const CODEX_CONFIG = ".codex/config.toml";

export const RULE_PATHS: Record<RuleTarget, string> = {
  windsurf: ".windsurfrules",
  cline: ".clinerules",
  copilot: ".github/copilot-instructions.md",
  antigravity: ".agent/rules/dot-agents.md",
  aider: "CONVENTIONS.md",
  roo: ".roo/rules/dot-agents.md",
  continue: ".continue/rules/dot-agents.md",
  zed: ".rules",
  amazonq: ".amazonq/rules/dot-agents.md",
};

export const SKILL_DIRS = {
  claude: ".claude/commands",
  antigravity: ".agent/workflows",
  roo: ".roo/commands",
} as const;
export const AIDER_CONFIG = ".aider.conf.yml";
export const EXTRA_MCP = {
  antigravity: ".agent/mcp_config.json",
  roo: ".roo/mcp.json",
  continue: ".continue/mcpServers/dot-agents.yaml",
} as const;

export const CURSOR_FRONTMATTER = [
  "---",
  "description: Project rules managed by dot-agents",
  "alwaysApply: true",
  "---",
].join("\n");

export type CompiledFileKind = "markdown" | "mdc" | "json" | "toml" | "yaml";

export interface CompiledFile {
  target: TargetName;
  scope: "project" | "home";
  relativePath: string;
  displayPath: string;
  kind: CompiledFileKind;
  content: string;
}

export interface LoadedRule {
  profile?: string;
  name: string;
  relativePath: string;
  content: string;
}

export interface LoadedSkill {
  name: string;
  relativePath: string;
  content: string;
}

export interface CompileInput {
  config: AgentsConfig;
  rules: readonly LoadedRule[];
  skills: readonly LoadedSkill[];
}

export type CodexServerConfig = Record<string, unknown>;

export interface CodexCompilation {
  file: CompiledFile;
  servers: Record<string, CodexServerConfig>;
}

export interface CodexMergeResult {
  content: string | null;
  changed: boolean;
}

export class CompileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CompileError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// smol-toml returns null-prototype objects, so structured comparison must
// ignore prototypes and compare own keys and array items directly.
function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    return left.every((entry, index) => deepEqual(entry, right[index]));
  }
  if (!isRecord(left) || !isRecord(right)) {
    return false;
  }
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) {
    return false;
  }
  return leftKeys.every(
    (key) => Object.prototype.hasOwnProperty.call(right, key) && deepEqual(left[key], right[key]),
  );
}

function projectFile(
  target: TargetName,
  relativePath: string,
  kind: CompiledFileKind,
  content: string,
): CompiledFile {
  const normalized = toPosixPath(relativePath);
  return {
    target,
    scope: "project",
    relativePath: normalized,
    displayPath: normalized,
    kind,
    content,
  };
}

function selectServers(config: AgentsConfig, target: McpTarget): Array<[string, McpServer]> {
  return Object.entries(config.mcp.servers)
    .filter(([, server]) => server.enabled && (server.targets === undefined || server.targets.includes(target)))
    .sort(([left], [right]) => left.localeCompare(right));
}

function requireCommand(name: string, server: McpServer): string {
  if (server.command === undefined) {
    throw new CompileError(`MCP server "${name}" is missing a command.`);
  }
  return server.command;
}

function requireUrl(name: string, server: McpServer): string {
  if (server.url === undefined) {
    throw new CompileError(`MCP server "${name}" is missing a url.`);
  }
  return server.url;
}

function claudeServer(name: string, server: McpServer): Record<string, unknown> {
  if (server.transport === "stdio") {
    const output: Record<string, unknown> = {
      type: "stdio",
      command: requireCommand(name, server),
      args: [...server.args],
    };
    if (Object.keys(server.env).length > 0) {
      output.env = { ...server.env };
    }
    if (server.cwd !== undefined) {
      output.cwd = server.cwd;
    }
    return output;
  }

  const output: Record<string, unknown> = {
    type: server.transport,
    url: requireUrl(name, server),
  };
  if (Object.keys(server.headers).length > 0) {
    output.headers = { ...server.headers };
  }
  return output;
}

function cursorServer(name: string, server: McpServer): Record<string, unknown> {
  if (server.transport === "stdio") {
    const output: Record<string, unknown> = {
      command: requireCommand(name, server),
      args: [...server.args],
    };
    if (Object.keys(server.env).length > 0) {
      output.env = { ...server.env };
    }
    if (server.cwd !== undefined) {
      output.cwd = server.cwd;
    }
    return output;
  }

  const output: Record<string, unknown> = {
    url: requireUrl(name, server),
  };
  if (Object.keys(server.headers).length > 0) {
    output.headers = { ...server.headers };
  }
  return output;
}

function codexServer(name: string, server: McpServer): CodexServerConfig {
  if (server.transport === "stdio") {
    const output: CodexServerConfig = { command: requireCommand(name, server) };
    if (server.args.length > 0) {
      output.args = [...server.args];
    }
    if (Object.keys(server.env).length > 0) {
      output.env = { ...server.env };
    }
    if (server.cwd !== undefined) {
      output.cwd = server.cwd;
    }
    return output;
  }

  const output: CodexServerConfig = { url: requireUrl(name, server) };
  if (Object.keys(server.headers).length > 0) {
    output.http_headers = { ...server.headers };
  }
  return output;
}

function buildJsonMcpConfig(
  config: AgentsConfig,
  target: "claude" | "cursor",
): string {
  const servers: Record<string, unknown> = {};
  for (const [name, server] of selectServers(config, target)) {
    servers[name] = target === "claude" ? claudeServer(name, server) : cursorServer(name, server);
  }
  return `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`;
}

function renderRulesBody(rules: readonly LoadedRule[]): string {
  if (rules.length === 0) {
    return "<!-- No rules found. Add Markdown files to .agents/rules and run dot-agents sync. -->";
  }
  return rules
    .map((rule) => {
      const directory = rule.profile === undefined ? "rules" : "profiles/" + rule.profile;
      const source = directory + "/" + toPosixPath(rule.relativePath);
      return `<!-- source: .agents/${source} -->\n\n${rule.content.trim()}`;
    })
    .join("\n\n");
}

function composeRulesDocument(
  input: CompileInput,
  frontmatter?: string,
): string {
  const parts: string[] = [];
  if (frontmatter !== undefined) {
    parts.push(frontmatter);
  }
  if (input.config.sync.header) {
    parts.push(generatedComment());
  }
  parts.push(renderRulesBody(input.rules));
  return `${parts.join("\n\n")}\n`;
}

interface ParsedSkill {
  attributes: Record<string, unknown>;
  body: string;
}

function parseSkillDocument(content: string): ParsedSkill {
  content = content.replace(/^\uFEFF/, "");
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(content);
  if (match === null) {
    return { attributes: {}, body: content.trim() };
  }
  try {
    const parsed: unknown = parseYaml(match[1] ?? "");
    if (isRecord(parsed)) {
      return { attributes: parsed, body: content.slice(match[0].length).trim() };
    }
  } catch {
    // Invalid frontmatter is treated as ordinary Markdown content.
  }
  return { attributes: {}, body: content.trim() };
}

function deriveDescription(body: string, name: string): string {
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("#") || line.startsWith("```")) {
      continue;
    }
    const plain = line
      .replace(/^[>\-*+\s]+/, "")
      .replace(/^\d+\.\s+/, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[`*_]/g, "")
      .trim();
    if (plain !== "") {
      return plain.length > 160 ? `${plain.slice(0, 157)}...` : plain;
    }
  }
  return `Run the ${name} skill`;
}

type SkillTarget = keyof typeof SKILL_DIRS | "cursor";

export function skillOutputPath(target: SkillTarget, name: string): string {
  return target === "cursor" ? `.cursor/rules/skill-${name}.mdc` : `${SKILL_DIRS[target]}/${name}.md`;
}

function textList(value: unknown, separator: string): string {
  if (typeof value === "string") return value.trim();
  if (!Array.isArray(value)) return "";
  return value.filter((item): item is string => typeof item === "string")
    .map(item => item.trim()).filter(Boolean).join(separator);
}

function compileSkillCommand(input: CompileInput, skill: LoadedSkill, target: SkillTarget): CompiledFile {
  const { attributes, body } = parseSkillDocument(skill.content);
  const description = textList(attributes.description, " ") || deriveDescription(body, skill.name);
  const hint = textList(attributes["argument-hint"], " ") || textList(attributes.arguments, " ");
  const frontmatter: Record<string, unknown> = { description };
  if (target === "cursor") {
    const globs = textList(attributes.globs, ", ");
    if (globs) frontmatter.globs = globs;
    // A missing flag must not silently inject a skill into every conversation.
    frontmatter.alwaysApply = attributes.alwaysApply === true;
  } else if (target === "claude" || target === "roo") {
    if (hint) frontmatter["argument-hint"] = hint;
    if (target === "claude") {
      // Preserve Claude-specific fields from imported slash commands.
      for (const [key, value] of Object.entries(attributes)) {
        if (!["name", "description", "arguments", "argument-hint", "globs", "alwaysApply", "__proto__"].includes(key)) {
          frontmatter[key] = value;
        }
      }
    }
  }

  const yaml = stringifyYaml(frontmatter, { lineWidth: 0 }).trimEnd();
  const parts = [`---\n${yaml}\n---`];
  if (input.config.sync.header) parts.push(generatedComment());
  parts.push(`<!-- source: .agents/skills/${toPosixPath(skill.relativePath)} -->`);
  if (hint && (target === "cursor" || target === "antigravity")) parts.push("Arguments: " + hint);
  if (body) parts.push(body);
  return projectFile(target, skillOutputPath(target, skill.name), target === "cursor" ? "mdc" : "markdown",
    parts.join("\n\n") + "\n");
}

export function compileProjectRule(input: CompileInput, target: RuleTarget): CompiledFile {
  return projectFile(target, RULE_PATHS[target], "markdown", composeRulesDocument(input));
}

// Aider owns the rest of this document. Keep unrelated options and existing read entries.
export function mergeAiderConfig(existing: string | null): string {
  const document = parseDocument(existing ?? "");
  if (document.errors.length || (document.contents !== null && !isMap(document.contents))) {
    throw new CompileError("Cannot merge .aider.conf.yml. Expected a valid YAML mapping.");
  }
  const node = document.get("read");
  const read: unknown = isSeq(node) ? node.items.map((item) => isScalar(item) ? item.value : item) : node;
  const values: unknown[] = read === undefined ? [] : Array.isArray(read) ? read : [read];
  if (!values.every((value) => typeof value === "string")) {
    throw new CompileError("Aider read must be a path or a list of paths.");
  }
  if (existing !== null && values.includes(RULE_PATHS.aider)) return existing;
  document.set("read", [...values, RULE_PATHS.aider]);
  return document.toString({ lineWidth: 0 });
}

function extraMcp(input: CompileInput, target: keyof typeof EXTRA_MCP): CompiledFile {
  const entries = selectServers(input.config, target);
  if (target === "continue") {
    const mcpServers = entries.map(([name, server]) => ({
      name, ...cursorServer(name, server),
      type: server.transport === "http" ? "streamable-http" : server.transport,
    }));
    // The Continue document version is stable across CLI patch releases.
    const content = stringifyYaml({ name: "dot-agents", version: "1.4.0", schema: "v1", mcpServers });
    return projectFile(target, EXTRA_MCP[target], "yaml", content);
  }
  const mcpServers = Object.fromEntries(entries.map(([name, server]) => {
    const spec = cursorServer(name, server);
    if (target === "roo") {
      spec.type = server.transport === "http" ? "streamable-http" : server.transport;
    } else if (server.transport === "http") {
      spec.serverUrl = spec.url;
      delete spec.url;
    }
    return [name, spec];
  }));
  return projectFile(target, EXTRA_MCP[target], "json", JSON.stringify({ mcpServers }, null, 2) + "\n");
}

export function compileProjectTarget(
  input: CompileInput, target: RuleTarget, aiderConfig: string | null = null,
): CompiledFile[] {
  const files = [compileProjectRule(input, target)];
  if (target === "aider") {
    files.push(projectFile(target, AIDER_CONFIG, "yaml", mergeAiderConfig(aiderConfig)));
  }
  if ((target === "antigravity" || target === "roo") && input.config.skills.enabled) {
    for (const skill of input.skills) files.push(compileSkillCommand(input, skill, target));
  }
  if ((target === "antigravity" || target === "roo" || target === "continue") && input.config.mcp.enabled !== false) {
    files.push(extraMcp(input, target));
  }
  return files;
}

export function compileClaude(input: CompileInput): CompiledFile[] {
  const files: CompiledFile[] = [
    projectFile("claude", CLAUDE_MARKDOWN, "markdown", composeRulesDocument(input)),
  ];
  if (input.config.mcp.enabled !== false) {
    files.push(projectFile("claude", CLAUDE_MCP, "json", buildJsonMcpConfig(input.config, "claude")));
  }

  if (input.config.skills.enabled) {
    const skills = [...input.skills].sort((left, right) => left.name.localeCompare(right.name));
    for (const skill of skills) {
      files.push(compileSkillCommand(input, skill, "claude"));
    }
  }
  return files;
}

export function compileCursor(input: CompileInput): CompiledFile[] {
  const files = [
    projectFile(
      "cursor",
      CURSOR_RULE,
      "mdc",
      composeRulesDocument(input, CURSOR_FRONTMATTER),
    ),
  ];
  if (input.config.mcp.enabled !== false) {
    files.push(projectFile("cursor", CURSOR_MCP, "json", buildJsonMcpConfig(input.config, "cursor")));
  }
  if (input.config.skills.enabled) {
    for (const skill of input.skills) files.push(compileSkillCommand(input, skill, "cursor"));
  }
  return files;
}

export function compileCodex(input: CompileInput): CodexCompilation {
  const servers: Record<string, CodexServerConfig> = {};
  for (const [name, server] of selectServers(input.config, "codex")) {
    servers[name] = codexServer(name, server);
  }
  return {
    file: projectFile("codex", CODEX_MARKDOWN, "markdown", composeRulesDocument(input)),
    servers,
  };
}

export function mergeCodexConfig(
  existingText: string | null,
  servers: Readonly<Record<string, CodexServerConfig>>,
  managedNames: readonly string[],
  unowned: string[] = [],
): CodexMergeResult {
  let document: Record<string, unknown> = {};
  if (existingText !== null) {
    let parsed: unknown;
    try {
      parsed = parseToml(existingText);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new CompileError(
        `Cannot merge ~/.codex/config.toml because it is not valid TOML (${detail}). Fix or remove the file, then run sync again.`,
      );
    }
    if (!isRecord(parsed)) {
      throw new CompileError("Cannot merge ~/.codex/config.toml because its root is not a TOML table.");
    }
    document = parsed;
  }

  const existingServersRaw = document.mcp_servers;
  if (existingServersRaw !== undefined && !isRecord(existingServersRaw)) {
    throw new CompileError('Cannot merge ~/.codex/config.toml because "mcp_servers" is not a TOML table.');
  }

  const before: Record<string, unknown> = { ...(existingServersRaw ?? {}) };
  const after: Record<string, unknown> = { ...before };

  for (const name of managedNames) {
    if (!Object.prototype.hasOwnProperty.call(servers, name)) {
      delete after[name];
    }
  }
  for (const [name, entry] of Object.entries(servers)) {
    if (Object.hasOwn(before, name) && !managedNames.includes(name)) {
      if (!deepEqual(before[name], entry)) throw new CompileError("Unmanaged Codex server conflict: " + name);
      unowned.push(name);
    }
    after[name] = entry;
  }

  if (deepEqual(before, after)) {
    return { content: existingText, changed: false };
  }

  if (Object.keys(after).length === 0) {
    delete document.mcp_servers;
  } else {
    document.mcp_servers = after;
  }

  return { content: `${stringifyToml(document).trimEnd()}\n`, changed: true };
}
