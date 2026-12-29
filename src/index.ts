export {
  TARGETS,
  RULE_TARGETS,
  MCP_TARGETS,
  TargetSchema,
  MCP_TRANSPORTS,
  MCP_NAME_PATTERN,
  ENV_NAME_PATTERN,
  ENV_PLACEHOLDER_PATTERN,
  ManifestFileSchema,
  ManifestSchema,
  McpServerSchema,
  ProfileNameSchema,
  ProfileSchema,
  ConfigSchema,
  createDefaultConfig,
  extractEnvReferences,
  collectServerEnvReferences,
} from "./core/schema.js";
export type {
  TargetName,
  RuleTarget,
  McpTarget,
  McpTransport,
  Manifest,
  McpServer,
  AgentsConfig,
  Profile,
  AgentsConfig as DotAgentsConfig,
  McpServer as McpServerConfig,
  DefaultConfigOptions,
} from "./core/schema.js";

export {
  AGENTS_DIR,
  CONFIG_FILE,
  RULES_DIR,
  SKILLS_DIR,
  PROFILES_DIR,
  MANIFEST_FILE,
  BACKUP_DIR,
  ConfigError,
  formatZodError,
  parseConfig,
  validateConfig,
  serializeConfig,
  getConfigPath,
  loadConfig,
  saveConfig,
} from "./core/config.js";
export type { LoadedConfig } from "./core/config.js";

export {
  CLAUDE_MARKDOWN,
  CODEX_MARKDOWN,
  CURSOR_RULE,
  RULE_PATHS,
  AIDER_CONFIG,
  EXTRA_MCP,
  SKILL_DIRS,
  skillOutputPath,
  compileProjectTarget,
  mergeAiderConfig,
  CURSOR_MCP,
  CLAUDE_MCP,
  CODEX_CONFIG,
  CURSOR_FRONTMATTER,
  CompileError,
  compileClaude,
  compileCursor,
  compileProjectRule,
  compileCodex,
  mergeCodexConfig,
} from "./core/compiler.js";
export type {
  CompiledFileKind,
  CompiledFile,
  LoadedRule,
  LoadedSkill,
  CompileInput,
  CodexServerConfig,
  CodexCompilation,
  CodexMergeResult,
} from "./core/compiler.js";

export { scanWorkspace } from "./core/scanner.js";
export type {
  ScanScope,
  RuleKind,
  SkillKind,
  McpSourceFormat,
  ScannedRule,
  ScannedSkill,
  ScannedMcpServer,
  ScannedMcpSource,
  ScanResult,
  ScanOptions,
} from "./core/scanner.js";

export {
  resolveContext,
  getManifestPath,
  loadManifest,
  loadRules,
  loadSkills,
  planSync,
  planFromConfig,
  applySyncPlan,
  runSync,
  watchWorkspace,
  targetLabel,
} from "./core/sync.js";
export type {
  ProjectContext,
  ContextOptions,
  FileAction,
  PlannedFile,
  SyncPlan,
  AppliedFile,
  SyncResult,
  WatchOptions,
  WatchHandle,
} from "./core/sync.js";

export { createProfile, listProfiles, resolveProfile } from "./core/profiles.js";
export type { ProfileSummary } from "./core/profiles.js";

export { runStatus } from "./core/status.js";
export type { StatusReport } from "./core/status.js";
export type { DoctorRepairs } from "./core/repair.js";

export { findExecutable, runDoctor } from "./core/doctor.js";
export type {
  DiagnosticCategory,
  Diagnostic,
  DoctorReport,
  FindExecutableOptions,
  DoctorOptions,
} from "./core/doctor.js";

export { PRESETS } from "./core/presets.js";
export type { Preset } from "./core/presets.js";
export { runInit, InitCancelledError } from "./core/init.js";
export type {
  PromptOption,
  InitPrompter,
  InitOptions,
  InitResult,
  InitSelections,
} from "./core/init.js";

export { addMcpServer, parseEnvAssignments } from "./core/add-mcp.js";
export type { AddMcpOptions, AddMcpResult } from "./core/add-mcp.js";

export { normalizeAddMcpArgv } from "./utils/argv.js";

export {
  GENERATED_MARKER,
  generatedComment,
  isGeneratedContent,
  sha256,
  toPosixPath,
  isErrnoException,
  isPathInside,
  pathExists,
  readFileIfExists,
  atomicWriteFile,
  BackupManager,
  generateUnifiedDiff,
  colorizeDiff,
} from "./utils/fs.js";
export type { DiffLineType } from "./utils/fs.js";

export { runInstall, runUpdate } from "./core/packs.js";
export type { PackResult } from "./core/packs.js";
export { LOCK_FILE } from "./core/pack-lock.js";
export type { LockedPack, PackLock } from "./core/pack-lock.js";

export { getMcpPreset, MCP_PRESETS } from "./core/mcp-presets.js";
export { activeMcpConfig, editMcpServer, listMcpServers } from "./core/mcp.js";
export { testMcpServers, type McpTestResult } from "./core/mcp-test.js";
