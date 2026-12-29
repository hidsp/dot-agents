import { join } from "node:path";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import type { z } from "zod";
import { atomicWriteFile, readFileIfExists } from "../utils/fs.js";
import { ConfigSchema, type AgentsConfig, type McpServer } from "./schema.js";

export const AGENTS_DIR = ".agents";
export const CONFIG_FILE = "config.toml";
export const RULES_DIR = "rules";
export const SKILLS_DIR = "skills";
export const PROFILES_DIR = "profiles";
export const MANIFEST_FILE = ".manifest.json";
export const BACKUP_DIR = ".backup";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.map(String).join(".") : "config";
      return `${path}: ${issue.message}`;
    })
    .join("; ");
}

export function parseConfig(text: string, source = ".agents/config.toml"): AgentsConfig {
  let raw: unknown;
  try {
    raw = parseToml(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`Invalid TOML in ${source}: ${detail}`);
  }

  return validateConfig(raw, source);
}

export function validateConfig(raw: unknown, source = "config"): AgentsConfig {
  const result = ConfigSchema.safeParse(raw);
  if (!result.success) {
    throw new ConfigError(`Invalid configuration in ${source}: ${formatZodError(result.error)}`);
  }
  return result.data;
}

function serializeServer(server: McpServer): Record<string, unknown> {
  const output: Record<string, unknown> = {};

  if (server.transport === "stdio") {
    if (server.command !== undefined) {
      output.command = server.command;
    }
    if (server.args.length > 0) {
      output.args = [...server.args];
    }
    if (Object.keys(server.env).length > 0) {
      output.env = { ...server.env };
    }
    if (server.cwd !== undefined) {
      output.cwd = server.cwd;
    }
  } else {
    output.transport = server.transport;
    if (server.url !== undefined) {
      output.url = server.url;
    }
    if (Object.keys(server.headers).length > 0) {
      output.headers = { ...server.headers };
    }
  }

  if (server.description !== undefined) {
    output.description = server.description;
  }
  if (!server.enabled) {
    output.enabled = false;
  }
  if (server.targets !== undefined) {
    output.targets = [...server.targets];
  }
  return output;
}

export function serializeConfig(config: AgentsConfig): string {
  const project: Record<string, unknown> = {};
  if (config.project.name !== undefined) {
    project.name = config.project.name;
  }
  project.targets = [...config.project.targets];

  const document: Record<string, unknown> = {
    version: config.version,
    project,
    rules: { files: [...config.rules.files] },
    skills: { enabled: config.skills.enabled },
    sync: { header: config.sync.header, backup: config.sync.backup },
  };

  if (config.profiles !== undefined) document.profiles = config.profiles;

  const serverNames = Object.keys(config.mcp.servers).sort();
  if (serverNames.length > 0 || config.mcp.enabled !== undefined) {
    const servers: Record<string, unknown> = {};
    for (const name of serverNames) {
      const server = config.mcp.servers[name];
      if (server !== undefined) {
        servers[name] = serializeServer(server);
      }
    }
    document.mcp = config.mcp.enabled === undefined ? { servers } : { enabled: config.mcp.enabled, servers };
  }

  return `${stringifyToml(document).trimEnd()}\n`;
}

export interface LoadedConfig {
  config: AgentsConfig;
  configPath: string;
  text: string;
}

export function getConfigPath(root: string): string {
  return join(root, AGENTS_DIR, CONFIG_FILE);
}

export async function loadConfig(root: string): Promise<LoadedConfig> {
  const configPath = getConfigPath(root);
  const text = await readFileIfExists(configPath);
  if (text === null) {
    throw new ConfigError(
      `No .agents/config.toml found in ${root}. Run "dot-agents init" to create one.`,
    );
  }
  return { config: parseConfig(text, configPath), configPath, text };
}

export async function saveConfig(root: string, config: AgentsConfig): Promise<string> {
  const configPath = getConfigPath(root);
  await atomicWriteFile(configPath, serializeConfig(config));
  return configPath;
}
