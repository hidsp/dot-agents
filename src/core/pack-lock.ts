import { z } from "zod";
import { sha256 } from "../utils/fs.js";
import { ConfigError, parseConfig } from "./config.js";
import { parseSource, vendorPath, type Download } from "./pack-source.js";
import { MCP_NAME_PATTERN, McpServerSchema, type McpServer } from "./schema.js";

export const LOCK_FILE = ".lock.json";
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const serverName = z.string().regex(MCP_NAME_PATTERN).refine((name) => !(name in Object.prototype));
const packSchema = z.strictObject({
  source: z.string().min(1),
  revision: z.string().regex(/^(?:[a-f0-9]{40}|sha256:[a-f0-9]{64})$/),
  sha256: digest,
  files: z.array(z.strictObject({
    path: z.string().regex(/^(rules|skills)\/vendor-[a-z0-9][a-z0-9_-]{0,119}\.md$/),
    sha256: digest,
  })).max(64),
  servers: z.array(z.strictObject({ name: serverName, sha256: digest })),
});
const lockSchema = z.strictObject({ version: z.literal(1), packs: z.array(packSchema) });
export type LockedPack = z.infer<typeof packSchema>;
export type PackLock = z.infer<typeof lockSchema>;

export interface PreparedPack {
  lock: LockedPack;
  files: Map<string, string>;
  servers: Map<string, McpServer>;
}

export function checkOwners(packs: LockedPack[]): void {
  const claimed = new Set<string>();
  for (const pack of packs) {
    for (const key of ["source:" + pack.source, ...pack.files.map((file) => file.path),
      ...pack.servers.map((server) => "mcp:" + server.name)]) {
      if (claimed.has(key)) throw new ConfigError("Duplicate pack source or destination: " + key);
      claimed.add(key);
    }
  }
}

export function parseLock(text: string | null): PackLock {
  if (text === null) return { version: 1, packs: [] };
  try {
    const lock = lockSchema.parse(JSON.parse(text.replace(/^\uFEFF/, "")));
    for (const pack of lock.packs) {
      const { source, repository } = parseSource(pack.source);
      if (source !== pack.source || (!pack.files.length && !pack.servers.length) ||
          (repository ? pack.revision.length !== 40 : pack.revision !== "sha256:" + pack.sha256)) {
        throw new ConfigError("Invalid locked pack.");
      }
    }
    checkOwners(lock.packs);
    return lock;
  } catch {
    throw new ConfigError("Invalid .agents/.lock.json. Restore the lockfile from version control.");
  }
}

// Activation belongs to the project. Changing it does not change template ownership.
export function serverHash(server: McpServer): string {
  const sorted = (record: Record<string, unknown>) =>
    Object.fromEntries(Object.keys(record).sort().map((key) => [key, record[key]]));
  return sha256(JSON.stringify(sorted({
    ...server, enabled: false, env: sorted(server.env), headers: sorted(server.headers),
  })));
}

const jsonTemplate = z.strictObject({
  mcpServers: z.record(serverName, z.record(z.string(), z.unknown())),
});

function parseTemplates(path: string, text: string): Record<string, McpServer> {
  try {
    if (/\.toml$/i.test(path)) return parseConfig(text).mcp.servers;
    const { mcpServers } = jsonTemplate.parse(JSON.parse(text.replace(/^\uFEFF/, "")));
    return Object.fromEntries(Object.entries(mcpServers).map(([name, entry]) => {
      const { type, ...fields } = entry;
      const transport = fields.transport ?? type ?? (fields.url ? "http" : "stdio");
      return [name, McpServerSchema.parse({ ...fields, transport })];
    }));
  } catch {
    // Parser exception messages may contain credentials from the remote document.
    throw new ConfigError("Invalid MCP template. Expected dot-agents TOML or JSON with mcpServers.");
  }
}

export function preparePack(download: Download): PreparedPack {
  const { source, revision, sha256: hash } = download;
  const files = new Map<string, string>();
  const servers = new Map<string, McpServer>();
  for (const { path, content } of download.files) {
    if (/\.(toml|json)$/i.test(path)) {
      for (const [name, server] of Object.entries(parseTemplates(path, content))) {
        if (!serverName.safeParse(name).success || servers.has(name)) {
          throw new ConfigError("Invalid or duplicate MCP template name.");
        }
        servers.set(name, { ...server, enabled: false });
      }
    } else {
      const destination = vendorPath(path);
      if (files.has(destination)) throw new ConfigError("Duplicate pack destination: " + destination);
      if (!content.trim()) throw new ConfigError("Empty remote Markdown file.");
      files.set(destination, content);
    }
  }
  if (!files.size && !servers.size) throw new ConfigError("Pack contains no rules, skills, or MCP servers.");
  const lock: LockedPack = {
    source, revision, sha256: hash,
    files: [...files].map(([path, text]) => ({ path, sha256: sha256(text) })),
    servers: [...servers.keys()].sort().map((name) => ({ name, sha256: serverHash(servers.get(name)!) })),
  };
  return { lock, files, servers };
}
