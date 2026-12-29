import { readFileSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import process from "node:process";
import {
  cancel,
  confirm,
  intro,
  isCancel,
  log,
  multiselect,
  note,
  outro,
} from "@clack/prompts";
import { Command, Option } from "commander";
import pc from "picocolors";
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
  type SyncResult,
} from "./core/sync.js";
import { normalizeAddMcpArgv } from "./utils/argv.js";
import {
  colorizeDiff,
  generateUnifiedDiff,
  toPosixPath,
} from "./utils/fs.js";

function readVersion(): string {
  try {
    const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && "version" in parsed) {
      const version = (parsed as { version?: unknown }).version;
      if (typeof version === "string") {
        return version;
      }
    }
  } catch {
    return "0.0.0";
  }
  return "0.0.0";
}

const clackPrompter: InitPrompter = {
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

function displayBackupPath(root: string, backupPath: string): string {
  const rel = relative(root, backupPath);
  if (rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)) {
    return toPosixPath(rel);
  }
  return toPosixPath(backupPath);
}

function printPacks(result: PackResult, root: string): void {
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
  printSyncResult(result.sync, root);
}

function printDiff(file: SyncResult["files"][number]): void {
  const diff = generateUnifiedDiff(file.file.displayPath, file.previousContent ?? "", file.file.content);
  console.log(colorizeDiff(diff).replace(/\n$/, ""));
}

function printSyncResult(result: SyncResult, root: string): void {
  const changed = result.files.filter((file) => file.action !== "unchanged");

  if (result.dryRun) {
    if (changed.length === 0) {
      console.log(`${pc.green("ok")} Dry run: no changes. Everything is already in sync.`);
      return;
    }
    for (const file of changed) {
      const verb = file.action === "create" ? pc.green("create") : pc.yellow("update");
      console.log(`\n${verb} ${pc.bold(file.file.displayPath)} ${pc.dim(`(${file.reason})`)}`);
      printDiff(file);
    }
    console.log(
      `\n${pc.cyan("dry-run")} ${changed.length} file(s) would change. No files were written.`,
    );
    return;
  }

  for (const file of changed) {
    console.log(
      `${pc.green("+")} ${file.action === "create" ? "create" : "update"}  ${file.file.displayPath}`,
    );
    if (file.backupPath !== null) {
      console.log(`  ${pc.dim("backup")}  ${displayBackupPath(root, file.backupPath)}`);
    }
  }

  if (changed.length === 0) {
    console.log(
      `${pc.green("ok")} Everything is already in sync (${result.files.length} file(s) checked).`,
    );
    return;
  }
  const unchanged = result.files.length - changed.length;
  console.log(
    `${pc.green("ok")} Synced ${changed.length} file(s); ${unchanged} unchanged; ${result.backups.length} backup(s) in .agents/.backup/.`,
  );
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

function printInitResult(result: InitResult, context: ProjectContext): void {
  const serverCount = Object.keys(result.config.mcp.servers).length;
  console.log(
    `${pc.green("+")} Created .agents/config.toml with ${result.rulesWritten.length} rule(s), ${result.skillsWritten.length} skill(s), and ${serverCount} MCP server(s).`,
  );
  console.log(
    `${pc.dim("targets")} ${result.config.project.targets.join(", ")}`,
  );
  if (result.sync === null) {
    console.log(`${pc.yellow("!")} Sync skipped. Run "dot-agents sync" when you are ready.`);
    return;
  }
  printSyncResult(result.sync, context.root);
}

function printStatus(report: StatusReport, profile?: string): void {
  console.log(pc.bold("dot-agents") + pc.dim("  /  project status"));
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
}

interface ProfileOptions extends DirectoryOptions {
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
      printSyncResult(result, context.root);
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
      intro(pc.bgCyan(pc.black(" dot-agents ")));
      const result = await runInit({
        root: context.root,
        homeDir: context.homeDir,
        yes: options.yes === true,
        preset: options.preset,
        prompter: process.stdin.isTTY ? clackPrompter : undefined,
        onScan: printScanSummary,
      });
      printInitResult(result, context);
      outro(
        result.sync === null
          ? "Initialized .agents/. Run dot-agents sync to generate target files."
          : "Initialized and synced. Run dot-agents doctor to verify the setup.",
      );
    });

  const profile = program.command("profile").description("Manage named configuration profiles");
  addDirectoryOptions(profile.command("list").description("List profiles, targets, and extra rule counts"))
    .action(async (options: DirectoryOptions) => {
      const profiles = await listProfiles(resolveContext(options).root);
      if (!profiles.length) console.log('No profiles configured. Run "dot-agents profile create <name>".');
      for (const item of profiles) {
        console.log(`${pc.cyan(item.name)}  ${item.targets.join(", ")}  (+${item.extraRules} ${item.extraRules === 1 ? "rule" : "rules"})`);
      }
    });
  addDirectoryOptions(profile.command("create <name>").description("Create a profile and its rule directory"))
    .action(async (name: string, options: DirectoryOptions) => {
      await createProfile(resolveContext(options).root, name);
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
      printSyncResult(result, context.root);
    });

  addDirectoryOptions(
    program.command("install <source>")
      .description("Install a pack from github:owner/repo[/path] or a direct HTTPS URL and sync"),
  ).action(async (source: string, options: DirectoryOptions) => {
    const context = resolveContext(options);
    printPacks(await runInstall(context, source), context.root);
  });

  addDirectoryOptions(
    program.command("update")
      .description("Refresh installed packs and sync the configured targets")
      .option("--frozen", "Restore the recorded revisions and verify hashes without changing the lockfile"),
  ).action(async (options: DirectoryOptions & { frozen?: boolean }) => {
    const context = resolveContext(options);
    printPacks(await runUpdate(context, { frozen: options.frozen }), context.root);
  });

  addProfileOptions(
    program.command("diff").description("Print unified diffs without writing files. Exit 1 on drift"),
  ).action(async (options: ProfileOptions) => {
    const result = await runSync(resolveContext(options), { dryRun: true });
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
    program.command("status").description("Show configured targets, source counts, and sync health"),
  ).action(async (options: ProfileOptions) => {
    printStatus(await runStatus(resolveContext(options)), options.profile);
  });

  addProfileOptions(
    program
      .command("doctor")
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
      printDoctorReport(report);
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
      printSyncResult(syncResult, context.root);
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
    handleError(error);
  }
}
