import { type Command, Option } from "commander";
import { ConfigError } from "../core/config.js";
import { activeMcpConfig, editMcpServer, listMcpServers } from "../core/mcp.js";
import { getMcpPreset, MCP_PRESETS } from "../core/mcp-presets.js";
import { testMcpServers } from "../core/mcp-test.js";
import { resolveContext, type ContextOptions } from "../core/sync.js";
import { card, pc, tree } from "../utils/ui.js";

interface Options extends ContextOptions {
  json?: boolean;
}

interface AddOptions extends Options {
  command?: string;
  args?: string[];
  argsJson?: string;
  env: string[];
  force?: boolean;
}

function parseArgsOption(raw: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ConfigError("Invalid --args value.");
  }
  if (!Array.isArray(parsed) || !parsed.every((entry): entry is string => typeof entry === "string")) {
    throw new ConfigError("Invalid --args value.");
  }
  return parsed;
}

function collectValues(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function common(command: Command) {
  return command.option("--dir <path>", "Workspace root").option("--home <path>", "Codex home directory")
    .option("--json", "Write one JSON document");
}

function readable(command: Command) {
  return common(command).option("--profile <name>", "Use a named configuration profile");
}

function printEdit({ action, name, sync }: Awaited<ReturnType<typeof editMcpServer>>, json?: boolean, archived = false) {
  const summary = { action, name, archived, changed: sync.changed, backups: sync.backups.length };
  if (json) return console.log(JSON.stringify(summary));
  console.log(card("MCP server " + action, name));
  if (archived) console.log(pc.yellow("Archived package. Review it before granting access."));
  if (sync.changed) console.log(tree(sync));
  console.log(pc.green("ok") + ` Synced ${sync.changed} file(s), ${sync.backups.length} backup(s).`);
}

function addOptions(command: Command, legacy = false) {
  const description = "Executable for a custom stdio server";
  if (legacy) command.requiredOption("--command <cmd>", description);
  else command.option("--command <cmd>", description);
  common(command)
    .option("--args <args...>", "Arguments for a custom server, including flags such as -y")
    .addOption(new Option("--args-json <json>").hideHelp())
    .option("--env <KEY=VALUE>", "Environment variable mapping (repeatable)", collectValues, [])
    .option("--force", "Replace an existing server")
    .action(async (name: string, options: AddOptions) => {
      const preset = options.command === undefined ? getMcpPreset(name) : undefined;
      const args = options.argsJson ? parseArgsOption(options.argsJson) : options.args;
      if (preset && args) throw new ConfigError("Use --command to supply custom arguments.");
      const result = await editMcpServer(resolveContext(options), name, {
        command: options.command ?? "npx", args: args ?? preset?.args,
        env: [...(preset?.env ?? []), ...options.env], force: options.force,
      });
      printEdit(result, options.json, preset?.archived);
    });
}

export function registerMcpCommands(program: Command) {
  const group = program.command("mcp").description("Manage and test MCP servers");
  const legacy = program.command("add").description("Register a custom MCP server");
  addOptions(legacy.command("mcp <name>").description("Register a stdio command and sync"), true);
  addOptions(group.command("add <name>").description("Install an MCP preset or custom command and sync")
    .addHelpText("after", "\nPresets: " + MCP_PRESETS.join(", ")));

  common(group.command("remove <name>").description("Remove a base server and sync"))
    .action(async (name: string, options: Options) => {
      printEdit(await editMcpServer(resolveContext(options), name), options.json);
    });

  readable(group.command("list").description("List MCP servers without connecting"))
    .option("--presets", "Show the built-in registry without loading a workspace")
    .action(async (options: Options & { presets?: boolean }) => {
      if (options.presets) {
        const presets = MCP_PRESETS.map(getMcpPreset);
        if (options.json) return console.log(JSON.stringify({ presets }));
        console.log(card("MCP presets", presets.length + " available"));
        for (const preset of presets) console.log(pc.cyan(preset.name.padEnd(22)) +
          (preset.archived ? pc.yellow("archived") : "available"));
        return;
      }
      const servers = listMcpServers(await activeMcpConfig(resolveContext(options)));
      const enabled = servers.filter(item => item.enabled).length;
      if (options.json) return console.log(JSON.stringify({ enabled, servers }));
      console.log(card("MCP servers", `${enabled} of ${servers.length} enabled`));
      if (!servers.length) console.log("Run dot-agents mcp list --presets to get started.");
      for (const item of servers) console.log(pc.cyan(item.name.padEnd(22)) + item.transport.padEnd(9) +
        (item.enabled ? pc.green("enabled ") : pc.dim("disabled")) + "  " + item.requiredEnv.join(", "));
    });

  readable(group.command("test [name]").description("Start trusted servers and check initialize and tools/list"))
    .option("--timeout <ms>", "Total deadline per server in milliseconds", "10000")
    .action(async (name: string | undefined, options: Options & { timeout: string }) => {
      const report = await testMcpServers(resolveContext(options), { name, timeoutMs: Number(options.timeout) });
      if (!report.healthy) process.exitCode = 1;
      if (options.json) return console.log(JSON.stringify(report));
      const passed = report.servers.filter(item => item.ok).length;
      console.log(card("MCP test", `${passed} of ${report.tested} passed`));
      if (!report.tested) return console.log("No enabled MCP servers.");
      const width = report.servers.reduce((size, row) => Math.max(size, row.name.length + 2), 16);
      console.log(pc.bold("Server".padEnd(width) + "Status   Latency  Protocol    Tools"));
      for (const row of report.servers) {
        console.log(row.name.padEnd(width) + (row.ok ? pc.green("ok  ") : pc.red("fail")) +
          (row.latencyMs + " ms").padStart(12) + "  " + (row.protocolVersion ?? "-").padEnd(12) +
          (row.toolCount ?? "-"));
        if (row.error) console.log("  " + pc.yellow(row.error));
      }
    });
}
