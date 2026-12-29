import process from "node:process";
import {
  cancel,
  confirm,
  select,
  isCancel,
  log,
  multiselect,
  note,
} from "@clack/prompts";
import { Command, Option } from "commander";
import { TARGETS, type TargetName } from "./core/schema.js";
import { card, diffJson, pc, printDiff, printSyncResult, readVersion, tty } from "./utils/ui.js";
import { addMcpServer } from "./core/add-mcp.js";
import { completionScript, SHELLS, type Shell } from "./completion.js";
import { PRESETS, type Preset } from "./core/presets.js";
import { ConfigError } from "./core/config.js";
import { runDoctor, type DoctorReport } from "./core/doctor.js";
import {
  InitCancelledError,
  runInit,
  type InitPrompter,
  type InitResult,
} from "./core/init.js";
import { runInstall, runUpdate, type PackResult } from "./core/packs.js";
import { createProfile, listProfiles } from "./core/profiles.js";
import { runStatus, type StatusReport } from "./core/status.js";
import type { ScanResult } from "./core/scanner.js";
import {
  targetLabel,
  resolveContext,
  runSync,
  watchWorkspace,
  type ProjectContext,
} from "./core/sync.js";
import { normalizeAddMcpArgv } from "./utils/argv.js";

const clackPrompter: InitPrompter = {
  async selectPreset(initial) {
    const choice = await select<Preset | "custom">({
      message: "Choose a setup",
      initialValue: initial ?? "team",
      options: [
        { value: "minimal", label: "Minimal", hint: "Project rules" },
        { value: "team", label: "Team", hint: "Rules, skills and CI" },
        { value: "full", label: "Full", hint: "Team plus MCP servers" },
        { value: "custom", label: "Custom", hint: "Choose imports from the project and home" },
      ],
    });
    if (isCancel(choice)) throw new InitCancelledError();
    return choice;
  },

  async multiselect(params) {
    const result = await multiselect<string>({
      message: params.message,
      options: params.options.map((option) => ({
        value: option.value,
        label: option.label,
        ...(option.hint !== undefined ? { hint: option.hint } : {}),
      })),
      initialValues: params.initialValues === undefined ? undefined : [...params.initialValues],
      required: params.required ?? false,
    });
    if (isCancel(result)) {
      throw new InitCancelledError();
    }
    return result;
  },

  async confirm(params) {
    const result = await confirm({
      message: params.message,
      initialValue: params.initialValue ?? true,
    });
    if (isCancel(result)) {
      throw new InitCancelledError();
    }
    return result;
  },
};

function printPacks(result: PackResult): void {
  if (!result.sync) {
    console.log("No remote packs installed.");
    return;
  }
  for (const pack of result.packs) {
    console.log(pc.green("ok"), pack.source, pc.dim(pack.revision), "\u00b7", pack.files.length, "file(s)");
    if (pack.servers.length) {
      console.log("MCP templates:", pack.servers.map(({ name }) => name).join(", "));
      console.log(pc.yellow("Review new templates in .agents/config.toml before enabling them."));
    }
  }
  printSyncResult(result.sync);
}

function printScanSummary(scan: ScanResult): void {
  const foundAny = scan.rules.length + scan.skills.length + scan.mcpServers.length > 0;
  if (!foundAny) {
    log.info("No existing agent configuration found. A fresh .agents setup will be created.");
  } else {
    const lines: string[] = [];
    if (scan.rules.length > 0) {
      lines.push(`${pc.bold("Rules")} (${scan.rules.length})`);
      for (const rule of scan.rules) {
        lines.push(`  ${rule.displayPath} ${pc.dim(`-> .agents/rules/${rule.suggestedName}.md`)}`);
      }
    }
    if (scan.skills.length > 0) {
      lines.push(`${pc.bold("Skills")} (${scan.skills.length})`);
      for (const skill of scan.skills) {
        lines.push(`  ${skill.displayPath} ${pc.dim(`-> .agents/skills/${skill.suggestedName}.md`)}`);
      }
    }
    if (scan.mcpSources.length > 0) {
      lines.push(`${pc.bold("MCP configs")} (${scan.mcpSources.length})`);
      for (const source of scan.mcpSources) {
        lines.push(`  ${source.displayPath} ${pc.dim(`-> ${source.serverNames.join(", ")}`)}`);
      }
    }
    note(lines.join("\n"), "Scan results");
  }

  for (const warning of scan.warnings) {
    log.warn(warning);
  }
}

function printInitResult(result: InitResult): void {
  if (result.sync) {
    printSyncResult(result.sync, "Initialized");
  } else {
    console.log(card("Initialized", ".agents/config.toml"));
    console.log(pc.yellow("!") + ' Sync skipped. Run "dot-agents sync" when you are ready.');
  }
}

function printStatus(report: StatusReport, profile?: string): void {
  console.log(card("Status", `${report.targets.length} agents`));
  if (profile) console.log("Profile: " + pc.cyan(profile));
  console.log(`Rules: ${report.rules}   Skills: ${report.skills}   MCP servers: ${report.servers} (${report.enabledServers} enabled)\n`);
  console.log(pc.bold("Target              Sync health"));
  console.log(pc.dim("\u2500".repeat(31)));
  for (const { target, synced } of report.targets) {
    const health = synced ? pc.green("\u25cf Synced") : pc.yellow("\u25cf Drifted");
    console.log(pc.cyan(targetLabel(target).padEnd(20)) + health);
  }
  if (report.targets.some(({ synced }) => !synced)) {
    console.log(pc.dim("\nRun dot-agents doctor" + (profile ? " --profile " + profile : "") + " for details."));
  }
}

function printDoctorReport(report: DoctorReport): void {
  console.log(card("Doctor", `${report.checked.files} files  ${report.checked.servers} MCP  ${report.issues.length} issues`));
  if (report.repairs) {
    const { synced, created, removed, preserved } = report.repairs;
    console.log(pc.cyan(`Synced ${synced} file(s), created ${created.length} directory entries.`));
    for (const path of removed) console.log(pc.green("Removed orphan") + " " + path);
    for (const path of preserved) console.log(pc.yellow("Preserved changed or linked output") + " " + path);
  }
  if (report.issues.length === 0) {
    console.log(
      `${pc.green("ok")} All checks passed: ${report.checked.files} generated file(s) in sync, ${report.checked.servers} MCP server(s) checked, ${report.checked.envReferences} environment reference(s) resolved.`,
    );
    return;
  }

  for (const issue of report.issues) {
    const label = issue.category === "drift" ? "drift" : issue.category === "executable" ? "path " : "env  ";
    console.log(`${pc.red("x")} ${pc.bold(label)} ${issue.message}`);
  }
  console.log(
    `${pc.red(`${report.issues.length} issue(s) found.`)} Checked ${report.checked.files} generated file(s), ${report.checked.servers} MCP server(s), and ${report.checked.envReferences} environment reference(s).`,
  );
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

interface DirectoryOptions {
  dir?: string;
  home?: string;
}

interface InitActionOptions extends DirectoryOptions {
  yes?: boolean;
  preset?: Preset;
  target?: TargetName[];
}

interface ProfileOptions extends DirectoryOptions {
  json?: boolean;
  profile?: string;
}

interface SyncActionOptions extends ProfileOptions {
  dryRun?: boolean;
  watch?: boolean;
}

interface AddMcpActionOptions extends DirectoryOptions {
  command: string;
  args?: string[];
  argsJson?: string;
  env: string[];
  force?: boolean;
}

async function watchProject(context: ProjectContext): Promise<void> {
  console.log(`${pc.bold("Watching")} .agents/ for changes. Press Ctrl+C to stop.`);
  const handle = await watchWorkspace({
    ...context,
    onSync(result, error) {
      const stamp = pc.dim(new Date().toISOString().slice(11, 19));
      if (result === null) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`${stamp} ${pc.red("error")} ${message}`);
        return;
      }
      console.log(`${stamp} ${pc.cyan("sync")}`);
      printSyncResult(result);
    },
  });

  await new Promise<void>((resolvePromise) => {
    const stop = (): void => {
      handle.close();
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      resolvePromise();
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  });
  console.log("Stopped watching.");
}

function addDirectoryOptions(command: Command): Command {
  return command
    .option("--dir <path>", "Workspace root (default: current directory)")
    .option("--home <path>", "Home directory to scan and sync (default: user home)");
}

function addProfileOptions(command: Command): Command {
  return addDirectoryOptions(command).option("--profile <name>", "Use a named configuration profile");
}

export function buildProgram(): Command {
  const program = new Command();

  program
    .configureOutput({
      outputError: (message, write) => write(message.replace(/\(Did you mean ([\w-]+)\?\)/, 'Did you mean "$1"?')),
    })
    .name("dot-agents")
    .description("One source of truth for AI coding agent rules, skills, and MCP servers.")
    .version(readVersion(), "-v, --version", "Print the version")
    .showHelpAfterError("(run with --help for usage)")
    .showSuggestionAfterError(true)
    .addHelpText(
      "after",
      [
        "",
        "Examples:",
        "  $ dot-agents init",
        "  $ dot-agents init --yes",
        "  $ dot-agents add mcp github --command npx --args -y @modelcontextprotocol/server-github",
        "  $ dot-agents sync --dry-run",
        "  $ dot-agents sync --watch",
        "  $ dot-agents profile create work",
        "  $ dot-agents sync --profile work",
        "  $ dot-agents install github:owner/repo/rules",
        "  $ dot-agents update",
        "  $ dot-agents diff",
        "  $ dot-agents status",
        "  $ dot-agents doctor --fix",
      ].join("\n"),
    );

  program.command("completion")
    .description("Print native shell completions for bash, zsh, fish, or powershell")
    .argument("<shell>", "Shell name", (value: string) => {
      const shell = SHELLS.find((name) => name === value);
      if (!shell) throw new ConfigError("Expected shell: " + SHELLS.join(", "));
      return shell;
    })
    .action((shell: Shell) => { console.log(completionScript(shell)); });

  addDirectoryOptions(
    program
      .command("init")
      .addOption(new Option("--target <agent>", "Select a target (repeatable)").choices(TARGETS)
        .argParser((value: string, previous: TargetName[] = []) => {
          const target = TARGETS.find((name) => name === value);
          if (!target) throw new ConfigError("Unknown target. Choose from " + TARGETS.join(", "));
          return [...previous, target];
        }))
      .addOption(new Option("--preset <name>", "Initialize without prompts").choices(PRESETS))
      .description("Scan existing agent configs and create a unified .agents/ directory")
      .option("--yes", "Import every discovered config without prompting"),
  )
    .addHelpText(
      "after",
      ["", "Examples:", "  $ dot-agents init", "  $ dot-agents init --yes"].join("\n"),
    )
    .action(async (options: InitActionOptions) => {
      const context = resolveContext({ dir: options.dir, home: options.home });
      const interactive = tty && process.stdin.isTTY && !options.yes && !options.preset;
      if (interactive) console.log(card("Init", "Choose a preset and agents"));
      const result = await runInit({
        root: context.root,
        homeDir: context.homeDir,
        yes: options.yes === true,
        preset: options.preset,
        targets: options.target,
        prompter: interactive ? clackPrompter : undefined,
        onScan: interactive ? printScanSummary : undefined,
      });
      if (!interactive) for (const warning of result.scan.warnings) console.error(warning);
      printInitResult(result);
    });

  const profile = program.command("profile").description("Manage named configuration profiles");
  addDirectoryOptions(profile.command("list").description("List profiles, targets, and extra rule counts"))
    .action(async (options: DirectoryOptions) => {
      const profiles = await listProfiles(resolveContext(options).root);
      if (tty) console.log(card("Profiles", profiles.length + " configured"));
      if (!profiles.length) console.log('No profiles configured. Run "dot-agents profile create <name>".');
      for (const item of profiles) {
        console.log(`${pc.cyan(item.name)}  ${item.targets.join(", ")}  (+${item.extraRules} ${item.extraRules === 1 ? "rule" : "rules"})`);
      }
    });
  addDirectoryOptions(profile.command("create <name>").description("Create a profile and its rule directory"))
    .action(async (name: string, options: DirectoryOptions) => {
      await createProfile(resolveContext(options).root, name);
      if (tty) console.log(card("Profile created", name));
      console.log(`${pc.green("+")} Created [profiles.${name}] and .agents/profiles/${name}/`);
    });

  addProfileOptions(
    program
      .command("sync")
      .description("Compile .agents/ into all configured agent outputs")
      .option("--dry-run", "Show a colored diff of planned changes without writing files")
      .option("--watch", "Watch .agents/ and re-sync whenever files change"),
  )
    .addHelpText(
      "after",
      [
        "",
        "Examples:",
        "  $ dot-agents sync",
        "  $ dot-agents sync --dry-run",
        "  $ dot-agents sync --watch",
      ].join("\n"),
    )
    .action(async (options: SyncActionOptions) => {
      if (options.dryRun === true && options.watch === true) {
        throw new ConfigError("--dry-run and --watch cannot be combined.");
      }
      const context = resolveContext(options);
      if (options.watch === true) {
        await watchProject(context);
        return;
      }
      const result = await runSync(context, { dryRun: options.dryRun === true });
      printSyncResult(result);
    });

  addDirectoryOptions(
    program.command("install <source>")
      .description("Install a pack from github:owner/repo[/path] or a direct HTTPS URL and sync"),
  ).action(async (source: string, options: DirectoryOptions) => {
    const context = resolveContext(options);
    printPacks(await runInstall(context, source));
  });

  addDirectoryOptions(
    program.command("update")
      .description("Refresh installed packs and sync the configured targets")
      .option("--frozen", "Restore the recorded revisions and verify hashes without changing the lockfile"),
  ).action(async (options: DirectoryOptions & { frozen?: boolean }) => {
    const context = resolveContext(options);
    printPacks(await runUpdate(context, { frozen: options.frozen }));
  });

  addProfileOptions(
    program.command("diff").option("--json", "Write one JSON document for automation").description("Print unified diffs without writing files. Exit 1 on drift"),
  ).action(async (options: ProfileOptions) => {
    const result = await runSync(resolveContext(options), { dryRun: true });
    if (options.json) {
      console.log(JSON.stringify(diffJson(result)));
      if (result.changed) process.exitCode = 1;
      return;
    }
    if (result.changed === 0) {
      console.log(pc.green("ok") + " Everything is in sync.");
      return;
    }
    for (const file of result.files) {
      if (file.action !== "unchanged") printDiff(file);
    }
    process.exitCode = 1;
  });

  addProfileOptions(
    program.command("status").option("--json", "Write one JSON document for automation").description("Show configured targets, source counts, and sync health"),
  ).action(async (options: ProfileOptions) => {
    const report = await runStatus(resolveContext(options));
    if (options.json) {
      console.log(JSON.stringify({ ...report, profile: options.profile ?? null, synced: report.targets.every((item) => item.synced) }));
    } else printStatus(report, options.profile);
  });

  addProfileOptions(
    program
      .command("doctor").option("--json", "Write one JSON document for automation")
      .option("--fix", "Repair drift, restore source directories, and remove unchanged orphan outputs")
      .description("Audit generated configs, MCP executables, environment variables, and drift"),
  )
    .addHelpText("after", ["", "Examples:", "  $ dot-agents doctor"].join("\n"))
    .action(async (options: ProfileOptions & { fix?: boolean }) => {
      const context = resolveContext(options);
      const report = await runDoctor({
        ...context,
        fix: options.fix,
        env: process.env,
      });
      if (options.json) {
        console.log(JSON.stringify({ ...report, profile: options.profile ?? null, healthy: !report.issues.length }));
      } else printDoctorReport(report);
      if (report.issues.length > 0) {
        process.exitCode = 1;
      }
    });

  const add = program
    .command("add")
    .description("Add a rule, skill, or MCP server to .agents/");

  addDirectoryOptions(
    add
      .command("mcp <name>")
      .description("Register an MCP server in .agents/config.toml and run sync")
      .requiredOption("--command <cmd>", "Executable that starts the MCP server")
      .option("--args <args...>", "Arguments passed to the command (flags such as -y are supported)")
      .option("--env <KEY=VALUE>", "Environment variable for the server (repeatable)", collectValues, [])
      .addOption(new Option("--args-json <json>").hideHelp())
      .option("--force", "Replace an existing MCP server with the same name"),
  )
    .addHelpText(
      "after",
      [
        "",
        "Examples:",
        "  $ dot-agents add mcp github --command npx --args -y @modelcontextprotocol/server-github",
        "  $ dot-agents add mcp github --command npx --args -y @modelcontextprotocol/server-github --env GITHUB_TOKEN='${GITHUB_TOKEN}'",
        "  $ dot-agents add mcp time --command uvx --args mcp-server-time",
      ].join("\n"),
    )
    .action(async (name: string, options: AddMcpActionOptions) => {
      const context = resolveContext({ dir: options.dir, home: options.home });
      let args: string[];
      if (options.argsJson !== undefined) {
        args = parseArgsOption(options.argsJson);
      } else {
        args = [...(options.args ?? [])];
      }

      const result = await addMcpServer({
        root: context.root,
        name,
        command: options.command,
        args,
        env: options.env,
        force: options.force === true,
      });
      console.log(
        `${pc.green("+")} ${result.replaced ? "Updated" : "Added"} MCP server ${pc.bold(name)} in .agents/config.toml`,
      );
      const syncResult = await runSync(context);
      printSyncResult(syncResult);
    });

  return program;
}

function handleError(error: unknown): void {
  if (error instanceof InitCancelledError) {
    cancel("Initialization cancelled.");
    process.exitCode = 1;
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  console.error(`${pc.red("error")} ${message}`);
  process.exitCode = 1;
}

export async function main(): Promise<void> {
  const program = buildProgram();
  try {
    await program.parseAsync(normalizeAddMcpArgv(process.argv));
  } catch (error) {
    if (process.argv.includes("--json") && ["status", "doctor", "diff"].includes(process.argv[2] ?? "")) {
      console.log(JSON.stringify({ error: "Cannot inspect this workspace. Check the configuration and profile name." }));
      process.exitCode = 1;
    } else handleError(error);
  }
}
