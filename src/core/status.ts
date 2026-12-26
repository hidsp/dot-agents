import type { TargetName } from "./schema.js";
import { planSync, type ProjectContext } from "./sync.js";

export interface StatusReport {
  rules: number;
  skills: number;
  servers: number;
  enabledServers: number;
  targets: { target: TargetName; synced: boolean }[];
}

export async function runStatus(context: ProjectContext): Promise<StatusReport> {
  const plan = await planSync(context);
  const servers = Object.values(plan.config.mcp.servers);
  return {
    rules: plan.ruleCount,
    skills: plan.skillCount,
    servers: servers.length,
    enabledServers: plan.config.mcp.enabled === false ? 0 : servers.filter((server) => server.enabled).length,
    targets: plan.config.project.targets.map((target) => ({
      target,
      synced: plan.files.every((file) => file.file.target !== target || file.action === "unchanged"),
    })),
  };
}
