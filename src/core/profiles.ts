import { lstat, mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicWriteFile, isErrnoException, readFileIfExists } from "../utils/fs.js";
import type { LoadedRule } from "./compiler.js";
import {
  AGENTS_DIR, PROFILES_DIR, ConfigError, formatZodError, loadConfig, parseConfig, serializeConfig,
} from "./config.js";
import {
  MCP_TARGETS, McpServerSchema, ProfileNameSchema, type AgentsConfig, type McpServer, type TargetName,
} from "./schema.js";

function checkName(name: string): void {
  if (!ProfileNameSchema.safeParse(name).success) {
    throw new ConfigError("Invalid profile name. Use 1-64 letters, digits, underscores or dashes, starting with a letter or digit. Avoid reserved names.");
  }
}

export function resolveProfile(base: AgentsConfig, name: string): AgentsConfig {
  checkName(name);
  const profile = base.profiles?.[name];
  if (!profile) throw new ConfigError(`Unknown profile "${name}". Run "dot-agents profile list".`);

  const targets = profile.targets ?? base.project.targets;
  const servers = { ...base.mcp.servers };
  for (const [key, patch] of Object.entries(profile.mcp?.servers ?? {})) {
    const current = Object.hasOwn(servers, key) ? servers[key] : undefined;
    // Do not carry stdio options into a network transport or vice versa.
    const changed = current !== undefined && patch.transport !== undefined && patch.transport !== current.transport;
    const inherited: Partial<McpServer> | undefined = changed
      ? { enabled: current.enabled, targets: current.targets, description: current.description }
      : current;
    const parsed = McpServerSchema.safeParse({
      ...inherited,
      ...patch,
      env: { ...inherited?.env, ...patch.env },
      headers: { ...inherited?.headers, ...patch.headers },
    });
    if (!parsed.success) {
      throw new ConfigError(`Invalid profiles.${name}.mcp.servers.${key}: ${formatZodError(parsed.error)}`);
    }
    servers[key] = parsed.data;
  }

  // Scope diagnostics and counts to the same servers the selected targets can use.
  for (const [key, server] of Object.entries(servers)) {
    const supported = server.targets ?? MCP_TARGETS;
    if (!supported.some((target) => targets.includes(target))) delete servers[key];
  }
  return {
    ...base,
    project: { ...base.project, targets: [...targets] },
    mcp: { ...base.mcp, ...profile.mcp, servers },
  };
}

async function profileDirectory(root: string, name: string): Promise<string> {
  checkName(name);
  let directory = root;
  for (const part of [AGENTS_DIR, PROFILES_DIR, name]) {
    directory = join(directory, part);
    try {
      if (!(await lstat(directory)).isDirectory()) {
        throw new ConfigError("Profile directories must be real directories, without symbolic links.");
      }
    } catch (error) {
      if (!isErrnoException(error, "ENOENT")) throw error;
    }
  }
  return directory;
}

async function ruleNames(directory: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (isErrnoException(error, "ENOENT")) return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isFile() && !entry.name.startsWith(".") && /\.md$/i.test(entry.name))
    .map((entry) => entry.name).sort();
}

export async function loadProfileRules(root: string, profile: string): Promise<LoadedRule[]> {
  const directory = await profileDirectory(root, profile);
  const names = await ruleNames(directory);
  const rules: LoadedRule[] = [];
  for (const name of names) {
    const content = await readFile(join(directory, name), "utf8");
    rules.push({ name, relativePath: name, profile, content });
  }
  return rules;
}

export interface ProfileSummary {
  name: string;
  targets: TargetName[];
  extraRules: number;
}

export async function listProfiles(root: string): Promise<ProfileSummary[]> {
  const { config } = await loadConfig(root);
  const summaries: ProfileSummary[] = [];
  for (const [name, profile] of Object.entries(config.profiles ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
    const rules = await ruleNames(await profileDirectory(root, name));
    summaries.push({ name, targets: profile.targets ?? config.project.targets, extraRules: rules.length });
  }
  return summaries;
}

export async function createProfile(root: string, name: string): Promise<void> {
  const directory = await profileDirectory(root, name);
  const { config, configPath, text } = await loadConfig(root);
  if (Object.keys(config.profiles ?? {}).some((key) => key.toLowerCase() === name.toLowerCase())) {
    throw new ConfigError(`Profile "${name}" already exists.`);
  }
  if (!(await lstat(configPath)).isFile()) throw new ConfigError("Cannot edit a linked config.toml.");
  // Preserve comments and formatting. Inline TOML tables cannot be extended by appending a section.
  let next = text + (text.endsWith("\n") ? "\n" : "\n\n") + `[profiles.${name}]\n`;
  try {
    parseConfig(next);
  } catch {
    next = serializeConfig({ ...config, profiles: { ...config.profiles, [name]: {} } });
    parseConfig(next);
  }
  await mkdir(directory, { recursive: true });
  if (await readFileIfExists(configPath) !== text) {
    throw new ConfigError("Configuration changed during profile creation. Retry the command.");
  }
  await atomicWriteFile(configPath, next);
}
