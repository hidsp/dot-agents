import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { parse } from "smol-toml";
import { z } from "zod";
import { isErrnoException, readFileIfExists } from "../utils/fs.js";
import { ConfigError } from "./config.js";
import { McpServerSchema, type AgentsConfig } from "./schema.js";

export const PRESETS = ["minimal", "team", "full"] as const;
export type Preset = (typeof PRESETS)[number];
const presetSchema = z.enum(PRESETS);
const defaults = z.object({
  init: z.object({ preset: presetSchema.optional() }).strict().optional(),
}).strict();

export async function resolvePreset(homeDir: string, explicit?: Preset): Promise<Preset | undefined> {
  if (explicit !== undefined) return presetSchema.parse(explicit);
  const text = await readFileIfExists(join(homeDir, ".config", "dot-agents", "config.toml"));
  if (text === null) return undefined;
  try {
    return defaults.parse(parse(text)).init?.preset;
  } catch {
    throw new ConfigError("Invalid global dot-agents config. Set init.preset to minimal, team, or full.");
  }
}

export function configurePreset(config: AgentsConfig, preset: Preset): void {
  config.skills.enabled = preset !== "minimal";
  if (preset !== "full") {
    config.mcp.enabled = false;
    return;
  }
  config.mcp.servers["example-local"] ??= McpServerSchema.parse({
    command: "node", args: ["scripts/mcp-server.js"], enabled: false,
  });
  config.mcp.servers["example-remote"] ??= McpServerSchema.parse({
    transport: "http", url: "https://example.com/mcp", enabled: false,
  });
}

const workflow = `name: Agent rules
on: [push, pull_request]
permissions:
  contents: read
jobs:
  doctor:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - uses: hidsp/dot-agents@v1.0.0
`;

export async function writeStarter(root: string, path: string, content: string): Promise<boolean> {
  const file = join(root, path);
  await mkdir(dirname(file), { recursive: true });
  try {
    await writeFile(file, content, { flag: "wx" });
    return true;
  } catch (error) {
    if (isErrnoException(error, "EEXIST")) return false;
    throw error;
  }
}

export async function writeTeamWorkflow(root: string): Promise<void> {
  await writeStarter(root, ".github/workflows/dot-agents.yml", workflow);
}
