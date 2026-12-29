import { ConfigError } from "./config.js";

interface Preset {
  args: string[];
  env: string[];
  archived?: boolean;
}

// Store only literal references. Expansion is exclusive to a live health check.
const presets: Record<string, Preset> = {
  filesystem: { args: ["@modelcontextprotocol/server-filesystem@2.6.0", "${FILESYSTEM_ROOT}"], env: [] },
  github: {
    args: ["@modelcontextprotocol/server-github@2025.4.8"],
    env: ["GITHUB_PERSONAL_ACCESS_TOKEN=${GITHUB_PERSONAL_ACCESS_TOKEN}"], archived: true,
  },
  postgres: { args: ["@modelcontextprotocol/server-postgres@0.6.2", "${DATABASE_URL}"], env: [], archived: true },
  sqlite: { args: ["@executeautomation/database-server@1.1.0", "${SQLITE_DB_PATH}"], env: [] },
  playwright: { args: ["@playwright/mcp@0.0.88"], env: [] },
  puppeteer: { args: ["@modelcontextprotocol/server-puppeteer@2025.5.12"], env: [], archived: true },
  fetch: { args: ["mcp-fetch-server@2.0.1"], env: [] },
  memory: { args: ["@modelcontextprotocol/server-memory@2.2.4"], env: [] },
  "brave-search": {
    args: ["@brave/brave-search-mcp-server@2.2.0", "--transport", "stdio"],
    env: ["BRAVE_API_KEY=${BRAVE_API_KEY}"],
  },
  "sequential-thinking": { args: ["@modelcontextprotocol/server-sequential-thinking@2.2.2"], env: [] },
  context7: { args: ["@upstash/context7-mcp@4.9.20"], env: [] },
  "dot-agents": {
    args: [
      "--package=https://github.com/hidsp/dot-agents/releases/download/v1.4.0/dot-agents-cli-1.4.0.tgz",
      "--package=https://github.com/hidsp/dot-agents-mcp/releases/download/v0.2.0/dot-agents-mcp-0.2.0.tgz",
      "dot-agents-mcp",
    ],
    env: [],
  },
};

export const MCP_PRESETS = Object.freeze(Object.keys(presets));

export function getMcpPreset(name: string) {
  const preset = Object.hasOwn(presets, name) ? presets[name] : undefined;
  if (!preset) throw new ConfigError("Unknown MCP preset. Run dot-agents mcp list --presets or supply --command.");
  return {
    name, command: "npx", args: ["-y", ...preset.args], env: [...preset.env], archived: preset.archived ?? false,
  };
}
