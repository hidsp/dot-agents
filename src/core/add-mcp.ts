import { saveConfig, ConfigError, loadConfig } from "./config.js";
import {
  ENV_NAME_PATTERN,
  MCP_NAME_PATTERN,
  McpServerSchema,
  type AgentsConfig,
} from "./schema.js";

export interface AddMcpOptions {
  root: string;
  name: string;
  command: string;
  args?: readonly string[];
  env?: readonly string[];
  force?: boolean;
}

export interface AddMcpResult {
  config: AgentsConfig;
  configPath: string;
  replaced: boolean;
}

export function parseEnvAssignments(values: readonly string[]): Record<string, string> {
  const env: Record<string, string> = {};
  for (const assignment of values) {
    const separator = assignment.indexOf("=");
    if (separator <= 0) {
      throw new ConfigError("Invalid --env value. Expected KEY=VALUE, for example GITHUB_TOKEN=${GITHUB_TOKEN}.");
    }
    const key = assignment.slice(0, separator);
    const value = assignment.slice(separator + 1);
    if (!ENV_NAME_PATTERN.test(key)) {
      throw new ConfigError("Invalid --env variable name. Use letters, digits, and underscores, starting with a letter or underscore.");
    }
    env[key] = value;
  }
  return env;
}

export function prepareMcpServer(config: AgentsConfig, options: AddMcpOptions) {
  if (!MCP_NAME_PATTERN.test(options.name)) {
    throw new ConfigError(
      'Invalid MCP server name. Use letters, digits, dots, dashes, or underscores, starting with a letter or digit.',
    );
  }
  if (options.command.trim() === "") {
    throw new ConfigError("MCP server command cannot be empty.");
  }

  const exists = Object.prototype.hasOwnProperty.call(config.mcp.servers, options.name);
  if (exists && !options.force) {
    throw new ConfigError(
      `MCP server "${options.name}" already exists in .agents/config.toml. Use --force to replace it.`,
    );
  }

  const server = McpServerSchema.parse({
    transport: "stdio",
    command: options.command,
    args: [...(options.args ?? [])],
    env: parseEnvAssignments(options.env ?? []),
  });

  const merged = { ...config.mcp.servers, [options.name]: server };
  const sortedServers: AgentsConfig["mcp"]["servers"] = {};
  for (const name of Object.keys(merged).sort((left, right) => left.localeCompare(right))) {
    const entry = merged[name];
    if (entry !== undefined) {
      sortedServers[name] = entry;
    }
  }

  const nextConfig: AgentsConfig = {
    ...config,
    mcp: { servers: sortedServers },
  };
  return { config: nextConfig, replaced: exists };
}

export async function addMcpServer(options: AddMcpOptions): Promise<AddMcpResult> {
  const { config } = await loadConfig(options.root);
  const next = prepareMcpServer(config, options);
  return { ...next, configPath: await saveConfig(options.root, next.config) };
}
