import { mkdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { atomicWriteFile, pathExists, readFileIfExists } from "../utils/fs.js";
import {
  AGENTS_DIR,
  CONFIG_FILE,
  ConfigError,
  RULES_DIR,
  SKILLS_DIR,
  saveConfig,
} from "./config.js";
import {
  scanWorkspace,
  type ScannedMcpServer,
  type ScannedRule,
  type ScannedSkill,
  type ScanResult,
} from "./scanner.js";
import { RULE_PATHS } from "./compiler.js";
import { configurePreset, resolvePreset, writeStarter, writeTeamWorkflow, type Preset } from "./presets.js";
import { createDefaultConfig, RULE_TARGETS, TARGETS, type AgentsConfig, type TargetName } from "./schema.js";
import { runSync, targetLabel, type SyncResult } from "./sync.js";

export interface PromptOption {
  value: string;
  label: string;
  hint?: string;
}

export interface InitPrompter {
  multiselect(params: {
    message: string;
    options: readonly PromptOption[];
    initialValues?: readonly string[];
    required?: boolean;
  }): Promise<string[]>;
  confirm(params: { message: string; initialValue?: boolean }): Promise<boolean>;
}

export class InitCancelledError extends Error {
  constructor() {
    super("Initialization cancelled.");
    this.name = "InitCancelledError";
  }
}

export interface InitOptions {
  root: string;
  homeDir: string;
  yes: boolean;
  preset?: Preset;
  prompter?: InitPrompter;
  onScan?: (scan: ScanResult) => void;
}

export interface InitResult {
  scan: ScanResult;
  config: AgentsConfig;
  configPath: string;
  rulesWritten: string[];
  skillsWritten: string[];
  sync: SyncResult | null;
}

export interface InitSelections {
  rules: ScannedRule[];
  skills: ScannedSkill[];
  mcpServers: ScannedMcpServer[];
  targets: TargetName[];
  syncNow: boolean;
}

async function detectProjectName(root: string): Promise<string> {
  const packageText = await readFileIfExists(join(root, "package.json"));
  if (packageText !== null) {
    try {
      const parsed: unknown = JSON.parse(packageText);
      if (typeof parsed === "object" && parsed !== null && "name" in parsed) {
        const name = (parsed as { name?: unknown }).name;
        if (typeof name === "string" && name.trim() !== "") {
          return name.trim();
        }
      }
    } catch {
      // Fall back to the directory name when package.json is malformed.
    }
  }
  const leaf = basename(root);
  return leaf === "" ? "project" : leaf;
}

function mcpHint(server: ScannedMcpServer): string {
  const scope = server.scope === "global" ? "global" : "project";
  return `${server.server.transport}, ${scope}`;
}

async function collectInteractiveSelections(
  scan: ScanResult,
  prompter: InitPrompter,
): Promise<InitSelections> {
  let rules: ScannedRule[] = [];
  if (scan.rules.length > 0) {
    const selected = await prompter.multiselect({
      message: "Select existing rules to import into .agents/rules",
      options: scan.rules.map((rule) => ({
        value: rule.id,
        label: rule.displayPath,
        hint: rule.scope === "global" ? "global" : rule.suggestedName,
      })),
      initialValues: scan.rules.map((rule) => rule.id),
      required: false,
    });
    const selectedIds = new Set(selected);
    rules = scan.rules.filter((rule) => selectedIds.has(rule.id));
  }

  let skills: ScannedSkill[] = [];
  if (scan.skills.length > 0) {
    const selected = await prompter.multiselect({
      message: "Select existing Claude commands to import as skills",
      options: scan.skills.map((skill) => ({
        value: skill.id,
        label: skill.displayPath,
        hint: skill.scope === "global" ? "global" : skill.suggestedName,
      })),
      initialValues: scan.skills.map((skill) => skill.id),
      required: false,
    });
    const selectedIds = new Set(selected);
    skills = scan.skills.filter((skill) => selectedIds.has(skill.id));
  }

  let mcpServers: ScannedMcpServer[] = [];
  if (scan.mcpServers.length > 0) {
    const selected = await prompter.multiselect({
      message: "Select MCP servers to import into .agents/config.toml",
      options: scan.mcpServers.map((server) => ({
        value: server.id,
        label: `${server.name} (${server.sourceLabel})`,
        hint: mcpHint(server),
      })),
      initialValues: scan.mcpServers.map((server) => server.id),
      required: false,
    });
    const selectedIds = new Set(selected);
    mcpServers = scan.mcpServers.filter((server) => selectedIds.has(server.id));
  }

  const selectedTargets = await prompter.multiselect({
    message: "Select targets to sync",
    options: [
      {
        value: "claude",
        label: "Claude Code",
        hint: "CLAUDE.md, .mcp.json, .claude/commands/*.md",
      },
      {
        value: "codex",
        label: "OpenAI Codex CLI",
        hint: "AGENTS.md, ~/.codex/config.toml",
      },
      {
        value: "cursor",
        label: "Cursor",
        hint: ".cursor/rules/dot-agents.mdc, .cursor/mcp.json",
      },
      ...RULE_TARGETS.map((value) => ({
        value,
        label: targetLabel(value),
        hint: RULE_PATHS[value],
      })),
    ],
    initialValues: [...TARGETS],
    required: true,
  });
  const targets = TARGETS.filter((target) => selectedTargets.includes(target));
  if (targets.length === 0) {
    throw new ConfigError("Select at least one target.");
  }

  const syncNow = await prompter.confirm({
    message: "Run sync now to generate agent configuration files?",
    initialValue: true,
  });

  return { rules, skills, mcpServers, targets, syncNow };
}

function mergeSelectedMcpServers(selected: readonly ScannedMcpServer[]): Record<string, ScannedMcpServer["server"]> {
  const chosen = new Map<string, ScannedMcpServer>();
  for (const server of selected) {
    if (server.scope === "global" && !chosen.has(server.name)) {
      chosen.set(server.name, server);
    }
  }
  for (const server of selected) {
    if (server.scope === "project") {
      chosen.set(server.name, server);
    }
  }
  const merged: Record<string, ScannedMcpServer["server"]> = {};
  for (const name of [...chosen.keys()].sort((left, right) => left.localeCompare(right))) {
    const entry = chosen.get(name);
    if (entry !== undefined) {
      merged[name] = entry.server;
    }
  }
  return merged;
}

export async function runInit(options: InitOptions): Promise<InitResult> {
  const root = resolve(options.root);
  const homeDir = resolve(options.homeDir);
  const configPath = join(root, AGENTS_DIR, CONFIG_FILE);

  if (await pathExists(configPath)) {
    throw new ConfigError(
      "This project is already initialized (.agents/config.toml exists). Run \"dot-agents sync\" to update generated files.",
    );
  }

  const preset = await resolvePreset(homeDir, options.preset);
  const scan = await scanWorkspace({ root, homeDir, projectOnly: preset !== undefined });
  options.onScan?.(scan);

  let selections: InitSelections;
  if (options.yes || preset !== undefined) {
    selections = {
      rules: scan.rules,
      skills: preset === "minimal" ? [] : scan.skills,
      mcpServers: preset === undefined || preset === "full" ? scan.mcpServers : [],
      targets: [...TARGETS],
      syncNow: true,
    };
  } else {
    if (options.prompter === undefined) {
      throw new ConfigError("Interactive init requires a terminal prompt adapter. Re-run with --yes for non-interactive setup.");
    }
    selections = await collectInteractiveSelections(scan, options.prompter);
  }

  const projectName = await detectProjectName(root);
  const config = createDefaultConfig({ name: projectName, targets: selections.targets });
  config.mcp.servers = mergeSelectedMcpServers(selections.mcpServers);

  if (preset) configurePreset(config, preset);

  const rulesDir = join(root, AGENTS_DIR, RULES_DIR);
  const skillsDir = join(root, AGENTS_DIR, SKILLS_DIR);
  await mkdir(rulesDir, { recursive: true });
  await mkdir(skillsDir, { recursive: true });

  const rulesWritten: string[] = [];
  for (const rule of selections.rules) {
    const fileName = `${rule.suggestedName}.md`;
    await atomicWriteFile(join(rulesDir, fileName), rule.content);
    rulesWritten.push(fileName);
  }

  const skillsWritten: string[] = [];
  for (const skill of selections.skills) {
    const fileName = `${skill.suggestedName}.md`;
    await atomicWriteFile(join(skillsDir, fileName), skill.content);
    skillsWritten.push(fileName);
  }

  if (preset) {
    if (rulesWritten.length === 0 && await writeStarter(rulesDir, "project.md", "# Project rules\n\nRun the test suite before submitting changes.\n")) {
      rulesWritten.push("project.md");
    }
    if (preset !== "minimal") {
      if (skillsWritten.length === 0 && await writeStarter(skillsDir, "review.md", "Review the diff for regressions and missing tests.\n")) {
        skillsWritten.push("review.md");
      }
      await writeTeamWorkflow(root);
    }
    await writeStarter(root, ".agents/.gitignore", ".backup/\n");
  }
  await saveConfig(root, config);

  const sync = selections.syncNow ? await runSync({ root, homeDir }) : null;

  return {
    scan,
    config,
    configPath,
    rulesWritten,
    skillsWritten,
    sync,
  };
}
