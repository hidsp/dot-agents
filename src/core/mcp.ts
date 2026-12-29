import { prepareMcpServer, type AddMcpOptions } from "./add-mcp.js";
import { ConfigError, loadConfig, saveConfig } from "./config.js";
import { resolveProfile } from "./profiles.js";
import { collectServerEnvReferences, type AgentsConfig } from "./schema.js";
import { applySyncPlan, planFromConfig, type ProjectContext } from "./sync.js";

export async function activeMcpConfig(context: ProjectContext) {
  const { config } = await loadConfig(context.root);
  return (context.profile ? resolveProfile(config, context.profile) : config).mcp;
}

export function listMcpServers(mcp: AgentsConfig["mcp"]) {
  return Object.entries(mcp.servers).sort(([a], [b]) => a.localeCompare(b)).map(([name, server]) => ({
    name, transport: server.transport, enabled: mcp.enabled !== false && server.enabled,
    requiredEnv: collectServerEnvReferences(server),
  }));
}

export async function editMcpServer(
  context: ProjectContext, name: string, addition?: Omit<AddMcpOptions, "root" | "name">,
) {
  if (context.profile) throw new ConfigError("Edit servers in the base configuration.");
  const { config } = await loadConfig(context.root);
  let next = config;
  let action: "added" | "updated" | "removed";
  if (addition) {
    const change = prepareMcpServer(config, { ...addition, name, root: context.root });
    next = change.config;
    action = change.replaced ? "updated" : "added";
  } else {
    if (!Object.hasOwn(config.mcp.servers, name)) throw new ConfigError("MCP server is not registered.");
    delete next.mcp.servers[name];
    action = "removed";
  }

  // Catch broken inherited patches and invalid output files before changing the source.
  for (const profile of Object.keys(next.profiles ?? {})) {
    if (Object.hasOwn(next.profiles?.[profile]?.mcp?.servers ?? {}, name)) {
      try {
        resolveProfile(next, profile);
      } catch {
        throw new ConfigError(`Edit the dependent MCP override in profile "${profile}" first.`);
      }
    }
  }
  const plan = await planFromConfig(context, next);
  await saveConfig(context.root, next);
  const sync = await applySyncPlan(plan);
  return { action, name, sync };
}
