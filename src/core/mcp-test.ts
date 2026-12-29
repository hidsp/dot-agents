import { z } from "zod";
import { readVersion } from "../utils/version.js";
import { ConfigError } from "./config.js";
import { activeMcpConfig, listMcpServers } from "./mcp.js";
import { httpTransport, ProbeError, stdioTransport, type ProbeTransport } from "./mcp-transport.js";
import { collectServerEnvReferences, type McpServer, type McpTransport } from "./schema.js";
import type { ProjectContext } from "./sync.js";

export interface McpTestResult {
  name: string;
  transport: McpTransport;
  ok: boolean;
  latencyMs: number;
  protocolVersion: string | null;
  toolCount: number | null;
  error?: string;
}

const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
const initialized = z.object({ protocolVersion: z.enum(versions) });
const page = z.object({
  tools: z.array(z.object({ name: z.string().min(1) })),
  nextCursor: z.string().optional(),
});

async function probe(root: string, name: string, server: McpServer, timeoutMs: number): Promise<McpTestResult> {
  const started = performance.now();
  const controller = new AbortController();
  const { signal } = controller;
  let transport: ProbeTransport | undefined;
  let protocolVersion: string | null = null;
  const elapsed = () => Math.round(performance.now() - started);
  const timeout = new ProbeError(`Timed out after ${timeoutMs} ms.`);
  const checkDeadline = () => {
    if (signal.aborted || performance.now() - started >= timeoutMs) throw timeout;
  };

  async function handshake() {
    const missing = collectServerEnvReferences(server).filter(key => !process.env[key]);
    if (missing.length) throw new ProbeError("Missing environment variables: " + missing.join(", "));
    if (server.transport === "sse") {
      throw new ProbeError("Legacy SSE is not supported by this check. Use a Streamable HTTP endpoint.");
    }
    transport = server.transport === "stdio"
      ? await stdioTransport(server, root, signal)
      : httpTransport(server, signal);
    checkDeadline();
    const response = initialized.safeParse(await transport.send({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: {
        protocolVersion: versions[0], capabilities: {},
        clientInfo: { name: "dot-agents", version: readVersion() },
      },
    }));
    if (!response.success) throw new ProbeError("Invalid initialize reply or unsupported protocol version.");
    protocolVersion = response.data.protocolVersion;
    checkDeadline();
    await transport.send({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }, protocolVersion);
    let cursor: string | undefined;
    let count = 0;
    const visited = new Set<string>();
    for (let id = 2; id <= 101; id++) {
      checkDeadline();
      const result = page.safeParse(await transport.send({
        jsonrpc: "2.0", id, method: "tools/list", params: cursor ? { cursor } : {},
      }, protocolVersion));
      checkDeadline();
      if (!result.success) throw new ProbeError("Invalid tools/list reply.");
      count += result.data.tools.length;
      cursor = result.data.nextCursor;
      if (!cursor) return count;
      if (visited.has(cursor)) throw new ProbeError("Repeated tools/list cursor.");
      visited.add(cursor);
    }
    throw new ProbeError("Too many tools/list pages.");
  }

  const timer = setTimeout(() => controller.abort(timeout), timeoutMs);
  const deadline = new Promise<never>((_, reject) => {
    signal.addEventListener("abort", () => reject(timeout), { once: true });
  });
  const base = { name, transport: server.transport };
  try {
    const toolCount = await Promise.race([handshake(), deadline]);
    return { ...base, ok: true, latencyMs: elapsed(), protocolVersion, toolCount };
  } catch (error) {
    const message = error instanceof ProbeError ? error.message :
      server.transport === "stdio" ? "Could not start server. Check executable and cwd." :
        "HTTP connection failed. Check URL, TLS and headers.";
    return { ...base, ok: false, latencyMs: elapsed(), protocolVersion, toolCount: null, error: message };
  } finally {
    // Bound best-effort HTTP session termination by the original deadline.
    timer.unref();
    const closing = transport?.close();
    if (closing) void closing.finally(() => clearTimeout(timer));
    else clearTimeout(timer);
  }
}

export async function testMcpServers(
  context: ProjectContext, options: { name?: string; timeoutMs?: number } = {},
) {
  const timeoutMs = options.timeoutMs ?? 10000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 300000) {
    throw new ConfigError("Timeout must be an integer from 1 to 300000 milliseconds.");
  }
  const mcp = await activeMcpConfig(context);
  const enabled = listMcpServers(mcp).filter(item => item.enabled && (!options.name || item.name === options.name));
  if (options.name && enabled.length === 0) throw new ConfigError("MCP server is missing or disabled.");
  const results: McpTestResult[] = [];
  let next = 0;
  async function worker() {
    while (next < enabled.length) {
      const index = next++;
      const { name } = enabled[index]!;
      results[index] = await probe(context.root, name, mcp.servers[name]!, timeoutMs);
    }
  }
  await Promise.all(Array.from({ length: Math.min(enabled.length, 4) }, worker));
  return { healthy: results.every(item => item.ok), tested: results.length, servers: results };
}
