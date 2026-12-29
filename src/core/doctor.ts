import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { collectServerEnvReferences, type TargetName } from "./schema.js";
import { repairProject, type DoctorRepairs } from "./repair.js";
import { planSync, type ProjectContext } from "./sync.js";

export type DiagnosticCategory = "drift" | "executable" | "env";

export interface Diagnostic {
  category: DiagnosticCategory;
  message: string;
  server?: string;
  variable?: string;
  path?: string;
  target?: TargetName;
}

export interface DoctorReport {
  repairs?: DoctorRepairs;
  issues: Diagnostic[];
  checked: {
    files: number;
    servers: number;
    envReferences: number;
  };
}

export interface FindExecutableOptions {
  pathValue: string;
  platform?: NodeJS.Platform;
  pathExt?: string;
  cwd?: string;
}

export interface DoctorOptions extends ProjectContext {
  fix?: boolean;
  env?: Record<string, string | undefined>;
  platform?: NodeJS.Platform;
  pathValue?: string;
  pathExt?: string;
}

const DEFAULT_WINDOWS_PATH_EXT = ".COM;.EXE;.BAT;.CMD";

async function isExecutableFile(candidate: string, windows: boolean): Promise<boolean> {
  try {
    const info = await stat(candidate);
    if (!info.isFile()) {
      return false;
    }
    await access(candidate, windows ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function findExecutable(
  command: string,
  options: FindExecutableOptions,
): Promise<string | null> {
  const platform = options.platform ?? process.platform;
  const windows = platform === "win32";

  if (command.includes("/") || command.includes("\\")) {
    const candidate = isAbsolute(command) ? command : resolve(options.cwd ?? process.cwd(), command);
    return (await isExecutableFile(candidate, windows)) ? candidate : null;
  }

  const pathEntries = options.pathValue
    .split(windows ? ";" : ":")
    .map((entry) => entry.trim().replace(/^"(.*)"$/, "$1"))
    .filter((entry) => entry !== "");

  let candidateNames: string[];
  if (windows) {
    const extensions = (options.pathExt ?? DEFAULT_WINDOWS_PATH_EXT)
      .split(";")
      .map((extension) => extension.trim())
      .filter((extension) => extension !== "");
    const lowerCommand = command.toLowerCase();
    const hasKnownExtension = extensions.some((extension) => lowerCommand.endsWith(extension.toLowerCase()));
    candidateNames = hasKnownExtension ? [command] : extensions.map((extension) => `${command}${extension}`);
  } else {
    candidateNames = [command];
  }

  for (const directory of pathEntries) {
    for (const candidateName of candidateNames) {
      const candidate = join(directory, candidateName);
      if (await isExecutableFile(candidate, windows)) {
        return candidate;
      }
    }
  }
  return null;
}

export async function runDoctor(options: DoctorOptions): Promise<DoctorReport> {
  const context: ProjectContext = {
    root: resolve(options.root),
    homeDir: resolve(options.homeDir),
    profile: options.profile,
  };
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const pathValue = options.pathValue ?? env.PATH ?? env.Path ?? "";
  const pathExt = options.pathExt ?? env.PATHEXT ?? DEFAULT_WINDOWS_PATH_EXT;

  let plan = await planSync(context);
  let repairs: DoctorRepairs | undefined;
  if (options.fix) {
    repairs = await repairProject(plan);
    plan = await planSync(context);
  }
  const issues: Diagnostic[] = [];
  const syncCommand = "dot-agents sync" + (context.profile ? " --profile " + context.profile : "");

  for (const file of plan.files) {
    if (file.action === "create") {
      issues.push({
        category: "drift",
        target: file.file.target,
        path: file.file.displayPath,
        message: `Missing ${file.file.displayPath}. Run "${syncCommand}" to generate it.`,
      });
    } else if (file.action !== "unchanged") {
      issues.push({
        category: "drift",
        target: file.file.target,
        path: file.file.displayPath,
        message: `${file.file.displayPath} is out of sync: ${file.reason}. Run "${syncCommand}" to update it.`,
      });
    }
  }

  let enabledServers = 0;
  let envReferences = 0;
  const serverEntries = Object.entries(plan.config.mcp.servers).sort(([left], [right]) =>
    left.localeCompare(right),
  );

  for (const [name, server] of serverEntries) {
    if (plan.config.mcp.enabled === false || !server.enabled) {
      continue;
    }
    enabledServers += 1;

    const references = collectServerEnvReferences(server);
    envReferences += references.length;
    for (const variable of references) {
      const value = env[variable];
      if (value === undefined || value === "") {
        issues.push({
          category: "env",
          server: name,
          variable,
          message: `MCP server "${name}" references environment variable ${variable}, which is not set.`,
        });
      }
    }

    if (server.transport === "stdio" && server.command !== undefined && !server.command.includes("${")) {
      const cwd = server.cwd !== undefined ? resolve(context.root, server.cwd) : context.root;
      const found = await findExecutable(server.command, { pathValue, platform, pathExt, cwd });
      if (found === null) {
        issues.push({
          category: "executable",
          server: name,
          message: `MCP server "${name}" uses executable "${server.command}", which was not found or is not executable.`,
        });
      }
    }
  }

  return {
    ...(repairs && { repairs }),
    issues,
    checked: {
      files: plan.files.length,
      servers: enabledServers,
      envReferences,
    },
  };
}
